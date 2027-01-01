import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ListChecks } from "lucide-react";
import { localDateStr, todayDateStr } from "@underlay/lib/api/usageStatsApi";
import { useGardenWidgetLanguage } from "../useGardenWidgetLanguage";
import { WidgetFrame, type DesktopWidgetProps } from "./WidgetFrame";

interface TodoTaskLike {
  id: string;
  title: string;
  due?: string | null;
  completedAt?: number | null;
  flag?: boolean;
}

interface TodoDataLike {
  tasks?: TodoTaskLike[];
}

const REFRESH_MS = 20_000;

export function WidgetTodo({ w, h, onResize }: DesktopWidgetProps) {
  const zh = useGardenWidgetLanguage();
  const [data, setData] = useState<TodoDataLike | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const raw = await invoke<TodoDataLike | null>("todo_store_get");
      setData(raw && Array.isArray(raw.tasks) ? raw : { tasks: [] });
    } catch {
      setData({ tasks: [] });
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  const toggleTask = useCallback(async (taskId: string) => {
    if (busyId) return;
    setBusyId(taskId);
    try {
      // 写前重读盘上最新数据，避免把其它窗口的改动覆盖掉（与 todoStore 同一份 data.json）。
      const fresh = await invoke<TodoDataLike | null>("todo_store_get");
      if (fresh && Array.isArray(fresh.tasks)) {
        const next: TodoDataLike = {
          ...fresh,
          tasks: fresh.tasks.map((task) =>
            task.id === taskId
              ? { ...task, completedAt: task.completedAt ? null : Date.now() }
              : task
          ),
        };
        await invoke("todo_store_set", { value: next });
        setData(next);
      }
    } catch {
      // 写入失败保持原状态，下次刷新再对齐
    } finally {
      setBusyId(null);
    }
  }, [busyId]);

  const summary = useMemo(() => {
    const tasks = data?.tasks ?? [];
    const today = todayDateStr();
    const open = tasks.filter((task) => !task.completedAt);
    const dated = open.filter((task) => task.due && task.due <= today);
    const doneToday = tasks.filter(
      (task) => task.completedAt && localDateStr(new Date(task.completedAt)) === today
    ).length;
    const sorted = [...(dated.length > 0 ? dated : open)].sort((a, b) => {
      const dueCompare = (a.due ?? "9999-99-99").localeCompare(b.due ?? "9999-99-99");
      if (dueCompare !== 0) return dueCompare;
      return Number(Boolean(b.flag)) - Number(Boolean(a.flag));
    });
    return { today, doneToday, visible: sorted.slice(0, 8), openCount: open.length };
  }, [data]);

  return (
    <WidgetFrame
      title={zh ? "待办" : "To-do"}
      subtitle={`${zh ? "今日完成" : "Done"} ${summary.doneToday}`}
      icon={ListChecks}
      w={w}
      h={h}
      onResize={onResize}
    >
      <div className="dw-todo">
        {!loaded ? (
          <div className="dw-widget-empty">{zh ? "加载中…" : "Loading…"}</div>
        ) : summary.visible.length === 0 ? (
          <div className="dw-widget-empty">{zh ? "没有待办事项" : "Nothing to do"}</div>
        ) : (
          <ul className="dw-todo__list">
            {summary.visible.map((task) => {
              const overdue = Boolean(task.due && task.due < summary.today);
              const dueToday = task.due === summary.today;
              return (
                <li key={task.id} className="dw-todo__item">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={false}
                    aria-label={zh ? `完成 ${task.title}` : `Complete ${task.title}`}
                    className="dw-todo__check no-drag"
                    disabled={busyId === task.id}
                    onClick={(event) => {
                      event.stopPropagation();
                      void toggleTask(task.id);
                    }}
                  />
                  <span className="dw-todo__title" title={task.title}>{task.title}</span>
                  {task.due ? (
                    <small className={`dw-todo__due${overdue ? " is-overdue" : ""}`}>
                      {dueToday ? (zh ? "今天" : "Today") : task.due.slice(5)}
                    </small>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </WidgetFrame>
  );
}

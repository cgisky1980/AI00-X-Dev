import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, Timer } from "lucide-react";
import { pomodoroStore, type PomodoroSession, type PomodoroStats } from "@underlay/lib/pomodoroStore";
import { useGardenWidgetLanguage } from "../useGardenWidgetLanguage";
import { WidgetFrame, type DesktopWidgetProps } from "./WidgetFrame";
import { useWidgetNow } from "./useWidgetNow";

const REFRESH_MS = 15_000;
const PLANNED_MINUTES = 25;

function two(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

export function WidgetPomodoro({ w, h, onResize }: DesktopWidgetProps) {
  const zh = useGardenWidgetLanguage();
  const now = useWidgetNow(1000);
  const [current, setCurrent] = useState<PomodoroSession | null>(null);
  const [stats, setStats] = useState<PomodoroStats | null>(null);
  const [busy, setBusy] = useState(false);
  const finishingRef = useRef(false);

  const reload = useCallback(async () => {
    try {
      const [session, todayStats] = await Promise.all([
        pomodoroStore.getCurrentSession(),
        pomodoroStore.getTodayStats(),
      ]);
      setCurrent(session);
      setStats(todayStats);
    } catch {
      // 读取失败保持现状
    }
  }, []);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), REFRESH_MS);
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [reload]);

  const running = current?.state === "running";
  const plannedSecs = (current?.plannedDurationMin ?? PLANNED_MINUTES) * 60;
  const elapsedSecs = current ? Math.max(0, Math.floor((now.getTime() - current.startedAt) / 1000)) : 0;
  const remainingSecs = running ? Math.max(0, plannedSecs - elapsedSecs) : 0;
  const ratio = running ? Math.min(1, Math.max(0, elapsedSecs / plannedSecs)) : 0;

  // 倒计时归零自动结算（写历史 + 桥接知行；真实活跃秒数留空按计划时长记）。
  useEffect(() => {
    if (!running || !current || remainingSecs > 0 || finishingRef.current) return;
    finishingRef.current = true;
    const minutes = current.plannedDurationMin;
    void pomodoroStore
      .finishCurrentSession(minutes * 60, 0, [])
      .catch(() => {})
      .finally(() => {
        finishingRef.current = false;
        void reload();
      });
  }, [running, current, remainingSecs, reload]);

  const start = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await pomodoroStore.startSession(PLANNED_MINUTES);
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await pomodoroStore.abortCurrentSession();
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const minutes = Math.floor(remainingSecs / 60);
  const seconds = remainingSecs % 60;
  const completed = stats?.todayCompletedCount ?? 0;
  const focusMinutes = Math.round((stats?.todayTotalFocusSecs ?? 0) / 60);

  return (
    <WidgetFrame
      title={zh ? "番茄钟" : "Pomodoro"}
      subtitle={`${completed}/${pomodoroStore.DAILY_GOAL}`}
      icon={Timer}
      w={w}
      h={h}
      onResize={onResize}
    >
      <div className="dw-pomodoro">
        <div className="dw-pomodoro__time">
          {running ? `${two(minutes)}:${two(seconds)}` : `${two(PLANNED_MINUTES)}:00`}
        </div>
        <div className="dw-pomodoro__bar" aria-hidden="true">
          <i style={{ width: `${Math.round(ratio * 100)}%` }} />
        </div>
        <div className="dw-pomodoro__meta">
          <span>{zh ? `今日 ${completed} 个 · ${focusMinutes} 分钟` : `${completed} today · ${focusMinutes} min`}</span>
          <button
            type="button"
            className="dw-pomodoro__action no-drag"
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              void (running ? stop() : start());
            }}
          >
            {running ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            {running ? (zh ? "中止" : "Abort") : (zh ? "开始专注" : "Start focus")}
          </button>
        </div>
      </div>
    </WidgetFrame>
  );
}

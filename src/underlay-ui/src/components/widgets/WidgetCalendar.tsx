import { useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import {
  lunarDayName,
  lunarMonthName,
  solarTermNameOfDate,
  solarToLunar,
} from "@ai00-x/shared";
import { useGardenWidgetLanguage } from "../useGardenWidgetLanguage";
import { WidgetFrame, type DesktopWidgetProps } from "./WidgetFrame";
import { useWidgetNow } from "./useWidgetNow";

const WEEKDAYS_ZH = ["一", "二", "三", "四", "五", "六", "日"];
const WEEKDAYS_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

interface CalendarCell {
  day: number;
  key: string;
  lunarLabel: string;
  term: string | null;
  isToday: boolean;
}

function buildMonth(year: number, monthIndex: number, today: Date): CalendarCell[] {
  const firstDay = new Date(year, monthIndex, 1);
  const lead = (firstDay.getDay() + 6) % 7; // 周一为一周第一天
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const cells: CalendarCell[] = [];
  for (let i = 0; i < lead; i += 1) {
    cells.push({ day: 0, key: `blank-${i}`, lunarLabel: "", term: null, isToday: false });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(year, monthIndex, day);
    const lunar = solarToLunar(date);
    const term = solarTermNameOfDate(date);
    let lunarLabel = "";
    if (lunar) {
      lunarLabel = term ?? (lunar.day === 1 ? lunarMonthName(lunar.month, lunar.isLeap) : lunarDayName(lunar.day));
    }
    cells.push({
      day,
      key: `${year}-${monthIndex + 1}-${day}`,
      lunarLabel,
      term,
      isToday:
        date.getFullYear() === today.getFullYear() &&
        date.getMonth() === today.getMonth() &&
        date.getDate() === today.getDate(),
    });
  }
  return cells;
}

export function WidgetCalendar({ w, h, onResize }: DesktopWidgetProps) {
  const zh = useGardenWidgetLanguage();
  const now = useWidgetNow(60_000);
  const [monthOffset, setMonthOffset] = useState(0);

  const viewYear = now.getFullYear();
  const viewMonth = now.getMonth() + monthOffset;
  const target = useMemo(() => new Date(viewYear, viewMonth, 1), [viewYear, viewMonth]);
  const cells = useMemo(
    () => buildMonth(target.getFullYear(), target.getMonth(), now),
    [target, now]
  );
  const midLunar = useMemo(
    () => solarToLunar(new Date(target.getFullYear(), target.getMonth(), 15)),
    [target]
  );
  const weekdays = zh ? WEEKDAYS_ZH : WEEKDAYS_EN;

  return (
    <WidgetFrame
      title={zh ? "农历日历" : "Lunar calendar"}
      subtitle={midLunar ? lunarMonthName(midLunar.month, midLunar.isLeap) : undefined}
      icon={CalendarDays}
      w={w}
      h={h}
      onResize={onResize}
    >
      <div className="dw-calendar">
        <div className="dw-calendar__head">
          <span className="dw-calendar__title">
            {zh
              ? `${target.getFullYear()}年${target.getMonth() + 1}月`
              : target.toLocaleDateString("en-US", { year: "numeric", month: "long" })}
          </span>
          <span className="dw-calendar__nav no-drag">
            <button type="button" onClick={() => setMonthOffset((value) => value - 1)} aria-label={zh ? "上个月" : "Previous month"}>
              <ChevronLeft aria-hidden="true" />
            </button>
            <button type="button" onClick={() => setMonthOffset(0)} aria-pressed={monthOffset === 0}>
              {zh ? "今" : "Today"}
            </button>
            <button type="button" onClick={() => setMonthOffset((value) => value + 1)} aria-label={zh ? "下个月" : "Next month"}>
              <ChevronRight aria-hidden="true" />
            </button>
          </span>
        </div>
        <div className="dw-calendar__weekdays" aria-hidden="true">
          {weekdays.map((label) => (
            <span key={label}>{label}</span>
          ))}
        </div>
        <div className="dw-calendar__grid" role="grid">
          {cells.map((cell) =>
            cell.day === 0 ? (
              <span key={cell.key} className="dw-calendar__cell dw-calendar__cell--blank" />
            ) : (
              <span
                key={cell.key}
                role="gridcell"
                className={`dw-calendar__cell${cell.isToday ? " is-today" : ""}${cell.term ? " is-term" : ""}`}
              >
                <b>{cell.day}</b>
                <small>{cell.lunarLabel}</small>
              </span>
            )
          )}
        </div>
      </div>
    </WidgetFrame>
  );
}

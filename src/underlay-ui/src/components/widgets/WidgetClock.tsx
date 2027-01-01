import { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { lunarDayName, lunarMonthName, solarToLunar, solarTermNameOfDate } from "@ai00-x/shared";
import { storage } from "@underlay/lib/storage";
import { useGardenWidgetLanguage } from "../useGardenWidgetLanguage";
import { WidgetFrame, type DesktopWidgetProps } from "./WidgetFrame";
import { useWidgetNow } from "./useWidgetNow";

type ClockStyle = "digital" | "flip" | "analog";

const STYLE_KEY = "desktop.widgets.clockStyle";

function parseStyle(raw: string | null): ClockStyle {
  return raw === "flip" || raw === "analog" ? raw : "digital";
}

function two(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

export function WidgetClock({ w, h, onResize }: DesktopWidgetProps) {
  const zh = useGardenWidgetLanguage();
  const now = useWidgetNow(1000);
  const [style, setStyle] = useState<ClockStyle>("digital");

  useEffect(() => {
    let active = true;
    storage.get(STYLE_KEY).then((raw) => {
      if (active) setStyle(parseStyle(raw));
    }).catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const pickStyle = (next: ClockStyle) => {
    setStyle(next);
    storage.set(STYLE_KEY, next).catch(() => {});
  };

  const hours = now.getHours();
  const minutes = now.getMinutes();
  const seconds = now.getSeconds();
  const lunar = solarToLunar(now);
  const lunarLabel = lunar ? `${lunarMonthName(lunar.month, lunar.isLeap)}${lunarDayName(lunar.day)}` : "";
  const term = solarTermNameOfDate(now);
  let weekday = "";
  try {
    weekday = new Intl.DateTimeFormat(zh ? "zh-CN" : "en-US", { weekday: "short" }).format(now);
  } catch {
    weekday = "";
  }
  const dateLabel = zh
    ? `${now.getMonth() + 1}月${now.getDate()}日 ${weekday}`
    : `${now.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${weekday}`;

  const hourAngle = ((hours % 12) + minutes / 60) * 30;
  const minuteAngle = (minutes + seconds / 60) * 6;
  const secondAngle = seconds * 6;

  const controls = (
    <>
      {([
        ["digital", zh ? "数显" : "Digital"],
        ["flip", zh ? "翻页" : "Flip"],
        ["analog", zh ? "表盘" : "Analog"],
      ] as [ClockStyle, string][]).map(([key, label]) => (
        <button
          key={key}
          type="button"
          className={style === key ? "is-active" : undefined}
          aria-pressed={style === key}
          onClick={() => pickStyle(key)}
        >
          {label}
        </button>
      ))}
    </>
  );

  return (
    <WidgetFrame title={zh ? "时钟" : "Clock"} icon={Clock} controls={controls} w={w} h={h} onResize={onResize}>
      {style === "digital" && (
        <div className="dw-clock dw-clock--digital">
          <div className="dw-clock__time">
            {two(hours)}:{two(minutes)}
            <span className="dw-clock__seconds">{two(seconds)}</span>
          </div>
          <div className="dw-clock__date">{dateLabel}</div>
          <div className="dw-clock__lunar">
            {lunarLabel}
            {term ? ` · ${term}` : ""}
          </div>
        </div>
      )}
      {style === "flip" && (
        <div className="dw-clock dw-clock--flip">
          <div className="dw-clock__flip-row">
            <span className="dw-clock__flip-card">{two(hours)}</span>
            <span className="dw-clock__flip-sep" aria-hidden="true">:</span>
            <span className="dw-clock__flip-card">{two(minutes)}</span>
          </div>
          <div className="dw-clock__flip-meta">
            <span className="dw-clock__flip-seconds">{two(seconds)}</span>
            <span>{dateLabel}</span>
          </div>
        </div>
      )}
      {style === "analog" && (
        <div className="dw-clock dw-clock--analog">
          <svg viewBox="0 0 100 100" className="dw-clock__analog" role="img" aria-label={`${two(hours)}:${two(minutes)}`}>
            <circle cx="50" cy="50" r="46" className="dw-clock__dial" />
            {Array.from({ length: 12 }).map((_, index) => (
              <line
                key={index}
                x1="50"
                y1="7"
                x2="50"
                y2={index % 3 === 0 ? "14" : "11"}
                className="dw-clock__tick"
                transform={`rotate(${index * 30} 50 50)`}
              />
            ))}
            <line x1="50" y1="50" x2="50" y2="27" className="dw-clock__hour" transform={`rotate(${hourAngle} 50 50)`} />
            <line x1="50" y1="50" x2="50" y2="18" className="dw-clock__minute" transform={`rotate(${minuteAngle} 50 50)`} />
            <line x1="50" y1="54" x2="50" y2="14" className="dw-clock__second" transform={`rotate(${secondAngle} 50 50)`} />
            <circle cx="50" cy="50" r="2.5" className="dw-clock__cap" />
          </svg>
          <div className="dw-clock__analog-meta">
            <span>{`${two(hours)}:${two(minutes)}`}</span>
            <span>{dateLabel}</span>
          </div>
        </div>
      )}
    </WidgetFrame>
  );
}

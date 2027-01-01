import { useEffect, useState, useCallback } from "react";
import { AppWindow, Keyboard, MousePointerClick, Route, Sprout } from "lucide-react";
import { TooltipContent, TooltipProvider, TooltipRoot, TooltipTrigger } from "@ai00-x/design-system/react";
import { useGardenWidgetLanguage } from "./useGardenWidgetLanguage";
import "./GardenWidgets.css";
import {
  usageStatsApi,
  formatDuration,
  todayDateStr,
  type TopAppItem,
  type DaySummary,
  type InputSummary,
} from "@underlay/lib/api/usageStatsApi";

const PX_PER_METER = 96 / 0.0254;
const KEYS_PER_PAGE = 500;
const TRACK_LAP_METERS = 400;

/** Cursor travel (96-DPI logical pixels) → "123 m" / "1.24 km". */
function formatDistanceFromPx(px: number): string {
  const meters = px > 0 ? px / PX_PER_METER : 0;
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  if (meters >= 100) return `${Math.round(meters)} m`;
  if (meters > 0) return `${meters.toFixed(1)} m`;
  return "0 m";
}

/** Compact count for the small widget cells: 12,345 → "12.3k". */
function formatCompactCount(n: number): string {
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  return Math.round(n).toLocaleString();
}

/** 500 keystrokes ≈ one manuscript page; "<1" for a handful of keys. */
function formatPages(keys: number): string {
  const pages = keys / KEYS_PER_PAGE;
  if (keys > 0 && pages < 1) return "<1";
  return pages >= 100 ? String(Math.round(pages)) : pages.toFixed(1).replace(/\.0$/, "");
}

export function ClockWidget() {
  const [daySummary, setDaySummary] = useState<DaySummary | null>(null);
  const [topApps, setTopApps] = useState<TopAppItem[]>([]);
  const [hourlyActivity, setHourlyActivity] = useState<number[]>(() => new Array(24).fill(0));
  const [inputSummary, setInputSummary] = useState<InputSummary | null>(null);

  // ============ 自动拉取今日专注数据 ============
  const refresh = useCallback(async () => {
    try {
      const today = todayDateStr();
      const [summary, apps, timeline, input] = await Promise.all([
        usageStatsApi.daySummary().catch(() => null),
        usageStatsApi.topApps(today, today, 5).catch(() => []),
        usageStatsApi.timeline(today).catch(() => [] as never[]),
        usageStatsApi.inputSummary(today, today).catch(() => null),
      ]);
      setDaySummary(summary);
      setTopApps(apps);
      setInputSummary(input);
      // 按小时聚合 active 时长（排除 AFK）
      const hourly = new Array(24).fill(0);
      for (const item of timeline) {
        if (!item.is_afk) {
          hourly[item.hour] += item.duration_secs;
        }
      }
      setHourlyActivity(hourly);
    } catch {
      // 静默失败，widget 不崩溃
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 60000); // 每 60 秒刷新
    return () => clearInterval(timer);
  }, [refresh]);

  const zh = useGardenWidgetLanguage();
  const total = daySummary?.total_active_secs ?? 0;
  const longest = daySummary?.longest_segment_secs ?? 0;

  // ============ 今日键鼠输入 ============
  const inputKeys = inputSummary?.total_keys ?? 0;
  const clicksLeft = inputSummary?.clicks_left ?? 0;
  const clicksRight = inputSummary?.clicks_right ?? 0;
  const clicksMiddle = inputSummary?.clicks_middle ?? 0;
  const totalClicks = clicksLeft + clicksRight + clicksMiddle;
  const mousePx = inputSummary?.mouse_px ?? 0;
  const mouseMeters = mousePx > 0 ? mousePx / PX_PER_METER : 0;
  const mouseLaps = (mouseMeters / TRACK_LAP_METERS).toFixed(2).replace(/\.?0+$/, "") || "0";
  const hasInputStats = inputKeys > 0 || totalClicks > 0 || mousePx > 0;

  return (
    <section className="garden-widget garden-widget--focus">
      <header><Sprout aria-hidden="true" />{zh ? "今日专注" : "Today’s focus"}</header>
      <div className="garden-widget-focus-summary">
        <strong>{formatDuration(total)}</strong>
        <div className="garden-widget-focus-longest">
          <span>{zh ? "最长" : "Longest"}</span>
          <b>{daySummary ? formatDuration(longest) : "—"}</b>
        </div>
      </div>
      {hasInputStats && (
        <TooltipProvider delayDuration={200}>
          <div
            className="garden-widget-inputs"
            role="group"
            aria-label={zh ? "今日键鼠" : "Keyboard & mouse today"}
          >
            <TooltipRoot>
              <TooltipTrigger asChild>
                <span className="garden-widget-input" tabIndex={0}>
                  <span className="garden-widget-input-label">
                    <Keyboard aria-hidden="true" />
                    {zh ? "按键" : "Keys"}
                  </span>
                  <b>{formatCompactCount(inputKeys)}</b>
                </span>
              </TooltipTrigger>
              <TooltipContent className="garden-widget-app-tooltip" side="top">
                <div className="garden-widget-app-tooltip-name">
                  {zh ? "今日按键" : "Keys today"}
                </div>
                <div className="garden-widget-app-tooltip-stats">
                  <span>{inputKeys.toLocaleString()}</span>
                  <span>
                    {zh
                      ? `≈ ${formatPages(inputKeys)} 页书稿`
                      : `≈ ${formatPages(inputKeys)} pages`}
                  </span>
                </div>
              </TooltipContent>
            </TooltipRoot>
            <TooltipRoot>
              <TooltipTrigger asChild>
                <span className="garden-widget-input" tabIndex={0}>
                  <span className="garden-widget-input-label">
                    <MousePointerClick aria-hidden="true" />
                    {zh ? "点击" : "Clicks"}
                  </span>
                  <b>{formatCompactCount(totalClicks)}</b>
                </span>
              </TooltipTrigger>
              <TooltipContent className="garden-widget-app-tooltip" side="top">
                <div className="garden-widget-app-tooltip-name">
                  {zh ? "今日点击" : "Clicks today"}
                </div>
                <div className="garden-widget-app-tooltip-stats">
                  <span>
                    {zh ? "左" : "L"} {clicksLeft} · {zh ? "右" : "R"} {clicksRight} ·{" "}
                    {zh ? "中" : "M"} {clicksMiddle}
                  </span>
                </div>
              </TooltipContent>
            </TooltipRoot>
            <TooltipRoot>
              <TooltipTrigger asChild>
                <span className="garden-widget-input" tabIndex={0}>
                  <span className="garden-widget-input-label">
                    <Route aria-hidden="true" />
                    {zh ? "里程" : "Distance"}
                  </span>
                  <b>{formatDistanceFromPx(mousePx)}</b>
                </span>
              </TooltipTrigger>
              <TooltipContent className="garden-widget-app-tooltip" side="top">
                <div className="garden-widget-app-tooltip-name">
                  {zh ? "今日鼠标里程" : "Mouse distance today"}
                </div>
                <div className="garden-widget-app-tooltip-stats">
                  <span>{formatDistanceFromPx(mousePx)}</span>
                  <span>
                    {zh ? `≈ 操场 ${mouseLaps} 圈` : `≈ ${mouseLaps} laps`}
                  </span>
                </div>
              </TooltipContent>
            </TooltipRoot>
          </div>
        </TooltipProvider>
      )}
      {total > 0 && topApps.length > 0 && (
        <TooltipProvider delayDuration={200}>
          <ul className="garden-widget-apps" aria-label={zh ? "应用占比" : "App share"}>
            {topApps.slice(0, 5).map((app, index) => {
              const name = app.display_name || app.process_name;
              const share = Math.round(100 * app.total_secs / total);

              return (
                <li key={index}>
                  <TooltipRoot>
                    <TooltipTrigger asChild>
                      <span className="garden-widget-app-icon" tabIndex={0} role="img" aria-label={name}>
                        {app.icon ? <img src={app.icon} alt="" /> : <AppWindow aria-hidden="true" />}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent className="garden-widget-app-tooltip" side="top">
                      <div className="garden-widget-app-tooltip-name">{name}</div>
                      <div className="garden-widget-app-tooltip-stats">
                        <span>{formatDuration(app.total_secs)}</span>
                        <span>{share}%</span>
                      </div>
                    </TooltipContent>
                  </TooltipRoot>
                </li>
              );
            })}
          </ul>
        </TooltipProvider>
      )}
      <footer className="garden-widget-focus-section">
        <div className="garden-widget-focus-label">{zh ? "每小时活跃" : "Activity by hour"}</div>
        <div className="garden-widget-hours">
        {hourlyActivity.map((seconds, hour) => (
          <span key={hour} title={`${String(hour).padStart(2, "0")}:00 · ${formatDuration(seconds)}`}>
            <i style={{ height: `${Math.min(100, 100 * seconds / 3600)}%` }} />
          </span>
        ))}
        </div>
        <div className="garden-widget-hour-labels" aria-hidden="true">
          <span>00:00</span><span>12:00</span><span>24:00</span>
        </div>
      </footer>
    </section>
  );
}

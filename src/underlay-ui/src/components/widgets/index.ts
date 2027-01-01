import type React from "react";
import type { LucideIcon } from "lucide-react";
import { CalendarDays, CloudSun, Clock, ListChecks, Timer } from "lucide-react";
import type { DesktopWidgetProps } from "./WidgetFrame";
import { WidgetClock } from "./WidgetClock";
import { WidgetCalendar } from "./WidgetCalendar";
import { WidgetWeather } from "./WidgetWeather";
import { WidgetTodo } from "./WidgetTodo";
import { WidgetPomodoro } from "./WidgetPomodoro";

export interface DesktopWidgetDef {
  path: string;
  label: string;
  labelEn: string;
  icon: LucideIcon;
  defaultW: number;
  defaultH: number;
  Component: React.ComponentType<DesktopWidgetProps>;
}

/** 桌面小组件目录（右键桌面空白 → 添加小组件；grid path = `widget:<id>`）。 */
export const DESKTOP_WIDGETS: DesktopWidgetDef[] = [
  { path: "widget:clock", label: "时钟", labelEn: "Clock", icon: Clock, defaultW: 4, defaultH: 4, Component: WidgetClock },
  { path: "widget:calendar", label: "农历日历", labelEn: "Lunar calendar", icon: CalendarDays, defaultW: 4, defaultH: 4, Component: WidgetCalendar },
  { path: "widget:weather", label: "天气", labelEn: "Weather", icon: CloudSun, defaultW: 4, defaultH: 4, Component: WidgetWeather },
  { path: "widget:todo", label: "待办", labelEn: "To-do", icon: ListChecks, defaultW: 4, defaultH: 4, Component: WidgetTodo },
  { path: "widget:pomodoro", label: "番茄钟", labelEn: "Pomodoro", icon: Timer, defaultW: 3, defaultH: 3, Component: WidgetPomodoro },
];

export const DESKTOP_WIDGET_MAP: Record<string, DesktopWidgetDef> = Object.fromEntries(
  DESKTOP_WIDGETS.map((def) => [def.path, def])
);

export { WIDGET_SIZE_PRESETS, nearestSizeKey } from "./WidgetFrame";
export type { DesktopWidgetProps } from "./WidgetFrame";

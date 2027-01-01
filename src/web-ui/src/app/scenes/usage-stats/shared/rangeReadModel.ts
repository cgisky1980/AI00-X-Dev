/**
 * Range read model — Echo-inspired week/month aggregation helpers.
 *
 * Pure functions over the existing usage stats API payloads:
 *   - periodWindow / shiftPeriod: week (Mon–Sun) and month period math
 *   - buildRangeSummary: total active time + previous-period delta + daily avg + top app
 *   - buildDailyStacked: per-day stacked bars split by top apps (+ Other)
 *   - buildAppTableRows: ranking rows with aligned per-day series (sparkline)
 *   - buildTreemapItems + layoutTreemap: squarified "time puzzle"
 */

import { localDateStr } from '@/infrastructure/api/usageStatsApi';
import type {
  AppDailyItem,
  HeatmapCell,
  TopAppItem,
  TrendItem,
} from '@/infrastructure/api/usageStatsApi';

export type PeriodKind = 'week' | 'month';

export interface PeriodWindow {
  start: string; // YYYY-MM-DD
  end: string; // YYYY-MM-DD (inclusive)
  days: string[]; // every day in the period, ascending
  prevStart: string;
  prevEnd: string;
}

export const DEFAULT_APP_COLOR = 'var(--qp-accent-default)';
export const OTHER_COLOR = 'var(--qp-text-tertiary)';
export const OTHER_KEY = '__other__';
export const STACKED_APP_LIMIT = 6;
export const TREEMAP_APP_LIMIT = 12;
export const TREEMAP_MIN_SHARE = 0.015;

export type AppColorMap = Record<string, string>;

// ── Date helpers ────────────────────────────────────────────────────────

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number): Date {
  const next = new Date(d);
  next.setDate(next.getDate() + n);
  return next;
}

/** Monday of the week containing `d`. */
function mondayStart(d: Date): Date {
  const s = startOfDay(d);
  const offset = (s.getDay() + 6) % 7; // Mon = 0 … Sun = 6
  return addDays(s, -offset);
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function parseDateKey(key: string): Date {
  return new Date(`${key}T00:00:00`);
}

export function periodWindow(kind: PeriodKind, anchor: Date): PeriodWindow {
  const start =
    kind === 'week'
      ? mondayStart(anchor)
      : new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const length = kind === 'week' ? 7 : daysInMonth(start.getFullYear(), start.getMonth());
  const days: string[] = [];
  for (let i = 0; i < length; i++) {
    days.push(localDateStr(addDays(start, i)));
  }

  const prevStartDay =
    kind === 'week'
      ? addDays(start, -7)
      : new Date(start.getFullYear(), start.getMonth() - 1, 1);
  const prevLength =
    kind === 'week' ? 7 : daysInMonth(prevStartDay.getFullYear(), prevStartDay.getMonth());
  const prevEndDay = addDays(prevStartDay, prevLength - 1);

  return {
    start: days[0],
    end: days[days.length - 1],
    days,
    prevStart: localDateStr(prevStartDay),
    prevEnd: localDateStr(prevEndDay),
  };
}

export function shiftPeriod(kind: PeriodKind, anchor: Date, delta: number): Date {
  if (kind === 'week') {
    return addDays(mondayStart(anchor), delta * 7);
  }
  return new Date(anchor.getFullYear(), anchor.getMonth() + delta, 1);
}

export function isCurrentPeriod(kind: PeriodKind, anchor: Date): boolean {
  const w = periodWindow(kind, anchor);
  const today = localDateStr(new Date());
  return today >= w.start && today <= w.end;
}

export function formatPeriodRangeLabel(
  kind: PeriodKind,
  window: PeriodWindow,
  locale: string,
): string {
  const start = parseDateKey(window.start);
  const end = parseDateKey(window.end);
  if (kind === 'month') {
    return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long' }).format(start);
  }
  const currentYear = new Date().getFullYear();
  const includeYear =
    start.getFullYear() !== end.getFullYear() || start.getFullYear() !== currentYear;
  const fmt = new Intl.DateTimeFormat(
    locale,
    includeYear
      ? { year: 'numeric', month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric' },
  );
  return `${fmt.format(start)} – ${fmt.format(end)}`;
}

/** Short weekday labels indexed by Monday-first position (0 = Mon). */
export function weekdayShortLabels(locale: string): string[] {
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  // 2024-01-01 is a Monday.
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2024, 0, 1 + i)));
}

export function shortDayLabel(dateKey: string): string {
  const d = parseDateKey(dateKey);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

// ── Week mini bars (home "本周") ────────────────────────────────────────

export interface WeekMiniBarPoint {
  date: string;
  weekday: string;
  secs: number;
  isToday: boolean;
}

export interface WeekMiniBarsModel {
  points: WeekMiniBarPoint[];
  maxSecs: number;
  averageSecs: number; // average over days with recorded activity
}

export function buildWeekMiniBars(
  trends: TrendItem[],
  days: string[],
  weekdayLabels: string[],
): WeekMiniBarsModel {
  const byDate = new Map(trends.map((t) => [t.date, t.total_active_secs]));
  const today = localDateStr(new Date());
  let total = 0;
  let recorded = 0;
  let maxSecs = 0;
  const points: WeekMiniBarPoint[] = days.map((day) => {
    const secs = byDate.get(day) ?? 0;
    total += secs;
    if (secs > 0) recorded += 1;
    if (secs > maxSecs) maxSecs = secs;
    const d = parseDateKey(day);
    return {
      date: day,
      weekday: weekdayLabels[(d.getDay() + 6) % 7] ?? '',
      secs,
      isToday: day === today,
    };
  });
  return {
    points,
    maxSecs,
    averageSecs: recorded > 0 ? total / recorded : 0,
  };
}

// ── Summary ─────────────────────────────────────────────────────────────

export interface RangeSummary {
  totalActiveSecs: number;
  prevTotalActiveSecs: number;
  deltaSecs: number; // total - previous period (can be negative)
  recordedDays: number;
  dailyAverageSecs: number; // total / recorded days
  topApp: { key: string; name: string; secs: number; pct: number } | null;
}

export function buildRangeSummary(
  trends: TrendItem[],
  prevTrends: TrendItem[],
  topApps: TopAppItem[],
): RangeSummary {
  const totalActiveSecs = trends.reduce((sum, t) => sum + t.total_active_secs, 0);
  const prevTotalActiveSecs = prevTrends.reduce((sum, t) => sum + t.total_active_secs, 0);
  const recordedDays = trends.filter((t) => t.total_active_secs > 0).length;
  const dailyAverageSecs = recordedDays > 0 ? totalActiveSecs / recordedDays : 0;
  const top = topApps[0] ?? null;
  const topApp = top
    ? {
        key: top.exe_path,
        name: top.display_name ?? top.process_name,
        secs: top.total_secs,
        pct: totalActiveSecs > 0 ? (top.total_secs / totalActiveSecs) * 100 : 0,
      }
    : null;
  return {
    totalActiveSecs,
    prevTotalActiveSecs,
    deltaSecs: totalActiveSecs - prevTotalActiveSecs,
    recordedDays,
    dailyAverageSecs,
    topApp,
  };
}

// ── Daily stacked bars ──────────────────────────────────────────────────

export interface StackedSeries {
  dataKey: string;
  key: string;
  name: string;
  color: string;
}

export interface StackedPoint {
  date: string;
  weekday: string;
  dayLabel: string;
  totalHours: number;
  values: Record<string, number>; // dataKey → hours
}

export interface DailyStackedModel {
  series: StackedSeries[];
  points: StackedPoint[];
  maxHours: number;
}

function toHours(secs: number): number {
  return Math.round((secs / 3600) * 100) / 100;
}

/** Group app-daily rows into `date → (exePath → secs)`. */
export function indexAppDailyByDate(
  appDaily: AppDailyItem[],
): Map<string, Map<string, number>> {
  const byDate = new Map<string, Map<string, number>>();
  for (const row of appDaily) {
    if (row.total_secs <= 0) continue;
    let dayMap = byDate.get(row.date);
    if (!dayMap) {
      dayMap = new Map();
      byDate.set(row.date, dayMap);
    }
    dayMap.set(row.exe_path, (dayMap.get(row.exe_path) ?? 0) + row.total_secs);
  }
  return byDate;
}

export function resolveAppColor(
  app: Pick<TopAppItem, 'exe_path' | 'color'>,
  colorMap: AppColorMap,
): string {
  return colorMap[app.exe_path] ?? app.color ?? DEFAULT_APP_COLOR;
}

export function buildDailyStacked(
  appDaily: AppDailyItem[],
  days: string[],
  topApps: TopAppItem[],
  weekdayLabels: string[],
  colorMap: AppColorMap,
  otherLabel: string,
  limit: number = STACKED_APP_LIMIT,
): DailyStackedModel {
  const byDate = indexAppDailyByDate(appDaily);
  const topShown = topApps.slice(0, limit);
  const indexByExe = new Map<string, number>();
  const series: StackedSeries[] = topShown.map((app, i) => {
    indexByExe.set(app.exe_path, i);
    return {
      dataKey: `app-${i}`,
      key: app.exe_path,
      name: app.display_name ?? app.process_name,
      color: resolveAppColor(app, colorMap),
    };
  });

  let otherTotal = 0;
  let maxHours = 0;
  const points: StackedPoint[] = [];

  for (const day of days) {
    const dayMap = byDate.get(day);
    const secValues: Record<string, number> = {};
    let otherSecs = 0;
    if (dayMap) {
      for (const [exe, secs] of dayMap) {
        const idx = indexByExe.get(exe);
        if (idx === undefined) {
          otherSecs += secs;
        } else {
          const key = `app-${idx}`;
          secValues[key] = (secValues[key] ?? 0) + secs;
        }
      }
    }
    const d = parseDateKey(day);
    otherTotal += otherSecs;

    const values: Record<string, number> = {};
    let totalSecs = otherSecs;
    for (const [key, secs] of Object.entries(secValues)) {
      values[key] = toHours(secs);
      totalSecs += secs;
    }
    values.other = toHours(otherSecs);
    const totalHours = toHours(totalSecs);
    if (totalHours > maxHours) maxHours = totalHours;

    points.push({
      date: day,
      weekday: weekdayLabels[(d.getDay() + 6) % 7] ?? '',
      dayLabel: shortDayLabel(day),
      totalHours,
      values,
    });
  }

  if (otherTotal > 0) {
    series.push({ dataKey: 'other', key: OTHER_KEY, name: otherLabel, color: OTHER_COLOR });
  }

  return { series, points, maxHours };
}

// ── App ranking table ───────────────────────────────────────────────────

export interface AppTableRow {
  key: string;
  name: string;
  categoryName: string | null;
  color: string;
  icon: string | null;
  totalSecs: number;
  pct: number; // 0..100 share of total active time
  dailySecs: number[]; // aligned with the period days
}

export function buildAppTableRows(
  topApps: TopAppItem[],
  appDaily: AppDailyItem[],
  days: string[],
  totalActiveSecs: number,
  colorMap: AppColorMap,
): AppTableRow[] {
  const byDate = indexAppDailyByDate(appDaily);
  const dailyByExe = new Map<string, Map<string, number>>();
  for (const [date, dayMap] of byDate) {
    for (const [exe, secs] of dayMap) {
      let m = dailyByExe.get(exe);
      if (!m) {
        m = new Map();
        dailyByExe.set(exe, m);
      }
      m.set(date, (m.get(date) ?? 0) + secs);
    }
  }
  return topApps.map((app) => {
    const m = dailyByExe.get(app.exe_path);
    const dailySecs = days.map((day) => m?.get(day) ?? 0);
    return {
      key: app.exe_path,
      name: app.display_name ?? app.process_name,
      categoryName: app.category_name,
      color: resolveAppColor(app, colorMap),
      icon: app.icon,
      totalSecs: app.total_secs,
      pct: totalActiveSecs > 0 ? (app.total_secs / totalActiveSecs) * 100 : 0,
      dailySecs,
    };
  });
}

// ── Treemap ("time puzzle") ─────────────────────────────────────────────

export interface TreemapItem {
  key: string;
  name: string;
  secs: number;
  color: string;
  pct: number; // 0..100
}

export interface TreemapRect extends TreemapItem {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function buildTreemapItems(
  topApps: TopAppItem[],
  totalActiveSecs: number,
  colorMap: AppColorMap,
  otherLabel: string,
): TreemapItem[] {
  if (topApps.length === 0) return [];
  const total =
    totalActiveSecs > 0
      ? totalActiveSecs
      : topApps.reduce((sum, app) => sum + app.total_secs, 0);
  if (total <= 0) return [];

  const items: TreemapItem[] = [];
  let otherSecs = 0;
  const topSum = topApps.reduce((sum, app) => sum + app.total_secs, 0);
  otherSecs += Math.max(0, total - topSum);

  topApps.forEach((app, i) => {
    const share = app.total_secs / total;
    const keep =
      i === 0 || (share >= TREEMAP_MIN_SHARE && items.length < TREEMAP_APP_LIMIT);
    if (keep) {
      items.push({
        key: app.exe_path,
        name: app.display_name ?? app.process_name,
        secs: app.total_secs,
        color: resolveAppColor(app, colorMap),
        pct: share * 100,
      });
    } else {
      otherSecs += app.total_secs;
    }
  });

  if (otherSecs > 0) {
    items.push({
      key: OTHER_KEY,
      name: otherLabel,
      secs: otherSecs,
      color: OTHER_COLOR,
      pct: (otherSecs / total) * 100,
    });
  }
  return items;
}

interface LayoutBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function worstAspectRatio(row: number[], sum: number, side: number): number {
  if (row.length === 0 || sum <= 0 || side <= 0) return Infinity;
  let max = 0;
  let min = Infinity;
  for (const area of row) {
    if (area > max) max = area;
    if (area < min) min = area;
  }
  const s2 = side * side;
  return Math.max((s2 * max) / (sum * sum), (sum * sum) / (s2 * min));
}

function squarify(areas: number[], box: LayoutBox): LayoutBox[] {
  const boxes: LayoutBox[] = [];
  let { x, y, w, h } = box;
  let i = 0;
  while (i < areas.length && w > 0 && h > 0) {
    const side = Math.min(w, h);
    const row: number[] = [];
    let rowSum = 0;
    let bestRatio = Infinity;
    while (i < areas.length) {
      const area = areas[i];
      const nextSum = rowSum + area;
      const ratio = worstAspectRatio([...row, area], nextSum, side);
      if (row.length === 0 || ratio <= bestRatio) {
        row.push(area);
        rowSum = nextSum;
        bestRatio = ratio;
        i += 1;
      } else {
        break;
      }
    }
    if (row.length === 0) break;

    if (w >= h) {
      const colW = rowSum / h;
      let cursorY = y;
      for (const area of row) {
        const cellH = area / colW;
        boxes.push({ x, y: cursorY, w: colW, h: cellH });
        cursorY += cellH;
      }
      x += colW;
      w -= colW;
    } else {
      const rowH = rowSum / w;
      let cursorX = x;
      for (const area of row) {
        const cellW = area / rowH;
        boxes.push({ x: cursorX, y, w: cellW, h: rowH });
        cursorX += cellW;
      }
      y += rowH;
      h -= rowH;
    }
  }
  return boxes;
}

// ── Report highlights ───────────────────────────────────────────────────

/** Busiest day in the period (highest active time), or null when empty. */
export function buildBusiestDay(trends: TrendItem[]): TrendItem | null {
  let best: TrendItem | null = null;
  for (const trend of trends) {
    if (trend.total_active_secs <= 0) continue;
    if (!best || trend.total_active_secs > best.total_active_secs) best = trend;
  }
  return best;
}

/** Peak hour-of-day across the range from the 7×24 heatmap, or null when empty. */
export function buildPeakHour(
  heatmap: HeatmapCell[],
): { hour: number; secs: number } | null {
  const perHour = new Array<number>(24).fill(0);
  for (const cell of heatmap) {
    if (cell.hour < 0 || cell.hour > 23 || cell.total_secs <= 0) continue;
    perHour[cell.hour] += cell.total_secs;
  }
  let bestHour = -1;
  let bestSecs = 0;
  for (let h = 0; h < 24; h++) {
    if (perHour[h] > bestSecs) {
      bestSecs = perHour[h];
      bestHour = h;
    }
  }
  return bestHour >= 0 ? { hour: bestHour, secs: bestSecs } : null;
}

/** Lay out treemap items (sorted by duration desc) into `width × height` rectangles. */
export function layoutTreemap(
  items: TreemapItem[],
  width: number,
  height: number,
): TreemapRect[] {
  const usable = items.filter((item) => item.secs > 0);
  if (usable.length === 0 || width <= 0 || height <= 0) return [];
  const sorted = [...usable].sort((a, b) => b.secs - a.secs);
  const totalSecs = sorted.reduce((sum, item) => sum + item.secs, 0);
  if (totalSecs <= 0) return [];
  const totalArea = width * height;
  const areas = sorted.map((item) => (item.secs / totalSecs) * totalArea);
  const boxes = squarify(areas, { x: 0, y: 0, w: width, h: height });
  return sorted.map((item, i) => ({
    ...item,
    ...(boxes[i] ?? { x: 0, y: 0, w: 0, h: 0 }),
  }));
}

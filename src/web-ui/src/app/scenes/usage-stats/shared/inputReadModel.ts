/**
 * Input read model — keyboard / mouse statistics helpers.
 *
 * Pure functions for the "输入统计" tab and the today-dashboard input strip:
 *   - range presets (today / this week / this month)
 *   - conversions: cursor pixels → meters, keys → manuscript pages, wheel → screens
 *   - ANSI 104 keyboard layout table + heatmap intensity bucketing
 */

import { localDateStr } from '@/infrastructure/api/usageStatsApi';
import type { KeyCount } from '@/infrastructure/api/usageStatsApi';
import { periodWindow } from './rangeReadModel';

export type InputRangeKind = 'today' | 'week' | 'month';

export interface InputRange {
  start: string;
  end: string;
}

export function inputRange(kind: InputRangeKind, now: Date = new Date()): InputRange {
  if (kind === 'today') {
    const day = localDateStr(now);
    return { start: day, end: day };
  }
  const window = periodWindow(kind, now);
  return { start: window.start, end: window.end };
}

// ── Conversions ─────────────────────────────────────────────────────────

/** 96-DPI logical pixels per meter (96 px per inch, 0.0254 m per inch). */
export const PX_PER_METER = 96 / 0.0254;
const KEYS_PER_PAGE = 500;
const TRACK_LAP_METERS = 400;
const WHEEL_NOTCH_LINES = 3;
const SCREEN_LINES = 40;

export function pxToMeters(px: number): number {
  if (!Number.isFinite(px) || px <= 0) return 0;
  return px / PX_PER_METER;
}

export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  if (meters >= 100) return `${Math.round(meters)} m`;
  return `${meters.toFixed(1)} m`;
}

export function formatCompact(n: number, fractionDigits = 1): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 100) return String(Math.round(n));
  const fixed = n.toFixed(fractionDigits);
  return fixed.replace(/\.?0+$/, '');
}

/** 500 keystrokes ≈ one manuscript page. */
export function pagesFromKeys(keys: number): number {
  return Math.max(0, keys) / KEYS_PER_PAGE;
}

/** Page count label: "<1" for a handful of keys instead of a bare 0. */
export function formatPagesFromKeys(keys: number): string {
  const pages = pagesFromKeys(keys);
  if (keys > 0 && pages < 1) return '<1';
  return formatCompact(pages);
}

/** Laps around a standard 400 m track. */
export function lapsFromPx(px: number): number {
  return pxToMeters(px) / TRACK_LAP_METERS;
}

/** Wheel notches → screens of scrolling (3 lines per notch, 40 lines per screen). */
export function screensFromWheel(wheel: number): number {
  return (Math.max(0, wheel) * WHEEL_NOTCH_LINES) / SCREEN_LINES;
}

// ── ANSI 104 keyboard layout ────────────────────────────────────────────

export interface KeyboardKeyDef {
  /** Normalized Windows virtual-key code (0 = display-only key). */
  vk: number;
  label: string;
  /** Left position in key units (1u = one letter key). */
  x: number;
  /** Row index 0..5 (F-row at 0). */
  y: number;
  w: number;
  h?: number;
}

export const KEYBOARD_UNITS_W = 23;
export const KEYBOARD_ROWS = 6;

function k(vk: number, label: string, x: number, y: number, w = 1, h = 1): KeyboardKeyDef {
  return { vk, label, x, y, w, h };
}

const ESC = 0x1B;
const BACKSPACE = 0x08;
const TAB = 0x09;
const ENTER = 0x0D;
const SHIFT = 0x10;
const CTRL = 0x11;
const ALT = 0x12;
const CAPS = 0x14;
const SPACE = 0x20;
const WIN = 0x5B;
const MENU = 0x5D;
const LEFT = 0x25;
const UP = 0x26;
const RIGHT = 0x27;
const DOWN = 0x28;

/** ANSI 104 full-size layout (F-row + main block + nav cluster + numpad). */
export const KEYBOARD_LAYOUT: KeyboardKeyDef[] = [
  // F-row
  k(ESC, 'Esc', 0, 0),
  k(0x70, 'F1', 2, 0),
  k(0x71, 'F2', 3, 0),
  k(0x72, 'F3', 4, 0),
  k(0x73, 'F4', 5, 0),
  k(0x74, 'F5', 6.5, 0),
  k(0x75, 'F6', 7.5, 0),
  k(0x76, 'F7', 8.5, 0),
  k(0x77, 'F8', 9.5, 0),
  k(0x78, 'F9', 11, 0),
  k(0x79, 'F10', 12, 0),
  k(0x7A, 'F11', 13, 0),
  k(0x7B, 'F12', 14, 0),

  // Number row
  k(0xC0, '`', 0, 1),
  k(0x31, '1', 1, 1),
  k(0x32, '2', 2, 1),
  k(0x33, '3', 3, 1),
  k(0x34, '4', 4, 1),
  k(0x35, '5', 5, 1),
  k(0x36, '6', 6, 1),
  k(0x37, '7', 7, 1),
  k(0x38, '8', 8, 1),
  k(0x39, '9', 9, 1),
  k(0x30, '0', 10, 1),
  k(0xBD, '-', 11, 1),
  k(0xBB, '=', 12, 1),
  k(BACKSPACE, 'Backspace', 13, 1, 2),

  // QWERTY row
  k(TAB, 'Tab', 0, 2, 1.5),
  k(0x51, 'Q', 1.5, 2),
  k(0x57, 'W', 2.5, 2),
  k(0x45, 'E', 3.5, 2),
  k(0x52, 'R', 4.5, 2),
  k(0x54, 'T', 5.5, 2),
  k(0x59, 'Y', 6.5, 2),
  k(0x55, 'U', 7.5, 2),
  k(0x49, 'I', 8.5, 2),
  k(0x4F, 'O', 9.5, 2),
  k(0x50, 'P', 10.5, 2),
  k(0xDB, '[', 11.5, 2),
  k(0xDD, ']', 12.5, 2),
  k(0xDC, '\\', 13.5, 2, 1.5),

  // Home row
  k(CAPS, 'Caps', 0, 3, 1.75),
  k(0x41, 'A', 1.75, 3),
  k(0x53, 'S', 2.75, 3),
  k(0x44, 'D', 3.75, 3),
  k(0x46, 'F', 4.75, 3),
  k(0x47, 'G', 5.75, 3),
  k(0x48, 'H', 6.75, 3),
  k(0x4A, 'J', 7.75, 3),
  k(0x4B, 'K', 8.75, 3),
  k(0x4C, 'L', 9.75, 3),
  k(0xBA, ';', 10.75, 3),
  k(0xDE, "'", 11.75, 3),
  k(ENTER, 'Enter', 12.75, 3, 2.25),

  // Bottom letter row
  k(SHIFT, 'Shift', 0, 4, 2.25),
  k(0x5A, 'Z', 2.25, 4),
  k(0x58, 'X', 3.25, 4),
  k(0x43, 'C', 4.25, 4),
  k(0x56, 'V', 5.25, 4),
  k(0x42, 'B', 6.25, 4),
  k(0x4E, 'N', 7.25, 4),
  k(0x4D, 'M', 8.25, 4),
  k(0xBC, ',', 9.25, 4),
  k(0xBE, '.', 10.25, 4),
  k(0xBF, '/', 11.25, 4),
  k(SHIFT, 'Shift', 12.25, 4, 2.75),

  // Modifier row
  k(CTRL, 'Ctrl', 0, 5, 1.25),
  k(WIN, 'Win', 1.25, 5, 1.25),
  k(ALT, 'Alt', 2.5, 5, 1.25),
  k(SPACE, 'Space', 3.75, 5, 6.25),
  k(ALT, 'Alt', 10, 5, 1.25),
  k(WIN, 'Win', 11.25, 5, 1.25),
  k(MENU, 'Menu', 12.5, 5, 1.25),
  k(CTRL, 'Ctrl', 13.75, 5, 1.25),

  // Navigation cluster
  k(0x2D, 'Ins', 15.5, 1),
  k(0x24, 'Home', 16.5, 1),
  k(0x21, 'PgUp', 17.5, 1),
  k(0x2E, 'Del', 15.5, 2),
  k(0x23, 'End', 16.5, 2),
  k(0x22, 'PgDn', 17.5, 2),
  k(UP, '↑', 16.5, 4),
  k(LEFT, '←', 15.5, 5),
  k(DOWN, '↓', 16.5, 5),
  k(RIGHT, '→', 17.5, 5),

  // Numpad
  k(0x90, 'Num', 19, 1),
  k(0x6F, '/', 20, 1),
  k(0x6A, '*', 21, 1),
  k(0x6D, '-', 22, 1),
  k(0x67, '7', 19, 2),
  k(0x68, '8', 20, 2),
  k(0x69, '9', 21, 2),
  k(0x6B, '+', 22, 2, 1, 2),
  k(0x64, '4', 19, 3),
  k(0x65, '5', 20, 3),
  k(0x66, '6', 21, 3),
  k(0x61, '1', 19, 4),
  k(0x62, '2', 20, 4),
  k(0x63, '3', 21, 4),
  k(ENTER, 'Enter', 22, 4, 1, 2),
  k(0x60, '0', 19, 5, 2),
  k(0x6E, '.', 21, 5),
];

/** First label seen for each VK (used for ranking rows). */
export const KEY_LABEL_BY_VK: Record<number, string> = (() => {
  const map: Record<number, string> = {};
  for (const key of KEYBOARD_LAYOUT) {
    if (key.vk !== 0 && !(key.vk in map)) map[key.vk] = key.label;
  }
  return map;
})();

export function keyLabel(vk: number, fallback?: string): string {
  return KEY_LABEL_BY_VK[vk] ?? fallback ?? `VK ${vk}`;
}

/** Sum counts per VK into a lookup table. */
export function keyCountMap(counts: KeyCount[]): Record<number, number> {
  const map: Record<number, number> = {};
  for (const item of counts) {
    if (item.count <= 0) continue;
    map[item.vk] = (map[item.vk] ?? 0) + item.count;
  }
  return map;
}

/** Heat intensity 0..1 for a key count relative to the range's max key. */
export function keyHeatIntensity(count: number, maxCount: number): number {
  if (count <= 0 || maxCount <= 0) return 0;
  const ratio = Math.min(1, count / maxCount);
  // Low counts still show a faint tint once pressed at all.
  return Math.max(0.08, ratio);
}

export interface TopKeyRow {
  vk: number;
  label: string;
  count: number;
  pct: number; // share of total keys across ranked keys (0..100)
}

/** Top N keys for the ranking list (unique VKs, descending). */
export function buildTopKeys(counts: KeyCount[], limit = 8): TopKeyRow[] {
  const entries = counts.filter((c) => c.count > 0);
  const total = entries.reduce((sum, c) => sum + c.count, 0);
  return [...entries]
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((c) => ({
      vk: c.vk,
      label: keyLabel(c.vk),
      count: c.count,
      pct: total > 0 ? (c.count / total) * 100 : 0,
    }));
}

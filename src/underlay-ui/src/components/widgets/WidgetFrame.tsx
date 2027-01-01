import React, { useEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import "./widgets.css";

export type WidgetSizeKey = "s" | "m" | "l";

/** S/M/L 三档尺寸（网格 64px/格；widget 最小 2×2）。 */
export const WIDGET_SIZE_PRESETS: Record<WidgetSizeKey, { w: number; h: number }> = {
  s: { w: 3, h: 3 },
  m: { w: 4, h: 4 },
  l: { w: 6, h: 4 },
};

/** 当前网格尺寸最接近的档位。 */
export function nearestSizeKey(w: number, h: number): WidgetSizeKey {
  const entries = Object.entries(WIDGET_SIZE_PRESETS) as [WidgetSizeKey, { w: number; h: number }][];
  let best: WidgetSizeKey = "m";
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const [key, preset] of entries) {
    const diff = Math.abs(preset.w - w) + Math.abs(preset.h - h);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = key;
    }
  }
  return best;
}

export interface DesktopWidgetProps {
  w: number;
  h: number;
  onResize: (w: number, h: number) => void;
}

interface WidgetFrameProps {
  title: string;
  icon: LucideIcon;
  subtitle?: string;
  className?: string;
  controls?: React.ReactNode;
  w: number;
  h: number;
  onResize: (w: number, h: number) => void;
  children: React.ReactNode;
}

const SIZE_LABELS: Record<WidgetSizeKey, string> = { s: "S", m: "M", l: "L" };

/**
 * 桌面小组件外壳：双击展开控制条（S/M/L 档位 + 组件自定义控件），点击外部或
 * ESC 收起；控制条整体带 `.no-drag`（GridDesktop 的 gridstack cancel 选择器），
 * 在控制条里点按不会触发网格拖拽。平时悬停零打扰。
 */
export function WidgetFrame({
  title,
  icon: Icon,
  subtitle,
  className,
  controls,
  w,
  h,
  onResize,
  children,
}: WidgetFrameProps) {
  const [barOpen, setBarOpen] = useState(false);
  const rootRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!barOpen) return;
    const close = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setBarOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setBarOpen(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [barOpen]);

  const activeSize = nearestSizeKey(w, h);

  return (
    <section
      ref={rootRef}
      className={`garden-widget desktop-widget${className ? ` ${className}` : ""}`}
      data-widget-bar={barOpen ? "open" : undefined}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest(".no-drag")) return;
        event.stopPropagation();
        setBarOpen((open) => !open);
      }}
    >
      <header>
        <Icon aria-hidden="true" />
        <span>{title}</span>
        {subtitle ? <small className="desktop-widget__subtitle">{subtitle}</small> : null}
      </header>
      <div className="desktop-widget__body">{children}</div>
      {barOpen && (
        <div
          className="desktop-widget__bar no-drag"
          role="toolbar"
          aria-label={title}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          {controls ? <div className="desktop-widget__controls">{controls}</div> : null}
          <div className="desktop-widget__sizes" role="group" aria-label="Size">
            {(["s", "m", "l"] as WidgetSizeKey[]).map((key) => (
              <button
                key={key}
                type="button"
                className={activeSize === key ? "is-active" : undefined}
                aria-pressed={activeSize === key}
                onClick={() => {
                  const preset = WIDGET_SIZE_PRESETS[key];
                  onResize(preset.w, preset.h);
                  setBarOpen(false);
                }}
              >
                {SIZE_LABELS[key]}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

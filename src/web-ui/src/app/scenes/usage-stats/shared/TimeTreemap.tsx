/**
 * TimeTreemap — Echo-style "时长拼图" (squarified treemap).
 *
 * Each tile's area is proportional to the app's active time in the range.
 * Hover / focus shows a tooltip; click selects an app (highlights the
 * matching row in the ranking table).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDuration } from '@/infrastructure/api/usageStatsApi';
import { layoutTreemap } from './rangeReadModel';
import type { TreemapItem, TreemapRect } from './rangeReadModel';

interface Props {
  items: TreemapItem[];
  emptyText: string;
  selectedKey: string | null;
  onSelect?: (key: string) => void;
}

const MIN_HEIGHT = 180;
const MAX_HEIGHT = 280;
const HEIGHT_RATIO = 0.3;

const TimeTreemap: React.FC<Props> = ({ items, emptyText, selectedKey, onSelect }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [hovered, setHovered] = useState<TreemapRect | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = (nextWidth: number) => {
      setWidth(Math.round(nextWidth));
    };
    update(el.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const height = Math.round(
    Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, width * HEIGHT_RATIO)),
  );

  const rects = useMemo(
    () => (width > 0 ? layoutTreemap(items, width, height) : []),
    [items, width, height],
  );

  if (items.length === 0) {
    return <p className="qp-data__empty">{emptyText}</p>;
  }

  const tooltipLeft = hovered
    ? Math.min(Math.max(hovered.x + hovered.w / 2, 84), Math.max(width - 84, 84))
    : 0;
  const tooltipBelow = hovered ? hovered.y < 64 : false;

  return (
    <div
      ref={containerRef}
      className="qp-treemap"
      style={{ height }}
      onMouseLeave={() => setHovered(null)}
    >
      {rects.map((rect) => {
        const selected = selectedKey === rect.key;
        const showName = rect.w >= 54 && rect.h >= 20;
        const showMeta = rect.w >= 96 && rect.h >= 46;
        return (
          <button
            key={rect.key}
            type="button"
            className={[
              'qp-treemap__tile',
              selected && 'qp-treemap__tile--selected',
            ]
              .filter(Boolean)
              .join(' ')}
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.w,
              height: rect.h,
            }}
            aria-pressed={selected}
            aria-label={`${rect.name} ${formatDuration(rect.secs)} ${rect.pct.toFixed(1)}%`}
            onMouseEnter={() => setHovered(rect)}
            onMouseLeave={() => setHovered((prev) => (prev?.key === rect.key ? null : prev))}
            onFocus={() => setHovered(rect)}
            onBlur={() => setHovered((prev) => (prev?.key === rect.key ? null : prev))}
            onClick={() => onSelect?.(rect.key)}
          >
            <span
              className="qp-treemap__tile-fill"
              style={{ backgroundColor: rect.color }}
              aria-hidden="true"
            />
            {showName && (
              <span className="qp-treemap__tile-content">
                <span className="qp-treemap__tile-name">{rect.name}</span>
                {showMeta && (
                  <span className="qp-treemap__tile-meta">
                    {formatDuration(rect.secs)} · {Math.round(rect.pct)}%
                  </span>
                )}
              </span>
            )}
          </button>
        );
      })}
      {hovered && (
        <div
          className={[
            'qp-treemap__tooltip',
            tooltipBelow && 'qp-treemap__tooltip--below',
          ]
            .filter(Boolean)
            .join(' ')}
          style={{
            left: tooltipLeft,
            top: tooltipBelow ? hovered.y + hovered.h : hovered.y,
          }}
          role="tooltip"
        >
          <span className="qp-treemap__tooltip-title">
            <span
              className="qp-treemap__tooltip-dot"
              style={{ backgroundColor: hovered.color }}
            />
            {hovered.name}
          </span>
          <span className="qp-treemap__tooltip-meta">
            {formatDuration(hovered.secs)} · {hovered.pct.toFixed(1)}%
          </span>
        </div>
      )}
    </div>
  );
};

export default TimeTreemap;

/**
 * KeyboardHeatmap — ANSI 104 keyboard heatmap (Echo-style).
 *
 * Absolute-positioned keycaps over a 23 × 6 unit board; tint scales with
 * each key's share of the range's busiest key (single accent series, like
 * Echo's keyboard page). Hover shows the key label + count.
 */

import React, { useMemo } from 'react';
import {
  KEYBOARD_LAYOUT,
  KEYBOARD_ROWS,
  KEYBOARD_UNITS_W,
  keyHeatIntensity,
} from './inputReadModel';

interface Props {
  counts: Record<number, number>;
  total: number;
  ariaLabel: string;
}

const KeyboardHeatmap: React.FC<Props> = ({ counts, total, ariaLabel }) => {
  const maxCount = useMemo(() => {
    let max = 0;
    for (const value of Object.values(counts)) {
      if (value > max) max = value;
    }
    return max;
  }, [counts]);

  return (
    <div className="qp-kb" role="img" aria-label={ariaLabel}>
      {KEYBOARD_LAYOUT.map((key, index) => {
        const count = key.vk !== 0 ? counts[key.vk] ?? 0 : 0;
        const intensity = keyHeatIntensity(count, maxCount);
        const share = total > 0 && count > 0 ? (count / total) * 100 : 0;
        const tint = `color-mix(in srgb, var(--qp-accent-default) ${Math.round(
          intensity * 78,
        )}%, var(--qp-bg-elevated))`;
        return (
          <span
            key={`${key.label}-${index}`}
            className={`qp-kb__key${count > 0 ? ' qp-kb__key--active' : ''}`}
            style={{
              left: `${(key.x / KEYBOARD_UNITS_W) * 100}%`,
              top: `${(key.y / KEYBOARD_ROWS) * 100}%`,
              width: `${(key.w / KEYBOARD_UNITS_W) * 100}%`,
              height: `${((key.h ?? 1) / KEYBOARD_ROWS) * 100}%`,
            }}
            title={
              count > 0
                ? `${key.label} · ${count.toLocaleString()} (${share.toFixed(1)}%)`
                : key.label
            }
          >
            <span
              className="qp-kb__cap"
              style={count > 0 ? { backgroundColor: tint } : undefined}
            >
              <span className="qp-kb__label">{key.label}</span>
              {count > 0 && (
                <span className="qp-kb__count">{count.toLocaleString()}</span>
              )}
            </span>
          </span>
        );
      })}
    </div>
  );
};

export default KeyboardHeatmap;

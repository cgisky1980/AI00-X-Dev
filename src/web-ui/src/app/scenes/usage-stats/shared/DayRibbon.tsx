/**
 * DayRibbon — Echo-style 24-hour time ribbon ("时间色带").
 *
 * A slim rounded track across 00:00–24:00, colored by app; inactive time
 * stays blank so the track shows through. Hovering a segment reveals the
 * app name, hour and duration.
 */

import React from 'react';
import { formatDuration } from '@/infrastructure/api/usageStatsApi';
import type { DayRibbonSegment } from './dashboardReadModel';

interface Props {
  segments: DayRibbonSegment[];
  emptyText: string;
}

const AXIS_LABELS = ['00:00', '06:00', '12:00', '18:00', '24:00'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

const DayRibbon: React.FC<Props> = ({ segments, emptyText }) => {
  return (
    <div className="qp-ribbon">
      <div className={`qp-ribbon__track${segments.length === 0 ? ' qp-ribbon__track--empty' : ''}`}>
        {segments.map((seg) => (
          <span
            key={seg.id}
            className="qp-ribbon__seg"
            style={{
              left: `${seg.startRatio * 100}%`,
              width: `${seg.widthRatio * 100}%`,
            }}
          >
            <span
              className="qp-ribbon__seg-fill"
              style={{ backgroundColor: seg.color }}
              aria-hidden="true"
            />
            <span className="qp-ribbon__tip" role="tooltip">
              <span className="qp-ribbon__tip-name">{seg.name}</span>
              <span className="qp-ribbon__tip-meta">
                {pad2(seg.hour)}:00 · {formatDuration(seg.durationSecs)}
              </span>
            </span>
          </span>
        ))}
        {segments.length === 0 && <span className="qp-ribbon__empty">{emptyText}</span>}
      </div>
      <div className="qp-ribbon__axis" aria-hidden="true">
        {AXIS_LABELS.map((label) => (
          <span key={label}>{label}</span>
        ))}
      </div>
    </div>
  );
};

export default DayRibbon;

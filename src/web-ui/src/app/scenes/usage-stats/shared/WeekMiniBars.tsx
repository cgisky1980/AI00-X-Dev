/**
 * WeekMiniBars — Echo-style "本周" 7-day mini bar chart.
 *
 * Bars scale against the busiest day of the week; today is drawn with the
 * accent color while other days use a neutral track tone.
 */

import React from 'react';
import { formatDuration } from '@/infrastructure/api/usageStatsApi';
import type { WeekMiniBarsModel } from './rangeReadModel';

interface Props {
  model: WeekMiniBarsModel;
}

const WeekMiniBars: React.FC<Props> = ({ model }) => {
  return (
    <div className="qp-week-bars">
      {model.points.map((point) => {
        const ratio = model.maxSecs > 0 ? point.secs / model.maxSecs : 0;
        const heightPct = point.secs > 0 ? Math.max(6, Math.round(ratio * 100)) : 0;
        return (
          <div
            key={point.date}
            className="qp-week-bars__col"
            title={`${point.date} — ${formatDuration(point.secs)}`}
          >
            <div className="qp-week-bars__track">
              <div
                className={[
                  'qp-week-bars__bar',
                  point.isToday && 'qp-week-bars__bar--today',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={{ height: `${heightPct}%` }}
              />
            </div>
            <span
              className={[
                'qp-week-bars__label',
                point.isToday && 'qp-week-bars__label--today',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {point.weekday}
            </span>
          </div>
        );
      })}
    </div>
  );
};

export default WeekMiniBars;

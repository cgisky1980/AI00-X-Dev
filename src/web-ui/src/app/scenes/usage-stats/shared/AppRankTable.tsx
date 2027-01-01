/**
 * AppRankTable — Echo-style app ranking table (data view + report).
 *
 * Columns: app (icon + name) · category · duration · share bar · sparkline.
 * When `onSelect` is provided rows are clickable and highlight the selected
 * app (synced with the treemap); otherwise rows render as static content.
 */

import React from 'react';
import { useI18n } from '@/infrastructure/i18n/hooks/useI18n';
import { formatDuration } from '@/infrastructure/api/usageStatsApi';
import type { AppTableRow } from './rangeReadModel';

interface Props {
  rows: AppTableRow[];
  selectedKey: string | null;
  onSelect?: (key: string) => void;
}

const SPARK_WIDTH = 80;
const SPARK_HEIGHT = 24;
const SPARK_PAD_Y = 3;

function buildSparklinePoints(values: number[]): string {
  if (values.length === 0) return '';
  const max = Math.max(...values, 1);
  const usableW = SPARK_WIDTH;
  const usableH = SPARK_HEIGHT - SPARK_PAD_Y * 2;
  const step = values.length > 1 ? usableW / (values.length - 1) : 0;
  return values
    .map((value, i) => {
      const x = values.length > 1 ? i * step : usableW / 2;
      const y = SPARK_PAD_Y + usableH - (value / max) * usableH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

const AppRankTable: React.FC<Props> = ({ rows, selectedKey, onSelect }) => {
  const { t } = useI18n('common');
  const selectable = typeof onSelect === 'function';

  return (
    <div className="qp-app-table" role="table">
      <div className="qp-app-table__head" role="row">
        <span className="qp-app-table__cell qp-app-table__cell--app" role="columnheader">
          {t('usageStats.appColumn', { defaultValue: 'App' })}
        </span>
        <span
          className="qp-app-table__cell qp-app-table__cell--category"
          role="columnheader"
        >
          {t('usageStats.category', { defaultValue: 'Category' })}
        </span>
        <span
          className="qp-app-table__cell qp-app-table__cell--duration"
          role="columnheader"
        >
          {t('usageStats.durationColumn', { defaultValue: 'Duration' })}
        </span>
        <span className="qp-app-table__cell qp-app-table__cell--share" role="columnheader">
          {t('usageStats.shareColumn', { defaultValue: 'Share' })}
        </span>
        <span className="qp-app-table__cell qp-app-table__cell--trend" role="columnheader">
          {t('usageStats.trendColumn', { defaultValue: 'Trend' })}
        </span>
      </div>
      <div className="qp-app-table__body" role="rowgroup">
        {rows.map((row) => {
          const selected = selectable && selectedKey === row.key;
          const points = buildSparklinePoints(row.dailySecs);
          const cells = (
            <>
              <span className="qp-app-table__cell qp-app-table__cell--app" role="cell">
                <span className="qp-app-table__icon-wrap">
                  {row.icon ? (
                    <img src={row.icon} alt="" className="qp-app-table__icon" draggable={false} />
                  ) : (
                    <span
                      className="qp-app-table__icon-fallback"
                      style={{ backgroundColor: row.color }}
                    >
                      {row.name.charAt(0).toUpperCase()}
                    </span>
                  )}
                </span>
                <span className="qp-app-table__name" title={row.name}>
                  {row.name}
                </span>
              </span>
              <span className="qp-app-table__cell qp-app-table__cell--category" role="cell">
                {row.categoryName ??
                  t('usageStats.unknownCategory', { defaultValue: 'Uncategorized' })}
              </span>
              <span className="qp-app-table__cell qp-app-table__cell--duration" role="cell">
                {formatDuration(row.totalSecs)}
              </span>
              <span className="qp-app-table__cell qp-app-table__cell--share" role="cell">
                <span className="qp-app-table__share-track">
                  <span
                    className="qp-app-table__share-fill"
                    style={{
                      width: `${Math.min(100, Math.max(0, row.pct))}%`,
                      backgroundColor: row.color,
                    }}
                  />
                </span>
                <span className="qp-app-table__share-pct">{Math.round(row.pct)}%</span>
              </span>
              <span className="qp-app-table__cell qp-app-table__cell--trend" role="cell">
                <svg
                  className="qp-app-table__spark"
                  viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <polyline
                    fill="none"
                    stroke={row.color}
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                    points={points}
                  />
                </svg>
              </span>
            </>
          );

          if (!selectable) {
            return (
              <div
                key={row.key}
                role="row"
                className="qp-app-table__row qp-app-table__row--static"
              >
                {cells}
              </div>
            );
          }

          return (
            <button
              key={row.key}
              type="button"
              role="row"
              className={[
                'qp-app-table__row',
                selected && 'qp-app-table__row--selected',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-pressed={selected}
              onClick={() => onSelect?.(row.key)}
            >
              {cells}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default AppRankTable;

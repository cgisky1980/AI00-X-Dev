/**
 * DataTrendsView — Echo-inspired week/month screen-time review.
 *
 * Layout (top → bottom, scrolls with the scene body):
 *   ┌─────────────────────────────────────────────────────────────────────┐
 *   │ PageHeader (title + period navigator + 周/月 switch)                │
 *   ├─────────────────────────────────────────────────────────────────────┤
 *   │ Summary strip: total (+ neutral delta chip) · daily avg · top app   │
 *   ├─────────────────────────────────────────────────────────────────────┤
 *   │ Daily stacked bars ("每天") + legend                                │
 *   ├─────────────────────────────────────────────────────────────────────┤
 *   │ Time treemap ("时长拼图")                                           │
 *   ├─────────────────────────────────────────────────────────────────────┤
 *   │ Calendar heatmap (year, GitHub style)                               │
 *   ├─────────────────────────────────────────────────────────────────────┤
 *   │ App ranking table (share bars + sparklines)                         │
 *   └─────────────────────────────────────────────────────────────────────┘
 *
 * Data comes from the existing API plus `usage_stats_app_daily`
 * (per-app per-day aggregation).
 */

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { BarChart3, ChevronLeft, ChevronRight } from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n/hooks/useI18n';
import {
  usageStatsApi,
  formatDuration,
  todayDateStr,
  daysAgoDateStr,
} from '@/infrastructure/api/usageStatsApi';
import type {
  AppDailyItem,
  TopAppItem,
  TrendItem,
} from '@/infrastructure/api/usageStatsApi';
import { createLogger } from '@/shared/utils/logger';
import QuietPageHeader from './shared/QuietPageHeader';
import QuietSegmentedFilter from './shared/QuietSegmentedFilter';
import type { QuietSegmentedFilterOption } from './shared/QuietSegmentedFilter';
import RangeStackedBars from './shared/RangeStackedBars';
import TimeTreemap from './shared/TimeTreemap';
import AppRankTable from './shared/AppRankTable';
import { useIconThemeColors } from './shared/useIconThemeColors';
import {
  DEFAULT_APP_COLOR,
  OTHER_KEY,
  buildAppTableRows,
  buildDailyStacked,
  buildRangeSummary,
  buildTreemapItems,
  formatPeriodRangeLabel,
  isCurrentPeriod,
  periodWindow,
  shiftPeriod,
  weekdayShortLabels,
} from './shared/rangeReadModel';
import type { PeriodKind } from './shared/rangeReadModel';

const log = createLogger('DataTrendsView');

// Calendar heatmap always shows a full year (GitHub-style), independent of
// the selected period (which only drives the review panels above).
const CALENDAR_DAYS = 365;

function formatDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatMonthLabel(month: number, locale: string): string {
  return new Date(2000, month, 1).toLocaleString(locale, { month: 'short' });
}

// Calendar cell for GitHub-style heatmap (one cell = one day)
interface CalendarCell {
  date: string;
  secs: number;
  isFuture: boolean;
  isOutside: boolean;
}

interface CalendarWeek {
  cells: CalendarCell[];
  monthLabel: string;
}

function buildCalendarWeeks(
  trends: TrendItem[],
  rangeDays: number,
  locale: string,
): CalendarWeek[] {
  if (trends.length === 0) return [];

  const dateSecs = new Map<string, number>();
  for (const t of trends) {
    dateSecs.set(t.date, t.total_active_secs);
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const start = new Date(today);
  start.setDate(start.getDate() - rangeDays + 1);

  // Align to Sunday of the week containing `start`
  const startSunday = new Date(start);
  startSunday.setDate(start.getDate() - start.getDay());

  const weeks: CalendarWeek[] = [];
  const cursor = new Date(startSunday);
  let lastMonth = -1;

  while (cursor <= today) {
    const cells: CalendarCell[] = [];
    for (let d = 0; d < 7; d++) {
      const dateStr = formatDateKey(cursor);
      const isFuture = cursor > today;
      const isOutside = !isFuture && cursor < start;
      const secs = dateSecs.get(dateStr) ?? 0;
      cells.push({ date: dateStr, secs, isFuture, isOutside });
      cursor.setDate(cursor.getDate() + 1);
    }

    // Month label: show when month changes (use first in-range cell's month)
    const repCell = cells.find((c) => !c.isOutside && !c.isFuture) ?? cells[0];
    const repMonth = new Date(repCell.date).getMonth();
    const monthLabel = repMonth !== lastMonth ? formatMonthLabel(repMonth, locale) : '';
    if (repMonth !== lastMonth) lastMonth = repMonth;

    weeks.push({ cells, monthLabel });
  }

  return weeks;
}

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const DataTrendsView: React.FC = () => {
  const { t, currentLanguage } = useI18n('common');
  const locale = currentLanguage === 'zh-CN' ? 'zh-CN' : 'en-US';
  const [period, setPeriod] = useState<PeriodKind>('week');
  const [anchor, setAnchor] = useState<Date>(() => new Date());
  const [trends, setTrends] = useState<TrendItem[]>([]);
  const [prevTrends, setPrevTrends] = useState<TrendItem[]>([]);
  const [appDaily, setAppDaily] = useState<AppDailyItem[]>([]);
  const [topApps, setTopApps] = useState<TopAppItem[]>([]);
  const [calendarTrends, setCalendarTrends] = useState<TrendItem[]>([]);
  const [selectedApp, setSelectedApp] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const window = useMemo(() => periodWindow(period, anchor), [period, anchor]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const end = todayDateStr();
      const calStart = daysAgoDateStr(CALENDAR_DAYS - 1);
      const [tr, prevTr, daily, ta, calTr] = await Promise.all([
        usageStatsApi.trends(window.start, window.end),
        usageStatsApi.trends(window.prevStart, window.prevEnd),
        usageStatsApi.appDaily(window.start, window.end),
        usageStatsApi.topApps(window.start, window.end, 12),
        usageStatsApi.trends(calStart, end),
      ]);
      setTrends(tr);
      setPrevTrends(prevTr);
      setAppDaily(daily);
      setTopApps(ta);
      setCalendarTrends(calTr);
    } catch (e) {
      log.error('Failed to load range data', e);
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [window]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const weekdayLabels = useMemo(() => weekdayShortLabels(locale), [locale]);
  const otherLabel = t('usageStats.treemapOther', { defaultValue: 'Other' });

  const summary = useMemo(
    () => buildRangeSummary(trends, prevTrends, topApps),
    [trends, prevTrends, topApps],
  );

  const iconsMap = useMemo<Record<string, string | null>>(() => {
    const map: Record<string, string | null> = {};
    for (const app of topApps) map[app.exe_path] = app.icon;
    return map;
  }, [topApps]);
  const iconThemeColors = useIconThemeColors(iconsMap);

  const colorMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const app of topApps) {
      map[app.exe_path] = iconThemeColors[app.exe_path] ?? app.color ?? DEFAULT_APP_COLOR;
    }
    return map;
  }, [topApps, iconThemeColors]);

  const stacked = useMemo(
    () =>
      buildDailyStacked(appDaily, window.days, topApps, weekdayLabels, colorMap, otherLabel),
    [appDaily, window.days, topApps, weekdayLabels, colorMap, otherLabel],
  );

  const tableRows = useMemo(
    () =>
      buildAppTableRows(
        topApps,
        appDaily,
        window.days,
        summary.totalActiveSecs,
        colorMap,
      ),
    [topApps, appDaily, window.days, summary.totalActiveSecs, colorMap],
  );

  const treemapItems = useMemo(
    () => buildTreemapItems(topApps, summary.totalActiveSecs, colorMap, otherLabel),
    [topApps, summary.totalActiveSecs, colorMap, otherLabel],
  );

  // Calendar heatmap (GitHub style) — always a full year.
  const calendarWeeks = useMemo(
    () => buildCalendarWeeks(calendarTrends, CALENDAR_DAYS, locale),
    [calendarTrends, locale],
  );

  const heatmapMaxSecs = useMemo(() => {
    let max = 0;
    for (const w of calendarWeeks) {
      for (const c of w.cells) {
        if (!c.isOutside && !c.isFuture && c.secs > max) max = c.secs;
      }
    }
    return max;
  }, [calendarWeeks]);

  const heatmapIntensityFor = (secs: number): number => {
    if (secs <= 0) return 0;
    const ratio = Math.min(secs / Math.max(heatmapMaxSecs, 1), 1);
    return Math.max(0.22, ratio * 0.88);
  };

  const periodOptions: QuietSegmentedFilterOption<PeriodKind>[] = [
    { value: 'week', label: t('usageStats.periodWeek', { defaultValue: 'Week' }) },
    { value: 'month', label: t('usageStats.periodMonth', { defaultValue: 'Month' }) },
  ];

  const rangeLabel = formatPeriodRangeLabel(period, window, locale);
  const atCurrentPeriod = isCurrentPeriod(period, anchor);

  const headerControls = (
    <div className="qp-data__controls">
      <div className="qp-period-nav">
        <button
          type="button"
          className="qp-period-nav__btn"
          onClick={() => setAnchor(shiftPeriod(period, anchor, -1))}
          aria-label={t('usageStats.previousPeriod', { defaultValue: 'Previous period' })}
        >
          <ChevronLeft size={16} />
        </button>
        <span className="qp-period-nav__label">{rangeLabel}</span>
        <button
          type="button"
          className="qp-period-nav__btn"
          onClick={() => setAnchor(shiftPeriod(period, anchor, 1))}
          disabled={atCurrentPeriod}
          aria-label={t('usageStats.nextPeriod', { defaultValue: 'Next period' })}
        >
          <ChevronRight size={16} />
        </button>
      </div>
      <QuietSegmentedFilter
        value={period}
        options={periodOptions}
        onChange={(next) => {
          setPeriod(next);
          setAnchor(new Date());
          setSelectedApp(null);
        }}
        className="qp-data__range-switch"
      />
    </div>
  );

  if (loading) {
    return (
      <div className="qp-loading">
        <div className="qp-loading__spinner" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="qp-error">
        <span>{error}</span>
      </div>
    );
  }

  const noDataText = t('usageStats.noDataForRange', {
    defaultValue: 'No data for this range',
  });

  const deltaAbs = formatDuration(Math.abs(summary.deltaSecs));
  const deltaText =
    summary.deltaSecs > 0
      ? t('usageStats.deltaMore', {
          defaultValue: '+{{delta}} vs previous period',
          delta: deltaAbs,
        })
      : summary.deltaSecs < 0
        ? t('usageStats.deltaLess', {
            defaultValue: '-{{delta}} vs previous period',
            delta: deltaAbs,
          })
        : t('usageStats.deltaSame', { defaultValue: 'Same as previous period' });
  const showDelta = summary.totalActiveSecs > 0 || summary.prevTotalActiveSecs > 0;

  return (
    <div className="qp-data">
      <QuietPageHeader
        icon={<BarChart3 size={18} />}
        title={t('usageStats.data', { defaultValue: 'Data' })}
        subtitle={t('usageStats.dataSubtitle', {
          defaultValue: 'Screen time for any week or month',
        })}
        rightSlot={headerControls}
      />

      {/* Summary strip: total + neutral delta / daily avg / most used */}
      <section className="qp-data__summary">
        <div className="qp-data__summary-col qp-data__summary-col--primary">
          <span className="qp-data__summary-label">
            {t('usageStats.totalActiveTime', { defaultValue: 'Total active time' })}
          </span>
          <strong className="qp-data__summary-value">
            {summary.totalActiveSecs > 0 ? formatDuration(summary.totalActiveSecs) : '0m'}
          </strong>
          {showDelta && <span className="qp-delta-chip">{deltaText}</span>}
        </div>
        <div className="qp-data__summary-col">
          <span className="qp-data__summary-label">
            {t('usageStats.dailyAverage', { defaultValue: 'Daily avg' })}
          </span>
          <strong className="qp-data__summary-value qp-data__summary-value--secondary">
            {summary.recordedDays > 0 ? formatDuration(summary.dailyAverageSecs) : '—'}
          </strong>
          {summary.recordedDays > 0 && (
            <span className="qp-data__summary-note">
              {t('usageStats.dailyAverageBasis', {
                defaultValue: 'Based on {{count}} days',
                count: summary.recordedDays,
              })}
            </span>
          )}
        </div>
        <div className="qp-data__summary-col">
          <span className="qp-data__summary-label">
            {t('usageStats.mostUsed', { defaultValue: 'Most used' })}
          </span>
          <strong
            className="qp-data__summary-value qp-data__summary-value--secondary qp-data__summary-app"
            title={summary.topApp?.name}
          >
            {summary.topApp?.name ?? '—'}
          </strong>
          <span className="qp-data__summary-note">
            {summary.topApp
              ? `${formatDuration(summary.topApp.secs)} · ${Math.round(summary.topApp.pct)}%`
              : '—'}
          </span>
        </div>
      </section>

      {/* Daily stacked bars */}
      <div className="qp-panel qp-data__daily-card">
        <div className="qp-data__section-head">
          <h3 className="qp-data__section-title">
            {t('usageStats.dailyChartTitle', { defaultValue: 'Daily' })}
          </h3>
        </div>
        {summary.totalActiveSecs > 0 ? (
          <RangeStackedBars model={stacked} />
        ) : (
          <p className="qp-data__empty">{noDataText}</p>
        )}
      </div>

      {/* Time treemap ("时长拼图") */}
      <div className="qp-panel qp-data__treemap-card">
        <div className="qp-data__section-head">
          <h3 className="qp-data__section-title">
            {t('usageStats.treemapTitle', { defaultValue: 'Time puzzle' })}
          </h3>
          <p className="qp-data__section-hint">
            {t('usageStats.treemapHint', {
              defaultValue: 'Larger tiles mean more time spent',
            })}
          </p>
        </div>
        <TimeTreemap
          items={treemapItems}
          emptyText={noDataText}
          selectedKey={selectedApp}
          onSelect={(key) => {
            if (key === OTHER_KEY) return;
            setSelectedApp((prev) => (prev === key ? null : key));
          }}
        />
      </div>

      {/* Calendar heatmap (GitHub style) */}
      <div className="qp-panel qp-data__heatmap-card">
        <div className="qp-data__section-head">
          <h3 className="qp-data__section-title">
            {t('usageStats.activityHeatmap', { defaultValue: 'Activity Heatmap' })}
          </h3>
          <p className="qp-data__section-hint">
            {t('usageStats.activityHeatmapHint', {
              defaultValue: 'Each cell = one day · darker = more active',
            })}
          </p>
        </div>
        <div className="qp-data__heatmap-calendar">
          <div
            className="qp-data__heatmap-scroll"
            style={
              {
                '--data-heatmap-week-count': calendarWeeks.length,
              } as CSSProperties
            }
          >
            <div className="qp-data__heatmap-months" aria-hidden>
              <span />
              {calendarWeeks.map((w, i) => (
                <span key={`m-${i}`}>{w.monthLabel}</span>
              ))}
            </div>
            <div className="qp-data__heatmap-body">
              <div className="qp-data__heatmap-weekdays" aria-hidden>
                {WEEKDAY_LABELS.map((w, i) => (
                  <span key={`${w}-${i}`}>{i % 2 === 1 ? w.slice(0, 1) : ''}</span>
                ))}
              </div>
              <div className="qp-data__heatmap-weeks">
                {calendarWeeks.map((week, wi) => (
                  <div key={`w-${wi}`} className="qp-data__heatmap-week">
                    {week.cells.map((cell, ci) => {
                      if (cell.isOutside) {
                        return (
                          <span
                            key={`c-${wi}-${ci}`}
                            className="qp-data__heatmap-cell qp-data__heatmap-cell--outside"
                          />
                        );
                      }
                      return (
                        <span
                          key={`c-${wi}-${ci}`}
                          className={`qp-data__heatmap-cell${
                            cell.isFuture ? ' qp-data__heatmap-cell--future' : ''
                          }`}
                          style={
                            {
                              '--heatmap-intensity': heatmapIntensityFor(cell.secs),
                            } as CSSProperties
                          }
                          title={`${cell.date} — ${formatDuration(cell.secs)}`}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* App ranking table */}
      <div className="qp-panel qp-data__app-card">
        <div className="qp-data__section-head">
          <h3 className="qp-data__section-title">
            {t('usageStats.topApps', { defaultValue: 'Top apps' })}
          </h3>
          <span className="qp-data__chip">
            {t('usageStats.topAppsBadge', {
              defaultValue: '{{count}} apps',
              count: tableRows.length,
            })}
          </span>
        </div>
        {tableRows.length > 0 ? (
          <AppRankTable
            rows={tableRows}
            selectedKey={selectedApp}
            onSelect={(key) => setSelectedApp((prev) => (prev === key ? null : key))}
          />
        ) : (
          <p className="qp-data__empty">{noDataText}</p>
        )}
      </div>
    </div>
  );
};

export default DataTrendsView;

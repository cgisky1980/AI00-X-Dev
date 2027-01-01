/**
 * ReportView — Echo-style weekly / monthly long-form report.
 *
 * A shareable, paper-like vertical report (max 720px wide) with numbered
 * sections: cover · 01 overview · 02 every day · 03 favorite apps · 04 summary.
 * "保存长图" renders the report node to a 2× PNG via html-to-image and
 * downloads it — mirroring Echo's report PNG export.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  FileText,
  Keyboard,
  Monitor,
  Moon,
  Mouse,
  MousePointerClick,
  Route,
  Timer,
} from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n/hooks/useI18n';
import {
  usageStatsApi,
  formatDuration,
  todayDateStr,
} from '@/infrastructure/api/usageStatsApi';
import type {
  AppDailyItem,
  HeatmapCell,
  InputSummary,
  TopAppItem,
  TrendItem,
} from '@/infrastructure/api/usageStatsApi';
import { createLogger } from '@/shared/utils/logger';
import QuietPageHeader from './shared/QuietPageHeader';
import QuietSegmentedFilter from './shared/QuietSegmentedFilter';
import type { QuietSegmentedFilterOption } from './shared/QuietSegmentedFilter';
import RangeStackedBars from './shared/RangeStackedBars';
import AppRankTable from './shared/AppRankTable';
import { useIconThemeColors } from './shared/useIconThemeColors';
import {
  DEFAULT_APP_COLOR,
  buildAppTableRows,
  buildBusiestDay,
  buildDailyStacked,
  buildPeakHour,
  buildRangeSummary,
  formatPeriodRangeLabel,
  isCurrentPeriod,
  periodWindow,
  shortDayLabel,
  shiftPeriod,
  weekdayShortLabels,
} from './shared/rangeReadModel';
import type { PeriodKind } from './shared/rangeReadModel';
import {
  formatCompact,
  formatDistance,
  lapsFromPx,
  pagesFromKeys,
  pxToMeters,
  screensFromWheel,
} from './shared/inputReadModel';

const log = createLogger('ReportView');

const REPORT_TOP_APPS = 5;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

const ReportView: React.FC = () => {
  const { t, currentLanguage } = useI18n('common');
  const locale = currentLanguage === 'zh-CN' ? 'zh-CN' : 'en-US';
  const [period, setPeriod] = useState<PeriodKind>('week');
  const [anchor, setAnchor] = useState<Date>(() => new Date());
  const [trends, setTrends] = useState<TrendItem[]>([]);
  const [prevTrends, setPrevTrends] = useState<TrendItem[]>([]);
  const [appDaily, setAppDaily] = useState<AppDailyItem[]>([]);
  const [topApps, setTopApps] = useState<TopAppItem[]>([]);
  const [heatmap, setHeatmap] = useState<HeatmapCell[]>([]);
  const [inputSummary, setInputSummary] = useState<InputSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const reportRef = useRef<HTMLDivElement | null>(null);

  const window = useMemo(() => periodWindow(period, anchor), [period, anchor]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tr, prevTr, daily, ta, hm, input] = await Promise.all([
        usageStatsApi.trends(window.start, window.end),
        usageStatsApi.trends(window.prevStart, window.prevEnd),
        usageStatsApi.appDaily(window.start, window.end),
        usageStatsApi.topApps(window.start, window.end, 12),
        usageStatsApi.heatmap(window.start, window.end).catch(() => [] as HeatmapCell[]),
        usageStatsApi.inputSummary(window.start, window.end).catch(() => null),
      ]);
      setTrends(tr);
      setPrevTrends(prevTr);
      setAppDaily(daily);
      setTopApps(ta);
      setHeatmap(hm);
      setInputSummary(input);
    } catch (e) {
      log.error('Failed to load report data', e);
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

  const rows = useMemo(
    () =>
      buildAppTableRows(
        topApps,
        appDaily,
        window.days,
        summary.totalActiveSecs,
        colorMap,
      ).slice(0, REPORT_TOP_APPS),
    [topApps, appDaily, window.days, summary.totalActiveSecs, colorMap],
  );

  const busiestDay = useMemo(() => buildBusiestDay(trends), [trends]);
  const peakHour = useMemo(() => buildPeakHour(heatmap), [heatmap]);

  const busiestDayLabel = useMemo(() => {
    if (!busiestDay) return null;
    const d = new Date(`${busiestDay.date}T00:00:00`);
    const weekday = weekdayLabels[(d.getDay() + 6) % 7] ?? '';
    return `${weekday} ${shortDayLabel(busiestDay.date)}`;
  }, [busiestDay, weekdayLabels]);

  const totalAfkSecs = useMemo(
    () => trends.reduce((sum, item) => sum + item.total_afk_secs, 0),
    [trends],
  );

  const nfReport = new Intl.NumberFormat(locale);
  const rangeLabel = formatPeriodRangeLabel(period, window, locale);
  const atCurrentPeriod = isCurrentPeriod(period, anchor);
  const periodLabel =
    period === 'week'
      ? t('usageStats.reportWeekly', { defaultValue: 'Weekly' })
      : t('usageStats.reportMonthly', { defaultValue: 'Monthly' });

  const periodOptions: QuietSegmentedFilterOption<PeriodKind>[] = [
    { value: 'week', label: t('usageStats.reportWeekly', { defaultValue: 'Weekly' }) },
    { value: 'month', label: t('usageStats.reportMonthly', { defaultValue: 'Monthly' }) },
  ];

  const handleExport = async () => {
    const node = reportRef.current;
    if (!node || exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      const backgroundColor = getComputedStyle(node).backgroundColor || '#ffffff';
      const dataUrl = await toPng(node, {
        pixelRatio: 2,
        backgroundColor,
        cacheBust: true,
      });
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `ai00x-${period}-report-${window.start}.png`;
      link.click();
    } catch (e) {
      log.error('Failed to export report PNG', e);
      setExportError(
        t('usageStats.exportFailed', { defaultValue: 'Export failed, please try again' }),
      );
    } finally {
      setExporting(false);
    }
  };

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

  const emptyLine = t('usageStats.reportEmpty', {
    defaultValue: 'No activity recorded for this period.',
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

  const peakRange = peakHour
    ? `${pad2(peakHour.hour)}:00–${pad2(peakHour.hour + 1)}:00`
    : null;

  const summaryLines: string[] = [];
  if (summary.totalActiveSecs > 0) {
    summaryLines.push(
      t('usageStats.reportLineTotal', {
        defaultValue:
          'You were active for {{total}} across {{days}} days, averaging {{avg}} a day.',
        total: formatDuration(summary.totalActiveSecs),
        days: summary.recordedDays,
        avg: formatDuration(summary.dailyAverageSecs),
      }),
    );
    if (summary.deltaSecs > 0) {
      summaryLines.push(
        t('usageStats.reportLineDeltaMore', {
          defaultValue: '{{delta}} more than the previous period.',
          delta: formatDuration(summary.deltaSecs),
        }),
      );
    } else if (summary.deltaSecs < 0) {
      summaryLines.push(
        t('usageStats.reportLineDeltaLess', {
          defaultValue: '{{delta}} less than the previous period.',
          delta: formatDuration(-summary.deltaSecs),
        }),
      );
    } else if (summary.prevTotalActiveSecs > 0) {
      summaryLines.push(
        t('usageStats.reportLineDeltaSame', {
          defaultValue: 'Same as the previous period.',
        }),
      );
    }
    if (summary.topApp) {
      summaryLines.push(
        t('usageStats.reportLineTopApp', {
          defaultValue: 'Most used: {{name}} ({{duration}}, {{pct}}%).',
          name: summary.topApp.name,
          duration: formatDuration(summary.topApp.secs),
          pct: Math.round(summary.topApp.pct),
        }),
      );
    }
    if (busiestDay && busiestDayLabel) {
      summaryLines.push(
        t('usageStats.reportLineBusiest', {
          defaultValue: 'Busiest day: {{day}} ({{duration}}).',
          day: busiestDayLabel,
          duration: formatDuration(busiestDay.total_active_secs),
        }),
      );
    }
    if (peakRange) {
      summaryLines.push(
        t('usageStats.reportLinePeakHour', {
          defaultValue: 'Most active hour: {{range}}.',
          range: peakRange,
        }),
      );
    }
  }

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
        }}
      />
      <button
        type="button"
        className="qp-report-export"
        onClick={() => void handleExport()}
        disabled={exporting}
      >
        <Download size={14} />
        <span>
          {exporting
            ? t('usageStats.exporting', { defaultValue: 'Exporting…' })
            : t('usageStats.exportPng', { defaultValue: 'Save image' })}
        </span>
      </button>
    </div>
  );

  return (
    <div className="qp-report-view">
      <QuietPageHeader
        icon={<FileText size={18} />}
        title={t('usageStats.reportTitle', { defaultValue: 'Reports' })}
        subtitle={t('usageStats.reportSubtitle', {
          defaultValue: 'Weekly and monthly recaps',
        })}
        rightSlot={headerControls}
      />
      {exportError && <div className="qp-error">{exportError}</div>}

      <div className="qp-report-stage">
        <div ref={reportRef} className="qp-report">
          <header className="qp-report__cover">
            <span className="qp-report__brand">{periodLabel} · Ai00-X</span>
            <h1 className="qp-report__range">{rangeLabel}</h1>
            <p className="qp-report__cover-sub">
              {t('usageStats.reportCoverSub', { defaultValue: 'Screen time review' })}
            </p>
            <div className="qp-report__total-block">
              <span className="qp-report__total-label">
                {t('usageStats.reportTotalLabel', { defaultValue: 'Screen time' })}
              </span>
              <strong className="qp-report__total-value">
                {summary.totalActiveSecs > 0 ? formatDuration(summary.totalActiveSecs) : '0m'}
              </strong>
              <div className="qp-report__chips">
                {showDelta && <span className="qp-delta-chip">{deltaText}</span>}
                {summary.topApp && (
                  <span className="qp-delta-chip">
                    {summary.topApp.name} · {Math.round(summary.topApp.pct)}%
                  </span>
                )}
              </div>
            </div>
          </header>

          <section className="qp-report__section">
            <h2 className="qp-report__section-title">
              <span className="qp-report__section-index">01</span>
              {t('usageStats.reportOverview', { defaultValue: 'Overview' })}
            </h2>
            <div className="qp-report__metrics">
              <div className="qp-report__metric">
                <span className="qp-report__metric-label">
                  <Clock3 size={12} />
                  {t('usageStats.dailyAverage', { defaultValue: 'Daily avg' })}
                </span>
                <strong className="qp-report__metric-value">
                  {summary.recordedDays > 0
                    ? formatDuration(summary.dailyAverageSecs)
                    : '—'}
                </strong>
                <span className="qp-report__metric-note">
                  {t('usageStats.dailyAverageBasis', {
                    defaultValue: 'Based on {{count}} days',
                    count: summary.recordedDays,
                  })}
                </span>
              </div>
              <div className="qp-report__metric">
                <span className="qp-report__metric-label">
                  <CalendarDays size={12} />
                  {t('usageStats.activeDays', { defaultValue: 'Active Days' })}
                </span>
                <strong className="qp-report__metric-value">
                  {t('usageStats.reportActiveDays', {
                    defaultValue: '{{count}} / {{total}} days',
                    count: summary.recordedDays,
                    total: window.days.length,
                  })}
                </strong>
                <span className="qp-report__metric-note">&nbsp;</span>
              </div>
              <div className="qp-report__metric">
                <span className="qp-report__metric-label">
                  <Monitor size={12} />
                  {t('usageStats.mostUsed', { defaultValue: 'Most used' })}
                </span>
                <strong
                  className="qp-report__metric-value qp-report__metric-value--ellipsis"
                  title={summary.topApp?.name}
                >
                  {summary.topApp?.name ?? '—'}
                </strong>
                <span className="qp-report__metric-note">
                  {summary.topApp
                    ? `${formatDuration(summary.topApp.secs)} · ${Math.round(summary.topApp.pct)}%`
                    : '—'}
                </span>
              </div>
              <div className="qp-report__metric">
                <span className="qp-report__metric-label">
                  <Timer size={12} />
                  {t('usageStats.reportBusiestDay', { defaultValue: 'Busiest day' })}
                </span>
                <strong className="qp-report__metric-value">
                  {busiestDayLabel ?? '—'}
                </strong>
                <span className="qp-report__metric-note">
                  {busiestDay ? formatDuration(busiestDay.total_active_secs) : '—'}
                </span>
              </div>
              <div className="qp-report__metric">
                <span className="qp-report__metric-label">
                  <Clock3 size={12} />
                  {t('usageStats.reportPeakHour', { defaultValue: 'Peak hour' })}
                </span>
                <strong className="qp-report__metric-value">{peakRange ?? '—'}</strong>
                <span className="qp-report__metric-note">&nbsp;</span>
              </div>
              <div className="qp-report__metric">
                <span className="qp-report__metric-label">
                  <Moon size={12} />
                  {t('usageStats.afkTime', { defaultValue: 'AFK time' })}
                </span>
                <strong className="qp-report__metric-value">
                  {totalAfkSecs > 0 ? formatDuration(totalAfkSecs) : '0m'}
                </strong>
                <span className="qp-report__metric-note">&nbsp;</span>
              </div>
            </div>
          </section>

          <section className="qp-report__section">
            <h2 className="qp-report__section-title">
              <span className="qp-report__section-index">02</span>
              {t('usageStats.reportDaily', { defaultValue: 'Every day' })}
            </h2>
            {summary.totalActiveSecs > 0 ? (
              <RangeStackedBars model={stacked} />
            ) : (
              <p className="qp-report__empty">{emptyLine}</p>
            )}
          </section>

          <section className="qp-report__section">
            <h2 className="qp-report__section-title">
              <span className="qp-report__section-index">03</span>
              {t('usageStats.reportTopAppsSection', { defaultValue: 'Favorite apps' })}
            </h2>
            {rows.length > 0 ? (
              <AppRankTable rows={rows} selectedKey={null} />
            ) : (
              <p className="qp-report__empty">{emptyLine}</p>
            )}
          </section>

          <section className="qp-report__section">
            <h2 className="qp-report__section-title">
              <span className="qp-report__section-index">04</span>
              {t('usageStats.reportKeyboardSection', {
                defaultValue: 'Keyboard & mouse',
              })}
            </h2>
            {inputSummary &&
            (inputSummary.total_keys > 0 ||
              inputSummary.clicks_left + inputSummary.clicks_right + inputSummary.clicks_middle >
                0 ||
              inputSummary.mouse_px > 0) ? (
              <div className="qp-report__metrics qp-report__metrics--four">
                <div className="qp-report__metric">
                  <span className="qp-report__metric-label">
                    <Keyboard size={12} />
                    {t('usageStats.totalKeys', { defaultValue: 'Total keystrokes' })}
                  </span>
                  <strong className="qp-report__metric-value">
                    {nfReport.format(inputSummary.total_keys)}
                  </strong>
                  <span className="qp-report__metric-note">
                    {t('usageStats.keysConversion', {
                      defaultValue: '≈ {{pages}} pages of manuscript',
                      pages: formatCompact(pagesFromKeys(inputSummary.total_keys)),
                    })}
                  </span>
                </div>
                <div className="qp-report__metric">
                  <span className="qp-report__metric-label">
                    <MousePointerClick size={12} />
                    {t('usageStats.totalClicks', { defaultValue: 'Total clicks' })}
                  </span>
                  <strong className="qp-report__metric-value">
                    {nfReport.format(
                      inputSummary.clicks_left +
                        inputSummary.clicks_right +
                        inputSummary.clicks_middle,
                    )}
                  </strong>
                  <span className="qp-report__metric-note">
                    {t('usageStats.clicksBreakdown', {
                      defaultValue: 'Left {{left}} · Right {{right}} · Middle {{middle}}',
                      left: nfReport.format(inputSummary.clicks_left),
                      right: nfReport.format(inputSummary.clicks_right),
                      middle: nfReport.format(inputSummary.clicks_middle),
                    })}
                  </span>
                </div>
                <div className="qp-report__metric">
                  <span className="qp-report__metric-label">
                    <Mouse size={12} />
                    {t('usageStats.wheelLabel', { defaultValue: 'Wheel' })}
                  </span>
                  <strong className="qp-report__metric-value">
                    {nfReport.format(inputSummary.wheel)}
                  </strong>
                  <span className="qp-report__metric-note">
                    {t('usageStats.wheelConversion', {
                      defaultValue: '≈ {{screens}} screens of web pages',
                      screens: formatCompact(screensFromWheel(inputSummary.wheel)),
                    })}
                  </span>
                </div>
                <div className="qp-report__metric">
                  <span className="qp-report__metric-label">
                    <Route size={12} />
                    {t('usageStats.mouseDistance', { defaultValue: 'Mouse distance' })}
                  </span>
                  <strong className="qp-report__metric-value">
                    {formatDistance(pxToMeters(inputSummary.mouse_px))}
                  </strong>
                  <span className="qp-report__metric-note">
                    {t('usageStats.mouseConversion', {
                      defaultValue: '≈ {{laps}} laps of a 400m track',
                      laps: formatCompact(lapsFromPx(inputSummary.mouse_px), 2),
                    })}
                  </span>
                </div>
              </div>
            ) : (
              <p className="qp-report__empty">{emptyLine}</p>
            )}
          </section>

          <section className="qp-report__section">
            <h2 className="qp-report__section-title">
              <span className="qp-report__section-index">05</span>
              {t('usageStats.reportSummarySection', { defaultValue: 'Summary' })}
            </h2>
            {summaryLines.length > 0 ? (
              <ul className="qp-report__lines">
                {summaryLines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="qp-report__empty">{emptyLine}</p>
            )}
          </section>

          <footer className="qp-report__footer">
            <span>
              Ai00-X · {t('usageStats.title', { defaultValue: 'Usage Statistics' })}
            </span>
            <span>
              {t('usageStats.reportGeneratedAt', {
                defaultValue: 'Generated {{date}}',
                date: todayDateStr(),
              })}
            </span>
          </footer>
        </div>
      </div>
    </div>
  );
};

export default ReportView;

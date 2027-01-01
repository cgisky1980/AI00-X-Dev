/**
 * InputStatsView — Echo-style keyboard & mouse statistics ("输入统计").
 *
 * Range presets: today / this week / this month.
 * Sections: summary strip (keys · clicks · cursor distance) → ANSI 104
 * keyboard heatmap → top keys + keystrokes by hour → mouse breakdown
 * (left / right / middle clicks, wheel notches, cursor distance).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Keyboard, MousePointerClick, Route } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useI18n } from '@/infrastructure/i18n/hooks/useI18n';
import { usageStatsApi } from '@/infrastructure/api/usageStatsApi';
import type {
  InputHourItem,
  InputSummary,
  KeyCount,
} from '@/infrastructure/api/usageStatsApi';
import { createLogger } from '@/shared/utils/logger';
import QuietPageHeader from './shared/QuietPageHeader';
import QuietSegmentedFilter from './shared/QuietSegmentedFilter';
import type { QuietSegmentedFilterOption } from './shared/QuietSegmentedFilter';
import QuietChartTooltip from './shared/QuietChartTooltip';
import KeyboardHeatmap from './shared/KeyboardHeatmap';
import {
  buildTopKeys,
  formatCompact,
  formatDistance,
  inputRange,
  keyCountMap,
  lapsFromPx,
  pagesFromKeys,
  pxToMeters,
  screensFromWheel,
} from './shared/inputReadModel';
import type { InputRangeKind } from './shared/inputReadModel';

const log = createLogger('InputStatsView');

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function hasAnyInput(summary: InputSummary | null): boolean {
  if (!summary) return false;
  return (
    summary.total_keys > 0 ||
    summary.clicks_left > 0 ||
    summary.clicks_right > 0 ||
    summary.clicks_middle > 0 ||
    summary.wheel > 0 ||
    summary.mouse_px > 0
  );
}

const InputStatsView: React.FC = () => {
  const { t, currentLanguage } = useI18n('common');
  const locale = currentLanguage === 'zh-CN' ? 'zh-CN' : 'en-US';
  const [range, setRange] = useState<InputRangeKind>('today');
  const [summary, setSummary] = useState<InputSummary | null>(null);
  const [keyCounts, setKeyCounts] = useState<KeyCount[]>([]);
  const [hourly, setHourly] = useState<InputHourItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { start, end } = inputRange(range);
      const [s, k, h] = await Promise.all([
        usageStatsApi.inputSummary(start, end),
        usageStatsApi.keyCounts(start, end),
        usageStatsApi.inputHourly(start, end),
      ]);
      setSummary(s);
      setKeyCounts(k);
      setHourly(h);
    } catch (e) {
      log.error('Failed to load input stats', e);
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const rangeOptions: QuietSegmentedFilterOption<InputRangeKind>[] = [
    { value: 'today', label: t('usageStats.inputRangeToday', { defaultValue: 'Today' }) },
    { value: 'week', label: t('usageStats.inputRangeWeek', { defaultValue: 'This week' }) },
    { value: 'month', label: t('usageStats.inputRangeMonth', { defaultValue: 'This month' }) },
  ];

  const countsMap = useMemo(() => keyCountMap(keyCounts), [keyCounts]);
  const topKeys = useMemo(() => buildTopKeys(keyCounts, 8), [keyCounts]);

  const hourlyData = useMemo(() => {
    const perHour = new Array<number>(24).fill(0);
    for (const item of hourly) {
      if (item.hour >= 0 && item.hour < 24) perHour[item.hour] += item.keys;
    }
    return perHour.map((keys, hour) => ({
      hour: `${pad2(hour)}:00`,
      keys,
    }));
  }, [hourly]);

  const hourlyMax = useMemo(
    () => Math.max(1, ...hourlyData.map((d) => d.keys)),
    [hourlyData],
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

  const totalKeys = summary?.total_keys ?? 0;
  const clicksLeft = summary?.clicks_left ?? 0;
  const clicksRight = summary?.clicks_right ?? 0;
  const clicksMiddle = summary?.clicks_middle ?? 0;
  const totalClicks = clicksLeft + clicksRight + clicksMiddle;
  const wheel = summary?.wheel ?? 0;
  const mousePx = summary?.mouse_px ?? 0;
  const meters = pxToMeters(mousePx);
  const nf = new Intl.NumberFormat(locale);

  const headerControls = (
    <QuietSegmentedFilter
      value={range}
      options={rangeOptions}
      onChange={(next) => setRange(next)}
    />
  );

  return (
    <div className="qp-input">
      <QuietPageHeader
        icon={<Keyboard size={18} />}
        title={t('usageStats.inputTitle', { defaultValue: 'Input stats' })}
        subtitle={t('usageStats.inputSubtitle', {
          defaultValue: 'Keyboard and mouse rhythm',
        })}
        rightSlot={headerControls}
      />

      {summary && !hasAnyInput(summary) ? (
        <div className="qp-panel qp-input__empty">
          <Keyboard size={28} className="qp-input__empty-icon" />
          <h3>{t('usageStats.inputEmptyTitle', { defaultValue: 'No input recorded yet' })}</h3>
          <p>
            {t('usageStats.inputEmptyHint', {
              defaultValue:
                'Input stats accumulate while the client runs. Only counts are stored — never text or key order. Elevation-protected windows may not be counted.',
            })}
          </p>
        </div>
      ) : (
        <>
          <section className="qp-data__summary">
            <div className="qp-data__summary-col qp-data__summary-col--primary">
              <span className="qp-data__summary-label">
                {t('usageStats.totalKeys', { defaultValue: 'Total keystrokes' })}
              </span>
              <strong className="qp-data__summary-value">{nf.format(totalKeys)}</strong>
              <span className="qp-data__summary-note">
                {t('usageStats.keysConversion', {
                  defaultValue: '≈ {{pages}} pages of manuscript',
                  pages: formatCompact(pagesFromKeys(totalKeys)),
                })}
              </span>
            </div>
            <div className="qp-data__summary-col">
              <span className="qp-data__summary-label">
                {t('usageStats.totalClicks', { defaultValue: 'Total clicks' })}
              </span>
              <strong className="qp-data__summary-value qp-data__summary-value--secondary">
                {nf.format(totalClicks)}
              </strong>
              <span className="qp-data__summary-note">
                {t('usageStats.clicksBreakdown', {
                  defaultValue: 'Left {{left}} · Right {{right}} · Middle {{middle}}',
                  left: nf.format(clicksLeft),
                  right: nf.format(clicksRight),
                  middle: nf.format(clicksMiddle),
                })}
              </span>
            </div>
            <div className="qp-data__summary-col">
              <span className="qp-data__summary-label">
                {t('usageStats.mouseDistance', { defaultValue: 'Mouse distance' })}
              </span>
              <strong className="qp-data__summary-value qp-data__summary-value--secondary">
                {formatDistance(meters)}
              </strong>
              <span className="qp-data__summary-note">
                {t('usageStats.mouseConversion', {
                  defaultValue: '≈ {{laps}} laps of a 400m track',
                  laps: formatCompact(lapsFromPx(mousePx), 2),
                })}
              </span>
            </div>
          </section>

          <div className="qp-panel qp-input__kb-card">
            <div className="qp-data__section-head">
              <h3 className="qp-data__section-title">
                {t('usageStats.keyboardHeatmap', { defaultValue: 'Keyboard heatmap' })}
              </h3>
              <p className="qp-data__section-hint">
                {t('usageStats.keyboardHeatmapHint', {
                  defaultValue: 'Darker keys were pressed more',
                })}
              </p>
            </div>
            <KeyboardHeatmap
              counts={countsMap}
              total={totalKeys}
              ariaLabel={t('usageStats.keyboardHeatmap', { defaultValue: 'Keyboard heatmap' })}
            />
          </div>

          <div className="qp-dash-grid qp-dash-grid--2">
            <div className="qp-panel qp-input__top-card">
              <div className="qp-data__section-head">
                <h3 className="qp-data__section-title">
                  {t('usageStats.topKeys', { defaultValue: 'Top keys' })}
                </h3>
              </div>
              {topKeys.length === 0 ? (
                <p className="qp-data__empty">
                  {t('usageStats.noData', { defaultValue: 'No data' })}
                </p>
              ) : (
                <div className="qp-input__top-list">
                  {topKeys.map((row) => (
                    <div key={row.vk} className="qp-input__top-row">
                      <span className="qp-kbd">{row.label}</span>
                      <span className="qp-input__top-bar">
                        <span
                          className="qp-input__top-bar-fill"
                          style={{ width: `${Math.min(100, Math.max(2, row.pct))}%` }}
                        />
                      </span>
                      <span className="qp-input__top-count">{nf.format(row.count)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="qp-panel qp-input__hourly-card">
              <div className="qp-data__section-head">
                <h3 className="qp-data__section-title">
                  {t('usageStats.hourlyKeys', { defaultValue: 'Keystrokes by hour' })}
                </h3>
              </div>
              <div className="qp-input__hourly-chart">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={hourlyData} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke="var(--qp-chart-grid)"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="hour"
                      tick={{ fontSize: 10, fill: 'var(--qp-text-tertiary)' }}
                      axisLine={false}
                      tickLine={false}
                      interval={5}
                      height={24}
                    />
                    <YAxis
                      tick={{ fontSize: 10, fill: 'var(--qp-text-tertiary)' }}
                      axisLine={false}
                      tickLine={false}
                      width={44}
                      domain={[0, Math.ceil(hourlyMax)]}
                      tickFormatter={(value) =>
                        Number(value) >= 1000
                          ? `${formatCompact(Number(value) / 1000)}k`
                          : String(value)
                      }
                    />
                    <Tooltip
                      cursor={{ fill: 'var(--qp-chart-cursor)' }}
                      content={(innerProps) => (
                        <QuietChartTooltip
                          {...innerProps}
                          formatter={(value) => [
                            nf.format(Number(value)),
                            t('usageStats.totalKeys', { defaultValue: 'Total keystrokes' }),
                          ]}
                          labelFormatter={(label) => String(label ?? '')}
                        />
                      )}
                    />
                    <Bar
                      dataKey="keys"
                      fill="var(--qp-accent-default)"
                      radius={[3, 3, 0, 0]}
                      maxBarSize={18}
                      isAnimationActive={false}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          <div className="qp-panel qp-input__mouse-card">
            <div className="qp-data__section-head">
              <h3 className="qp-data__section-title">
                {t('usageStats.mouseSection', { defaultValue: 'Mouse' })}
              </h3>
            </div>
            <div className="qp-input__mouse-grid">
              <div className="qp-input__mouse-cell">
                <span className="qp-input__mouse-label">
                  <MousePointerClick size={13} />
                  {t('usageStats.clickLeft', { defaultValue: 'Left click' })}
                </span>
                <strong className="qp-input__mouse-value">{nf.format(clicksLeft)}</strong>
              </div>
              <div className="qp-input__mouse-cell">
                <span className="qp-input__mouse-label">
                  {t('usageStats.clickRight', { defaultValue: 'Right click' })}
                </span>
                <strong className="qp-input__mouse-value">{nf.format(clicksRight)}</strong>
              </div>
              <div className="qp-input__mouse-cell">
                <span className="qp-input__mouse-label">
                  {t('usageStats.clickMiddle', { defaultValue: 'Middle click' })}
                </span>
                <strong className="qp-input__mouse-value">{nf.format(clicksMiddle)}</strong>
              </div>
              <div className="qp-input__mouse-cell">
                <span className="qp-input__mouse-label">
                  {t('usageStats.wheelLabel', { defaultValue: 'Wheel' })}
                </span>
                <strong className="qp-input__mouse-value">{nf.format(wheel)}</strong>
                <span className="qp-input__mouse-note">
                  {t('usageStats.wheelConversion', {
                    defaultValue: '≈ {{screens}} screens of web pages',
                    screens: formatCompact(screensFromWheel(wheel)),
                  })}
                </span>
              </div>
              <div className="qp-input__mouse-cell">
                <span className="qp-input__mouse-label">
                  <Route size={13} />
                  {t('usageStats.mouseDistance', { defaultValue: 'Mouse distance' })}
                </span>
                <strong className="qp-input__mouse-value">{formatDistance(meters)}</strong>
                <span className="qp-input__mouse-note">
                  {t('usageStats.mouseConversion', {
                    defaultValue: '≈ {{laps}} laps of a 400m track',
                    laps: formatCompact(lapsFromPx(mousePx), 2),
                  })}
                </span>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default InputStatsView;

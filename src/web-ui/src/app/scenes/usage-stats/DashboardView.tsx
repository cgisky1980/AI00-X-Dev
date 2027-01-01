/**
 * DashboardView — Echo-inspired today dashboard.
 *
 * Layout (scrolls with the scene body):
 *   ┌───────────────────────────────────────────────────────────────────────┐
 *   │ Hero: 今日屏幕时间 big number (count-up) + neutral delta chip          │
 *   │ 24h time ribbon (时间色带) + axis                                      │
 *   ├───────────────────────────────────────────────────────────────────────┤
 *   │ Stats strip: apps used · longest stretch · AFK time                   │
 *   ├─────────────────────────────┬─────────────────────────────────────────┤
 *   │ Top apps (Top 5)            │ 本周 (7-day mini bars + daily avg)      │
 *   ├─────────────────────────────┼─────────────────────────────────────────┤
 *   │ Focus share (category ring) │ Hourly activity chart                   │
 *   └─────────────────────────────┴─────────────────────────────────────────┘
 *
 * First paint uses skeleton blocks matching the layout above; the hero
 * number rolls up over 400ms (disabled under reduced motion).
 */

import { motion } from 'framer-motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Boxes, Keyboard, Layers3, Monitor, Moon, MousePointerClick, Route, Timer } from 'lucide-react';
import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import { useI18n } from '@/infrastructure/i18n/hooks/useI18n';
import {
  usageStatsApi,
  todayDateStr,
  daysAgoDateStr,
  formatDuration,
} from '@/infrastructure/api/usageStatsApi';
import type {
  Category,
  DaySummary,
  InputSummary,
  TimelineItem,
  TopAppItem,
  TrendItem,
} from '@/infrastructure/api/usageStatsApi';
import { createLogger } from '@/shared/utils/logger';
import {
  buildDashboardReadModel,
  buildDayRibbon,
  formatDashboardDuration,
} from './shared/dashboardReadModel';
import type { DashboardReadModel } from './shared/dashboardReadModel';
import {
  buildWeekMiniBars,
  periodWindow,
  weekdayShortLabels,
} from './shared/rangeReadModel';
import {
  formatCompact,
  formatDistance,
  lapsFromPx,
  pagesFromKeys,
  pxToMeters,
} from './shared/inputReadModel';
import { useIconThemeColors } from './shared/useIconThemeColors';
import { useCountUp } from './shared/useCountUp';
import HourlyActivityChart from './shared/HourlyActivityChart';
import type { HourlyActivityChartMode } from './shared/HourlyActivityChart';
import DayRibbon from './shared/DayRibbon';
import WeekMiniBars from './shared/WeekMiniBars';
import QuietIconAction from './shared/QuietIconAction';
import QuietPageHeader from './shared/QuietPageHeader';

const log = createLogger('DashboardView');

const FOCUS_CATEGORY_LIMIT = 4;
const FOCUS_CATEGORY_EXPANDED_LIMIT = 6;
const FOCUS_CATEGORY_EXPANDED_WIDTH = 440;
const DASHBOARD_TOP_APPS_LIMIT = 5;

function buildFocusCategoryDist(
  categoryDist: DashboardReadModel['categoryDist'],
  limit: number,
) {
  const visible = categoryDist.slice(0, limit);
  const rest = categoryDist.slice(limit);
  const restValue = rest.reduce((sum, item) => sum + item.value, 0);
  if (restValue <= 0) return visible;
  return [
    ...visible,
    {
      name: 'Other',
      value: restValue,
      color: 'var(--qp-text-tertiary)',
    },
  ];
}

const DashboardSkeleton: React.FC<{ title: string; subtitle: string }> = ({
  title,
  subtitle,
}) => (
  <div className="qp-dashboard" aria-busy="true">
    <QuietPageHeader
      icon={<Monitor size={18} />}
      title={title}
      subtitle={subtitle}
    />
    <div className="qp-skeleton qp-skeleton--hero" />
    <div className="qp-skeleton qp-skeleton--ribbon" />
    <div className="qp-skeleton qp-skeleton--stats" />
    <div className="qp-dash-grid qp-dash-grid--2">
      <div className="qp-skeleton qp-skeleton--card" />
      <div className="qp-skeleton qp-skeleton--card" />
    </div>
    <div className="qp-dash-grid qp-dash-grid--2">
      <div className="qp-skeleton qp-skeleton--card qp-skeleton--tall" />
      <div className="qp-skeleton qp-skeleton--card qp-skeleton--tall" />
    </div>
  </div>
);

const DashboardView: React.FC = () => {
  const { t, currentLanguage } = useI18n('common');
  const locale = currentLanguage === 'zh-CN' ? 'zh-CN' : 'en-US';
  const [summary, setSummary] = useState<DaySummary | null>(null);
  const [yesterdaySummary, setYesterdaySummary] = useState<DaySummary | null>(null);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [topApps, setTopApps] = useState<TopAppItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [weekData, setWeekData] = useState<{ days: string[]; trends: TrendItem[] }>({
    days: [],
    trends: [],
  });
  const [inputToday, setInputToday] = useState<InputSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hourlyMode, setHourlyMode] = useState<HourlyActivityChartMode>('total');

  const fetchData = async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const today = todayDateStr();
      const yesterday = daysAgoDateStr(1);
      const week = periodWindow('week', new Date());
      const [s, ys, tl, ta, cats, wt, input] = await Promise.all([
        usageStatsApi.daySummary(),
        usageStatsApi.daySummary(yesterday).catch(() => null),
        usageStatsApi.timeline(),
        usageStatsApi
          .topApps(today, today, DASHBOARD_TOP_APPS_LIMIT)
          .catch(() => [] as TopAppItem[]),
        usageStatsApi.listCategories().catch(() => [] as Category[]),
        usageStatsApi.trends(week.start, week.end).catch(() => [] as TrendItem[]),
        usageStatsApi.inputSummary(today, today).catch(() => null),
      ]);
      setSummary(s);
      setYesterdaySummary(ys);
      setTimeline(tl);
      setTopApps(ta);
      setCategories(cats);
      setWeekData({ days: week.days, trends: wt });
      setInputToday(input);
    } catch (e) {
      log.error('Failed to load dashboard data', e);
      setError(String(e));
    } finally {
      if (!silent) setLoading(false);
    }
  };

  // Initial load + 60s polling; pause when tab hidden, resume with immediate refresh.
  useEffect(() => {
    void fetchData(false);
    const POLL_MS = 60_000;
    let timer = window.setInterval(() => void fetchData(true), POLL_MS);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        window.clearInterval(timer);
        void fetchData(true);
        timer = window.setInterval(() => void fetchData(true), POLL_MS);
      } else {
        window.clearInterval(timer);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const targetSecs = summary?.total_active_secs ?? 0;
  const animatedSecs = Math.max(0, Math.round(useCountUp(targetSecs)));

  const dashboard = useMemo<DashboardReadModel | null>(() => {
    if (!summary) return null;
    return buildDashboardReadModel(summary, timeline, topApps, categories, yesterdaySummary);
  }, [summary, timeline, topApps, categories, yesterdaySummary]);

  const iconsMap = useMemo<Record<string, string | null>>(() => {
    const map: Record<string, string | null> = {};
    for (const item of timeline) {
      if (item.icon) map[item.exe_path] = item.icon;
    }
    for (const app of topApps) {
      if (app.icon) map[app.exe_path] = app.icon;
    }
    return map;
  }, [timeline, topApps]);

  const iconThemeColors = useIconThemeColors(iconsMap);

  const colorMap = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const item of timeline) {
      map[item.exe_path] =
        iconThemeColors[item.exe_path] ?? item.color ?? 'var(--qp-accent-default)';
    }
    for (const app of topApps) {
      if (!map[app.exe_path]) {
        map[app.exe_path] =
          iconThemeColors[app.exe_path] ?? app.color ?? 'var(--qp-accent-default)';
      }
    }
    return map;
  }, [timeline, topApps, iconThemeColors]);

  const ribbon = useMemo(() => buildDayRibbon(timeline, colorMap), [timeline, colorMap]);

  const weekdayLabels = useMemo(() => weekdayShortLabels(locale), [locale]);
  const weekModel = useMemo(
    () => buildWeekMiniBars(weekData.trends, weekData.days, weekdayLabels),
    [weekData, weekdayLabels],
  );

  const focusCardRef = useRef<HTMLDivElement | null>(null);
  const [focusCategoryLimit, setFocusCategoryLimit] = useState(FOCUS_CATEGORY_LIMIT);

  useEffect(() => {
    const card = focusCardRef.current;
    if (!card) return;
    const updateLimit = (width: number) => {
      setFocusCategoryLimit(
        width >= FOCUS_CATEGORY_EXPANDED_WIDTH
          ? FOCUS_CATEGORY_EXPANDED_LIMIT
          : FOCUS_CATEGORY_LIMIT,
      );
    };
    updateLimit(card.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => updateLimit(entry.contentRect.width));
    observer.observe(card);
    return () => observer.disconnect();
  }, []);

  const title = t('usageStats.today', { defaultValue: 'Today' });
  const subtitle = t('usageStats.todaySubtitle', {
    defaultValue: 'Your activity overview for today',
  });

  if (loading && !dashboard) {
    return <DashboardSkeleton title={title} subtitle={subtitle} />;
  }
  if (error) {
    return (
      <div className="qp-error">
        <span>{error}</span>
      </div>
    );
  }
  if (!dashboard) {
    return (
      <div className="qp-error">
        <span>{t('usageStats.noData', { defaultValue: 'No data yet' })}</span>
      </div>
    );
  }

  const {
    stats,
    totalTrackedTime,
    dayDeltaTrackedTime,
    topApplications,
    hourlyActivity,
    hourlyCategoryActivity,
    categoryDist,
  } = dashboard;

  const dayDeltaDirection =
    dayDeltaTrackedTime > 0 ? 'increase' : dayDeltaTrackedTime < 0 ? 'decrease' : 'same';
  const deltaAbs = formatDashboardDuration(Math.abs(dayDeltaTrackedTime));
  const deltaText =
    dayDeltaDirection === 'increase'
      ? t('usageStats.dayDeltaIncrease', {
          defaultValue: '+{{delta}} vs yesterday',
          delta: deltaAbs,
        })
      : dayDeltaDirection === 'decrease'
        ? t('usageStats.dayDeltaDecrease', {
            defaultValue: '-{{delta}} vs yesterday',
            delta: deltaAbs,
          })
        : t('usageStats.dayDeltaSame', { defaultValue: 'Same as yesterday' });
  const visibleCategoryDist = buildFocusCategoryDist(categoryDist, focusCategoryLimit);

  const nf = new Intl.NumberFormat(locale);
  const inputKeys = inputToday?.total_keys ?? 0;
  const inputClicks = inputToday
    ? inputToday.clicks_left + inputToday.clicks_right + inputToday.clicks_middle
    : 0;
  const inputMeters = pxToMeters(inputToday?.mouse_px ?? 0);
  const inputHasData = inputKeys > 0 || inputClicks > 0 || inputMeters > 0.01;

  return (
    <div className="qp-dashboard">
      <QuietPageHeader
        icon={<Monitor size={18} />}
        title={title}
        subtitle={subtitle}
      />

      {/* Hero: today's screen time + neutral delta chip + 24h time ribbon */}
      <section className="qp-dash-hero">
        <span className="qp-dash-hero__label">
          {t('usageStats.todayScreenTime', { defaultValue: "Today's screen time" })}
        </span>
        <div className="qp-dash-hero__row">
          <strong className="qp-dash-hero__value">
            {targetSecs > 0 ? formatDuration(animatedSecs) : '0m'}
          </strong>
          {totalTrackedTime > 0 || dayDeltaTrackedTime !== 0 ? (
            <span className="qp-delta-chip">{deltaText}</span>
          ) : null}
        </div>
        <DayRibbon
          segments={ribbon}
          emptyText={t('usageStats.noData', { defaultValue: 'No data yet' })}
        />
      </section>

      {/* Stat strip */}
      <section className="qp-dash-stats">
        <div className="qp-dash-stats__item">
          <span className="qp-dash-stats__label">
            <Boxes size={13} />
            {t('usageStats.appsUsed', { defaultValue: 'Apps used' })}
          </span>
          <strong className="qp-dash-stats__value">{stats.appCount}</strong>
        </div>
        <div className="qp-dash-stats__item">
          <span className="qp-dash-stats__label">
            <Timer size={13} />
            {t('usageStats.longestStretch', { defaultValue: 'Longest stretch' })}
          </span>
          <strong className="qp-dash-stats__value">
            {formatDashboardDuration(stats.longestSegmentMs)}
          </strong>
        </div>
        <div className="qp-dash-stats__item">
          <span className="qp-dash-stats__label">
            <Moon size={13} />
            {t('usageStats.afkTime', { defaultValue: 'AFK time' })}
          </span>
          <strong className="qp-dash-stats__value">
            {stats.totalAfkMs > 0 ? formatDashboardDuration(stats.totalAfkMs) : '0m'}
          </strong>
        </div>
      </section>

      {/* Input strip: keys / clicks / cursor distance (Echo home style) */}
      {inputHasData && (
        <section className="qp-dash-stats qp-dash-input">
          <div className="qp-dash-stats__item">
            <span className="qp-dash-stats__label">
              <Keyboard size={13} />
              {t('usageStats.todayKeys', { defaultValue: 'Keys today' })}
            </span>
            <strong className="qp-dash-stats__value">{nf.format(inputKeys)}</strong>
            <span className="qp-dash-stats__note">
              {t('usageStats.keysConversion', {
                defaultValue: '≈ {{pages}} pages of manuscript',
                pages: formatCompact(pagesFromKeys(inputKeys)),
              })}
            </span>
          </div>
          <div className="qp-dash-stats__item">
            <span className="qp-dash-stats__label">
              <MousePointerClick size={13} />
              {t('usageStats.todayClicks', { defaultValue: 'Clicks today' })}
            </span>
            <strong className="qp-dash-stats__value">{nf.format(inputClicks)}</strong>
            <span className="qp-dash-stats__note">
              {t('usageStats.clicksBreakdown', {
                defaultValue: 'Left {{left}} · Right {{right}} · Middle {{middle}}',
                left: nf.format(inputToday?.clicks_left ?? 0),
                right: nf.format(inputToday?.clicks_right ?? 0),
                middle: nf.format(inputToday?.clicks_middle ?? 0),
              })}
            </span>
          </div>
          <div className="qp-dash-stats__item">
            <span className="qp-dash-stats__label">
              <Route size={13} />
              {t('usageStats.todayMouse', { defaultValue: 'Mouse today' })}
            </span>
            <strong className="qp-dash-stats__value">{formatDistance(inputMeters)}</strong>
            <span className="qp-dash-stats__note">
              {t('usageStats.mouseConversion', {
                defaultValue: '≈ {{laps}} laps of a 400m track',
                laps: formatCompact(lapsFromPx(inputToday?.mouse_px ?? 0), 2),
              })}
            </span>
          </div>
        </section>
      )}

      {/* Row: top apps | this week */}
      <div className="qp-dash-grid qp-dash-grid--2">
        <div className="qp-panel qp-dashboard__top-apps">
          <header className="qp-dashboard__card-header">
            <h3 className="qp-dashboard__card-title">
              {t('usageStats.topApps', { defaultValue: 'Top apps' })}
            </h3>
            <div className="qp-dashboard__chip">
              {t('usageStats.topAppsBadge', {
                defaultValue: '{{count}} apps',
                count: topApplications.length,
              })}
            </div>
          </header>

          <div className="qp-dashboard__top-apps-list">
            {topApplications.length === 0 && (
              <div className="qp-dashboard__empty-state qp-dashboard__empty-state--centered">
                <Monitor size={32} className="qp-dashboard__empty-icon" />
                <p>{t('usageStats.noData', { defaultValue: 'No data yet' })}</p>
              </div>
            )}
            {topApplications.map((app) => {
              const accentColor =
                iconThemeColors[app.exeName] ?? app.color ?? 'var(--qp-accent-default)';
              return (
                <div key={app.exeName} className="qp-dashboard__top-app-row">
                  <div className="qp-dashboard__top-app-left">
                    <div
                      className="qp-dashboard__top-app-icon"
                      style={{ boxShadow: `0 0 0 2px ${accentColor}22` }}
                    >
                      {iconsMap[app.exeName] ? (
                        <img
                          src={iconsMap[app.exeName] ?? ''}
                          alt=""
                          className="qp-dashboard__top-app-img"
                        />
                      ) : (
                        <span className="qp-dashboard__top-app-fallback">
                          {app.categoryInitial}
                        </span>
                      )}
                    </div>
                    <div className="qp-dashboard__top-app-info">
                      <span className="qp-dashboard__top-app-name">{app.name}</span>
                      <span className="qp-dashboard__top-app-pct">
                        {t('usageStats.sharePrefix', { defaultValue: 'Share' })}{' '}
                        {app.percentage}%
                      </span>
                    </div>
                  </div>
                  <div className="qp-dashboard__top-app-right">
                    <div className="qp-dashboard__top-app-duration">
                      {formatDashboardDuration(app.duration)}
                    </div>
                    <div className="qp-dashboard__top-app-bar">
                      <motion.div
                        initial={{ width: 0 }}
                        animate={{ width: `${app.percentage}%` }}
                        transition={{ duration: 0.22, ease: 'easeOut' }}
                        className="qp-dashboard__top-app-bar-fill"
                        style={{ backgroundColor: accentColor }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="qp-panel qp-dash-week">
          <header className="qp-dashboard__card-header">
            <h3 className="qp-dashboard__card-title">
              {t('usageStats.thisWeek', { defaultValue: 'This week' })}
            </h3>
            <div className="qp-dashboard__chip">
              {t('usageStats.weekDailyAverage', {
                defaultValue: 'Daily avg {{value}}',
                value: formatDuration(Math.round(weekModel.averageSecs)),
              })}
            </div>
          </header>
          <WeekMiniBars model={weekModel} />
        </div>
      </div>

      {/* Row: focus share | hourly activity */}
      <div className="qp-dash-grid qp-dash-grid--2">
        <div ref={focusCardRef} className="qp-panel qp-dashboard__focus-card">
          <div className="qp-dashboard__card-header">
            <h3 className="qp-dashboard__card-title">
              {t('usageStats.focusShare', { defaultValue: 'Focus share' })}
            </h3>
          </div>
          <div className="qp-dashboard__focus-layout">
            <div className="qp-dashboard__focus-chart">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={visibleCategoryDist}
                    innerRadius="68%"
                    outerRadius="100%"
                    paddingAngle={4}
                    dataKey="value"
                    startAngle={90}
                    endAngle={-270}
                    stroke="none"
                    isAnimationActive={false}
                  >
                    {visibleCategoryDist.map((item, index) => (
                      <Cell
                        key={`cell-${index}`}
                        fill={item.color || 'var(--qp-accent-default)'}
                      />
                    ))}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div className="qp-dashboard__focus-total-center">
                <span className="qp-dashboard__focus-total-value">
                  {formatDashboardDuration(totalTrackedTime)}
                </span>
                <span className="qp-dashboard__focus-total-label">
                  {t('usageStats.total', { defaultValue: 'Total' })}
                </span>
              </div>
            </div>

            <div
              className="qp-dashboard__focus-ranking"
              aria-label={t('usageStats.focusShare', { defaultValue: 'Focus share' })}
            >
              {visibleCategoryDist.map((cat) => (
                <div key={cat.name} className="qp-dashboard__focus-ranking-row">
                  <div className="qp-dashboard__focus-ranking-left">
                    <span
                      className="qp-dashboard__focus-ranking-dot"
                      style={{ backgroundColor: cat.color || 'var(--qp-accent-default)' }}
                    />
                    <span className="qp-dashboard__focus-ranking-name">{cat.name}</span>
                  </div>
                  <span className="qp-dashboard__focus-ranking-value">
                    {formatDashboardDuration(cat.value)}
                  </span>
                </div>
              ))}
              {visibleCategoryDist.length === 0 && (
                <div className="qp-dashboard__empty-state">
                  {t('usageStats.noData', { defaultValue: 'No data yet' })}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="qp-panel qp-dashboard__pulse-card qp-dash-card--pulse">
          <div className="qp-dashboard__card-header">
            <h3 className="qp-dashboard__card-title">
              {t('usageStats.hourlyActivity', { defaultValue: 'Hourly activity' })}
            </h3>
            <QuietIconAction
              icon={<Layers3 size={15} />}
              title={
                hourlyMode === 'category'
                  ? t('usageStats.showTotalHourly', {
                      defaultValue: 'Show total hourly activity',
                    })
                  : t('usageStats.showByCategory', {
                      defaultValue: 'Show hourly activity by category',
                    })
              }
              pressed={hourlyMode === 'category'}
              showTooltip={false}
              onClick={() =>
                setHourlyMode(hourlyMode === 'category' ? 'total' : 'category')
              }
            />
          </div>
          <div className="qp-dashboard__pulse-chart">
            <HourlyActivityChart
              mode={hourlyMode}
              hourlyActivity={hourlyActivity}
              hourlyCategoryActivity={hourlyCategoryActivity}
              margin={{ top: 6, right: 12, left: 10, bottom: 4 }}
              padding={{ left: 12, right: 12 }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default DashboardView;

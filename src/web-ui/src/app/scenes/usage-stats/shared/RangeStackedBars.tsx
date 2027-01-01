/**
 * RangeStackedBars — Echo-style "每天" stacked bar chart.
 *
 * One bar per day in the selected week/month, stacked by the top apps
 * (plus an "Other" bucket). Renders a compact legend beneath the chart.
 */

import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Rectangle,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { BarShapeProps } from 'recharts';
import { formatDuration } from '@/infrastructure/api/usageStatsApi';
import QuietChartTooltip from './QuietChartTooltip';
import type { DailyStackedModel, StackedSeries } from './rangeReadModel';

interface Props {
  model: DailyStackedModel;
}

const BAR_TOP_RADIUS: [number, number, number, number] = [3, 3, 0, 0];
const X_AXIS_HEIGHT = 42;

function renderStackedBarShape(
  series: StackedSeries,
  higherDataKeys: string[],
) {
  return ({ height, payload, width, x, y }: BarShapeProps) => {
    const hasHigherActive = higherDataKeys.some(
      (higherKey) => Number(payload?.[higherKey] ?? 0) > 0,
    );
    return (
      <Rectangle
        fill={series.color}
        height={height}
        radius={hasHigherActive ? 0 : BAR_TOP_RADIUS}
        width={width}
        x={x}
        y={y}
      />
    );
  };
}

const RangeStackedBars: React.FC<Props> = ({ model }) => {
  const seriesByKey = useMemo(() => {
    const map = new Map<string, StackedSeries>();
    for (const s of model.series) map.set(s.dataKey, s);
    return map;
  }, [model.series]);

  const pointByDate = useMemo(() => {
    const map = new Map<string, DailyStackedModel['points'][number]>();
    for (const p of model.points) map.set(p.date, p);
    return map;
  }, [model.points]);

  const chartData = useMemo(
    () =>
      model.points.map((p) => ({
        date: p.date,
        totalHours: p.totalHours,
        ...p.values,
      })),
    [model.points],
  );

  const yDomain = useMemo(() => {
    const top = Math.max(1, Math.ceil(model.maxHours));
    return { max: top, ticks: [0, Math.ceil(top / 2), top] };
  }, [model.maxHours]);

  const renderDayTick = (props: {
    x?: number | string;
    y?: number | string;
    payload?: { value?: string | number };
  }) => {
    const date = String(props.payload?.value ?? '');
    const point = pointByDate.get(date);
    const x = Number(props.x);
    const y = Number(props.y);
    if (!point || !Number.isFinite(x) || !Number.isFinite(y)) return <g />;
    return (
      <g transform={`translate(${x},${y})`}>
        <text x={0} y={14} textAnchor="middle" fontSize={10} fill="var(--qp-text-tertiary)">
          {point.weekday}
        </text>
        <text x={0} y={27} textAnchor="middle" fontSize={10} fill="var(--qp-text-tertiary)">
          {point.dayLabel}
        </text>
      </g>
    );
  };

  return (
    <div className="qp-stacked-bars">
      <div className="qp-stacked-bars__chart">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={chartData}
            margin={{ top: 8, right: 8, left: -8, bottom: 0 }}
            barCategoryGap="28%"
          >
            <CartesianGrid
              strokeDasharray="3 3"
              stroke="var(--qp-chart-grid)"
              vertical={false}
            />
            <XAxis
              dataKey="date"
              tick={renderDayTick as never}
              axisLine={false}
              tickLine={false}
              height={X_AXIS_HEIGHT}
              interval={0}
            />
            <YAxis
              tick={{ fontSize: 10, fill: 'var(--qp-text-tertiary)' }}
              axisLine={false}
              tickLine={false}
              width={42}
              ticks={yDomain.ticks}
              domain={[0, yDomain.max]}
              tickFormatter={(value) => (Number(value) === 0 ? '0' : `${value}h`)}
            />
            <Tooltip
              cursor={{ fill: 'var(--qp-chart-cursor)' }}
              content={(innerProps) => (
                <QuietChartTooltip
                  {...innerProps}
                  filterZeroValues
                  colorFormatter={(item: { dataKey?: string | number }) =>
                    seriesByKey.get(String(item.dataKey ?? ''))?.color
                  }
                  labelFormatter={(_label, payload) => {
                    const date = String(payload?.[0]?.payload?.date ?? '');
                    const point = pointByDate.get(date);
                    return point ? `${point.weekday} · ${point.dayLabel}` : date;
                  }}
                  formatter={(value, name, item) => {
                    const series = seriesByKey.get(String(item?.dataKey ?? ''));
                    const secs = Math.max(60, Math.round(Number(value) * 3600));
                    return [
                      Number(value) > 0 ? formatDuration(secs) : '<1m',
                      series?.name ?? name,
                    ];
                  }}
                />
              )}
            />
            {model.series.map((series, index) => (
              <Bar
                key={series.dataKey}
                dataKey={series.dataKey}
                stackId="daily"
                fill={series.color}
                shape={
                  renderStackedBarShape(
                    series,
                    model.series.slice(index + 1).map((s) => s.dataKey),
                  ) as never
                }
                maxBarSize={26}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ul className="qp-stacked-bars__legend">
        {model.series.map((series) => (
          <li key={series.dataKey} className="qp-stacked-bars__legend-item">
            <span
              className="qp-stacked-bars__legend-dot"
              style={{ backgroundColor: series.color }}
              aria-hidden="true"
            />
            <span className="qp-stacked-bars__legend-label">{series.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

export default RangeStackedBars;

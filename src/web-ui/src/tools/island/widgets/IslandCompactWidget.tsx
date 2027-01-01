import React, { useEffect, useState } from 'react'
import {
  ArrowDown,
  Battery,
  BatteryCharging,
  CloudSun,
  Cpu,
  HardDrive,
  MemoryStick,
  Moon,
  PlugZap,
} from 'lucide-react'
import { useI18n } from '@/infrastructure/i18n'
import { formatPercent, formatSpeed, type IslandWidgetsConfig, type IslandWidgetType } from './islandWidgets'
import { useIslandSystemStats, type IslandSystemStats } from './islandSystemStats'
import { useIslandWeather, type IslandWeather } from './islandWeather'
import { lunarDayLabel } from '@ai00-x/shared'
import './IslandCompactWidget.scss'

interface IslandCompactWidgetProps {
  type: IslandWidgetType
  now: Date
  stats: IslandSystemStats
  weather: IslandWeather | null
  language?: string
}

function twoDigits(value: number): string {
  return value < 10 ? `0${value}` : `${value}`
}

/** 单个紧凑组件槽内容（占位符 / 天气 / CPU / 内存 / 农历等）。 */
export const IslandCompactWidget: React.FC<IslandCompactWidgetProps> = ({
  type,
  now,
  stats,
  weather,
  language,
}) => {
  switch (type) {
    case 'date': {
      let weekday = ''
      try {
        weekday = new Intl.DateTimeFormat(language || undefined, { weekday: 'short' }).format(now)
      } catch {
        weekday = ''
      }
      return (
        <span className="island-widget">
          <span>{`${now.getMonth() + 1}/${now.getDate()}`}</span>
          {weekday && <span className="island-widget__muted">{weekday}</span>}
        </span>
      )
    }
    case 'clock':
      return (
        <span className="island-widget">
          <span>{`${twoDigits(now.getHours())}:${twoDigits(now.getMinutes())}`}</span>
        </span>
      )
    case 'lunar':
      return (
        <span className="island-widget">
          <Moon size={12} aria-hidden="true" />
          <span>{lunarDayLabel(now) || '--'}</span>
        </span>
      )
    case 'dayProgress': {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
      const ratio = Math.min(1, Math.max(0, (now.getTime() - start) / 86_400_000))
      const percent = Math.round(ratio * 100)
      return (
        <span className="island-widget" title={`${percent}%`}>
          <span className="island-widget__bar">
            <span className="island-widget__bar-fill" style={{ width: `${ratio * 100}%` }} />
          </span>
          <span>{percent}%</span>
        </span>
      )
    }
    case 'net': {
      const down = stats.netDown || 0
      const up = stats.netUp || 0
      return (
        <span className="island-widget" title={`↓ ${formatSpeed(down)}  ↑ ${formatSpeed(up)}`}>
          <ArrowDown size={11} aria-hidden="true" />
          <span>{formatSpeed(down)}</span>
        </span>
      )
    }
    case 'battery': {
      if (stats.batteryPercent !== null && stats.batteryPercent !== undefined) {
        const charging = stats.batteryCharging === true
        return (
          <span className="island-widget">
            {charging ? (
              <BatteryCharging size={13} aria-hidden="true" />
            ) : (
              <Battery size={13} aria-hidden="true" />
            )}
            <span>{`${stats.batteryPercent}%`}</span>
          </span>
        )
      }
      if (stats.acPower === true) {
        return (
          <span className="island-widget">
            <PlugZap size={12} aria-hidden="true" />
            <span>AC</span>
          </span>
        )
      }
      return (
        <span className="island-widget">
          <Battery size={13} aria-hidden="true" />
          <span>--</span>
        </span>
      )
    }
    case 'cpu':
      return (
        <span className="island-widget">
          <Cpu size={12} aria-hidden="true" />
          <span>{`${Math.round(stats.cpuUsage || 0)}%`}</span>
        </span>
      )
    case 'memory':
      return (
        <span className="island-widget">
          <MemoryStick size={12} aria-hidden="true" />
          <span>{formatPercent(stats.memUsage, stats.memTotal)}</span>
        </span>
      )
    case 'disk':
      return (
        <span className="island-widget">
          <HardDrive size={12} aria-hidden="true" />
          <span>
            {stats.diskUsage !== null && stats.diskTotal
              ? formatPercent(stats.diskUsage, stats.diskTotal)
              : '--'}
          </span>
        </span>
      )
    case 'weather': {
      if (!weather) {
        return (
          <span className="island-widget">
            <CloudSun size={12} aria-hidden="true" />
            <span>--°</span>
          </span>
        )
      }
      const temp = weather.temperature !== null ? `${Math.round(weather.temperature)}°` : '--°'
      return (
        <span className="island-widget" title={`${weather.place} ${weather.description}`.trim()}>
          <CloudSun size={12} aria-hidden="true" />
          <span>{temp}</span>
        </span>
      )
    }
    default:
      return null
  }
}

function useNow(intervalMs: number): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

interface IslandCompactRowProps {
  config: IslandWidgetsConfig
  /** 中间区域（真实岛是眼睛按钮，预览/探针是静态占位）。 */
  center: React.ReactNode
}

/**
 * 紧凑胶囊内容行：左槽 + 中间眼睛 + 右槽。
 *
 * 同时用于真实岛紧凑态与隐藏探针（测量宽度，供宽度过渡用）。
 */
export const IslandCompactRow: React.FC<IslandCompactRowProps> = ({ config, center }) => {
  const now = useNow(1000)
  const stats = useIslandSystemStats()
  const { currentLanguage } = useI18n('vrm')
  const weatherCity =
    config.left === 'weather' || config.right === 'weather' ? config.weatherCity : ''
  const weather = useIslandWeather(weatherCity)
  return (
    <div className="island-compact-row">
      <span className="island-compact-slot island-compact-slot--left">
        <IslandCompactWidget
          type={config.left}
          now={now}
          stats={stats}
          weather={weather}
          language={currentLanguage}
        />
      </span>
      <span className="island-compact-slot island-compact-slot--eyes">{center}</span>
      <span className="island-compact-slot island-compact-slot--right">
        <IslandCompactWidget
          type={config.right}
          now={now}
          stats={stats}
          weather={weather}
          language={currentLanguage}
        />
      </span>
    </div>
  )
}

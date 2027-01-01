import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

/**
 * 灵动岛紧凑态组件槽配置（持久化到 kv_store `desktop.island.widgets`，跨窗口同步）。
 *
 * 参考 Lumedesktop compact_widget_catalog：紧凑胶囊左右各一个槽位，可放 1~2 个
 * 小组件；第一版提供日期/时钟/农历/日进度/网速/电量/CPU/内存/磁盘/天气温度。
 */
export type IslandWidgetType =
  | 'none'
  | 'date'
  | 'clock'
  | 'lunar'
  | 'dayProgress'
  | 'net'
  | 'battery'
  | 'cpu'
  | 'memory'
  | 'disk'
  | 'weather'

export const ISLAND_WIDGET_TYPES: IslandWidgetType[] = [
  'none',
  'date',
  'clock',
  'lunar',
  'dayProgress',
  'net',
  'battery',
  'cpu',
  'memory',
  'disk',
  'weather',
]

export interface IslandWidgetsConfig {
  left: IslandWidgetType
  right: IslandWidgetType
  /** 天气组件使用的城市名（Open-Meteo 查询，留空显示占位）。 */
  weatherCity: string
}

export const ISLAND_WIDGETS_PREF_KEY = 'desktop.island.widgets'
const LOCAL_KEY = 'ai00-x:island-widgets'
const LOCAL_EVENT = 'ai00-x:island-widgets-changed'

export const ISLAND_WIDGETS_DEFAULT: IslandWidgetsConfig = {
  left: 'date',
  right: 'clock',
  weatherCity: '',
}

function isWidgetType(value: unknown): value is IslandWidgetType {
  return typeof value === 'string' && (ISLAND_WIDGET_TYPES as string[]).includes(value)
}

export function parseIslandWidgets(raw: string | null | undefined): IslandWidgetsConfig {
  if (!raw) return ISLAND_WIDGETS_DEFAULT
  try {
    const data = JSON.parse(raw) as Partial<IslandWidgetsConfig> | null
    if (!data || typeof data !== 'object') return ISLAND_WIDGETS_DEFAULT
    return {
      left: isWidgetType(data.left) ? data.left : ISLAND_WIDGETS_DEFAULT.left,
      right: isWidgetType(data.right) ? data.right : ISLAND_WIDGETS_DEFAULT.right,
      weatherCity: typeof data.weatherCity === 'string' ? data.weatherCity.trim().slice(0, 40) : '',
    }
  } catch {
    return ISLAND_WIDGETS_DEFAULT
  }
}

interface IslandWidgetsHook {
  config: IslandWidgetsConfig
  update: (patch: Partial<IslandWidgetsConfig>) => void
  reset: () => void
}

export function useIslandWidgetsConfig(): IslandWidgetsHook {
  const [config, setConfig] = useState<IslandWidgetsConfig>(ISLAND_WIDGETS_DEFAULT)
  const configRef = useRef(config)
  configRef.current = config

  useEffect(() => {
    let disposed = false
    const applyRaw = (raw: string | null) => {
      if (!disposed) setConfig(parseIslandWidgets(raw))
    }
    const readLocal = () => {
      try {
        return localStorage.getItem(LOCAL_KEY)
      } catch {
        return null
      }
    }
    if (isTauri()) {
      invoke<string | null>('pref_get', { key: ISLAND_WIDGETS_PREF_KEY })
        .then(applyRaw)
        .catch(() => applyRaw(readLocal()))
    } else {
      applyRaw(readLocal())
    }
    const onLocalChange = () => applyRaw(readLocal())
    window.addEventListener('storage', onLocalChange)
    window.addEventListener(LOCAL_EVENT, onLocalChange)
    const unlisten = isTauri()
      ? listen<{ store: string; key: string; value: string | null }>('kv_changed', (event) => {
          if (event.payload?.store === 'pref' && event.payload.key === ISLAND_WIDGETS_PREF_KEY) {
            applyRaw(event.payload.value)
          }
        }).catch(() => null)
      : Promise.resolve(null)
    return () => {
      disposed = true
      window.removeEventListener('storage', onLocalChange)
      window.removeEventListener(LOCAL_EVENT, onLocalChange)
      void unlisten.then((fn) => fn?.()).catch(() => {})
    }
  }, [])

  const save = useCallback((next: IslandWidgetsConfig) => {
    setConfig(next)
    const raw = JSON.stringify(next)
    try {
      localStorage.setItem(LOCAL_KEY, raw)
    } catch {
      // localStorage 不可用时跳过，只依赖 kv_store
    }
    window.dispatchEvent(new Event(LOCAL_EVENT))
    if (isTauri()) {
      void invoke('pref_set', { key: ISLAND_WIDGETS_PREF_KEY, value: raw }).catch(() => {})
    }
  }, [])

  const update = useCallback(
    (patch: Partial<IslandWidgetsConfig>) => {
      save({ ...configRef.current, ...patch })
    },
    [save]
  )

  const reset = useCallback(() => {
    save(ISLAND_WIDGETS_DEFAULT)
  }, [save])

  return { config, update, reset }
}

/** 字节/秒 → 紧凑文案（B/s、K/s、M/s）。 */
export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0B/s'
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)}B/s`
  if (bytesPerSec < 1024 * 1024) {
    const kb = bytesPerSec / 1024
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)}K/s`
  }
  return `${(bytesPerSec / 1024 / 1024).toFixed(1)}M/s`
}

/** 占比 → 整数百分比文案，分母无效时返回占位。 */
export function formatPercent(part: number, total: number): string {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return '--'
  return `${Math.round(Math.min(1, Math.max(0, part / total)) * 100)}%`
}

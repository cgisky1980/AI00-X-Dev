import { useEffect, useState } from 'react'
import { listen } from '@tauri-apps/api/event'

/** `system-stats` 事件负载（与 Rust `SystemStats` 对应，camelCase）。 */
export interface IslandSystemStats {
  cpuUsage: number
  memUsage: number
  memTotal: number
  gpuUsage: number | null
  gpuMemUsage: number | null
  gpuMemTotal: number | null
  netUp: number
  netDown: number
  /** 系统盘已用/总容量（字节）。 */
  diskUsage: number | null
  diskTotal: number | null
  /** 电池电量；桌面无电池时为 null。 */
  batteryPercent: number | null
  batteryCharging: boolean | null
  /** 是否外接电源（AC）。 */
  acPower: boolean | null
}

const EMPTY_STATS: IslandSystemStats = {
  cpuUsage: 0,
  memUsage: 0,
  memTotal: 0,
  gpuUsage: null,
  gpuMemUsage: null,
  gpuMemTotal: null,
  netUp: 0,
  netDown: 0,
  diskUsage: null,
  diskTotal: null,
  batteryPercent: null,
  batteryCharging: null,
  acPower: null,
}

/** 订阅 Rust `system-stats`（2s 一次），返回最新系统读数。 */
export function useIslandSystemStats(): IslandSystemStats {
  const [stats, setStats] = useState<IslandSystemStats>(EMPTY_STATS)
  useEffect(() => {
    let disposed = false
    const unlisten = listen<Partial<IslandSystemStats>>('system-stats', (event) => {
      if (disposed) return
      setStats((prev) => ({ ...prev, ...event.payload }))
    }).catch(() => null)
    return () => {
      disposed = true
      void unlisten.then((fn) => fn?.()).catch(() => {})
    }
  }, [])
  return stats
}

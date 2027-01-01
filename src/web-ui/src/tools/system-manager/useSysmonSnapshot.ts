import { useCallback, useEffect, useRef, useState } from 'react'
import { sysmonApi, type SysmonSnapshot } from './sysmonApi'

export const HISTORY_LENGTH = 90

export interface SysmonHistoryPoint {
  cpu: number
  mem: number
  diskRead: number
  diskWrite: number
  netRx: number
  netTx: number
  gpu: number
}

export interface SysmonSnapshotState {
  snapshot: SysmonSnapshot | null
  history: SysmonHistoryPoint[]
  error: string | null
  paused: boolean
  setPaused: (paused: boolean) => void
  refresh: () => void
}

/** 系统快照轮询（默认 1s）：窗口隐藏时跳过采样，暂停时保留当前画面。 */
export function useSysmonSnapshot(intervalMs = 1000): SysmonSnapshotState {
  const [snapshot, setSnapshot] = useState<SysmonSnapshot | null>(null)
  const [history, setHistory] = useState<SysmonHistoryPoint[]>([])
  const [error, setError] = useState<string | null>(null)
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  const tick = useCallback(async () => {
    if (pausedRef.current || document.hidden) return
    try {
      const next = await sysmonApi.snapshot()
      setSnapshot(next)
      setError(null)
      const perf = next.perf
      const point: SysmonHistoryPoint = {
        cpu: perf.cpuUsage,
        mem: perf.memTotalBytes > 0 ? (perf.memUsedBytes / perf.memTotalBytes) * 100 : 0,
        diskRead: perf.diskReadBytesPerSec,
        diskWrite: perf.diskWriteBytesPerSec,
        netRx: perf.netRxBytesPerSec,
        netTx: perf.netTxBytesPerSec,
        gpu: perf.gpuUsage ?? 0,
      }
      setHistory((prev) => {
        const tail = prev.length >= HISTORY_LENGTH ? prev.slice(prev.length - HISTORY_LENGTH + 1) : prev
        return [...tail, point]
      })
    } catch (err) {
      setError(String(err))
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    const loop = async () => {
      await tick()
      if (disposed) return
      timer = window.setTimeout(() => void loop(), intervalMs)
    }
    void loop()
    const onVisibility = () => {
      if (!document.hidden) void tick()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      disposed = true
      if (timer !== undefined) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [tick, intervalMs])

  const refresh = useCallback(() => {
    void tick()
  }, [tick])

  return { snapshot, history, error, paused, setPaused, refresh }
}

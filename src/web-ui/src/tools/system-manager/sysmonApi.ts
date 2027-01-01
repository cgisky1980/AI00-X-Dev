import { invoke } from '@tauri-apps/api/core'

export interface SysmonProcess {
  pid: number
  parentPid: number | null
  name: string
  exePath: string | null
  cpuPercent: number
  memoryBytes: number
  virtualMemoryBytes: number
  status: string
  startTimeSecs: number
  user: string | null
  is32bit: boolean | null
  isHung: boolean
}

export interface SysmonPerf {
  cpuUsage: number
  perCore: number[]
  cpuFreqMhz: number | null
  cpuCount: number
  memUsedBytes: number
  memTotalBytes: number
  diskReadBytesPerSec: number
  diskWriteBytesPerSec: number
  netRxBytesPerSec: number
  netTxBytesPerSec: number
  gpuUsage: number | null
  gpuMemUsedBytes: number | null
  gpuMemTotalBytes: number | null
  processCount: number
}

export interface SysmonSnapshot {
  timestampMs: number
  uptimeSecs: number
  perf: SysmonPerf
  processes: SysmonProcess[]
}

export type SysmonPriority =
  | 'idle'
  | 'belowNormal'
  | 'normal'
  | 'aboveNormal'
  | 'high'
  | 'realtime'

export const sysmonApi = {
  snapshot: () => invoke<SysmonSnapshot>('sysmon_snapshot'),
  killProcess: (pid: number, startTimeSecs: number, tree = false) =>
    invoke<number[]>('sysmon_kill_process', { pid, startTimeSecs, tree }),
  setPriority: (pid: number, startTimeSecs: number, priority: SysmonPriority) =>
    invoke<void>('sysmon_set_process_priority', { pid, startTimeSecs, priority }),
  getAffinity: (pid: number, startTimeSecs: number) =>
    invoke<number | null>('sysmon_get_process_affinity', { pid, startTimeSecs }),
  setAffinity: (pid: number, startTimeSecs: number, affinity: number) =>
    invoke<void>('sysmon_set_process_affinity', { pid, startTimeSecs, affinity }),
}

export function processKey(process: SysmonProcess): string {
  return `${process.pid}:${process.startTimeSecs}`
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

export function formatBytes(bytes: number, digits = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  return unit === 0 ? `${Math.round(value)} ${BYTE_UNITS[unit]}` : `${value.toFixed(digits)} ${BYTE_UNITS[unit]}`
}

export function formatRate(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`
}

export function formatPercent(value: number, digits = 0): string {
  if (!Number.isFinite(value)) return '--'
  return `${value.toFixed(digits)}%`
}

export function formatUptime(totalSecs: number): string {
  const secs = Math.max(0, Math.floor(totalSecs))
  const days = Math.floor(secs / 86400)
  const hours = Math.floor((secs % 86400) / 3600)
  const minutes = Math.floor((secs % 3600) / 60)
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  return `${minutes} 分 ${secs % 60} 秒`
}

const STATUS_LABELS: Record<string, string> = {
  run: '运行中',
  sleep: '休眠',
  idle: '空闲',
  stop: '已停止',
  zombie: '僵尸',
  tracing: '调试中',
  dead: '已退出',
  wakekill: '唤醒终止',
  waking: '唤醒中',
  parked: '挂起',
  lockblocked: '锁阻塞',
  uninterruptibledisksleep: '磁盘等待',
  unknown: '未知',
}

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status
}

export const PRIORITY_OPTIONS: Array<{ value: SysmonPriority; label: string }> = [
  { value: 'idle', label: '低（空闲）' },
  { value: 'belowNormal', label: '低于正常' },
  { value: 'normal', label: '正常' },
  { value: 'aboveNormal', label: '高于正常' },
  { value: 'high', label: '高' },
  { value: 'realtime', label: '实时（慎用）' },
]

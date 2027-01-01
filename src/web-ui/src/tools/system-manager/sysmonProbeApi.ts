import { invoke } from '@tauri-apps/api/core'

export interface SysmonConnection {
  /** tcp / udp / tcp6 / udp6 */
  protocol: string
  localAddress: string
  localPort: number
  remoteAddress: string | null
  remotePort: number | null
  state: string | null
  pid: number
}

export interface SysmonService {
  name: string
  displayName: string
  /** boot / system / auto / manual / disabled */
  startType: string
  imagePath: string | null
}

export interface SysmonStartupItem {
  name: string
  command: string
  location: string
  /** registry / folder */
  kind: string
}

export interface SysmonFileLock {
  pid: number
  appName: string
  appType: string
}

export const sysmonProbeApi = {
  connections: () => invoke<SysmonConnection[]>('sysmon_connections'),
  closeConnection: (
    protocol: string,
    localAddress: string,
    localPort: number,
    remoteAddress: string,
    remotePort: number
  ) =>
    invoke<void>('sysmon_close_connection', {
      protocol,
      localAddress,
      localPort,
      remoteAddress,
      remotePort,
    }),
  services: () => invoke<SysmonService[]>('sysmon_services'),
  startupItems: () => invoke<SysmonStartupItem[]>('sysmon_startup_items'),
  fileLocks: (path: string) => invoke<SysmonFileLock[]>('sysmon_file_locks', { path }),
}

export const START_TYPE_LABELS: Record<string, string> = {
  boot: '引导启动',
  system: '系统启动',
  auto: '自动',
  manual: '手动',
  disabled: '已禁用',
}

export const APP_TYPE_LABELS: Record<string, string> = {
  unknown: '未知',
  main_window: '主窗口应用',
  other_window: '后台窗口应用',
  service: '服务',
  explorer: '资源管理器',
  console: '控制台',
  critical: '关键进程',
}

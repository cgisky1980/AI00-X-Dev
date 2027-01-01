import { invoke } from '@tauri-apps/api/core'

/** 运行中顶层窗口（与 Rust `DockWindowItem` 对应）。 */
export interface DockWindowItem {
  hwnd: string
  pid: number
  processName: string
  exePath: string | null
  displayName: string
  title: string
  className: string
  isMinimized: boolean
  isForeground: boolean
}

/** 前台窗口占用屏幕状态（自动隐身判定）。 */
export interface DockScreenState {
  fullscreen: boolean
  maximized: boolean
}

/** 开始菜单应用目标（与 Rust `LaunchTarget` 对应）。 */
export interface DockAppTarget {
  id: string
  label: string
  kind: string
  path?: string
  processName?: string
  windowId?: string
  source: string
  usageSecs?: number
}

/** UI 偏好键（Rust `kv_store` 明文 KV，跨 webview 同步）。 */
export const DOCK_PREF_KEYS = {
  enabled: 'desktop.dock.enabled',
} as const

export const dockApi = {
  listWindows: () => invoke<DockWindowItem[]>('dock_list_windows'),
  activateWindow: (hwnd: string) => invoke<void>('dock_activate_window', { hwnd }),
  minimizeWindow: (hwnd: string) => invoke<void>('dock_minimize_window', { hwnd }),
  closeWindow: (hwnd: string) => invoke<void>('dock_close_window', { hwnd }),
  appIcon: (path: string) => invoke<string | null>('dock_app_icon', { path }),
  screenState: () => invoke<DockScreenState>('dock_screen_state'),
  listApps: () => invoke<DockAppTarget[]>('dock_list_apps'),
  launchTarget: (target: DockAppTarget) =>
    invoke<{ status: string; message: string }>('island_launch_target', {
      request: {
        requestId: `dock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        target,
      },
    }),
  getPref: (key: string) => invoke<string | null>('pref_get', { key }),
}

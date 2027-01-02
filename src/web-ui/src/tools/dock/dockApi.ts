import { invoke } from '@tauri-apps/api/core'
import type { SystemBarsRequest, SystemBarsState } from '../desktopLayout'

/** 运行中顶层窗口（与 Rust `DockWindowItem` 对应）。 */
export interface DockWindowItem {
  hwnd: string
  pid: number
  processName: string
  exePath: string | null
  displayName: string
  title: string
  className: string
  appId: string | null
  isMinimized: boolean
  isForeground: boolean
}

/** 前台窗口占用屏幕状态（自动隐身判定）。 */
export interface DockScreenState {
  fullscreen: boolean
  maximized: boolean
}

/** overlay 所在显示器几何（物理像素），含工作区与 DPI 缩放。 */
export interface DockOverlayMonitor {
  x: number
  y: number
  width: number
  height: number
  workX: number
  workY: number
  workWidth: number
  workHeight: number
  scaleFactor: number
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

export type DockIconScale = 'compact' | 'standard' | 'large'

/** Dock 外观偏好（存 `desktop.dock.appearance`）。 */
export interface DockAppearance {
  iconScale: DockIconScale
  autoHide: boolean
  magnify: boolean
  showLauncher: boolean
}

/** 系统状态水滴快照（输入法 / 音量 / Wi-Fi / 电池）。 */
export interface DockStatusSnapshot {
  ime: 'zh' | 'ja' | 'ko' | 'en' | string
  volume: number | null
  muted: boolean | null
  wifiSupported: boolean
  wifiConnected: boolean | null
  batteryPercent: number | null
  batteryCharging: boolean | null
}

export const DOCK_DEFAULT_APPEARANCE: DockAppearance = {
  iconScale: 'standard',
  autoHide: true,
  magnify: true,
  showLauncher: true,
}

/** UI 偏好键（Rust `kv_store` 明文 KV，跨 webview 同步）。 */
export const DOCK_PREF_KEYS = {
  enabled: 'desktop.dock.enabled',
  pinned: 'desktop.dock.pinned',
  appearance: 'desktop.dock.appearance',
  hideTaskbar: 'desktop.dock.hideTaskbar',
} as const

export const dockApi = {
  listWindows: () => invoke<DockWindowItem[]>('dock_list_windows'),
  activateWindow: (hwnd: string, toggle = false) =>
    invoke<void>('dock_activate_window', { hwnd, toggle }),
  minimizeWindow: (hwnd: string) => invoke<void>('dock_minimize_window', { hwnd }),
  closeWindow: (hwnd: string) => invoke<void>('dock_close_window', { hwnd }),
  appIcon: (path: string) => invoke<string | null>('dock_app_icon', { path }),
  screenState: () => invoke<DockScreenState>('dock_screen_state'),
  listApps: () => invoke<DockAppTarget[]>('dock_list_apps'),
  windowThumbnail: (hwnd: string, maxWidth = 320, maxHeight = 180) =>
    invoke<string | null>('dock_window_thumbnail', { hwnd, maxWidth, maxHeight }),
  overlayMonitor: () => invoke<DockOverlayMonitor | null>('dock_overlay_monitor'),
  shellMode: () => invoke<boolean>('desktop_shell_mode'),
  resolveShortcut: (path: string) => invoke<string | null>('dock_resolve_shortcut', { path }),
  /** 接管/还原系统任务栏；返回操作后是否处于本进程接管（任务栏已隐藏）状态。 */
  setTaskbarHidden: (hidden: boolean) => invoke<boolean>('dock_set_taskbar_hidden', { hidden }),
  /** side 布局单点应用系统栏（接管 + 侧栏常驻预留）；legacy 仍走 setTaskbarHidden。 */
  applySystemBars: (request: SystemBarsRequest) =>
    invoke<SystemBarsState>('dock_apply_system_bars', { request }),
  launchTarget: (target: DockAppTarget) =>
    invoke<{ status: string; message: string }>('island_launch_target', {
      request: {
        requestId: `dock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        target,
      },
    }),
  getPref: (key: string) => invoke<string | null>('pref_get', { key }),
  setPref: (key: string, value: string) => invoke<void>('pref_set', { key, value }),
  statusSnapshot: () => invoke<DockStatusSnapshot>('dock_status_snapshot'),
  openStart: () => invoke<void>('dock_open_start'),
  openTaskView: () => invoke<void>('dock_open_task_view'),
  openNotifications: () => invoke<void>('dock_open_notifications'),
  showDesktop: () => invoke<void>('dock_show_desktop'),
  toggleIme: () => invoke<void>('dock_toggle_ime'),
  openTaskManager: () => invoke<void>('dock_open_task_manager'),
}

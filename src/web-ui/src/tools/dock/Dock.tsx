/**
 * Dock 底栏（Windows 专属，挂在 overlay 窗口）。
 *
 * 参考 LucDock 的 DockWindow 与 Lumedesktop dock_window：
 * - 固定应用 + 运行中应用按身份（AUMID / exe 路径）聚合，同应用多窗口显示角标；
 * - 悬停应用图标弹出毛玻璃窗口预览（带实时缩略图），可逐窗口切换 / 最小化 / 关闭；
 * - 固定/取消固定（右键菜单 + 应用面板图钉），偏好持久化到 `desktop.dock.pinned`；
 * - 鼠标靠近图标弹簧放大（纯 CSS 邻域放大，遵守 reduced-motion）；
 * - 前台全屏或最大化时自动隐身，鼠标贴屏幕底边轻唤出现（`desktop.dock.appearance` 可配）；
 * - 位置按 overlay 所在显示器的工作区底边避让系统任务栏（多屏/DPI 感知）。
 *
 * 命中区：容器与浮层都带 `.no-penetrate`，由 overlay 现有穿透线程按区域放行鼠标。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Activity, AppWindow, LayoutGrid, Minus, Pin, PinOff, Search, SlidersHorizontal, X } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@ai00-x/design-system/react'
import { useI18n } from '@/infrastructure/i18n'
import { refreshRegions } from '@/infrastructure/overlay'
import { WindowAPI } from '@/infrastructure/windows/WindowAPI'
import { DockClock, TrayIcons } from './DockTray'
import { createLogger } from '@/shared/utils/logger'
import {
  dockApi,
  DOCK_DEFAULT_APPEARANCE,
  DOCK_PREF_KEYS,
  type DockAppTarget,
  type DockAppearance,
  type DockIconScale,
  type DockOverlayMonitor,
  type DockScreenState,
  type DockWindowItem,
} from './dockApi'
import './Dock.scss'

const log = createLogger('Dock')

const POLL_WINDOWS_MS = 1500
const POLL_STATE_MS = 2000
const PREVIEW_CLOSE_DELAY_MS = 320
/** 鼠标贴屏幕底边多少物理像素视为「唤出 Dock」。 */
const REVEAL_TAIL_PX = 10
const THUMB_MAX_WIDTH = 320
const THUMB_MAX_HEIGHT = 180
const THUMB_TTL_MS = 2000

interface DockAppGroup {
  key: string
  displayName: string
  exePath: string | null
  appId: string | null
  windows: DockWindowItem[]
  hasForeground: boolean
  hasMinimized: boolean
  pinned: boolean
  launchTarget?: DockAppTarget
}

function isDockSupportedEnv(): boolean {
  if (typeof window === 'undefined' || !isTauri()) return false
  if (!/WIN/i.test(navigator.platform || '')) return false
  try {
    return getCurrentWindow().label === 'overlay'
  } catch {
    return false
  }
}

function parseEnabled(raw: string | null): boolean {
  return raw === null ? true : raw !== '0' && raw !== 'false'
}

function parsePinned(raw: string | null): DockAppTarget[] {
  if (!raw) return []
  try {
    const list: unknown = JSON.parse(raw)
    if (!Array.isArray(list)) return []
    return list.filter((item): item is DockAppTarget => {
      if (!item || typeof item !== 'object') return false
      const record = item as Record<string, unknown>
      return typeof record.id === 'string' && typeof record.label === 'string'
    })
  } catch {
    return []
  }
}

function parseAppearance(raw: string | null): DockAppearance {
  if (!raw) return DOCK_DEFAULT_APPEARANCE
  try {
    const data = JSON.parse(raw) as Partial<DockAppearance> | null
    if (!data || typeof data !== 'object') return DOCK_DEFAULT_APPEARANCE
    const scale: DockIconScale =
      data.iconScale === 'compact' || data.iconScale === 'large' ? data.iconScale : 'standard'
    return {
      iconScale: scale,
      autoHide: data.autoHide !== false,
      magnify: data.magnify !== false,
      showLauncher: data.showLauncher !== false,
    }
  } catch {
    return DOCK_DEFAULT_APPEARANCE
  }
}

/** 运行中窗口的聚合键：UWP 用 AUMID，普通应用用 exe 路径，回退进程名。 */
function runningGroupKey(item: DockWindowItem): string {
  return (item.appId || item.exePath || item.processName || item.title || item.hwnd).toLowerCase()
}

function buildGroups(
  items: DockWindowItem[],
  pinned: DockAppTarget[],
  resolvedPaths: Record<string, string | null>
): DockAppGroup[] {
  const running = new Map<string, DockAppGroup>()
  for (const item of items) {
    const key = runningGroupKey(item)
    let group = running.get(key)
    if (!group) {
      group = {
        key,
        displayName: item.displayName || item.processName || item.title,
        exePath: item.exePath,
        appId: item.appId,
        windows: [],
        hasForeground: false,
        hasMinimized: false,
        pinned: false,
      }
      running.set(key, group)
    }
    group.windows.push(item)
    if (item.isForeground) group.hasForeground = true
    if (item.isMinimized) group.hasMinimized = true
  }

  const pinnedGroups: DockAppGroup[] = []
  const claimed = new Set<string>()
  for (const target of pinned) {
    const candidates = new Set<string>()
    const resolved = resolvedPaths[target.id]
    if (resolved) candidates.add(resolved.toLowerCase())
    if (target.path) candidates.add(target.path.toLowerCase())
    if (target.processName) candidates.add(target.processName.toLowerCase())

    let matched: DockAppGroup | undefined
    for (const group of running.values()) {
      if (claimed.has(group.key)) continue
      if (candidates.has(group.key)) {
        matched = group
        break
      }
      if (group.exePath && candidates.has(group.exePath.toLowerCase())) {
        matched = group
        break
      }
      if (
        target.processName &&
        group.windows.some(
          (win) => win.processName.toLowerCase() === target.processName?.toLowerCase()
        )
      ) {
        matched = group
        break
      }
    }
    if (matched) {
      claimed.add(matched.key)
      pinnedGroups.push({ ...matched, pinned: true, launchTarget: target })
    } else {
      pinnedGroups.push({
        key: `pinned:${target.id}`,
        displayName: target.label,
        exePath: target.path ?? null,
        appId: null,
        windows: [],
        hasForeground: false,
        hasMinimized: false,
        pinned: true,
        launchTarget: target,
      })
    }
  }
  const rest = [...running.values()].filter((group) => !claimed.has(group.key))
  return [...pinnedGroups, ...rest]
}

// ---- 图标缓存（跨组件/重挂载复用，Rust 侧也有缓存） ----

const iconCache = new Map<string, string | null>()
const iconPending = new Map<string, Promise<string | null>>()

function loadDockIcon(path: string): Promise<string | null> {
  if (iconCache.has(path)) return Promise.resolve(iconCache.get(path) ?? null)
  const pending = iconPending.get(path)
  if (pending) return pending
  const promise = dockApi
    .appIcon(path)
    .then((data) => {
      const value = data ?? null
      iconCache.set(path, value)
      return value
    })
    .catch(() => {
      iconCache.set(path, null)
      return null
    })
    .finally(() => {
      iconPending.delete(path)
    })
  iconPending.set(path, promise)
  return promise
}

function useDockIcon(path: string | null | undefined): string | null {
  const [icon, setIcon] = useState<string | null>(() => (path ? iconCache.get(path) ?? null : null))
  useEffect(() => {
    if (!path) {
      setIcon(null)
      return
    }
    if (iconCache.has(path)) {
      setIcon(iconCache.get(path) ?? null)
      return
    }
    let cancelled = false
    setIcon(null)
    void loadDockIcon(path).then((value) => {
      if (!cancelled) setIcon(value)
    })
    return () => {
      cancelled = true
    }
  }, [path])
  return icon
}

const AppIconView: React.FC<{ name: string; path?: string | null; className?: string }> = ({
  name,
  path,
  className,
}) => {
  const icon = useDockIcon(path)
  if (icon) {
    return <img className={className} src={icon} alt="" draggable={false} />
  }
  const letter = (name || '?').trim().charAt(0).toUpperCase() || '?'
  return (
    <span className={`${className ?? ''} ai-dock__letter`} aria-hidden="true">
      {letter}
    </span>
  )
}

// ---- 窗口缩略图（Rust PrintWindow 截图，前端短期缓存） ----

interface ThumbCacheEntry {
  at: number
  value: string | null
}
const thumbCache = new Map<string, ThumbCacheEntry>()

const WindowThumbnail: React.FC<{ hwnd: string; minimized: boolean }> = ({ hwnd, minimized }) => {
  const [src, setSrc] = useState<string | null>(() => {
    if (minimized) return null
    const cached = thumbCache.get(hwnd)
    return cached && Date.now() - cached.at < THUMB_TTL_MS ? cached.value : null
  })

  useEffect(() => {
    if (minimized) {
      setSrc(null)
      return
    }
    let cancelled = false
    const cached = thumbCache.get(hwnd)
    if (cached && Date.now() - cached.at < THUMB_TTL_MS) {
      setSrc(cached.value)
      return
    }
    dockApi
      .windowThumbnail(hwnd, THUMB_MAX_WIDTH, THUMB_MAX_HEIGHT)
      .then((data) => {
        const value = data ?? null
        thumbCache.set(hwnd, { at: Date.now(), value })
        if (!cancelled) setSrc(value)
      })
      .catch(() => {
        if (!cancelled) setSrc(null)
      })
    return () => {
      cancelled = true
    }
  }, [hwnd, minimized])

  if (!src) {
    return (
      <span className="ai-dock__thumb ai-dock__thumb--empty" aria-hidden="true">
        <AppWindow />
      </span>
    )
  }
  return <img className="ai-dock__thumb" src={src} alt="" draggable={false} />
}

/** 固定应用 .lnk → 目标 exe 路径解析缓存（用于把固定项与运行中窗口匹配）。 */
const shortcutTargetCache = new Map<string, string | null>()

export const Dock: React.FC = () => {
  const { t } = useI18n('tools')
  const [supported, setSupported] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [pinnedApps, setPinnedApps] = useState<DockAppTarget[]>([])
  const [appearance, setAppearance] = useState<DockAppearance>(DOCK_DEFAULT_APPEARANCE)
  const [hideTaskbar, setHideTaskbar] = useState(true)
  const [taskbarActive, setTaskbarActive] = useState(false)
  const [resolvedPaths, setResolvedPaths] = useState<Record<string, string | null>>({})
  const [windows, setWindows] = useState<DockWindowItem[]>([])
  const [screenState, setScreenState] = useState<DockScreenState>({ fullscreen: false, maximized: false })
  const [nearBottom, setNearBottom] = useState(false)
  const [hoveringDock, setHoveringDock] = useState(false)
  const [peek, setPeek] = useState(false)
  const [previewKey, setPreviewKey] = useState<string | null>(null)
  const [previewAnchor, setPreviewAnchor] = useState<number | null>(null)
  const dockRef = useRef<HTMLDivElement | null>(null)
  const [launcherOpen, setLauncherOpen] = useState(false)
  const [clockOpen, setClockOpen] = useState(false)
  const [apps, setApps] = useState<DockAppTarget[] | null>(null)
  const [query, setQuery] = useState('')
  const [monitor, setMonitor] = useState<DockOverlayMonitor | null>(null)
  const monitorBottomRef = useRef(0)
  const closeTimerRef = useRef<number | null>(null)

  useEffect(() => {
    setSupported(isDockSupportedEnv())
  }, [])

  // --- 配置开关 / 固定应用 / 外观偏好（默认 Windows 开启），监听设置页改动即时生效 ---
  useEffect(() => {
    if (!supported) return
    let disposed = false
    let unlisten: (() => void) | null = null
    Promise.all([
      dockApi.getPref(DOCK_PREF_KEYS.enabled).catch(() => null),
      dockApi.getPref(DOCK_PREF_KEYS.pinned).catch(() => null),
      dockApi.getPref(DOCK_PREF_KEYS.appearance).catch(() => null),
      dockApi.getPref(DOCK_PREF_KEYS.hideTaskbar).catch(() => null),
    ]).then(([enabledRaw, pinnedRaw, appearanceRaw, hideTaskbarRaw]) => {
      if (disposed) return
      setEnabled(parseEnabled(enabledRaw))
      setPinnedApps(parsePinned(pinnedRaw))
      setAppearance(parseAppearance(appearanceRaw))
      setHideTaskbar(parseEnabled(hideTaskbarRaw))
    })
    listen<{ store: string; key: string; value: string | null }>('kv_changed', (event) => {
      if (event.payload?.store !== 'pref') return
      const { key, value } = event.payload
      if (key === DOCK_PREF_KEYS.enabled) setEnabled(parseEnabled(value))
      else if (key === DOCK_PREF_KEYS.pinned) setPinnedApps(parsePinned(value))
      else if (key === DOCK_PREF_KEYS.appearance) setAppearance(parseAppearance(value))
      else if (key === DOCK_PREF_KEYS.hideTaskbar) setHideTaskbar(parseEnabled(value))
    })
      .then((fn) => {
        if (disposed) fn()
        else unlisten = fn
      })
      .catch(() => {})
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [supported])

  // --- 解析固定应用快捷方式目标（用于与运行中窗口匹配） ---
  useEffect(() => {
    if (!pinnedApps.length) {
      setResolvedPaths({})
      return
    }
    let cancelled = false
    Promise.all(
      pinnedApps.map(async (app) => {
        const path = app.path
        if (!path) return [app.id, null] as const
        if (!path.toLowerCase().endsWith('.lnk')) return [app.id, path.toLowerCase()] as const
        const cacheKey = path.toLowerCase()
        if (shortcutTargetCache.has(cacheKey)) {
          return [app.id, shortcutTargetCache.get(cacheKey) ?? null] as const
        }
        const resolved = await dockApi.resolveShortcut(path).catch(() => null)
        const value = resolved ? resolved.toLowerCase() : null
        shortcutTargetCache.set(cacheKey, value)
        return [app.id, value] as const
      })
    ).then((entries) => {
      if (!cancelled) setResolvedPaths(Object.fromEntries(entries))
    })
    return () => {
      cancelled = true
    }
  }, [pinnedApps])

  // --- 轮询运行中窗口 ---
  useEffect(() => {
    if (!supported || !enabled) {
      setWindows([])
      return
    }
    let cancelled = false
    let timer: number | undefined
    const tick = async () => {
      try {
        const list = await dockApi.listWindows()
        if (!cancelled) setWindows(list)
      } catch (error) {
        if (!cancelled) log.debug('list windows failed', { error: String(error) })
      }
      if (!cancelled) timer = window.setTimeout(tick, POLL_WINDOWS_MS)
    }
    void tick()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [supported, enabled])

  // --- 轮询前台窗口全屏/最大化状态 ---
  useEffect(() => {
    if (!supported || !enabled) return
    let cancelled = false
    let timer: number | undefined
    const tick = async () => {
      try {
        const state = await dockApi.screenState()
        if (!cancelled) setScreenState(state)
      } catch {
        /* 命令失败时保持现状 */
      }
      if (!cancelled) timer = window.setTimeout(tick, POLL_STATE_MS)
    }
    void tick()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [supported, enabled])

  // --- overlay 所在显示器工作区：bottom 偏移避开系统任务栏（多屏/DPI 感知） ---
  const refreshMonitor = useCallback(() => {
    dockApi
      .overlayMonitor()
      .then((next: DockOverlayMonitor | null) => {
        if (!next) return
        setMonitor(next)
        monitorBottomRef.current = next.y + next.height
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!supported || !enabled) return
    refreshMonitor()
    window.addEventListener('resize', refreshMonitor)
    return () => window.removeEventListener('resize', refreshMonitor)
  }, [supported, enabled, refreshMonitor])

  // --- 系统任务栏接管 / 还原：Dock 贴底替代任务栏（保存原状态，退出/关闭/崩溃兜底恢复） ---
  useEffect(() => {
    if (!supported) return
    const shouldHide = enabled && hideTaskbar
    void dockApi
      .setTaskbarHidden(shouldHide)
      .then((active) => {
        setTaskbarActive(active)
        // 任务栏接管会改变工作区（释放 48px 预留），稍后重取显示器几何
        window.setTimeout(refreshMonitor, 250)
        window.setTimeout(refreshMonitor, 900)
      })
      .catch((error) => {
        setTaskbarActive(false)
        log.debug('set taskbar hidden failed', { error: String(error) })
      })
    return () => {
      if (shouldHide) {
        void dockApi
          .setTaskbarHidden(false)
          .then(() => setTaskbarActive(false))
          .catch(() => {})
      }
    }
  }, [supported, enabled, hideTaskbar, refreshMonitor])

  // --- 全局鼠标位置（overlay 线程 30Hz 广播）：贴底唤出判定 ---
  useEffect(() => {
    if (!supported || !enabled) return
    let disposed = false
    let lastNear = false
    let unlisten: (() => void) | null = null
    listen<{ x: number; y: number }>('global_pointer', (event) => {
      if (disposed) return
      const bottom = monitorBottomRef.current
      if (!bottom) return
      const near = event.payload.y >= bottom - REVEAL_TAIL_PX
      if (near !== lastNear) {
        lastNear = near
        setNearBottom(near)
      }
    })
      .then((fn) => {
        if (disposed) fn()
        else unlisten = fn
      })
      .catch(() => {})
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [supported, enabled])

  const autoHide = screenState.fullscreen || (appearance.autoHide && screenState.maximized)
  const visible =
    supported &&
    enabled &&
    (!autoHide || peek || hoveringDock || previewKey !== null || launcherOpen || clockOpen)

  // Dock 距屏幕底边的距离：
  // - 隐藏系统任务栏时直接贴底（仅留 --size-gap-2 间距），Dock 取代任务栏位置；
  // - 保留系统任务栏时按工作区底边避让。
  const dockBottom = useMemo(() => {
    const gapRaw =
      typeof document !== 'undefined'
        ? getComputedStyle(document.documentElement).getPropertyValue('--size-gap-2')
        : ''
    const gapCss = Number.parseFloat(gapRaw) || 8
    if (!monitor) return gapCss
    if (enabled && hideTaskbar && taskbarActive) return gapCss
    const taskbarPhysical = Math.max(0, monitor.y + monitor.height - (monitor.workY + monitor.workHeight))
    const scale = monitor.scaleFactor || window.devicePixelRatio || 1
    return Math.round(taskbarPhysical / scale) + gapCss
  }, [monitor, enabled, hideTaskbar, taskbarActive])

  // 自动隐身时：贴底 / 悬停 Dock 才探出；离开后延迟收回
  useEffect(() => {
    if (!autoHide) {
      setPeek(false)
      return
    }
    if (nearBottom || hoveringDock || previewKey !== null || launcherOpen || clockOpen) {
      setPeek(true)
      return
    }
    const timer = window.setTimeout(() => setPeek(false), 350)
    return () => window.clearTimeout(timer)
  }, [autoHide, nearBottom, hoveringDock, previewKey, launcherOpen, clockOpen])

  // 隐藏时收起浮层
  useEffect(() => {
    if (!visible) {
      setPreviewKey(null)
      setLauncherOpen(false)
      setClockOpen(false)
    }
  }, [visible])

  // 命中区变化后让 Rust 侧立刻重算穿透
  useEffect(() => {
    if (!supported) return
    refreshRegions()
  }, [supported, visible, previewKey, launcherOpen, clockOpen, windows, pinnedApps])

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
    }
  }, [])

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const openPreview = useCallback(
    (key: string, anchorEl?: HTMLElement | null) => {
      clearCloseTimer()
      setPreviewKey(key)
      const dock = dockRef.current
      if (dock && anchorEl) {
        const iconRect = anchorEl.getBoundingClientRect()
        const dockRect = dock.getBoundingClientRect()
        // 预览浮层锚定在悬停图标正上方（窗口坐标换算到 Dock 容器内），并收拢到视口内
        const viewportCenter = iconRect.left + iconRect.width / 2
        const halfWidth = 230
        const maxCenter = Math.max(halfWidth, window.innerWidth - halfWidth)
        const clampedCenter = Math.min(Math.max(viewportCenter, halfWidth), maxCenter)
        setPreviewAnchor(clampedCenter - dockRect.left)
      }
    },
    [clearCloseTimer]
  )

  const scheduleClosePreview = useCallback(() => {
    clearCloseTimer()
    closeTimerRef.current = window.setTimeout(() => {
      setPreviewKey(null)
      closeTimerRef.current = null
    }, PREVIEW_CLOSE_DELAY_MS)
  }, [clearCloseTimer])

  const refreshNow = useCallback(() => {
    void dockApi
      .listWindows()
      .then(setWindows)
      .catch(() => {})
    void dockApi
      .screenState()
      .then(setScreenState)
      .catch(() => {})
  }, [])

  const handleActivate = useCallback(
    (hwnd: string, toggle = false) => {
      void dockApi
        .activateWindow(hwnd, toggle)
        .then(() => {
          window.setTimeout(refreshNow, 120)
        })
        .catch((error) => log.debug('activate failed', { error: String(error) }))
    },
    [refreshNow]
  )

  const handleMinimize = useCallback(
    (hwnd: string) => {
      void dockApi
        .minimizeWindow(hwnd)
        .then(() => {
          window.setTimeout(refreshNow, 120)
        })
        .catch((error) => log.debug('minimize failed', { error: String(error) }))
    },
    [refreshNow]
  )

  const handleClose = useCallback(
    (hwnd: string) => {
      void dockApi
        .closeWindow(hwnd)
        .then(() => {
          window.setTimeout(refreshNow, 250)
        })
        .catch((error) => log.debug('close failed', { error: String(error) }))
    },
    [refreshNow]
  )

  const persistPinned = useCallback((next: DockAppTarget[]) => {
    setPinnedApps(next)
    void dockApi
      .setPref(DOCK_PREF_KEYS.pinned, JSON.stringify(next))
      .catch((error) => log.debug('persist pinned failed', { error: String(error) }))
  }, [])

  const pinGroup = useCallback(
    (group: DockAppGroup) => {
      if (group.pinned) return
      const target: DockAppTarget | null =
        group.launchTarget ??
        (group.exePath
          ? {
              id: `exe:${group.exePath.toLowerCase()}`,
              label: group.displayName,
              kind: 'exe',
              path: group.exePath,
              processName: group.windows[0]?.processName,
              source: 'dock',
            }
          : null)
      if (!target) return
      if (pinnedApps.some((app) => app.id === target.id)) return
      persistPinned([...pinnedApps, target])
    },
    [pinnedApps, persistPinned]
  )

  const unpinGroup = useCallback(
    (group: DockAppGroup) => {
      const targetId = group.launchTarget?.id
      const exeLower = group.exePath?.toLowerCase()
      const next = pinnedApps.filter((app) => {
        if (targetId && app.id === targetId) return false
        if (!exeLower) return true
        const resolved = resolvedPaths[app.id]
        if (resolved && resolved.toLowerCase() === exeLower) return false
        if (app.path && app.path.toLowerCase() === exeLower) return false
        return true
      })
      persistPinned(next)
    },
    [pinnedApps, persistPinned, resolvedPaths]
  )

  const togglePinApp = useCallback(
    (app: DockAppTarget) => {
      if (pinnedApps.some((item) => item.id === app.id)) {
        persistPinned(pinnedApps.filter((item) => item.id !== app.id))
      } else {
        persistPinned([...pinnedApps, app])
      }
    },
    [pinnedApps, persistPinned]
  )

  const groups = useMemo(
    () => buildGroups(windows, pinnedApps, resolvedPaths),
    [windows, pinnedApps, resolvedPaths]
  )
  const previewGroup = previewKey ? groups.find((group) => group.key === previewKey) ?? null : null

  const handleLaunch = useCallback(
    (target: DockAppTarget) => {
      setLauncherOpen(false)
      setQuery('')
      void dockApi
        .launchTarget(target)
        .then(() => {
          window.setTimeout(refreshNow, 600)
        })
        .catch((error) => log.debug('launch failed', { error: String(error) }))
    },
    [refreshNow]
  )

  const handleIconClick = useCallback(
    (group: DockAppGroup) => {
      clearCloseTimer()
      setLauncherOpen(false)
      if (group.windows.length === 0) {
        if (group.launchTarget) handleLaunch(group.launchTarget)
        return
      }
      if (group.windows.length === 1) {
        // Rust 侧原子判定：已在有效前台且未最小化则最小化，否则还原并聚焦
        handleActivate(group.windows[0].hwnd, true)
        setPreviewKey(null)
        return
      }
      // 多窗口：点击切到下一个窗口，并保持预览列表在屏
      const fgIndex = group.windows.findIndex((win) => win.isForeground)
      const next = group.windows[(fgIndex + 1) % group.windows.length] ?? group.windows[0]
      if (next) handleActivate(next.hwnd, false)
      setPreviewKey(group.key)
    },
    [clearCloseTimer, handleActivate, handleLaunch]
  )

  const minimizeGroup = useCallback(
    (group: DockAppGroup) => {
      for (const win of group.windows) {
        void dockApi.minimizeWindow(win.hwnd).catch(() => {})
      }
      window.setTimeout(refreshNow, 150)
    },
    [refreshNow]
  )

  const closeGroup = useCallback(
    (group: DockAppGroup) => {
      for (const win of group.windows) {
        void dockApi.closeWindow(win.hwnd).catch(() => {})
      }
      window.setTimeout(refreshNow, 300)
    },
    [refreshNow]
  )

  const toggleLauncher = useCallback(() => {
    clearCloseTimer()
    setLauncherOpen((open) => {
      const next = !open
      if (next) {
        setPreviewKey(null)
        if (apps === null) {
          dockApi
            .listApps()
            .then((list) => setApps(list))
            .catch(() => setApps([]))
        }
      }
      return next
    })
  }, [apps, clearCloseTimer])

  const filteredApps = useMemo(() => {
    const list = apps ?? []
    const keyword = query.trim().toLowerCase()
    if (!keyword) return list.slice(0, 80)
    return list.filter((app) => app.label.toLowerCase().includes(keyword)).slice(0, 80)
  }, [apps, query])

  if (!supported || !enabled) return null

  const pinnedCount = pinnedApps.length

  return (
    <div
      ref={dockRef}
      className={`ai-dock${visible ? ' no-penetrate' : ' ai-dock--hidden'}`}
      style={{ bottom: dockBottom }}
      role="toolbar"
      aria-label={t('dock.label', { defaultValue: 'Dock' })}
      data-icon-scale={appearance.iconScale}
      data-magnify={appearance.magnify ? 'true' : 'false'}
      onMouseEnter={() => setHoveringDock(true)}
      onMouseLeave={() => {
        setHoveringDock(false)
        // 离开 Dock 不立即关闭预览：留出延迟让鼠标能移动到上方预览浮层，
        // 进入预览时 onMouseEnter 会取消关闭计时器（修复预览在中路鼠标够不到即消失）。
        if (previewKey !== null) scheduleClosePreview()
      }}
    >
      <div className="ai-dock__items">
        {groups.map((group) => (
          <ContextMenu
            key={group.key}
            onOpenChange={(open) => {
              if (open) window.setTimeout(refreshRegions, 80)
            }}
          >
            <ContextMenuTrigger asChild>
              <button
                type="button"
                className={`ai-dock__item${group.hasForeground ? ' ai-dock__item--active' : ''}${
                  group.hasMinimized && !group.hasForeground ? ' ai-dock__item--minimized' : ''
                }${previewKey === group.key ? ' ai-dock__item--hovered' : ''}${
                  group.windows.length === 0 ? ' ai-dock__item--pinned-only' : ''
                }`}
                title={group.displayName}
                onMouseEnter={(event) => openPreview(group.key, event.currentTarget)}
                onFocus={(event) => openPreview(group.key, event.currentTarget)}
                onMouseLeave={() => {
                  if (previewKey === group.key) scheduleClosePreview()
                }}
                onClick={() => handleIconClick(group)}
              >
                <AppIconView name={group.displayName} path={group.exePath} className="ai-dock__icon" />
                {group.windows.length > 1 && <span className="ai-dock__count">{group.windows.length}</span>}
                {group.windows.length > 0 && <span className="ai-dock__indicator" aria-hidden="true" />}
              </button>
            </ContextMenuTrigger>
            <ContextMenuContent className="ai-dock__menu no-penetrate">
              {group.pinned ? (
                <ContextMenuItem onSelect={() => unpinGroup(group)}>
                  <PinOff aria-hidden="true" className="ai-dock__menu-icon" />
                  {t('dock.unpin', { defaultValue: '从 Dock 移除' })}
                </ContextMenuItem>
              ) : (
                <ContextMenuItem disabled={!group.exePath} onSelect={() => pinGroup(group)}>
                  <Pin aria-hidden="true" className="ai-dock__menu-icon" />
                  {t('dock.pin', { defaultValue: '固定到 Dock' })}
                </ContextMenuItem>
              )}
              {group.windows.length > 0 && (
                <>
                  <ContextMenuSeparator />
                  {group.windows.length > 1 && (
                    <ContextMenuItem onSelect={() => minimizeGroup(group)}>
                      <Minus aria-hidden="true" className="ai-dock__menu-icon" />
                      {t('dock.minimizeAll', { defaultValue: '全部最小化' })}
                    </ContextMenuItem>
                  )}
                  <ContextMenuItem onSelect={() => closeGroup(group)}>
                    <X aria-hidden="true" className="ai-dock__menu-icon" />
                    {t('dock.closeAll', { defaultValue: '全部关闭' })}
                  </ContextMenuItem>
                </>
              )}
            </ContextMenuContent>
          </ContextMenu>
        ))}
        {groups.length === 0 && (
          <span className="ai-dock__empty">{t('dock.empty', { defaultValue: '暂无运行中的应用' })}</span>
        )}
      </div>
      {appearance.showLauncher && (
        <>
          <span className="ai-dock__divider" aria-hidden="true" />
          <button
            type="button"
            className={`ai-dock__apps-btn${launcherOpen ? ' ai-dock__apps-btn--active' : ''}`}
            title={t('dock.apps', { defaultValue: '所有应用' })}
            onClick={toggleLauncher}
            aria-expanded={launcherOpen}
          >
            <LayoutGrid aria-hidden="true" />
          </button>
        </>
      )}

      <TrayIcons active={visible} />
      <button
        type="button"
        className="ai-dock__apps-btn ai-dock__cc-btn"
        title={t('dock.controlCenter', { defaultValue: '控制中心' })}
        aria-label={t('dock.controlCenter', { defaultValue: '控制中心' })}
        onClick={() => {
          void emit('desktop://control-center-toggle').catch(() => {})
        }}
      >
        <SlidersHorizontal aria-hidden="true" />
      </button>
      <DockClock open={clockOpen} onOpenChange={setClockOpen} />

      {previewGroup && visible && (
        <div
          className="ai-dock__preview no-penetrate"
          style={previewAnchor !== null ? { left: previewAnchor } : undefined}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleClosePreview}
        >
          <div className="ai-dock__preview-head">
            <AppIconView
              name={previewGroup.displayName}
              path={previewGroup.exePath}
              className="ai-dock__preview-icon"
            />
            <span className="ai-dock__preview-title">{previewGroup.displayName}</span>
          </div>
          <ul className="ai-dock__preview-list">
            {previewGroup.windows.map((win) => (
              <li
                key={win.hwnd}
                className={`ai-dock__preview-row${win.isForeground ? ' ai-dock__preview-row--active' : ''}`}
              >
                <button
                  type="button"
                  className="ai-dock__preview-thumb-btn"
                  title={win.title}
                  onClick={() => {
                    handleActivate(win.hwnd, false)
                    setPreviewKey(null)
                  }}
                >
                  <WindowThumbnail hwnd={win.hwnd} minimized={win.isMinimized} />
                </button>
                <div className="ai-dock__preview-meta">
                  <button
                    type="button"
                    className="ai-dock__preview-name-btn"
                    title={win.title}
                    onClick={() => {
                      handleActivate(win.hwnd, false)
                      setPreviewKey(null)
                    }}
                  >
                    <span className="ai-dock__preview-name">{win.title || previewGroup.displayName}</span>
                    {win.isMinimized && (
                      <span className="ai-dock__preview-tag">
                        {t('dock.minimized', { defaultValue: '已最小化' })}
                      </span>
                    )}
                  </button>
                  <div className="ai-dock__preview-actions">
                    <button
                      type="button"
                      className="ai-dock__preview-btn"
                      title={t('dock.minimize', { defaultValue: '最小化' })}
                      onClick={() => handleMinimize(win.hwnd)}
                    >
                      <Minus aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="ai-dock__preview-btn ai-dock__preview-btn--close"
                      title={t('dock.close', { defaultValue: '关闭' })}
                      onClick={() => handleClose(win.hwnd)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {launcherOpen && visible && (
        <div
          className="ai-dock__launcher no-penetrate"
          role="dialog"
          aria-label={t('dock.apps', { defaultValue: '所有应用' })}
        >
          <div className="ai-dock__launcher-search">
            <Search aria-hidden="true" />
            <input
              className="ai-dock__launcher-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('dock.searchPlaceholder', { defaultValue: '搜索应用…' })}
              autoFocus
              spellCheck={false}
            />
            {pinnedCount > 0 && (
              <span className="ai-dock__launcher-count">
                {t('dock.pinnedCount', { n: pinnedCount, defaultValue: '已固定 {{n}} 个' })}
              </span>
            )}
          </div>
          <ul className="ai-dock__launcher-list">
            {apps === null && (
              <li className="ai-dock__launcher-empty">{t('dock.loading', { defaultValue: '正在加载应用…' })}</li>
            )}
            {apps !== null && filteredApps.length === 0 && (
              <li className="ai-dock__launcher-empty">
                {t('dock.noResults', { defaultValue: '没有匹配的应用' })}
              </li>
            )}
            {filteredApps.map((app) => {
              const pinned = pinnedApps.some((item) => item.id === app.id)
              return (
                <li key={app.id}>
                  <div className="ai-dock__launcher-row">
                    <button
                      type="button"
                      className="ai-dock__launcher-item"
                      title={app.label}
                      onClick={() => handleLaunch(app)}
                    >
                      <AppIconView name={app.label} path={app.path} className="ai-dock__launcher-icon" />
                      <span className="ai-dock__launcher-label">{app.label}</span>
                    </button>
                    <button
                      type="button"
                      className={`ai-dock__launcher-pin${pinned ? ' ai-dock__launcher-pin--active' : ''}`}
                      title={pinned ? t('dock.unpin', { defaultValue: '从 Dock 移除' }) : t('dock.pin', { defaultValue: '固定到 Dock' })}
                      aria-pressed={pinned}
                      onClick={(event) => {
                        event.stopPropagation()
                        togglePinApp(app)
                      }}
                    >
                      {pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
          <button
            type="button"
            className="ai-dock__launcher-system"
            onClick={() => {
              setLauncherOpen(false)
              setQuery('')
              void WindowAPI.open('system-manager').catch((error) =>
                log.debug('open system manager failed', { error: String(error) })
              )
            }}
          >
            <Activity aria-hidden="true" />
            {t('dock.systemManager', { defaultValue: '系统管理器' })}
          </button>
        </div>
      )}
    </div>
  )
}

export default Dock

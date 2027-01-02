/**
 * 水滴任务栏（Windows 专属，挂在 overlay 窗口）。
 *
 * 三段独立水滴，宽屏按左、中、右分组：
 *   1 开始 / 搜索 / Ai00-X 工具 / 任务视图
 *   2 固定与运行窗口（同应用合并、运行圆点、前台短线、悬停预览、右键菜单）
 *   3 托盘与系统状态（输入法 / 网络 / 音量 / 电池 / 时间日历 / 通知 / 显示桌面）
 * 另：空白处/水滴内右键提供 任务管理器 / 任务栏设置 / 恢复 Windows 任务栏。
 *
 * 命中区：仅各水滴与浮层带 `.no-penetrate`，水滴之间的缝隙保持穿透桌面。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { executeSpotlight, ItemIcon, type SpotlightItem } from '../spotlight/Spotlight'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  Activity,
  AppWindow,
  Battery,
  BatteryCharging,
  Bell,
  Layers,
  Minus,
  Package,
  Pin,
  PinOff,
  Search,
  Settings,
  UserRound,
  SlidersHorizontal,
  TriangleAlert,
  Volume2,
  VolumeX,
  Wifi,
  X,
} from 'lucide-react'
import {
  BrandMark,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Popover,
  PopoverContent,
  PopoverAnchor,
} from '@ai00-x/design-system/react'
import { ToolsActivity } from '../island/components/activities/ToolsActivity'
import { useI18n } from '@/infrastructure/i18n'
import { refreshRegions } from '@/infrastructure/overlay'
import { getMyProfile } from '@/infrastructure/account/api'
import { isAvatarSnapshotDataUrl } from '@/app/member-chat/components/avatarSnapshot'
import { openDesktopSettings } from '@/app/scenes/settings/openDesktopSettings'
import { subscribeWindowMessage } from '@/infrastructure/windows/windowBus'
import { WindowAPI } from '@/infrastructure/windows/WindowAPI'
import { DockClock, TrayIcons } from './DockTray'
import { trayApi } from './trayApi'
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
  type DockStatusSnapshot,
  type DockWindowItem,
} from './dockApi'
import { useDisplayRegion, useLayoutPreferenceState, type LayoutPreference } from '../desktopLayout'
import {
  buildSystemBarsRequest,
  createSerialQueue,
  foregroundState,
  isPointerAtRevealEdge,
  isSidebarAutoHidden,
  sidebarRectFromRegion,
} from './dockSidebar'
import './Dock.scss'

const log = createLogger('Dock')

function DockAvatar() {
  const [snapshot, setSnapshot] = useState<string | null>(null)
  useEffect(() => {
    let controller: AbortController | undefined
    const refresh = () => {
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      void getMyProfile(signal).then(profile => {
        if (!signal.aborted) setSnapshot(isAvatarSnapshotDataUrl(profile.avatarSnapshot) ? profile.avatarSnapshot : null)
      }).catch(error => {
        if (!signal.aborted) log.debug('Dock avatar unavailable', error)
      })
    }
    const off = subscribeWindowMessage(message => {
      if (message.type === 'account:avatar-updated') refresh()
      if (message.type === 'account:logout') {
        controller?.abort()
        setSnapshot(null)
      }
    })
    refresh()
    return () => { controller?.abort(); off() }
  }, [])
  return snapshot
    ? <img className="ai-dock__avatar" src={snapshot} alt="" draggable={false} onError={() => setSnapshot(null)} />
    : <UserRound aria-hidden="true" />
}

const POLL_WINDOWS_MS = 1500
const POLL_STATE_MS = 2000
const POLL_STATUS_MS = 10000
const PREVIEW_CLOSE_DELAY_MS = 320
/** 偏好未读取完成前的占位值（与 desktopLayout.parseLayoutPreference(null) 一致）。 */
const FALLBACK_LAYOUT: LayoutPreference = {
  version: 1, layout: 'legacy', edge: 'left', mode: 'smart', monitorId: null,
}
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

// 系统枚举按 Z 序返回，最小化会将窗口排到最后。保留已有按钮的相对顺序。
function mergeWindows(previous: DockWindowItem[], next: DockWindowItem[]) {
  const order = new Map(previous.map((item, index) => [item.hwnd, index]))
  return [...next].sort((a, b) => (order.get(a.hwnd) ?? previous.length) - (order.get(b.hwnd) ?? previous.length))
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

const IME_LABELS: Record<string, string> = {
  zh: '中',
  ja: 'あ',
  ko: '한',
  en: 'EN',
}

export const Dock: React.FC<{ onEnabledChange?: (enabled: boolean) => void }> = ({ onEnabledChange }) => {
  const { t } = useI18n('tools')
  const [supported, setSupported] = useState(false)
  const layoutState = useLayoutPreferenceState()
  const displayRegion = useDisplayRegion()
  // 偏好未读取完成（null）前不渲染、不接管，避免 side 用户首帧闪现 legacy 横栏
  const layoutReady = layoutState !== null
  const layoutPref = layoutState ?? FALLBACK_LAYOUT
  const isSide = layoutPref.layout === 'side'
  const layoutRef = useRef(layoutPref)
  layoutRef.current = layoutPref
  const regionRef = useRef(displayRegion)
  regionRef.current = displayRegion
  const [shellMode, setShellMode] = useState(false)
  const [dockEnabled, setEnabled] = useState(false)
  const enabled = shellMode || dockEnabled
  const [pinnedApps, setPinnedApps] = useState<DockAppTarget[]>([])
  const [appearance, setAppearance] = useState<DockAppearance>(DOCK_DEFAULT_APPEARANCE)
  const [hidePreference, setHideTaskbar] = useState(true)
  const hideTaskbar = shellMode || hidePreference
  const [taskbarActive, setTaskbarActive] = useState(false)
  const [nativeTray, setNativeTray] = useState(false)
  const [trayError, setTrayError] = useState('')
  const [overlap, setOverlap] = useState<{ token: number; menu: boolean } | null>(null)
  useEffect(() => {
    if (!nativeTray) {
      setOverlap(null)
      return
    }
    const subscription = listen<[number, boolean, boolean]>('dock-tray-overlap', ({ payload }) => {
      const [token, open, menu] = payload
      setOverlap(old => open ? { token, menu } : old?.token === token ? null : old)
    })
    return () => { void subscription.then(off => off()).catch(error => log.debug('tray events failed', error)) }
  }, [nativeTray])
  useEffect(() => {
    if (!taskbarActive) {
      setNativeTray(false)
      return
    }
    let current = true
    void trayApi.setNative().then(enabled => {
      if (current) setNativeTray(enabled)
    }).catch(error => {
      if (current) setTrayError(String(error))
    })
    return () => { current = false }
  }, [taskbarActive])
  const [resolvedPaths, setResolvedPaths] = useState<Record<string, string | null>>({})
  const [windows, setWindows] = useState<DockWindowItem[]>([])
  const [screenState, setScreenState] = useState<DockScreenState>({ fullscreen: false, maximized: false })
  const [nearEdge, setNearEdge] = useState(false)
  const [hoveringDock, setHoveringDock] = useState(false)
  const [peek, setPeek] = useState(false)
  const [sidePeek, setSidePeek] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [controlCenterOpen, setControlCenterOpen] = useState(false)
  const [barsFailure, setBarsFailure] = useState('')
  const [previewKey, setPreviewKey] = useState<string | null>(null)
  const [previewAnchor, setPreviewAnchor] = useState<number | null>(null)
  const dockRef = useRef<HTMLDivElement | null>(null)
  const [clockOpen, setClockOpen] = useState(false)
  const [panel, setPanel] = useState<'start' | 'search' | null>(null)
  const [section, setSection] = useState('首页')
  const [results, setResults] = useState<SpotlightItem[]>([])
  const [active, setActive] = useState(0)
  const [message, setMessage] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const startButtonRef = useRef<HTMLButtonElement>(null)
  const searchButtonRef = useRef<HTMLButtonElement>(null)
  const lastTriggerRef = useRef<'start' | 'search'>('search')
  const searchBox = useRef<HTMLDivElement>(null)
  const anchorRef = useRef<HTMLDivElement>(null)
  const [fieldWidth, setFieldWidth] = useState<number>()
  const fromStart = useRef(false)
  const [recent, setRecent] = useState<SpotlightItem[]>([])
  const [resultGroup, setResultGroup] = useState('')
  const panelOpen = panel !== null
  React.useLayoutEffect(() => {
    if (!panelOpen) return
    const anchor = anchorRef.current
    const system = anchor?.closest('.ai-dock-drop--system')
    if (!anchor || !system) return
    const measure = () => {
      const style = getComputedStyle(system)
      const right = system.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth)
      setFieldWidth(Math.max(0, Math.floor(right - anchor.getBoundingClientRect().left)))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(system)
    observer.observe(anchor)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [panelOpen])
  const [apps, setApps] = useState<DockAppTarget[]>([])
  const [query, setQuery] = useState('')
  const [appState, setAppState] = useState<'loading' | 'error' | 'ready'>('loading')
  useEffect(() => {
    onEnabledChange?.(supported && enabled)
  }, [supported, enabled, onEnabledChange])
  useEffect(() => {
    if (!panelOpen) return
    // Click-through desktop clicks bypass the popover's document pointer events.
    const dismiss = () => setPanel(null)
    window.addEventListener('blur', dismiss)
    void getCurrentWindow().setFocus().catch(() => {})
    let current = true
    setAppState('loading')
    dockApi.listApps().then((items) => {
      if (!current) return
      setApps(items)
      setAppState('ready')
    }).catch(() => {
      if (current) setAppState('error')
    })
    return () => {
      current = false
      window.removeEventListener('blur', dismiss)
    }
  }, [panelOpen])

  const catalog = useMemo(() => {
    const pinned = new Set(pinnedApps.map(app => app.id))
    return [...pinnedApps, ...apps.filter(app => !pinned.has(app.id))]
  }, [apps, pinnedApps])
  const matches = useMemo(() => {
    if (section === '已固定') return pinnedApps
    if (section === '所有应用') return apps.length ? apps : catalog
    if (section === '常用') return catalog.filter(app => app.usageSecs)
      .sort((a, b) => (b.usageSecs ?? 0) - (a.usageSecs ?? 0))
    return catalog.slice(0, 12)
  }, [section, catalog, pinnedApps, apps])

  const searching = panel === 'search' && !!query.trim()
  const hits = useMemo(() => resultGroup ? results.filter(item => item.group === resultGroup) : results,
    [results, resultGroup])
  // 侧栏布局：搜索输入位于 Popover 内，打开搜索后聚焦
  useEffect(() => {
    if (!isSide || panel !== 'search') return
    const frame = requestAnimationFrame(() => searchRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [isSide, panel])
  useEffect(() => {
    if (panel !== 'search' || !query.trim()) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void invoke<SpotlightItem[]>('spotlight_query', { query: query.trim() }).then(items => {
        if (cancelled) return
        setResults(items)
        setMessage(items.length ? '' : '没有匹配的结果')
      }).catch(() => {
        if (!cancelled) setMessage('搜索失败，请重试')
      })
    }, 120)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [panel, query])
  useEffect(() => {
    if (!panel) return
    document.getElementById('dock-hit-' + active)?.scrollIntoView({ block: 'nearest' })
    refreshRegions()
  }, [panel, active, hits, message, section])
  const [status, setStatus] = useState<DockStatusSnapshot | null>(null)
  const [monitor, setMonitor] = useState<DockOverlayMonitor | null>(null)
  const monitorRef = useRef<DockOverlayMonitor | null>(null)
  const sideAppliedRef = useRef(false)
  const closeTimerRef = useRef<number | null>(null)

  useEffect(() => {
    setSupported(isDockSupportedEnv())
    if (isDockSupportedEnv()) void dockApi.shellMode().then(setShellMode).catch(() => {})
  }, [])

  useEffect(() => {
    if (!shellMode) return
    const events = [
      listen('desktop://open-files', () => {
        void WindowAPI.open('files').catch(error => log.warn('open files failed', error))
      }),
      listen('desktop://show-desktop', () => {
        void dockApi.showDesktop().catch(error => log.warn('show desktop failed', error))
      }),
    ]
    return () => {
      for (const event of events) void event.then(stop => stop()).catch(() => {})
    }
  }, [shellMode])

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
        if (!cancelled) setWindows(previous => mergeWindows(previous, list))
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

  // --- 轮询系统状态（输入法 / 网络 / 音量 / 电池） ---
  const refreshStatus = useCallback(() => {
    dockApi
      .statusSnapshot()
      .then((next) => setStatus(next))
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!supported || !enabled) return
    refreshStatus()
    const timer = window.setInterval(refreshStatus, POLL_STATUS_MS)
    return () => window.clearInterval(timer)
  }, [supported, enabled, refreshStatus])

  // --- overlay 所在显示器工作区：bottom 偏移避开系统任务栏（多屏/DPI 感知） ---
  const refreshMonitor = useCallback(() => {
    dockApi
      .overlayMonitor()
      .then((next: DockOverlayMonitor | null) => {
        if (!next) return
        monitorRef.current = next
        setMonitor(next)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!supported || !enabled) return
    refreshMonitor()
    window.addEventListener('resize', refreshMonitor)
    return () => window.removeEventListener('resize', refreshMonitor)
  }, [supported, enabled, refreshMonitor])

  // --- 系统栏变更串行队列：side 释放 / side 应用 / legacy 接管严格按提交顺序串行完成 ---
  const barsSeqRef = useRef(0)
  const enqueueBars = useMemo(() => createSerialQueue(), [])

  // --- side 布局系统栏：单点应用接管 + 常驻预留（legacy 走下方旧命令） ---
  const foreground = foregroundState(screenState)
  const sideActive = supported && enabled && isSide && layoutReady
  const hasRegion = displayRegion !== null
  const primaryMonitor = displayRegion?.primary ?? false
  const releaseSystemBars = useCallback(() => {
    if (!sideAppliedRef.current) return
    sideAppliedRef.current = false
    barsSeqRef.current += 1
    void enqueueBars(() =>
      dockApi.applySystemBars({ takeover: false, reserve: null, monitorId: null, foreground: 'normal' })
    ).catch((error) => log.debug('release system bars failed', { error: String(error) }))
  }, [enqueueBars])

  useEffect(() => {
    if (!supported) return
    if (!sideActive) {
      releaseSystemBars()
      return
    }
    const request = buildSystemBarsRequest({
      layout: layoutRef.current,
      enabled: true,
      takeover: hideTaskbar,
      foreground,
      hasRegion,
      primary: primaryMonitor,
    })
    sideAppliedRef.current = true
    const seq = ++barsSeqRef.current
    void enqueueBars(() => dockApi.applySystemBars(request))
      .then((state) => {
        if (barsSeqRef.current !== seq) return
        setBarsFailure(state.failure ?? '')
        if (state.failure) log.warn('system bars apply failed', { failure: state.failure })
      })
      .catch((error) => {
        if (barsSeqRef.current !== seq) return
        setBarsFailure('apply-failed')
        log.debug('apply system bars failed', { error: String(error) })
      })
  }, [supported, sideActive, releaseSystemBars, enqueueBars, hideTaskbar, layoutPref, foreground, hasRegion, primaryMonitor])

  useEffect(() => () => releaseSystemBars(), [releaseSystemBars])

  // --- 系统任务栏接管 / 还原（legacy）：Dock 贴底替代任务栏（保存原状态，退出/关闭/崩溃兜底恢复） ---
  useEffect(() => {
    if (!supported || isSide || !layoutReady) return
    const shouldHide = enabled && hideTaskbar
    const seq = ++barsSeqRef.current
    void enqueueBars(() => dockApi.setTaskbarHidden(shouldHide))
      .then((active) => {
        if (barsSeqRef.current !== seq) return
        setTaskbarActive(active)
        // 任务栏接管会改变工作区（释放 48px 预留），稍后重取显示器几何
        window.setTimeout(refreshMonitor, 250)
        window.setTimeout(refreshMonitor, 900)
      })
      .catch((error) => {
        if (barsSeqRef.current !== seq) return
        setTaskbarActive(false)
        log.debug('set taskbar hidden failed', { error: String(error) })
      })
    return () => {
      if (shouldHide) {
        void enqueueBars(() => dockApi.setTaskbarHidden(false))
          .then(() => setTaskbarActive(false))
          .catch(() => {})
      }
    }
  }, [supported, isSide, layoutReady, enabled, hideTaskbar, refreshMonitor, enqueueBars])

  // --- 全局鼠标位置（overlay 线程 30Hz 广播）：触边唤出判定（含另一轴与实际屏幕校验） ---
  useEffect(() => {
    if (!supported || !enabled) return
    let disposed = false
    let lastNear = false
    let unlisten: (() => void) | null = null
    listen<{ x: number; y: number }>('global_pointer', (event) => {
      if (disposed) return
      const pref = layoutRef.current
      let near = false
      if (pref.layout === 'side') {
        const region = regionRef.current
        if (region) near = isPointerAtRevealEdge(event.payload, region.bounds, region.scaleFactor, pref.edge)
      } else {
        const current = monitorRef.current
        if (current) near = isPointerAtRevealEdge(event.payload, current, current.scaleFactor || 1, 'bottom')
      }
      if (near !== lastNear) {
        lastNear = near
        setNearEdge(near)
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

  // 控制中心开关状态：打开时保持侧栏可见
  useEffect(() => {
    const onState = (event: Event) => {
      setControlCenterOpen(Boolean((event as CustomEvent<boolean>).detail))
    }
    window.addEventListener('ai00-control-center-state', onState)
    return () => window.removeEventListener('ai00-control-center-state', onState)
  }, [])

  // side 布局：仅应用区滚动；开始/搜索与系统区固定，隐藏时 inert
  const autoHide = screenState.fullscreen || (appearance.autoHide && screenState.maximized)
  const sideAutoHidden = isSide && isSidebarAutoHidden(layoutPref.mode, foreground)
  const sideHeld = hoveringDock || previewKey !== null || clockOpen || panelOpen || menuOpen || controlCenterOpen
  const sideVisible = supported && enabled && (!sideAutoHidden || sidePeek)
  const visible = isSide
    ? sideVisible
    : supported && enabled && (!autoHide || peek || hoveringDock || previewKey !== null || clockOpen || panel !== null)

  // Dock 距屏幕底边的距离（legacy）：
  // - 隐藏系统任务栏时底梁直接贴底；
  // - 保留系统任务栏时按工作区底边避让。
  const dockBottom = useMemo(() => {
    if (!monitor || (enabled && hideTaskbar && taskbarActive)) return 0
    const taskbarPhysical = Math.max(0, monitor.y + monitor.height - (monitor.workY + monitor.workHeight))
    const scale = monitor.scaleFactor || window.devicePixelRatio || 1
    return Math.round(taskbarPhysical / scale)
  }, [monitor, enabled, hideTaskbar, taskbarActive])

  // 自动隐身（legacy）：贴底 / 悬停 Dock 才探出；离开后延迟收回
  useEffect(() => {
    if (isSide) return
    if (!autoHide) {
      setPeek(false)
      return
    }
    if (nearEdge || hoveringDock || previewKey !== null || clockOpen) {
      setPeek(true)
      return
    }
    const timer = window.setTimeout(() => setPeek(false), 350)
    return () => window.clearTimeout(timer)
  }, [isSide, autoHide, nearEdge, hoveringDock, previewKey, clockOpen])

  // 自动隐身（side）：贴边 / 悬停 / 浮层打开时探出；离开后延迟收回
  useEffect(() => {
    if (!isSide) return
    if (!sideAutoHidden) {
      setSidePeek(false)
      return
    }
    if (nearEdge || sideHeld) {
      setSidePeek(true)
      return
    }
    const timer = window.setTimeout(() => setSidePeek(false), 350)
    return () => window.clearTimeout(timer)
  }, [isSide, sideAutoHidden, nearEdge, sideHeld])

  // 隐藏时收起浮层
  useEffect(() => {
    if (!visible) {
      setPanel(null)
      setPreviewKey(null)
      setClockOpen(false)
    }
  }, [visible])

  // 命中区变化后让 Rust 侧立刻重算穿透
  useEffect(() => {
    if (!supported) return
    refreshRegions()
  }, [supported, visible, previewKey, clockOpen, windows, pinnedApps, panel, appState, query, isSide, layoutPref.edge, displayRegion?.revision])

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
        if (layoutRef.current.layout === 'side') {
          // 侧栏布局：预览向屏内展开，纵向对齐悬停图标并夹在侧栏高度内
          const assumed = 240
          const centered = iconRect.top - dockRect.top + iconRect.height / 2 - assumed / 2
          const maxTop = Math.max(0, dockRect.height - assumed)
          setPreviewAnchor(Math.max(0, Math.min(Math.round(centered), maxTop)))
          return
        }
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
      .then(list => setWindows(previous => mergeWindows(previous, list)))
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
        .catch((error) => {
          log.warn('activate failed', { error: String(error) })
          refreshNow()
        })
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

  const groups = useMemo(
    () => buildGroups(windows, pinnedApps, resolvedPaths),
    [windows, pinnedApps, resolvedPaths]
  )
  const previewGroup = previewKey ? groups.find((group) => group.key === previewKey) ?? null : null

  const handleLaunch = useCallback(
    (target: DockAppTarget) => {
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
      // 多窗口优先恢复最小化的成员；没有最小化成员再按稳定顺序轮换。
      const fgIndex = group.windows.findIndex((win) => win.isForeground)
      const next = group.windows.find(win => win.isMinimized) ?? group.windows[(fgIndex + 1) % group.windows.length]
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

  // ---- 水滴任务栏系统入口 ----
  const changePanel = (next: typeof panel) => {
    clearCloseTimer()
    setPreviewKey(null)
    setClockOpen(false)
    setQuery('')
    setResults([])
    setMessage('')
    setActive(0)
    fromStart.current = next === 'start'
    if (next) lastTriggerRef.current = next
    if (next) setSection('首页')
    setPanel(next)
    if (next) requestAnimationFrame(() => searchRef.current?.focus())
  }

  const runHit = async (item: SpotlightItem) => {
    if (!await executeSpotlight(item)) {
      setMessage('无法打开该结果')
      return
    }
    setRecent(previous => [item, ...previous.filter(hit => hit.id !== item.id)].slice(0, 5))
    changePanel(null)
  }

  const handleTaskView = useCallback(() => {
    clearCloseTimer()
    setPreviewKey(null)
    void dockApi
      .openTaskView()
      .catch((error) => log.debug('open task view failed', { error: String(error) }))
  }, [clearCloseTimer])

  const handleOpenControlCenter = useCallback(() => {
    window.dispatchEvent(new CustomEvent('ai00-control-center', { detail: 'audio' }))
  }, [])

  const handleToggleIme = useCallback(() => {
    void dockApi
      .toggleIme()
      .then(() => window.setTimeout(refreshStatus, 350))
      .catch((error) => log.debug('toggle ime failed', { error: String(error) }))
  }, [refreshStatus])

  const handleNotifications = useCallback(() => {
    void dockApi
      .openNotifications()
      .catch((error) => log.debug('open notifications failed', { error: String(error) }))
  }, [])

  const handleShowDesktop = useCallback(() => {
    void dockApi
      .showDesktop()
      .catch((error) => log.debug('show desktop failed', { error: String(error) }))
  }, [])

  const handleRestoreTaskbar = useCallback(() => {
    setHideTaskbar(false)
    void dockApi.setPref(DOCK_PREF_KEYS.hideTaskbar, '0').catch(() => {})
    void dockApi
      .setTaskbarHidden(false)
      .then(() => {
        setTaskbarActive(false)
        window.setTimeout(refreshMonitor, 300)
      })
      .catch(() => {})
  }, [refreshMonitor])

  const openSystemManager = () => {
    changePanel(null)
    void WindowAPI.open('system-manager').catch(error => log.warn('open system manager failed', error))
  }

  const openSoftware = () => {
    changePanel(null)
    void WindowAPI.open('software').catch(error => log.warn('open software manager failed', error))
  }

  const handleOpenTaskManager = useCallback(() => {
    void dockApi
      .openTaskManager()
      .catch((error) => log.debug('open task manager failed', { error: String(error) }))
  }, [])

  if (!supported || !enabled || !layoutReady) return null

  const ime = status?.ime || 'en'
  const imeLabel = IME_LABELS[ime] ?? Array.from(ime.replace(/^(微软|Microsoft\s*)/i, '') || ime).slice(0, 2).join('')
  const imeTitle = IME_LABELS[ime] ? t('dock.ime', { defaultValue: 'Input method' }) : ime
  const batteryPercent = status?.batteryPercent ?? null
  const volumeTitle =
    status?.volume !== null && status?.volume !== undefined
      ? `${t('dock.volume', { defaultValue: 'Volume' })} ${Math.round(status.volume * 100)}% · 滚轮调节 · 右键静音`
      : t('dock.volume', { defaultValue: 'Volume' })
  const dropHit = visible ? ' no-penetrate' : ''

  const renderSearchInput = () => (
    <input ref={searchRef} value={query} aria-label="搜索应用、文件和设置"
      placeholder="搜索应用、文件和设置" autoComplete="off"
      role="combobox" aria-expanded={searching} aria-controls={searching ? 'dock-hits' : undefined}
      aria-activedescendant={panel === 'search' && hits[active] ? 'dock-hit-' + active : undefined}
      onChange={event => {
        const value = event.target.value
        setQuery(value)
        setResultGroup('')
        setResults([])
        setMessage(value.trim() ? '正在搜索…' : '')
        setActive(0)
        setPanel(!value && fromStart.current ? 'start' : 'search')
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || panel !== 'search') return
        if (event.key === 'Enter' && hits[active]) {
          event.preventDefault()
          void runHit(hits[active])
        } else if (hits.length && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          event.preventDefault()
          setActive(index => (index + (event.key === 'ArrowUp' ? 1 : -1) + hits.length) % hits.length)
        }
      }} />
  )

  const renderLauncherContent = () => (!searching ? <>
    <nav>
      <header><BrandMark variant="seal" size={22} /><strong>Ai00-X</strong></header>
      {['首页', '已固定', '所有应用', '常用'].map((name, index) => {
        const Icon = [AppWindow, Pin, Layers, Activity][index]
        return <button key={name} aria-pressed={section === name} onClick={() => {
          setSection(name)
          searchRef.current?.focus()
        }}><Icon size={16} />{name}</button>
      })}
      <button onClick={() => { changePanel(null); void WindowAPI.open('files').catch(error => log.warn('open files failed', error)) }}>文件</button>
      <button onClick={openSystemManager}>任务管理器</button>
      <button onClick={openSoftware}>软件管理</button>
      <button onClick={() => { changePanel(null); void WindowAPI.open('workbench').catch(error => log.debug('open workbench failed', error)) }}>工作台</button>
      <button onClick={() => { changePanel(null); handleOpenControlCenter() }}>控制中心</button>
      <button onClick={() => { changePanel(null); void dockApi.openStart().catch(error => log.debug('open start failed', error)) }}>Windows 开始</button>
    </nav>
    <section>
      <header><strong>{section === '首页' ? '快捷启动' : section}</strong>
        {panel === 'start' && <button onClick={() => changePanel('search')}><Search size={16} />直接输入搜索</button>}
      </header>
      <div className="ai-dock-grid" key={section}>
        {matches.map(app => {
          const pinned = pinnedApps.some(item => item.id === app.id)
          return <div key={app.id}>
            <button title={app.label} onClick={() => { handleLaunch(app); changePanel(null) }}>
              <AppIconView name={app.label} path={app.path} className="ai-dock__icon" />
              <span>{app.label}</span>
            </button>
            <button aria-label={(pinned ? '取消固定 ' : '固定到任务栏 ') + app.label}
              onClick={() => persistPinned(pinned ? pinnedApps.filter(item => item.id !== app.id) : [...pinnedApps, app])}>
              {pinned ? <PinOff size={14} /> : <Pin size={14} />}
            </button>
          </div>
        })}
      </div>
      {!matches.length && (appState === 'loading' ? '正在读取应用…' : appState === 'error' ? '应用列表读取失败，请重新打开' : '暂无应用')}
      {section === '首页' && recent.length > 0 && <>
        <header>最近打开</header>
        {recent.map(item => <button key={item.id} className="ai-dock-recent" onClick={() => void runHit(item)}>
          <ItemIcon item={item} /><span>{item.title}</span>
        </button>)}
      </>}
    </section>
  </> : <>
    <nav aria-label="搜索分类">
      <header><BrandMark variant="seal" size={22} /><strong>Ai00-X</strong></header>
      {Object.entries({ '': '全部', app: '应用', file: '文件', window: '窗口', setting: '设置', calc: '计算', web: '网页' })
        .map(([group, label]) => <button key={group} aria-pressed={resultGroup === group}
          disabled={!!group && !results.some(item => item.group === group)}
          onClick={() => {
            setResultGroup(group)
            setActive(0)
            searchRef.current?.focus()
          }}>{label}</button>)}
    </nav>
    <section className="ai-dock-results">
      <header>搜索结果<small>↑ ↓ 选择{'　'}↵ 打开</small></header>
      {message && <span role="status">{message}</span>}
      <div role="listbox" id="dock-hits">
        {hits.map((item, index) => (
          <button key={item.id} id={'dock-hit-' + index} role="option" aria-selected={active === index}
            title={item.subtitle} onMouseDown={event => event.preventDefault()} onClick={() => void runHit(item)}>
            <ItemIcon item={item} /><span>{item.title}</span>
            <small>{index === 0 ? '最佳匹配' : item.subtitle}</small>
          </button>
        ))}
      </div>
    </section>
  </>)

  const renderAppGroups = () => (<>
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
        <ContextMenuContent className="ai-dock__menu no-penetrate" collisionPadding={12}>
          {group.pinned ? (
            <ContextMenuItem onSelect={() => unpinGroup(group)}>
              <PinOff aria-hidden="true" className="ai-dock__menu-icon" />
              {t('dock.unpin', { defaultValue: 'Remove from Dock' })}
            </ContextMenuItem>
          ) : (
            <ContextMenuItem disabled={!group.exePath} onSelect={() => pinGroup(group)}>
              <Pin aria-hidden="true" className="ai-dock__menu-icon" />
              {t('dock.pin', { defaultValue: 'Pin to Dock' })}
            </ContextMenuItem>
          )}
          {group.windows.length > 0 && (
            <>
              <ContextMenuSeparator />
              {group.windows.length > 1 && (
                <ContextMenuItem onSelect={() => minimizeGroup(group)}>
                  <Minus aria-hidden="true" className="ai-dock__menu-icon" />
                  {t('dock.minimizeAll', { defaultValue: 'Minimize all' })}
                </ContextMenuItem>
              )}
              <ContextMenuItem onSelect={() => closeGroup(group)}>
                <X aria-hidden="true" className="ai-dock__menu-icon" />
                {t('dock.closeAll', { defaultValue: 'Close all' })}
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
    ))}
    {groups.length === 0 && (
      <span className="ai-dock__empty">
        {t('dock.empty', { defaultValue: 'No running apps' })}
      </span>
    )}
  </>)

  const renderToolButtons = () => (<>
    <button
      type="button"
      className="ai-dock__btn"
      title={t('dock.desktopSettings')}
      aria-label={t('dock.desktopSettings')}
      onClick={() => { changePanel(null); void openDesktopSettings().catch(error => log.warn('Open desktop settings failed', error)) }}
    >
      <Settings aria-hidden="true" />
    </button>
    <div className="ai-dock__tools" role="group" aria-label="Ai00-X 工具">
      <ToolsActivity placement="dock" />
    </div>
    <button
      type="button"
      className="ai-dock__btn ai-dock__taskview"
      title={t('dock.taskView', { defaultValue: 'Task view' })}
      aria-label={t('dock.taskView', { defaultValue: 'Task view' })}
      onClick={handleTaskView}
    >
      <Layers aria-hidden="true" />
    </button>
  </>)

  const renderStatusItems = (active: boolean) => (<>
    <TrayIcons key={String(nativeTray)} native={nativeTray} active={active} />
    <button
      type="button"
      className="ai-dock__btn ai-dock__ime"
      title={imeTitle}
      aria-label={imeTitle}
      onMouseDown={event => event.preventDefault()}
      onClick={handleToggleIme}
    >
      {imeLabel}
    </button>
    {status?.wifiSupported !== false && (
      <button
        type="button"
        className={`ai-dock__btn ai-dock__status-icon${status?.wifiConnected === false ? ' is-off' : ''}`}
        title={t('dock.wifi', { defaultValue: 'Network' })}
        aria-label={t('dock.wifi', { defaultValue: 'Network' })}
        onClick={() => window.dispatchEvent(new CustomEvent('ai00-control-center', { detail: 'wifi' }))}
      >
        <Wifi aria-hidden="true" />
      </button>
    )}
    <button
      type="button"
      className="ai-dock__btn ai-dock__status-icon"
      title={volumeTitle}
      aria-label={volumeTitle}
      onClick={handleOpenControlCenter}
      onWheel={event => {
        if (!event.deltaY || status?.volume == null) return
        const level = Math.max(0, Math.min(1, status.volume - Math.sign(event.deltaY) * 0.02))
        setStatus({ ...status, volume: level, muted: level > 0 ? false : status.muted })
        void invoke('control_center_set_volume', { level }).catch(refreshStatus)
      }}
      onContextMenu={event => {
        event.preventDefault()
        event.stopPropagation()
        void invoke('control_center_set_mute', { muted: !status?.muted }).then(refreshStatus).catch(refreshStatus)
      }}
    >
      {status?.muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
    </button>
    {batteryPercent !== null && (
      <span
        className="ai-dock__battery"
        title={`${t('dock.battery', { defaultValue: 'Battery' })} ${batteryPercent}%`}
      >
        {status?.batteryCharging ? (
          <BatteryCharging aria-hidden="true" />
        ) : (
          <Battery aria-hidden="true" />
        )}
        <span className="ai-dock__battery-percent">{batteryPercent}%</span>
      </span>
    )}
    <span className="ai-dock__status-sep" aria-hidden="true" />
    <DockClock open={clockOpen} onOpenChange={setClockOpen} />
    <button
      type="button"
      className="ai-dock__btn ai-dock__status-icon"
      title={t('dock.notifications', { defaultValue: 'Notifications' })}
      aria-label={t('dock.notifications', { defaultValue: 'Notifications' })}
      onClick={handleNotifications}
    >
      <Bell aria-hidden="true" />
    </button>
    <button
      type="button"
      className="ai-dock__showdesktop"
      title={t('dock.showDesktop', { defaultValue: 'Show desktop' })}
      aria-label={t('dock.showDesktop', { defaultValue: 'Show desktop' })}
      onClick={handleShowDesktop}
    />
  </>)

  const renderPreview = (className = 'ai-dock__preview no-penetrate', style?: React.CSSProperties) => {
    if (!previewGroup || !visible) return null
    return (
      <div
        className={className}
        style={style ?? (previewAnchor !== null ? { left: previewAnchor } : undefined)}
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
                  <span className="ai-dock__preview-name">
                    {win.title || previewGroup.displayName}
                  </span>
                  {win.isMinimized && (
                    <span className="ai-dock__preview-tag">
                      {t('dock.minimized', { defaultValue: 'Minimized' })}
                    </span>
                  )}
                </button>
                <div className="ai-dock__preview-actions">
                  <button
                    type="button"
                    className="ai-dock__preview-btn"
                    title={t('dock.minimize', { defaultValue: 'Minimize' })}
                    onClick={() => handleMinimize(win.hwnd)}
                  >
                    <Minus aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="ai-dock__preview-btn ai-dock__preview-btn--close"
                    title={t('dock.close', { defaultValue: 'Close' })}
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
    )
  }

  const renderRootMenuContent = () => (
    <ContextMenuContent className="ai-dock__menu no-penetrate" collisionPadding={12}>
      <ContextMenuItem onSelect={openSystemManager}>
        <Activity aria-hidden="true" className="ai-dock__menu-icon" />
        Ai00-X 任务管理器
      </ContextMenuItem>
      <ContextMenuItem onSelect={openSoftware}>
        <Package aria-hidden="true" className="ai-dock__menu-icon" />
        软件管理
      </ContextMenuItem>
      <ContextMenuItem onSelect={handleOpenTaskManager}>
        <Activity aria-hidden="true" className="ai-dock__menu-icon" />
        Windows {t('dock.taskManager', { defaultValue: 'Task Manager' })}
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => {
          void openDesktopSettings('taskbar').catch(error => log.warn('Open taskbar settings failed', error))
        }}
      >
        <SlidersHorizontal aria-hidden="true" className="ai-dock__menu-icon" />
        {t('dock.taskbarSettings', { defaultValue: 'Taskbar settings' })}
      </ContextMenuItem>
      <ContextMenuSeparator />
      {taskbarActive && !shellMode && (
        <ContextMenuItem onSelect={() => {
          setTrayError('')
          void trayApi.setNative(!nativeTray).then(() => setNativeTray(!nativeTray))
            .catch(error => setTrayError(String(error)))
        }}>
          {nativeTray ? '切回兼容托盘' : '启用原生托盘（试用）'}
        </ContextMenuItem>
      )}
      {trayError && <ContextMenuItem disabled>{trayError}</ContextMenuItem>}
      {!shellMode && <ContextMenuItem onSelect={handleRestoreTaskbar}>
        <PinOff aria-hidden="true" className="ai-dock__menu-icon" />
        {t('dock.restoreTaskbar', { defaultValue: 'Restore Windows taskbar' })}
      </ContextMenuItem>}
    </ContextMenuContent>
  )

  // ---- side 布局：竖向侧栏（规范 §10.0） ----
  // Esc / 点击外部关闭启动器后，把焦点归还到打开它的触发按钮（规范 §10.7 / T11）
  const restoreTriggerFocus = () => {
    const target = lastTriggerRef.current === 'start' ? startButtonRef.current : searchButtonRef.current
    target?.focus()
  }

  if (isSide) {
    const edge = layoutPref.edge
    const rect = sidebarRectFromRegion(displayRegion, edge, {
      width: typeof window === 'undefined' ? 0 : window.innerWidth,
      height: typeof window === 'undefined' ? 0 : window.innerHeight,
    })
    const sideDropHit = visible ? ' no-penetrate' : ''
    const popSide = edge === 'left' ? 'right' : 'left'
    const previewTop = previewAnchor ?? 0
    const previewMaxHeight = Math.max(120, rect.height - previewTop)
    return (
      <ContextMenu onOpenChange={setMenuOpen}>
        <ContextMenuTrigger asChild>
          <div
            ref={dockRef}
            className={`ai-dock ai-dock--side ai-dock--${edge}${visible ? '' : ' ai-dock--side-hidden'}`}
            style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
            role="toolbar"
            aria-orientation="vertical"
            aria-label={t('dock.label', { defaultValue: 'Dock' })}
            data-edge={edge}
            data-icon-scale={appearance.iconScale}
            inert={!visible}
            onKeyDown={event => {
              if (event.key === 'Escape' && previewKey !== null) {
                event.stopPropagation()
                setPreviewKey(null)
              }
            }}
            onMouseEnter={() => setHoveringDock(true)}
            onMouseLeave={() => {
              setHoveringDock(false)
              if (previewKey !== null) scheduleClosePreview()
            }}
          >
            {/* 1 开始与搜索 */}
            <div className={`ai-dock-side__section ai-dock-side__top${sideDropHit}`}>
              <Popover open={panelOpen} onOpenChange={open => { if (!open) changePanel(null) }}>
                <div className="ai-dock-launcher ai-dock-launcher--side" ref={searchBox} data-panel={panel}>
                  <button type="button" ref={startButtonRef} className="ai-dock__btn ai-dock__start" title="Ai00-X 开始" aria-label="Ai00-X 开始"
                    aria-expanded={panel === 'start'} onClick={() => changePanel(panel === 'start' ? null : 'start')}>
                    <DockAvatar />
                  </button>
                  <PopoverAnchor asChild>
                    <div className="ai-dock-anchor" ref={anchorRef}>
                      <button type="button" ref={searchButtonRef} className="ai-dock__search" aria-expanded={panel === 'search'}
                        aria-label={t('dock.search')} onClick={() => changePanel('search')}>
                        <Search aria-hidden="true" />
                        <span className="ai-dock__search-label">{t('dock.search')}</span>
                      </button>
                    </div>
                  </PopoverAnchor>
                </div>
                <PopoverContent side={popSide} align="start" sideOffset={12} collisionPadding={12}
                  style={panel === 'search' ? { width: 'min(34rem, calc(100vw - 5rem))' } : undefined}
                  onOpenAutoFocus={event => { event.preventDefault(); searchRef.current?.focus() }}
                  onCloseAutoFocus={event => { event.preventDefault(); restoreTriggerFocus() }}
                  onInteractOutside={event => {
                    if (searchBox.current?.contains(event.target as Node)) event.preventDefault()
                  }}
                  className="ai-dock-panel ai-dock-panel--side no-penetrate" data-panel={panel} aria-label="Ai00-X 启动器">
                  {panel === 'search' && (
                    <div className="ai-dock-side-search">
                      <Search size={18} />
                      {renderSearchInput()}
                    </div>
                  )}
                  {renderLauncherContent()}
                </PopoverContent>
              </Popover>
            </div>

            {/* 2 固定与运行应用：仅此区纵向滚动 */}
            <div className={`ai-dock__items ai-dock-side__apps${sideDropHit}`} onScroll={() => setPreviewKey(null)}>
              {renderAppGroups()}
            </div>

            {/* 3 工具与系统区：固定不滚动 */}
            <div className={`ai-dock-side__section ai-dock-side__system${sideDropHit}`}>
              {renderToolButtons()}
              {renderStatusItems(visible)}
              {barsFailure && (
                <span className="ai-dock-side__hint" role="status" title={barsFailure} aria-label={barsFailure}>
                  <TriangleAlert aria-hidden="true" />
                </span>
              )}
            </div>

            {renderPreview(
              'ai-dock__preview ai-dock__preview--side no-penetrate',
              { top: previewTop, maxHeight: previewMaxHeight }
            )}
          </div>
        </ContextMenuTrigger>
        {renderRootMenuContent()}
      </ContextMenu>
    )
  }

  return (
    <ContextMenu onOpenChange={setMenuOpen}>
      <ContextMenuTrigger asChild>
        <div
          ref={dockRef}
          className={`ai-dock${visible ? '' : ' ai-dock--hidden'}`}
          style={{ bottom: dockBottom }}
          role="toolbar"
          aria-label={t('dock.label', { defaultValue: 'Dock' })}
          data-icon-scale={appearance.iconScale}
          onKeyDown={event => {
            if (event.key === 'Escape' && previewKey !== null) {
              event.stopPropagation()
              setPreviewKey(null)
            }
          }}
          onWheel={(event) => {
            if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY) return
            const strip = (event.target as Element).closest<HTMLElement>('.ai-dock__items, .ai-dock__tray')
            if (!strip || strip.scrollWidth <= strip.clientWidth) return
            const step = strip.classList.contains('ai-dock__tray')
              ? Math.min(strip.clientWidth, (strip.firstElementChild?.clientWidth || strip.clientWidth) * 2)
              : strip.clientWidth
            strip.scrollLeft += event.deltaMode === 0
              ? Math.sign(event.deltaY) * Math.min(Math.abs(event.deltaY), step)
              : Math.sign(event.deltaY) * step
            setPreviewKey(null)
          }}
          onMouseEnter={() => setHoveringDock(true)}
          onMouseLeave={() => {
            setHoveringDock(false)
            // 离开 Dock 不立即关闭预览：留出延迟让鼠标能移动到上方预览浮层，
            // 进入预览时 onMouseEnter 会取消关闭计时器（修复预览在中路鼠标够不到即消失）。
            if (previewKey !== null) scheduleClosePreview()
          }}
        >
          {/* 1 开始 / 搜索 / Ai00-X 工具 / 任务视图 */}
          <div className={`ai-dock-drop ai-dock-drop--system${dropHit}`}>
            <span className="ai-dock-shell" aria-hidden="true" />
            <Popover open={panelOpen} onOpenChange={open => { if (!open) changePanel(null) }}>
              <div className="ai-dock-launcher" ref={searchBox} data-panel={panel}>
                <button type="button" ref={startButtonRef} className="ai-dock__btn ai-dock__start" title="Ai00-X 开始" aria-label="Ai00-X 开始"
                  aria-expanded={panel === 'start'} onClick={() => changePanel(panel === 'start' ? null : 'start')}>
                  <DockAvatar />
                </button>
                <PopoverAnchor asChild>
                  <div className="ai-dock-anchor" ref={anchorRef}>
                    <button type="button" ref={searchButtonRef} className="ai-dock__search" aria-expanded={panel === 'search'}
                      aria-label={t('dock.search')} onClick={() => changePanel('search')}>
                      <Search aria-hidden="true" />
                      <span className="ai-dock__search-label">{t('dock.search')}</span>
                    </button>
                    <div className="ai-dock-field" style={{ width: fieldWidth }} inert={!panelOpen}>
                      <Search size={18} />
                      {renderSearchInput()}
                    </div>
                  </div>
                </PopoverAnchor>
              </div>
              <PopoverContent side="top" align="start" sideOffset={18} collisionPadding={12}
                alignOffset={panel === 'start' ? -(anchorRef.current?.offsetLeft ?? 0) : 0}
                style={{ width: panel === 'search' ? fieldWidth : undefined }}
                onOpenAutoFocus={event => { event.preventDefault(); searchRef.current?.focus() }}
                onCloseAutoFocus={event => { event.preventDefault(); restoreTriggerFocus() }}
                onInteractOutside={event => {
                  if (searchBox.current?.contains(event.target as Node)) event.preventDefault()
                }}
                className="ai-dock-panel no-penetrate" data-panel={panel} aria-label="Ai00-X 启动器">
                {renderLauncherContent()}
              </PopoverContent>
            </Popover>
            {renderToolButtons()}
          </div>

          {/* 2 固定与运行窗口 */}
          <div className={`ai-dock-drop ai-dock-drop--apps${dropHit}`}>
            <span className="ai-dock-shell" aria-hidden="true" />
            <div className="ai-dock__items" onScroll={() => setPreviewKey(null)}>
              {renderAppGroups()}
            </div>
          </div>

          {/* 3 托盘和系统状态共享表面，只有程序图标可横向滚动 */}
          <div className={`ai-dock-drop ai-dock-drop--status${overlap?.menu ? '' : dropHit}`}
            data-covered={overlap ? (overlap.menu ? 'menu' : 'hover') : undefined}>
            <span className="ai-dock-shell" aria-hidden="true" />
            {renderStatusItems(visible)}
          </div>

          {renderPreview()}
        </div>
      </ContextMenuTrigger>
      {renderRootMenuContent()}
    </ContextMenu>
  )
}

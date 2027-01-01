/**
 * Dock 底栏（Windows 专属，挂在 overlay 窗口）。
 *
 * 参考 LucDock 的 DockWindow：
 * - 运行中应用按进程聚合，同应用多窗口显示角标；
 * - 悬停应用图标弹出毛玻璃窗口预览，可逐窗口切换 / 最小化 / 关闭；
 * - 前台全屏或最大化时自动隐身，鼠标贴屏幕底边轻唤出现；
 * - 位置避开系统任务栏（按工作区底边计算 bottom 偏移）。
 *
 * 命中区：容器与浮层都带 `.no-penetrate`，由 overlay 现有穿透线程按区域放行鼠标。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { LayoutGrid, Minus, Search, X } from 'lucide-react'
import { useI18n } from '@/infrastructure/i18n'
import { refreshRegions } from '@/infrastructure/overlay'
import { createLogger } from '@/shared/utils/logger'
import {
  dockApi,
  DOCK_PREF_KEYS,
  type DockAppTarget,
  type DockScreenState,
  type DockWindowItem,
} from './dockApi'
import './Dock.scss'

const log = createLogger('Dock')

const POLL_WINDOWS_MS = 1500
const POLL_STATE_MS = 2000
const PREVIEW_CLOSE_DELAY_MS = 160
/** 鼠标贴屏幕底边多少物理像素视为「唤出 Dock」。 */
const REVEAL_TAIL_PX = 10

interface DockAppGroup {
  key: string
  displayName: string
  exePath: string | null
  windows: DockWindowItem[]
  hasForeground: boolean
  hasMinimized: boolean
}

interface MonitorBrief {
  id: number
  x: number
  y: number
  width: number
  height: number
  isPrimary: boolean
  workX: number
  workY: number
  workWidth: number
  workHeight: number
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

function groupWindows(items: DockWindowItem[]): DockAppGroup[] {
  const groups = new Map<string, DockAppGroup>()
  for (const item of items) {
    const key = (item.exePath || item.processName || item.displayName || item.hwnd).toLowerCase()
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        displayName: item.displayName || item.processName || item.title,
        exePath: item.exePath,
        windows: [],
        hasForeground: false,
        hasMinimized: false,
      }
      groups.set(key, group)
    }
    group.windows.push(item)
    if (item.isForeground) group.hasForeground = true
    if (item.isMinimized) group.hasMinimized = true
  }
  return [...groups.values()]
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

export const Dock: React.FC = () => {
  const { t } = useI18n('tools')
  const [supported, setSupported] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [windows, setWindows] = useState<DockWindowItem[]>([])
  const [screenState, setScreenState] = useState<DockScreenState>({ fullscreen: false, maximized: false })
  const [nearBottom, setNearBottom] = useState(false)
  const [hoveringDock, setHoveringDock] = useState(false)
  const [peek, setPeek] = useState(false)
  const [previewKey, setPreviewKey] = useState<string | null>(null)
  const [launcherOpen, setLauncherOpen] = useState(false)
  const [apps, setApps] = useState<DockAppTarget[] | null>(null)
  const [query, setQuery] = useState('')
  const [bottomPx, setBottomPx] = useState(8)
  const monitorBottomRef = useRef(0)
  const closeTimerRef = useRef<number | null>(null)

  useEffect(() => {
    setSupported(isDockSupportedEnv())
  }, [])

  // --- 配置开关（默认 Windows 开启），监听设置页改动即时生效 ---
  useEffect(() => {
    if (!supported) return
    let disposed = false
    let unlisten: (() => void) | null = null
    const applyValue = (value: string | null) => {
      setEnabled(value === null ? true : value !== '0' && value !== 'false')
    }
    dockApi
      .getPref(DOCK_PREF_KEYS.enabled)
      .then((raw) => {
        if (!disposed) applyValue(raw)
      })
      .catch(() => {
        if (!disposed) setEnabled(true)
      })
    listen<{ store: string; key: string; value: string | null }>('kv_changed', (event) => {
      if (event.payload?.store !== 'pref' || event.payload.key !== DOCK_PREF_KEYS.enabled) return
      applyValue(event.payload.value)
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

  // --- 主显示器工作区：bottom 偏移避开系统任务栏 ---
  useEffect(() => {
    if (!supported || !enabled) return
    let cancelled = false
    invoke<MonitorBrief[]>('get_monitors')
      .then((list) => {
        if (cancelled || !list.length) return
        const primary = list.find((m) => m.isPrimary) ?? list[0]
        const monitorBottom = primary.y + primary.height
        monitorBottomRef.current = monitorBottom
        const taskbarPhysical = Math.max(0, monitorBottom - (primary.workY + primary.workHeight))
        const dpr = window.devicePixelRatio || 1
        const gapRaw = getComputedStyle(document.documentElement).getPropertyValue('--size-gap-2')
        const gapCss = Number.parseFloat(gapRaw) || 8
        setBottomPx(Math.round(taskbarPhysical / dpr) + gapCss)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [supported, enabled])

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

  const autoHide = screenState.fullscreen || screenState.maximized
  const visible =
    supported &&
    enabled &&
    (!autoHide || peek || hoveringDock || previewKey !== null || launcherOpen)

  // 自动隐身时：贴底 / 悬停 Dock 才探出；离开后延迟收回
  useEffect(() => {
    if (!autoHide) {
      setPeek(false)
      return
    }
    if (nearBottom || hoveringDock || previewKey !== null || launcherOpen) {
      setPeek(true)
      return
    }
    const timer = window.setTimeout(() => setPeek(false), 350)
    return () => window.clearTimeout(timer)
  }, [autoHide, nearBottom, hoveringDock, previewKey, launcherOpen])

  // 隐藏时收起浮层
  useEffect(() => {
    if (!visible) {
      setPreviewKey(null)
      setLauncherOpen(false)
    }
  }, [visible])

  // 命中区变化后让 Rust 侧立刻重算穿透
  useEffect(() => {
    if (!supported) return
    refreshRegions()
  }, [supported, visible, previewKey, launcherOpen, windows])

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
    (key: string) => {
      clearCloseTimer()
      setPreviewKey(key)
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
    (hwnd: string) => {
      void dockApi
        .activateWindow(hwnd)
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

  const groups = useMemo(() => groupWindows(windows), [windows])
  const previewGroup = previewKey ? groups.find((group) => group.key === previewKey) ?? null : null

  const handleIconClick = useCallback(
    (group: DockAppGroup) => {
      clearCloseTimer()
      setLauncherOpen(false)
      if (group.windows.length === 1) {
        const win = group.windows[0]
        if (win.isForeground && !win.isMinimized) {
          handleMinimize(win.hwnd)
        } else {
          handleActivate(win.hwnd)
        }
        setPreviewKey(null)
        return
      }
      // 多窗口：点击切到下一个窗口，并保持预览列表在屏
      const fgIndex = group.windows.findIndex((win) => win.isForeground)
      const next = group.windows[(fgIndex + 1) % group.windows.length] ?? group.windows[0]
      if (next) handleActivate(next.hwnd)
      setPreviewKey(group.key)
    },
    [clearCloseTimer, handleActivate, handleMinimize]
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

  const filteredApps = useMemo(() => {
    const list = apps ?? []
    const keyword = query.trim().toLowerCase()
    if (!keyword) return list.slice(0, 80)
    return list.filter((app) => app.label.toLowerCase().includes(keyword)).slice(0, 80)
  }, [apps, query])

  if (!supported || !enabled) return null

  return (
    <div
      className={`ai-dock${visible ? ' no-penetrate' : ' ai-dock--hidden'}`}
      style={{ bottom: bottomPx }}
      role="toolbar"
      aria-label={t('dock.label', { defaultValue: 'Dock' })}
      onMouseEnter={() => setHoveringDock(true)}
      onMouseLeave={() => {
        setHoveringDock(false)
        clearCloseTimer()
        setPreviewKey(null)
      }}
    >
      <div className="ai-dock__items">
        {groups.map((group) => (
          <button
            key={group.key}
            type="button"
            className={`ai-dock__item${group.hasForeground ? ' ai-dock__item--active' : ''}${
              group.hasMinimized && !group.hasForeground ? ' ai-dock__item--minimized' : ''
            }${previewKey === group.key ? ' ai-dock__item--hovered' : ''}`}
            title={group.displayName}
            onMouseEnter={() => openPreview(group.key)}
            onFocus={() => openPreview(group.key)}
            onClick={() => handleIconClick(group)}
          >
            <AppIconView name={group.displayName} path={group.exePath} className="ai-dock__icon" />
            {group.windows.length > 1 && <span className="ai-dock__count">{group.windows.length}</span>}
            <span className="ai-dock__indicator" aria-hidden="true" />
          </button>
        ))}
        {groups.length === 0 && (
          <span className="ai-dock__empty">{t('dock.empty', { defaultValue: '暂无运行中的应用' })}</span>
        )}
      </div>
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

      {previewGroup && visible && (
        <div
          className="ai-dock__preview no-penetrate"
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
                  className="ai-dock__preview-main"
                  title={win.title}
                  onClick={() => handleActivate(win.hwnd)}
                >
                  <span className="ai-dock__preview-name">{win.title || previewGroup.displayName}</span>
                  {win.isMinimized && (
                    <span className="ai-dock__preview-tag">
                      {t('dock.minimized', { defaultValue: '已最小化' })}
                    </span>
                  )}
                </button>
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
            {filteredApps.map((app) => (
              <li key={app.id}>
                <button
                  type="button"
                  className="ai-dock__launcher-item"
                  title={app.label}
                  onClick={() => handleLaunch(app)}
                >
                  <AppIconView name={app.label} path={app.path} className="ai-dock__launcher-icon" />
                  <span className="ai-dock__launcher-label">{app.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export default Dock

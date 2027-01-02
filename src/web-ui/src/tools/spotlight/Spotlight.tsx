/**
 * Spotlight 全局搜索面板（overlay 窗口，Windows 桌面专属）。
 *
 * 由 Rust 全局热键（默认 Alt+Space）emit `desktop://spotlight-toggle` 唤起：
 * 居中毛玻璃搜索框 + 分组结果（计算 / 应用 / 窗口 / 设置 / 文件 / 网页）。
 * 键盘：↑↓ 选择、Enter 执行、Tab 循环结果、Esc 收起；点击结果直接执行。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { openUrl } from '@tauri-apps/plugin-opener'
import { AppWindow, Calculator, FileText, Globe, Search, Settings as SettingsIcon } from 'lucide-react'
import { useI18n } from '@/infrastructure/i18n'
import { refreshRegions } from '@/infrastructure/overlay'
import { dockApi } from '../dock/dockApi'
import './Spotlight.scss'

export interface SpotlightItem {
  id: string
  group: 'calc' | 'app' | 'window' | 'setting' | 'file' | 'web' | string
  title: string
  subtitle: string
  iconPath?: string | null
  action: 'launch' | 'activate_window' | 'open_url' | 'open_path' | 'copy' | string
  payload: string
  score: number
}

const EVENT_TOGGLE = 'desktop://spotlight-toggle'

const iconCache = new Map<string, string | null>()
const iconPending = new Map<string, Promise<string | null>>()

function loadIcon(path: string): Promise<string | null> {
  if (iconCache.has(path)) return Promise.resolve(iconCache.get(path) ?? null)
  const pending = iconPending.get(path)
  if (pending) return pending
  const task = dockApi
    .appIcon(path)
    .then((value) => {
      iconCache.set(path, value ?? null)
      return value ?? null
    })
    .catch(() => null)
    .finally(() => {
      iconPending.delete(path)
    })
  iconPending.set(path, task)
  return task
}

export const ItemIcon: React.FC<{ item: SpotlightItem }> = ({ item }) => {
  const [icon, setIcon] = useState<string | null>(() =>
    item.iconPath ? iconCache.get(item.iconPath) ?? null : null
  )
  useEffect(() => {
    if (!item.iconPath) {
      setIcon(null)
      return
    }
    let cancelled = false
    void loadIcon(item.iconPath).then((value) => {
      if (!cancelled) setIcon(value)
    })
    return () => {
      cancelled = true
    }
  }, [item.iconPath])
  if (icon) return <img src={icon} alt="" draggable={false} />
  switch (item.group) {
    case 'calc':
      return <Calculator aria-hidden="true" />
    case 'setting':
      return <SettingsIcon aria-hidden="true" />
    case 'file':
      return <FileText aria-hidden="true" />
    case 'web':
      return <Globe aria-hidden="true" />
    default:
      return <AppWindow aria-hidden="true" />
  }
}

export async function executeSpotlight(item: SpotlightItem) {
  void invoke('spotlight_record_usage', { id: item.id }).catch(() => {})
  try {
    if (item.action === 'launch') {
      const target = JSON.parse(item.payload) as unknown
      await invoke('island_launch_target', {
        request: { requestId: `spotlight-${Date.now()}`, target },
      })
    } else if (item.action === 'activate_window') {
      await invoke('dock_activate_window', { hwnd: item.payload, toggle: false })
    } else if (item.action === 'open_url') {
      await openUrl(item.payload)
    } else if (item.action === 'open_path') {
      await invoke('quicklook_open_path', { path: item.payload })
    } else if (item.action === 'copy') {
      await navigator.clipboard.writeText(item.payload).catch(() => {})
    }
  } catch {
    return false
  }
  return true
}

export const Spotlight: React.FC = () => {
  const { t } = useI18n('vrm')
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<SpotlightItem[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | null = null
    listen(EVENT_TOGGLE, () => setOpen((value) => !value))
      .then((fn) => {
        if (disposed) fn()
        else unlisten = fn
      })
      .catch(() => {})
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setItems([])
    setActiveIndex(0)
    try {
      void getCurrentWindow().setFocus().catch(() => {})
    } catch {
      // 非 Tauri 环境忽略
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30)
    return () => window.clearTimeout(timer)
  }, [open])

  useEffect(() => {
    if (!open) return
    const text = query.trim()
    if (!text) {
      setItems([])
      setActiveIndex(0)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void invoke<SpotlightItem[]>('spotlight_query', { query: text })
        .then((result) => {
          if (cancelled) return
          setItems(result)
          setActiveIndex(0)
        })
        .catch(() => {
          if (!cancelled) setItems([])
        })
    }, 120)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, query])

  useEffect(() => {
    refreshRegions()
    const timer = window.setTimeout(refreshRegions, 180)
    return () => window.clearTimeout(timer)
  }, [open, items.length])

  const close = useCallback(() => setOpen(false), [])

  const execute = useCallback(async (item: SpotlightItem) => {
    if (await executeSpotlight(item)) close()
  }, [close])

  const groupLabel = useCallback(
    (group: string): string => {
      const keys: Record<string, string> = {
        calc: 'desktopSpotlight.groups.calc',
        app: 'desktopSpotlight.groups.app',
        window: 'desktopSpotlight.groups.window',
        setting: 'desktopSpotlight.groups.setting',
        file: 'desktopSpotlight.groups.file',
        web: 'desktopSpotlight.groups.web',
      }
      return t(keys[group] ?? 'desktopSpotlight.groups.other')
    },
    [t]
  )

  const activeItem = items[activeIndex]

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
        return
      }
      if (!items.length) return
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((index) => (index + 1) % items.length)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex((index) => (index - 1 + items.length) % items.length)
      } else if (event.key === 'Tab') {
        event.preventDefault()
        setActiveIndex((index) => {
          const delta = event.shiftKey ? -1 : 1
          return (index + delta + items.length) % items.length
        })
      } else if (event.key === 'Enter' && activeItem) {
        event.preventDefault()
        void execute(activeItem)
      }
    },
    [activeItem, close, execute, items.length]
  )

  const hint = useMemo(() => {
    if (!activeItem) return ''
    if (activeItem.group === 'calc') return t('desktopSpotlight.hintCopy')
    if (activeItem.group === 'web') return t('desktopSpotlight.hintOpen')
    return t('desktopSpotlight.hintRun')
  }, [activeItem, t])

  if (!open) return null

  return createPortal(
    <div
      className="desktop-spotlight no-penetrate"
      role="dialog"
      aria-modal="true"
      aria-label={t('desktopSpotlight.title')}
      onKeyDown={onKeyDown}
    >
      <div className="desktop-spotlight__backdrop" onClick={close} />
      <div className="desktop-spotlight__panel" onClick={(event) => event.stopPropagation()}>
        <div className="desktop-spotlight__search">
          <Search size={18} aria-hidden="true" />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('desktopSpotlight.placeholder')}
            aria-label={t('desktopSpotlight.placeholder')}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        {items.length > 0 ? (
          <ul className="desktop-spotlight__list" role="listbox" aria-label={t('desktopSpotlight.title')}>
            {items.map((item, index) => (
              <React.Fragment key={item.id}>
                {index === 0 || items[index - 1].group !== item.group ? (
                  <li className="desktop-spotlight__group" role="presentation">
                    {groupLabel(item.group)}
                  </li>
                ) : null}
                <li
                  role="option"
                  aria-selected={index === activeIndex}
                  className={`desktop-spotlight__item${index === activeIndex ? ' is-active' : ''}`}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => void execute(item)}
                >
                  <span className="desktop-spotlight__icon">
                    <ItemIcon item={item} />
                  </span>
                  <span className="desktop-spotlight__text">
                    <strong>{item.title}</strong>
                    {item.subtitle ? <small>{item.subtitle}</small> : null}
                  </span>
                  {index === activeIndex && hint ? (
                    <small className="desktop-spotlight__hint">{hint}</small>
                  ) : null}
                </li>
              </React.Fragment>
            ))}
          </ul>
        ) : query.trim() ? (
          <div className="desktop-spotlight__empty">{t('desktopSpotlight.empty')}</div>
        ) : null}
        <footer className="desktop-spotlight__footer">{t('desktopSpotlight.footer')}</footer>
      </div>
    </div>,
    document.body
  )
}

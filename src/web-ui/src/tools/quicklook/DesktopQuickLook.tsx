/**
 * 桌面 QuickLook 浮层（overlay 窗口，Windows 桌面专属）。
 *
 * 由 underlay 桌面选中文件后按空格/中键触发：underlay 发 `desktop://quicklook-open`,
 * 本组件在 overlay 全屏毛玻璃浮层里预览（图片 / SVG / 视频 / 音频 / 文本与代码 /
 * 其它格式回退「用系统默认打开」）。右上角可折叠为迷你胶囊，空格 / ESC / 关闭按钮收起。
 *
 * 命中区：根节点带 `.no-penetrate`，显隐与折叠变化后调用 `refreshRegions()`。
 */
import React, { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { ExternalLink, FileQuestion, FileText, Image as ImageIcon, Maximize2, Minimize2, X } from 'lucide-react'
import { useI18n } from '@/infrastructure/i18n'
import { refreshRegions } from '@/infrastructure/overlay'
import { openImageInStudio } from '@/tools/image-studio/services/openInStudio'
import { QuickLookArchivePreview } from './QuickLookArchivePreview'
import './DesktopQuickLook.scss'

export interface QuickLookProbe {
  path: string
  name: string
  kind: string
  size: number
  text?: string | null
  truncated: boolean
  width?: number | null
  height?: number | null
}

const EVENT_OPEN = 'desktop://quicklook-open'
const EVENT_CLOSE = 'desktop://quicklook-close'
const EVENT_STATE = 'desktop://quicklook-state'

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export const DesktopQuickLook: React.FC = () => {
  const { t } = useI18n('vrm')
  const [target, setTarget] = useState<{ path: string } | null>(null)
  const [probe, setProbe] = useState<QuickLookProbe | null>(null)
  const [error, setError] = useState('')
  const [collapsed, setCollapsed] = useState(false)

  const close = useCallback(() => {
    setTarget(null)
    setProbe(null)
    setError('')
    setCollapsed(false)
    void emit(EVENT_STATE, { open: false }).catch(() => {})
  }, [])

  useEffect(() => {
    let disposed = false
    const unlisteners: Array<() => void> = []
    const register = (promise: Promise<() => void>) => {
      promise
        .then((unlisten) => {
          if (disposed) unlisten()
          else unlisteners.push(unlisten)
        })
        .catch(() => {})
    }
    register(
      listen<{ path: string }>(EVENT_OPEN, (event) => {
        const path = event.payload?.path
        if (!path) return
        setError('')
        setProbe(null)
        setCollapsed(false)
        setTarget({ path })
      })
    )
    register(
      listen(EVENT_CLOSE, () => {
        setTarget(null)
        setProbe(null)
        setError('')
        setCollapsed(false)
      })
    )
    return () => {
      disposed = true
      for (const unlisten of unlisteners) unlisten()
    }
  }, [])

  useEffect(() => {
    if (!target) return
    let cancelled = false
    setProbe(null)
    setError('')
    invoke<QuickLookProbe>('quicklook_probe', { path: target.path })
      .then((value) => {
        if (!cancelled) setProbe(value)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(String(reason))
      })
    return () => {
      cancelled = true
    }
  }, [target])

  useEffect(() => {
    if (!target) return
    const onKey = (event: KeyboardEvent) => {
      const targetEl = event.target as HTMLElement | null
      const typing =
        targetEl != null &&
        (targetEl.tagName === 'INPUT' ||
          targetEl.tagName === 'TEXTAREA' ||
          targetEl.isContentEditable)
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
        return
      }
      if (event.key === ' ' && !typing) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [target, close])

  useEffect(() => {
    refreshRegions()
    const timer = window.setTimeout(refreshRegions, 350)
    return () => {
      window.clearTimeout(timer)
      refreshRegions()
    }
  }, [target, collapsed])

  const openDefault = useCallback(() => {
    if (!target) return
    void invoke('quicklook_open_path', { path: target.path }).catch(() => {})
  }, [target])

  if (!target) return null

  const name = probe?.name || target.path.split(/[/\\]/).pop() || target.path
  const kind = probe?.kind ?? 'unknown'
  const src = convertFileSrc(target.path)
  const openLabel = t('desktopQuickLook.openDefault')
  const isText = (kind === 'text' || kind === 'code') && probe?.text != null

  return createPortal(
    <div className="desktop-ql no-penetrate" role="dialog" aria-modal="true" aria-label={name}>
      <div className="desktop-ql__backdrop" onClick={close} />
      {collapsed ? (
        <div className="desktop-ql__mini" onClick={(event) => event.stopPropagation()}>
          <FileText size={16} aria-hidden="true" />
          <span title={name}>{name}</span>
          <button
            type="button"
            title={t('desktopQuickLook.expand')}
            aria-label={t('desktopQuickLook.expand')}
            onClick={() => setCollapsed(false)}
          >
            <Maximize2 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            title={t('desktopQuickLook.close')}
            aria-label={t('desktopQuickLook.close')}
            onClick={close}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="desktop-ql__card" onClick={(event) => event.stopPropagation()}>
          <header className="desktop-ql__head">
            <strong title={name}>{name}</strong>
            <small className="desktop-ql__meta">
              {kind.toUpperCase()}
              {probe ? ` · ${formatSize(probe.size)}` : ''}
              {probe?.width && probe?.height ? ` · ${probe.width}×${probe.height}` : ''}
            </small>
            <div className="desktop-ql__actions">
              {(kind === 'image' || kind === 'svg') && (
                <button
                  type="button"
                  title={t('desktopQuickLook.openInStudio')}
                  aria-label={t('desktopQuickLook.openInStudio')}
                  onClick={() => {
                    openImageInStudio(target.path)
                    close()
                  }}
                >
                  <ImageIcon size={15} aria-hidden="true" />
                </button>
              )}
              <button type="button" title={openLabel} aria-label={openLabel} onClick={openDefault}>
                <ExternalLink size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                title={t('desktopQuickLook.collapse')}
                aria-label={t('desktopQuickLook.collapse')}
                onClick={() => setCollapsed(true)}
              >
                <Minimize2 size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                title={t('desktopQuickLook.close')}
                aria-label={t('desktopQuickLook.close')}
                onClick={close}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          </header>
          <div className="desktop-ql__body">
            {error ? (
              <div className="desktop-ql__fallback">
                <FileQuestion size={40} aria-hidden="true" />
                <p>{error}</p>
                <button type="button" className="desktop-ql__primary" onClick={openDefault}>
                  {openLabel}
                </button>
              </div>
            ) : !probe ? (
              <div className="desktop-ql__loading">{t('desktopQuickLook.loading')}</div>
            ) : kind === 'image' || kind === 'svg' ? (
              <img className="desktop-ql__image" src={src} alt={name} draggable={false} />
            ) : kind === 'video' ? (
              <video className="desktop-ql__video" src={src} controls autoPlay playsInline />
            ) : kind === 'audio' ? (
              <div className="desktop-ql__audio">
                <FileText size={40} aria-hidden="true" />
                <audio src={src} controls autoPlay />
              </div>
            ) : isText ? (
              <div className="desktop-ql__textwrap">
                <pre className="desktop-ql__code">
                  <code>{probe.text}</code>
                </pre>
                {probe.truncated ? (
                  <div className="desktop-ql__truncated">{t('desktopQuickLook.truncated')}</div>
                ) : null}
              </div>
            ) : kind === 'archive' ? (
              <QuickLookArchivePreview
                path={target.path}
                name={name}
                onOpenDefault={openDefault}
              />
            ) : (
              <div className="desktop-ql__fallback">
                <FileQuestion size={40} aria-hidden="true" />
                <p>{t('desktopQuickLook.unsupported')}</p>
                <button type="button" className="desktop-ql__primary" onClick={openDefault}>
                  {openLabel}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>,
    document.body
  )
}

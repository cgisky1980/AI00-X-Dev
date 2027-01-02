/**
 * 控制中心（overlay 窗口，Windows 桌面专属）。
 *
 * 由 Dock 右侧控制中心按钮 emit `desktop://control-center-toggle` 唤起：
 * Wi-Fi 状态与可用网络列表（连接走系统 Wi-Fi 设置页兜底）、主音量与静音、
 * 主显示器 DDC/CI 亮度、夜间护眼开关。毛玻璃面板 + `.no-penetrate`。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { openUrl } from '@tauri-apps/plugin-opener'
import {
  Eye,
  Headphones,
  SlidersHorizontal,
  Sun,
  Lock,
  Music2,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react'
import { useI18n } from '@/infrastructure/i18n'
import { refreshRegions } from '@/infrastructure/overlay'
import { useLayoutPreference } from '@/tools/desktopLayout'
import './ControlCenter.scss'

export interface ControlCenterWifiNetwork {
  ssid: string
  signal: number
  connected: boolean
  secured: boolean
}

export interface ControlCenterSnapshot {
  wifiSupported: boolean
  wifiConnected: boolean | null
  wifiSsid: string | null
  wifiSignal: number | null
  wifiNetworks: ControlCenterWifiNetwork[]
  volume: number | null
  muted: boolean | null
  brightness: number | null
  brightnessSupported: boolean
  nightLight: boolean
}

const EVENT_TOGGLE = 'desktop://control-center-toggle'
const EVENT_MEDIA_STATE = 'desktop://media-state'
const POLL_MS = 5000

type Mixer = {
  outputs: [string, string][]
  active: string | null
  apps: Record<string, [string, number]>
}

export interface SystemMediaState {
  available: boolean
  sourceApp?: string | null
  title?: string | null
  artist?: string | null
  album?: string | null
  status?: string | null
  positionSecs?: number | null
  durationSecs?: number | null
  cover?: string | null
}

export const ControlCenter: React.FC = () => {
  const { t } = useI18n('vrm')
  const layout = useLayoutPreference()
  const dockEdge = layout.layout === 'side' ? layout.edge : undefined
  const [open, setOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<ControlCenterSnapshot | null>(null)
  const [volumeDraft, setVolumeDraft] = useState(50)
  const [brightnessDraft, setBrightnessDraft] = useState(50)
  const [error, setError] = useState('')
  const [media, setMedia] = useState<SystemMediaState | null>(null)
  const draggingRef = useRef(false)
  const [section, setSection] = useState<'audio' | 'wifi' | 'apps'>('audio')
  const [mixer, setMixer] = useState<Mixer | null>(null)
  const revision = useRef(0)
  const updateMixer = useCallback(async (args: { output?: string; change?: [number, number] } = {}) => {
    const id = ++revision.current
    try {
      const result = await invoke<Mixer>('control_center_mixer', args)
      if (revision.current === id && !draggingRef.current) setMixer(result)
    } catch (reason) {
      if (revision.current === id) setError(String(reason))
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const next = await invoke<ControlCenterSnapshot>('control_center_snapshot')
      setSnapshot(next)
      if (!draggingRef.current) {
        if (next.volume !== null) setVolumeDraft(Math.round(next.volume * 100))
        if (next.brightness !== null) setBrightnessDraft(Math.round(next.brightness))
      }
    } catch (reason) {
      setError(String(reason))
    }
  }, [])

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
    const toggle = (event: Event) => {
      const next = (event as CustomEvent<'audio' | 'wifi'>).detail
      setOpen(!open || section !== next)
      setSection(next)
      setError('')
    }
    window.addEventListener('ai00-control-center', toggle)
    return () => window.removeEventListener('ai00-control-center', toggle)
  }, [open, section])

  useEffect(() => {
    if (!open) return
    const sync = () => {
      if (draggingRef.current) return
      void refresh()
      void updateMixer()
    }
    sync()
    const timer = window.setInterval(sync, POLL_MS)
    const release = () => { draggingRef.current = false }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    let disposed = false
    let unlistenMedia: (() => void) | null = null
    listen<SystemMediaState>(EVENT_MEDIA_STATE, (event) => {
      if (!disposed) setMedia(event.payload)
    })
      .then((fn) => {
        if (disposed) fn()
        else unlistenMedia = fn
      })
      .catch(() => {})
    void invoke<SystemMediaState>('media_bridge_snapshot')
      .then((value) => {
        if (!disposed) setMedia(value)
      })
      .catch(() => {})
    return () => {
      disposed = true
      window.clearInterval(timer)
      release()
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      window.removeEventListener('keydown', onKey)
      unlistenMedia?.()
    }
  }, [open, refresh, updateMixer])

  const controlMedia = useCallback((action: 'play' | 'pause' | 'toggle' | 'next' | 'prev') => {
    void invoke('media_bridge_control', { action }).catch((reason) => setError(String(reason)))
  }, [])

  useEffect(() => {
    refreshRegions()
    const timer = window.setTimeout(refreshRegions, 200)
    return () => window.clearTimeout(timer)
  }, [open, snapshot?.wifiNetworks.length, section, mixer])

  // 告知 Dock：控制中心打开期间保持侧栏可见
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('ai00-control-center-state', { detail: open }))
  }, [open])

  const setVolume = useCallback((value: number) => {
    const clamped = Math.max(0, Math.min(100, value))
    setVolumeDraft(clamped)
    if (clamped > 0) setSnapshot(prev => prev && { ...prev, muted: false })
    void invoke('control_center_set_volume', { level: clamped / 100 }).catch(reason => {
      setError(String(reason))
      void refresh()
    })
  }, [refresh])

  const toggleMute = useCallback(() => {
    const next = !(snapshot?.muted ?? false)
    setSnapshot((prev) => (prev ? { ...prev, muted: next } : prev))
    void invoke('control_center_set_mute', { muted: next }).catch(reason => {
      setError(String(reason))
      void refresh()
    })
  }, [snapshot?.muted, refresh])

  const setBrightness = useCallback((value: number) => {
    const clamped = Math.max(0, Math.min(100, value))
    setBrightnessDraft(clamped)
    void invoke('control_center_set_brightness', { level: clamped }).catch((reason) => {
      setError(String(reason))
    })
  }, [])

  const toggleNightLight = useCallback(() => {
    const next = !(snapshot?.nightLight ?? false)
    setSnapshot((prev) => (prev ? { ...prev, nightLight: next } : prev))
    void invoke('control_center_set_night_light', { enabled: next })
      .catch((reason) => {
        setSnapshot((prev) => (prev ? { ...prev, nightLight: !next } : prev))
        setError(String(reason))
      })
  }, [snapshot?.nightLight])

  const openWifiSettings = useCallback(() => {
    void openUrl('ms-settings:network-wifi').then(() => setOpen(false)).catch(reason => setError(String(reason)))
  }, [])

  if (!open) return null

  const wifi = snapshot
  const volume = snapshot?.volume ?? null
  const brightness = snapshot?.brightness ?? null
  const muted = snapshot?.muted ?? false

  return createPortal(
    <div className={`control-center no-penetrate${dockEdge ? ' control-center--side' : ''}`}
      data-dock-edge={dockEdge} role="dialog" aria-modal="false" aria-label={t('desktopControlCenter.title')}>
      <div className="control-center__backdrop" onClick={() => setOpen(false)} />
      <section className="control-center__panel" onClick={(event) => event.stopPropagation()}
        onPointerDown={event => { draggingRef.current = (event.target as HTMLElement).matches('input[type=range]') }}>
        <header className="control-center__head">
          <strong>{t('desktopControlCenter.title')}</strong>
          <div className="control-center__head-actions">
            <button type="button" title={t('desktopControlCenter.refresh')} aria-label={t('desktopControlCenter.refresh')} onClick={() => { setError(''); void refresh(); void updateMixer() }}>
              <RefreshCw aria-hidden="true" />
            </button>
            <button type="button" title={t('desktopControlCenter.close')} aria-label={t('desktopControlCenter.close')} onClick={() => setOpen(false)}>
              <X aria-hidden="true" />
            </button>
          </div>
        </header>

        {error ? <p className="control-center__error">{error}</p> : null}

        <div className="control-center__toggles">
          <button
            type="button"
            className={`control-center__toggle${wifi?.wifiConnected ? ' is-active' : ''}`}
            onClick={() => setSection(section === 'wifi' ? 'audio' : 'wifi')}
            title={t('desktopControlCenter.wifi')}
          >
            {wifi?.wifiConnected ? <Wifi aria-hidden="true" /> : <WifiOff aria-hidden="true" />}
            <span>
              <b>{wifi?.wifiSsid || t('desktopControlCenter.wifiDisconnected')}</b>
              <small>
                {wifi?.wifiSignal != null
                  ? `${t('desktopControlCenter.signal')} ${wifi.wifiSignal}%`
                  : t('desktopControlCenter.openWifiSettings')}
              </small>
            </span>
          </button>
          <button
            type="button"
            className={`control-center__toggle${snapshot?.nightLight ? ' is-active' : ''}`}
            aria-pressed={snapshot?.nightLight ?? false}
            onClick={toggleNightLight}
            title={t('desktopControlCenter.nightLight')}
          >
            <Eye aria-hidden="true" />
            <span>
              <b>{t('desktopControlCenter.nightLight')}</b>
              <small>{snapshot?.nightLight ? t('desktopControlCenter.on') : t('desktopControlCenter.off')}</small>
            </span>
          </button>
        </div>

        <div className="control-center__sliders">
          <div className="control-center__slider-row">
            <button
              type="button"
              className="control-center__icon-btn"
              aria-pressed={muted}
              title={muted ? t('desktopControlCenter.unmute') : t('desktopControlCenter.mute')}
              aria-label={muted ? t('desktopControlCenter.unmute') : t('desktopControlCenter.mute')}
              onClick={toggleMute}
              disabled={volume === null}
            >
              {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
            </button>
            <label className="control-center__slider">
              <span>{t('desktopControlCenter.volume')}</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={volumeDraft}
                disabled={volume === null}
                aria-label={t('desktopControlCenter.volume')}
                onChange={(event) => setVolume(event.currentTarget.valueAsNumber)}
              />
              <small>{volume === null ? '--' : `${volumeDraft}%`}</small>
            </label>
          </div>
          <div className="control-center__slider-row">
            <span className="control-center__icon-btn" aria-hidden="true">
              <Sun aria-hidden="true" />
            </span>
            <label className="control-center__slider">
              <span>{t('desktopControlCenter.brightness')}</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={brightnessDraft}
                disabled={!snapshot?.brightnessSupported || brightness === null}
                aria-label={t('desktopControlCenter.brightness')}
                onChange={(event) => setBrightness(event.currentTarget.valueAsNumber)}
              />
              <small>{!snapshot?.brightnessSupported ? t('desktopControlCenter.unsupported') : brightness === null ? '--' : `${brightnessDraft}%`}</small>
            </label>
          </div>
        </div>

        <div className="control-center__tabs">
          <button aria-pressed={section === 'audio'} onClick={() => setSection('audio')}><Headphones />播放设备</button>
          <button aria-pressed={section === 'apps'} onClick={() => setSection('apps')}><SlidersHorizontal />应用音量</button>
          <button aria-pressed={section === 'wifi'} onClick={() => setSection('wifi')}><Wifi />网络</button>
        </div>
        {section === 'audio' && <div className="control-center__outputs">
          {mixer?.outputs.map(([id, name]) => <button key={id} aria-pressed={id === mixer.active}
            onClick={() => { setError(''); void updateMixer({ output: id }).then(refresh) }}>
            <Headphones /><span>{name}</span>{id === mixer.active && <small>当前</small>}
          </button>)}
          {mixer && !mixer.outputs.length && <small>没有可用的播放设备</small>}
        </div>}
        {section === 'apps' && <div className="control-center__apps">
          {Object.entries(mixer?.apps ?? {}).map(([pid, [name, level]]) => (
            <label key={pid} className="control-center__slider">
              <span title={name}>{name}</span>
              <input type="range" aria-label={name} min={0} max={100} value={Math.round(level * 100)}
                onChange={event => {
                  const value = event.currentTarget.valueAsNumber / 100
                  setMixer(old => old && { ...old, apps: { ...old.apps, [pid]: [name, value] } })
                  void updateMixer({ change: [Number(pid), value] })
                }} />
              <small>{Math.round(level * 100)}%</small>
            </label>
          ))}
          {mixer && !Object.keys(mixer.apps).length && <small>当前没有音频会话</small>}
        </div>}

        {media?.available && (media.title || media.artist) ? (
          <section className="control-center__media" aria-label={t('desktopControlCenter.media')}>
            <div className="control-center__media-art">
              {media.cover ? <img src={media.cover} alt="" draggable={false} /> : <Music2 aria-hidden="true" />}
            </div>
            <div className="control-center__media-info">
              <strong title={media.title ?? ''}>{media.title || '—'}</strong>
              <small title={media.artist ?? media.album ?? ''}>
                {media.artist || media.album || media.sourceApp || ''}
              </small>
              <div className="control-center__media-progress" aria-hidden="true">
                <i
                  style={{
                    width: `${
                      media.positionSecs != null && media.durationSecs && media.durationSecs > 0
                        ? Math.min(100, Math.max(0, (media.positionSecs / media.durationSecs) * 100))
                        : 0
                    }%`,
                  }}
                />
              </div>
            </div>
            <div className="control-center__media-controls">
              <button type="button" title={t('desktopControlCenter.prev')} aria-label={t('desktopControlCenter.prev')} onClick={() => controlMedia('prev')}>
                <SkipBack aria-hidden="true" />
              </button>
              <button
                type="button"
                className="is-primary"
                title={media.status === 'playing' ? t('desktopControlCenter.pause') : t('desktopControlCenter.play')}
                aria-label={media.status === 'playing' ? t('desktopControlCenter.pause') : t('desktopControlCenter.play')}
                onClick={() => controlMedia('toggle')}
              >
                {media.status === 'playing' ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
              </button>
              <button type="button" title={t('desktopControlCenter.next')} aria-label={t('desktopControlCenter.next')} onClick={() => controlMedia('next')}>
                <SkipForward aria-hidden="true" />
              </button>
            </div>
          </section>
        ) : null}

        {section === 'wifi' && <section className="control-center__wifi" aria-label={t('desktopControlCenter.wifiNetworks')}>
          <div className="control-center__wifi-head">
            <span>{t('desktopControlCenter.wifiNetworks')}</span>
            <button type="button" onClick={openWifiSettings}>{t('desktopControlCenter.openWifiSettings')}</button>
          </div>
          {wifi?.wifiNetworks?.length ? (
            <ul className="control-center__wifi-list">
              {wifi.wifiNetworks.map((network) => (
                <li key={network.ssid}>
                  <button type="button" onClick={openWifiSettings} title={network.ssid}>
                    {network.connected ? <Wifi aria-hidden="true" /> : <WifiOff aria-hidden="true" />}
                    <span>{network.ssid}</span>
                    {network.secured ? <Lock aria-hidden="true" /> : null}
                    <small>{network.signal}%</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="control-center__wifi-empty">
              {wifi?.wifiSupported ? t('desktopControlCenter.noNetworks') : t('desktopControlCenter.wifiUnsupported')}
            </div>
          )}
        </section>}
      </section>
    </div>,
    document.body
  )
}

/**
 * 灵动岛「系统正在播放」行：读取 Rust `desktop://media-state`（SMTC 快照）与
 * `desktop://media-spectrum`（WASAPI loopback 频谱），在灵动岛紧凑/展开两态
 * 展示外部播放器（Spotify / 网易云等）的封面、曲目信息、频谱条与播放控制。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Music2, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { MEDIA_SPECTRUM_EVENT, type SystemMediaState } from './useSystemMediaState'
import './SystemMediaActivity.scss'

interface SpectrumFrame {
  bands: number[]
  level: number
}

const SPECTRUM_BARS = 20

function sampleBands(source: number[]): number[] {
  const sampled: number[] = []
  const length = Math.max(1, source.length)
  for (let index = 0; index < SPECTRUM_BARS; index += 1) {
    const start = Math.floor((index / SPECTRUM_BARS) * length)
    const end = Math.max(start + 1, Math.floor(((index + 1) / SPECTRUM_BARS) * length))
    let peak = 0
    for (let cursor = start; cursor < end && cursor < length; cursor += 1) {
      if (source[cursor] > peak) peak = source[cursor]
    }
    sampled.push(peak)
  }
  return sampled
}

interface SystemMediaActivityProps {
  media: SystemMediaState
  playing: boolean
}

export const SystemMediaActivity: React.FC<SystemMediaActivityProps> = ({ media, playing }) => {
  const [bands, setBands] = useState<number[]>(() => new Array(SPECTRUM_BARS).fill(0))

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | null = null
    listen<SpectrumFrame>(MEDIA_SPECTRUM_EVENT, (event) => {
      if (disposed) return
      const source = event.payload?.bands ?? []
      if (!source.length) return
      setBands(sampleBands(source))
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
  }, [])

  const control = useCallback((action: 'play' | 'pause' | 'toggle' | 'next' | 'prev') => {
    void invoke('media_bridge_control', { action }).catch(() => {})
  }, [])

  const compactBars = useMemo(() => bands.slice(0, 8), [bands])
  const progress = useMemo(() => {
    const position = media.positionSecs ?? 0
    const duration = media.durationSecs ?? 0
    return duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0
  }, [media.positionSecs, media.durationSecs])

  const art = media.cover ? (
    <img src={media.cover} alt="" draggable={false} />
  ) : (
    <Music2 size={16} aria-hidden="true" />
  )

  return (
    <>
      <div className="island-layer island-layer--compact">
        <div className={`sysmedia sysmedia--compact${playing ? ' is-playing' : ''}`}>
          <span className="sysmedia__art">{art}</span>
          <span className="sysmedia__compact-bars" aria-hidden="true">
            {compactBars.map((value, index) => (
              <i key={index} style={{ transform: `scaleY(${(0.12 + value * 0.88).toFixed(3)})` }} />
            ))}
          </span>
        </div>
      </div>
      <div className="island-layer island-layer--expanded">
        <div className="sysmedia sysmedia--expanded">
          <div className="sysmedia__main">
            <span className="sysmedia__art">{art}</span>
            <span className="sysmedia__meta">
              <strong className="sysmedia__title" title={media.title ?? ''}>{media.title || '—'}</strong>
              <small className="sysmedia__artist" title={media.artist ?? ''}>
                {media.artist || media.album || media.sourceApp || ''}
              </small>
            </span>
            <span className="sysmedia__controls">
              <button type="button" aria-label="上一曲" onClick={() => control('prev')}>
                <SkipBack size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="sysmedia__toggle"
                aria-label={playing ? '暂停' : '播放'}
                onClick={() => control('toggle')}
              >
                {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
              </button>
              <button type="button" aria-label="下一曲" onClick={() => control('next')}>
                <SkipForward size={14} aria-hidden="true" />
              </button>
            </span>
          </div>
          <div className="sysmedia__track">
            <span className="sysmedia__bars" aria-hidden="true">
              {bands.map((value, index) => (
                <i key={index} style={{ transform: `scaleY(${(0.12 + value * 0.88).toFixed(3)})` }} />
              ))}
            </span>
            <span className="sysmedia__progress" aria-hidden="true">
              <i style={{ width: `${progress}%` }} />
            </span>
          </div>
        </div>
      </div>
    </>
  )
}

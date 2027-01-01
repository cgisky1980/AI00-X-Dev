import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

/** 系统媒体会话快照（对应 Rust `media_bridge::MediaSnapshot`，camelCase）。 */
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

export const MEDIA_STATE_EVENT = 'desktop://media-state'
export const MEDIA_SPECTRUM_EVENT = 'desktop://media-spectrum'

/** 订阅系统媒体快照（全局桥每 2s 广播一次；挂载时主动取一次初始值）。 */
export function useSystemMediaState(): SystemMediaState | null {
  const [media, setMedia] = useState<SystemMediaState | null>(null)
  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | null = null
    listen<SystemMediaState>(MEDIA_STATE_EVENT, (event) => {
      if (!disposed) setMedia(event.payload)
    })
      .then((fn) => {
        if (disposed) fn()
        else unlisten = fn
      })
      .catch(() => {})
    void invoke<SystemMediaState>('media_bridge_snapshot')
      .then((value) => {
        if (!disposed) setMedia(value)
      })
      .catch(() => {})
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])
  return media
}

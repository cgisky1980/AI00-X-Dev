import { useEffect, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'

export const LAYOUT_PREF_KEY = 'desktop.dock.layout'

export interface LayoutPreference {
  version: 1
  layout: 'legacy' | 'side'
  edge: 'left' | 'right'
  mode: 'always' | 'smart' | 'edge'
  monitorId: string | null
}

const fallback: LayoutPreference = {
  version: 1, layout: 'legacy', edge: 'left', mode: 'smart', monitorId: null,
}

export function parseLayoutPreference(raw: string | null): LayoutPreference {
  try {
    const value = JSON.parse(raw ?? 'null')
    if (value?.version === 1 && ['legacy', 'side'].includes(value.layout)
      && ['left', 'right'].includes(value.edge) && ['always', 'smart', 'edge'].includes(value.mode)
      && (value.monitorId === null || (typeof value.monitorId === 'string' && value.monitorId.trim()))) {
      return value
    }
  } catch {
    // Older clients may have stored a non-JSON value.
  }
  return fallback
}

export interface LayoutRect { x: number; y: number; width: number; height: number }
type Insets = Record<'left' | 'right' | 'top' | 'bottom', number>
type Reservation = { edge: LayoutPreference['edge']; width: number } | null

export interface DisplayRegion {
  monitorId: string
  primary: boolean
  revision: number
  scaleFactor: number
  bounds: LayoutRect
  reservedEdges: Insets
  usable: LayoutRect
  dockReservation: Reservation
  content: LayoutRect
  boundsLocal: LayoutRect
  usableLocal: LayoutRect
  contentLocal: LayoutRect
  reservedEdgesLocal: Insets
  dockReservationLocal: Reservation
}

export interface SystemBarsRequest {
  takeover: boolean
  reserve: { edge: LayoutPreference['edge']; widthLogical: number } | null
  monitorId: string | null
  foreground: 'normal' | 'maximized' | 'fullscreen'
}

export interface SystemBarsState {
  takeoverRequested: boolean
  takeoverActive: boolean
  originalMode: number | null
  failure: 'winrust-topbar' | 'no-taskbar' | 'guardian-failed' | null
  revision: number
  region: DisplayRegion
}

type PreferenceEvent = { store: string; key: string; value: string | null }

export function useLayoutPreferenceState(): LayoutPreference | null {
  const [layout, setLayout] = useState<LayoutPreference | null>(null)
  useEffect(() => {
    if (!isTauri()) {
      setLayout(fallback)
      return
    }
    let active = true
    let changed = false
    const subscription = listen<PreferenceEvent>('kv_changed', ({ payload }) => {
      if (!active || payload.store !== 'pref' || payload.key !== LAYOUT_PREF_KEY) return
      changed = true
      setLayout(parseLayoutPreference(payload.value))
    }).catch(() => undefined)
    // Subscribe before reading so a late initial response cannot undo a settings change.
    void subscription.then(async () => {
      if (!active) return
      const raw = await invoke<string | null>('pref_get', { key: LAYOUT_PREF_KEY }).catch(() => null)
      if (active && !changed) setLayout(parseLayoutPreference(raw))
    })
    return () => {
      active = false
      void subscription.then(stop => stop?.())
    }
  }, [])
  return layout
}

export function useLayoutPreference(): LayoutPreference {
  return useLayoutPreferenceState() ?? fallback
}

export function useDisplayRegion(): DisplayRegion | null {
  const [region, setRegion] = useState<DisplayRegion | null>(null)
  useEffect(() => {
    if (!isTauri() || getCurrentWindow().label !== 'overlay') return
    let active = true
    const update = (next: DisplayRegion | null) => {
      if (!active || !next) return
      setRegion(current => !current || next.revision > current.revision ? next : current)
    }
    const subscription = listen<DisplayRegion>('dock-display-region-changed', event => update(event.payload))
      .catch(() => undefined)
    void subscription.then(() => {
      if (active) void invoke<DisplayRegion>('dock_display_region').then(update).catch(() => undefined)
    })
    return () => {
      active = false
      void subscription.then(stop => stop?.())
    }
  }, [])
  return region
}

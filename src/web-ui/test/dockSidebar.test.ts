import { describe, expect, it } from 'vitest'
import type { LayoutPreference } from '../src/tools/desktopLayout'
import {
  buildSystemBarsRequest,
  foregroundState,
  isPointerAtRevealEdge,
  isSidebarAutoHidden,
  resolveSidebarRect,
  resolveSidebarVisible,
  revealThresholdPx,
  sidebarRectFromRegion,
  SIDEBAR_WIDTH_LOGICAL,
} from '../src/tools/dock/dockSidebar'

const sideLayout: LayoutPreference = {
  version: 1, layout: 'side', edge: 'left', mode: 'smart', monitorId: null,
}

describe('reveal edge (B-004 samples)', () => {
  const display2 = { x: -2880, y: 0, width: 2880, height: 1800 }
  const display1 = { x: 0, y: 0, width: 2560, height: 1440 }
  const narrow = { x: 0, y: 0, width: 800, height: 600 }

  it('scales the logical 10px threshold', () => {
    expect(revealThresholdPx(1)).toBe(10)
    expect(revealThresholdPx(1.5)).toBe(15)
    expect(revealThresholdPx(2)).toBe(20)
  })

  it('checks both axes on a negative-origin 150% monitor', () => {
    expect(isPointerAtRevealEdge({ x: -2870, y: 400 }, display2, 1.5, 'left')).toBe(true)
    expect(isPointerAtRevealEdge({ x: -2864, y: 400 }, display2, 1.5, 'left')).toBe(false)
    expect(isPointerAtRevealEdge({ x: -2880, y: 1799 }, display2, 1.5, 'left')).toBe(true)
    expect(isPointerAtRevealEdge({ x: -2880, y: 1800 }, display2, 1.5, 'left')).toBe(false)
    expect(isPointerAtRevealEdge({ x: -10, y: 400 }, display2, 1.5, 'right')).toBe(true)
    expect(isPointerAtRevealEdge({ x: 0, y: 400 }, display2, 1.5, 'right')).toBe(false)
  })

  it('checks the right edge and rejects other axes', () => {
    expect(isPointerAtRevealEdge({ x: 2555, y: 700 }, display1, 1, 'right')).toBe(true)
    expect(isPointerAtRevealEdge({ x: 2549, y: 700 }, display1, 1, 'right')).toBe(false)
    expect(isPointerAtRevealEdge({ x: 2555, y: 1500 }, display1, 1, 'right')).toBe(false)
    expect(isPointerAtRevealEdge({ x: 0, y: 700 }, display1, 1, 'left')).toBe(true)
    expect(isPointerAtRevealEdge({ x: 10, y: 700 }, display1, 1, 'left')).toBe(true)
    expect(isPointerAtRevealEdge({ x: 11, y: 700 }, display1, 1, 'left')).toBe(false)
  })

  it('handles the narrow screen and unplugged monitor', () => {
    expect(isPointerAtRevealEdge({ x: 5, y: 300 }, narrow, 1, 'left')).toBe(true)
    expect(isPointerAtRevealEdge({ x: 11, y: 300 }, narrow, 1, 'left')).toBe(false)
    expect(isPointerAtRevealEdge({ x: -2870, y: 400 }, display1, 1, 'left')).toBe(false)
  })

  it('keeps the legacy bottom edge inside the monitor bounds', () => {
    expect(isPointerAtRevealEdge({ x: 1000, y: 1435 }, display1, 1, 'bottom')).toBe(true)
    expect(isPointerAtRevealEdge({ x: 1000, y: 1429 }, display1, 1, 'bottom')).toBe(false)
    expect(isPointerAtRevealEdge({ x: 3000, y: 1439 }, display1, 1, 'bottom')).toBe(false)
  })
})

describe('sidebar rect (B-003 C1–C4)', () => {
  it('anchors left inside usableLocal and right at usableLocal.right - width', () => {
    expect(resolveSidebarRect('left', { x: 0, y: 0, width: 1920, height: 1152 }, 56))
      .toEqual({ x: 0, y: 0, width: 56, height: 1152 })
    expect(resolveSidebarRect('right', { x: 0, y: 0, width: 2560, height: 1440 }, 64))
      .toEqual({ x: 2496, y: 0, width: 64, height: 1440 })
    expect(resolveSidebarRect('right', { x: 0, y: 0, width: 2560, height: 1392 }, 64))
      .toEqual({ x: 2496, y: 0, width: 64, height: 1392 })
    expect(resolveSidebarRect('left', { x: 0, y: 0, width: 800, height: 600 }, 56))
      .toEqual({ x: 0, y: 0, width: 56, height: 600 })
    expect(resolveSidebarRect('left', { x: 0, y: 0, width: 2560, height: 1440 }, 56))
      .toEqual({ x: 0, y: 0, width: 56, height: 1440 })
  })

  it('falls back to the viewport when the display region is null', () => {
    expect(sidebarRectFromRegion(null, 'left', { width: 800, height: 600 }))
      .toEqual({ x: 0, y: 0, width: SIDEBAR_WIDTH_LOGICAL, height: 600 })
    expect(sidebarRectFromRegion(null, 'right', { width: 800, height: 600 }))
      .toEqual({ x: 744, y: 0, width: SIDEBAR_WIDTH_LOGICAL, height: 600 })
  })
})

describe('visibility and system bars request', () => {
  it('maps screen state to foreground', () => {
    expect(foregroundState({ fullscreen: false, maximized: false })).toBe('normal')
    expect(foregroundState({ fullscreen: false, maximized: true })).toBe('maximized')
    expect(foregroundState({ fullscreen: true, maximized: true })).toBe('fullscreen')
  })

  it('hides always in fullscreen, smart on maximized/fullscreen, edge always', () => {
    expect(isSidebarAutoHidden('always', 'normal')).toBe(false)
    expect(isSidebarAutoHidden('always', 'maximized')).toBe(false)
    expect(isSidebarAutoHidden('always', 'fullscreen')).toBe(true)
    expect(isSidebarAutoHidden('smart', 'normal')).toBe(false)
    expect(isSidebarAutoHidden('smart', 'maximized')).toBe(true)
    expect(isSidebarAutoHidden('smart', 'fullscreen')).toBe(true)
    expect(isSidebarAutoHidden('edge', 'normal')).toBe(true)
    expect(isSidebarAutoHidden('edge', 'fullscreen')).toBe(true)
  })

  it('reveals or holds a hidden sidebar', () => {
    expect(resolveSidebarVisible({ mode: 'smart', foreground: 'maximized', revealed: false, held: false })).toBe(false)
    expect(resolveSidebarVisible({ mode: 'smart', foreground: 'maximized', revealed: true, held: false })).toBe(true)
    expect(resolveSidebarVisible({ mode: 'edge', foreground: 'normal', revealed: false, held: true })).toBe(true)
    expect(resolveSidebarVisible({ mode: 'always', foreground: 'normal', revealed: false, held: false })).toBe(true)
  })

  it('requests a reservation only for always mode with a known region', () => {
    expect(buildSystemBarsRequest({
      layout: { ...sideLayout, mode: 'always', edge: 'right' },
      enabled: true, takeover: true, foreground: 'normal', hasRegion: true,
    })).toEqual({
      takeover: true, reserve: { edge: 'right', widthLogical: 56 }, monitorId: null, foreground: 'normal',
    })
    expect(buildSystemBarsRequest({
      layout: { ...sideLayout, mode: 'smart' },
      enabled: true, takeover: true, foreground: 'maximized', hasRegion: true,
    })).toEqual({
      takeover: true, reserve: null, monitorId: null, foreground: 'maximized',
    })
    expect(buildSystemBarsRequest({
      layout: { ...sideLayout, mode: 'always' },
      enabled: true, takeover: true, foreground: 'normal', hasRegion: false,
    })).toEqual({
      takeover: true, reserve: null, monitorId: null, foreground: 'normal',
    })
    expect(buildSystemBarsRequest({
      layout: { ...sideLayout, mode: 'always' },
      enabled: false, takeover: true, foreground: 'normal', hasRegion: true,
    })).toEqual({
      takeover: false, reserve: null, monitorId: null, foreground: 'normal',
    })
  })
})

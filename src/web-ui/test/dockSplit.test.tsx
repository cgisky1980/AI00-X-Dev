// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DisplayRegion, LayoutPreference } from '../src/tools/desktopLayout'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  layout: { current: null as LayoutPreference | null },
  region: { current: null as DisplayRegion | null },
  invoke: vi.fn(),
}))

const REGION: DisplayRegion = {
  monitorId: '\\.\\DISPLAY1',
  primary: true,
  revision: 1,
  scaleFactor: 1,
  bounds: { x: 0, y: 0, width: 2560, height: 1440 },
  reservedEdges: { left: 0, top: 0, right: 0, bottom: 0 },
  usable: { x: 0, y: 0, width: 2560, height: 1440 },
  dockReservation: null,
  content: { x: 0, y: 0, width: 2560, height: 1440 },
  boundsLocal: { x: 0, y: 0, width: 2560, height: 1440 },
  usableLocal: { x: 0, y: 0, width: 2560, height: 1440 },
  contentLocal: { x: 0, y: 0, width: 2560, height: 1440 },
  reservedEdgesLocal: { left: 0, top: 0, right: 0, bottom: 0 },
  dockReservationLocal: null,
}

const MONITOR = {
  x: 0, y: 0, width: 2560, height: 1440,
  workX: 0, workY: 0, workWidth: 2560, workHeight: 1440,
  scaleFactor: 1,
}

const PINNED = [{
  id: 'app:demo-notes',
  label: 'Demo Notes',
  kind: 'exe',
  path: 'C:\\demo\\notes.exe',
  processName: 'notes.exe',
  source: 'dock',
}]

let prefs: Record<string, string> = {}

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: mocks.invoke,
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}))

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: 'overlay', setFocus: async () => {} }),
}))

vi.mock('../src/tools/desktopLayout', () => ({
  useLayoutPreferenceState: () => mocks.layout.current,
  useDisplayRegion: () => mocks.region.current,
}))

vi.mock('@ai00-x/design-system/react', () => ({
  BrandMark: () => null,
  ContextMenu: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  ContextMenuTrigger: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  ContextMenuContent: () => null,
  ContextMenuItem: () => null,
  ContextMenuSeparator: () => null,
  Popover: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  PopoverContent: () => null,
  PopoverAnchor: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}))

vi.mock('../src/tools/dock/DockTray', () => ({
  DockClock: () => null,
  TrayIcons: () => null,
}))

vi.mock('../src/tools/dock/trayApi', () => ({
  trayApi: {
    setNative: vi.fn(async () => false),
    list: vi.fn(async () => []),
    trigger: vi.fn(async () => {}),
  },
}))

vi.mock('../src/tools/island/components/activities/ToolsActivity', () => ({
  ToolsActivity: () => null,
}))

vi.mock('../src/tools/spotlight/Spotlight', () => ({
  executeSpotlight: vi.fn(async () => true),
  ItemIcon: () => null,
}))

vi.mock('@/infrastructure/i18n', () => ({
  useI18n: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}))

vi.mock('@/infrastructure/overlay', () => ({
  refreshRegions: vi.fn(),
}))

vi.mock('@/infrastructure/account/api', () => ({
  getMyProfile: vi.fn(async () => ({ avatarSnapshot: null })),
}))

vi.mock('@/app/member-chat/components/avatarSnapshot', () => ({
  isAvatarSnapshotDataUrl: () => false,
}))

vi.mock('@/app/scenes/settings/openDesktopSettings', () => ({
  openDesktopSettings: vi.fn(async () => {}),
}))

vi.mock('@/infrastructure/windows/windowBus', () => ({
  subscribeWindowMessage: () => () => {},
}))

vi.mock('@/infrastructure/windows/WindowAPI', () => ({
  WindowAPI: { open: vi.fn(async () => {}) },
}))

vi.mock('@/shared/utils/logger', () => ({
  createLogger: () => ({ debug: () => {}, warn: () => {}, info: () => {}, error: () => {} }),
}))

import { Dock } from '../src/tools/dock/Dock'

const SIDE_LEFT: LayoutPreference = {
  version: 1, layout: 'side', edge: 'left', mode: 'smart', monitorId: null,
}

const LEGACY: LayoutPreference = {
  version: 1, layout: 'legacy', edge: 'left', mode: 'smart', monitorId: null,
}

let root: Root | null = null
let host: HTMLDivElement | null = null

const flush = async () => {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => { await Promise.resolve() })
  }
}

async function renderDock(layout: LayoutPreference, region: DisplayRegion | null = REGION) {
  mocks.layout.current = layout
  mocks.region.current = region
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root?.render(<Dock />) })
  await flush()
  return host
}

describe('side layout split: bottom wings stay, only apps move to the side', () => {
  beforeEach(() => {
    prefs = {
      'desktop.dock.enabled': '1',
      'desktop.dock.pinned': JSON.stringify(PINNED),
      'desktop.dock.appearance': JSON.stringify({
        iconScale: 'standard', autoHide: true, magnify: true, showLauncher: true,
      }),
      'desktop.dock.hideTaskbar': '0',
    }
    mocks.invoke.mockImplementation(async (cmd: string, args?: { key?: string }) => {
      switch (cmd) {
        case 'desktop_shell_mode': return false
        case 'pref_get': return prefs[args?.key ?? ''] ?? null
        case 'dock_list_windows': return []
        case 'dock_list_apps': return []
        case 'dock_screen_state': return { fullscreen: false, maximized: false }
        case 'dock_status_snapshot': return {
          ime: 'en', volume: null, muted: null,
          wifiSupported: false, wifiConnected: null, batteryPercent: null, batteryCharging: null,
        }
        case 'dock_overlay_monitor': return MONITOR
        case 'dock_display_region': return REGION
        case 'dock_apply_system_bars': return {
          takeoverRequested: false, takeoverActive: false, originalMode: null,
          failure: null, revision: 1, region: REGION,
        }
        case 'dock_set_taskbar_hidden': return false
        case 'spotlight_query': return []
        default: return null
      }
    })
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true })
  })

  afterEach(() => {
    if (root) act(() => root?.unmount())
    host?.remove()
    root = null
    host = null
    mocks.invoke.mockReset()
  })

  it('keeps start/search in the bottom-left wing and tray/system in the bottom-right wing (side)', async () => {
    const container = await renderDock(SIDE_LEFT)

    const bottom = container.querySelector('.ai-dock[data-layout="side"]')
    expect(bottom).toBeTruthy()
    if (!bottom) return

    const systemWing = bottom.querySelector('.ai-dock-drop--system')
    const statusWing = bottom.querySelector('.ai-dock-drop--status')
    expect(systemWing).toBeTruthy()
    expect(statusWing).toBeTruthy()

    // 左下角：开始 / 搜索 / 设置 / 工具 / 任务视图保持原位
    expect(systemWing?.querySelector('.ai-dock__start')).toBeTruthy()
    expect(systemWing?.querySelector('.ai-dock__search')).toBeTruthy()
    expect(systemWing?.querySelector('.ai-dock__taskview')).toBeTruthy()
    // 右下角：输入法 / 音量 / 通知 / 显示桌面保持原位
    expect(statusWing?.querySelector('.ai-dock__ime')).toBeTruthy()
    expect(statusWing?.querySelector('.ai-dock__showdesktop')).toBeTruthy()
    expect(statusWing?.querySelector('.ai-dock__status-icon')).toBeTruthy()

    // 底部中央不渲染中段应用（留给底岛）
    expect(bottom.querySelector('.ai-dock-drop--apps')).toBeNull()
    expect(bottom.querySelector('.ai-dock__items')).toBeNull()
    expect(bottom.querySelector('.ai-dock__item')).toBeNull()
  })

  it('renders only pinned/running apps inside the side bar, without wings content', async () => {
    const container = await renderDock(SIDE_LEFT)

    const side = container.querySelector('.ai-dock--side')
    expect(side).toBeTruthy()
    if (!side) return
    expect(side.getAttribute('data-edge')).toBe('left')
    expect(side.getAttribute('aria-label')).toBe('固定应用与运行窗口')
    expect(side.querySelector('.ai-dock__items .ai-dock__item')).toBeTruthy()
    expect(side.querySelector('.ai-dock__item')?.getAttribute('title')).toBe('Demo Notes')

    // 侧栏内不含任何两翼内容
    expect(side.querySelector('.ai-dock-drop--system')).toBeNull()
    expect(side.querySelector('.ai-dock-drop--status')).toBeNull()
    expect(side.querySelector('.ai-dock__start')).toBeNull()
    expect(side.querySelector('.ai-dock__search')).toBeNull()
    expect(side.querySelector('.ai-dock__ime')).toBeNull()
    expect(side.querySelector('.ai-dock__showdesktop')).toBeNull()
  })

  it('supports the right edge while keeping both bottom wings', async () => {
    const container = await renderDock({ ...SIDE_LEFT, edge: 'right' })
    const side = container.querySelector('.ai-dock--side')
    expect(side?.getAttribute('data-edge')).toBe('right')
    expect(container.querySelector('.ai-dock[data-layout="side"] .ai-dock-drop--system')).toBeTruthy()
    expect(container.querySelector('.ai-dock[data-layout="side"] .ai-dock-drop--status')).toBeTruthy()
    expect(container.querySelector('.ai-dock-drop--apps')).toBeNull()
  })

  it('keeps legacy layout with all three bottom segments and no side bar', async () => {
    const container = await renderDock(LEGACY)

    const bottom = container.querySelector('.ai-dock[data-layout="legacy"]')
    expect(bottom).toBeTruthy()
    expect(bottom?.querySelector('.ai-dock-drop--system')).toBeTruthy()
    expect(bottom?.querySelector('.ai-dock-drop--apps .ai-dock__items .ai-dock__item')).toBeTruthy()
    expect(bottom?.querySelector('.ai-dock-drop--status')).toBeTruthy()
    expect(container.querySelector('.ai-dock--side')).toBeNull()
  })
})

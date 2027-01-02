/**
 * 侧栏布局（side）纯逻辑：几何、触边判定、可见性与系统栏请求。
 *
 * 口径来自 计划/接口.md v1 与 规范 §10.0：
 * - 侧栏置于 usableLocal 内（左 x=usableLocal.x；右 x=usableLocal.x+usableLocal.width−栏宽）；
 * - 触边用 global_pointer 物理坐标与 DisplayRegion.bounds（半开区间），阈值 round(10×scaleFactor)；
 * - legacy 继续用底部触边，但同样校验所在显示器物理范围。
 */
import type {
  DisplayRegion,
  LayoutPreference,
  LayoutRect,
  SystemBarsRequest,
} from '../desktopLayout'

export const SIDEBAR_WIDTH_LOGICAL = 56
export const EDGE_REVEAL_LOGICAL = 10

export type SidebarEdge = LayoutPreference['edge']
export type SidebarMode = LayoutPreference['mode']
export type RevealEdge = SidebarEdge | 'bottom'
export type ForegroundState = SystemBarsRequest['foreground']

export interface PhysicalPoint {
  x: number
  y: number
}

export interface PhysicalRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ViewportSize {
  width: number
  height: number
}

/** 逻辑阈值 10px 折算为物理像素：100%→10、150%→15、200%→20。 */
export function revealThresholdPx(scaleFactor: number): number {
  const scale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1
  return Math.round(EDGE_REVEAL_LOGICAL * scale)
}

/**
 * 指针是否触发指定边的唤出。
 * 先判指针是否在目标显示器物理矩形内（半开区间，防跨屏误触），再判贴边。
 */
export function isPointerAtRevealEdge(
  pointer: PhysicalPoint,
  bounds: PhysicalRect,
  scaleFactor: number,
  edge: RevealEdge
): boolean {
  const { x, y } = pointer
  const insideX = x >= bounds.x && x < bounds.x + bounds.width
  const insideY = y >= bounds.y && y < bounds.y + bounds.height
  if (!insideX || !insideY) return false
  const threshold = revealThresholdPx(scaleFactor)
  if (edge === 'left') return x <= bounds.x + threshold
  if (edge === 'right') return x >= bounds.x + bounds.width - threshold
  return y >= bounds.y + bounds.height - threshold
}

/** 侧栏矩形：置于 usableLocal 内，整高。 */
export function resolveSidebarRect(
  edge: SidebarEdge,
  usable: LayoutRect,
  width: number = SIDEBAR_WIDTH_LOGICAL
): LayoutRect {
  const clampedWidth = Math.max(0, Math.min(width, usable.width))
  return edge === 'left'
    ? { x: usable.x, y: usable.y, width: clampedWidth, height: usable.height }
    : { x: usable.x + usable.width - clampedWidth, y: usable.y, width: clampedWidth, height: usable.height }
}

/** 显示区域可用时用 usableLocal；null 时按视口安全降级（不写未知几何）。 */
export function sidebarRectFromRegion(
  region: DisplayRegion | null,
  edge: SidebarEdge,
  viewport: ViewportSize,
  width: number = SIDEBAR_WIDTH_LOGICAL
): LayoutRect {
  if (region) return resolveSidebarRect(edge, region.usableLocal, width)
  return resolveSidebarRect(edge, { x: 0, y: 0, width: viewport.width, height: viewport.height }, width)
}

export function foregroundState(state: { fullscreen: boolean; maximized: boolean }): ForegroundState {
  if (state.fullscreen) return 'fullscreen'
  if (state.maximized) return 'maximized'
  return 'normal'
}

/** 常驻全屏让位；智能在最大化/全屏隐藏；贴边始终隐藏待唤出。 */
export function isSidebarAutoHidden(mode: SidebarMode, foreground: ForegroundState): boolean {
  if (foreground === 'fullscreen') return true
  if (mode === 'edge') return true
  if (mode === 'smart' && foreground === 'maximized') return true
  return false
}

export interface SidebarVisibilityInput {
  mode: SidebarMode
  foreground: ForegroundState
  revealed: boolean
  held: boolean
}

export function resolveSidebarVisible(input: SidebarVisibilityInput): boolean {
  return !isSidebarAutoHidden(input.mode, input.foreground) || input.revealed || input.held
}

export interface SystemBarsRequestInput {
  layout: LayoutPreference
  enabled: boolean
  takeover: boolean
  foreground: ForegroundState
  hasRegion: boolean
  /** 目标显示器是否主屏（v1.1：仅主屏且接管成功才允许预留，副屏/未接管/失败不改系统工作区）。 */
  primary: boolean
}

/**
 * side 布局系统栏请求：仅常驻 + 主屏 + 请求接管且显示区域已知时申请预留；
 * 无显示区域（null）或未接管时禁用占位（实际以 dockReservationLocal 为准）。
 */
export function buildSystemBarsRequest(input: SystemBarsRequestInput): SystemBarsRequest {
  const side = input.enabled && input.layout.layout === 'side'
  const takeover = side && input.takeover
  const reserve =
    side && takeover && input.layout.mode === 'always' && input.hasRegion && input.primary
      ? { edge: input.layout.edge, widthLogical: SIDEBAR_WIDTH_LOGICAL }
      : null
  return {
    takeover,
    reserve,
    monitorId: input.layout.monitorId,
    foreground: input.foreground,
  }
}

export type SerialQueue = <T>(task: () => Promise<T>) => Promise<T>

/**
 * 串行队列：系统栏变更按提交顺序依次执行，前序失败不阻断后续任务。
 * 用于 side 释放/应用与 legacy 接管/还原，避免独立异步 invoke 完成顺序颠倒。
 */
export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(task: () => Promise<T>): Promise<T> => {
    const next = tail.catch(() => {}).then(task)
    tail = next.catch(() => {})
    return next
  }
}

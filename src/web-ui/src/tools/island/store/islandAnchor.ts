import type { DisplayRegion, LayoutRect } from '@/tools/desktopLayout'

/** side 布局底岛：脚部/轮廓/焦点环留白（逻辑 px，与冻结样例 C3/C4 一致）。 */
export const ISLAND_FOOT_CLEARANCE = 14
/** side 布局 Ask / Sidecar / 历史卡与岛之间的间距（冻结样例 C3 gap=8）。 */
export const ISLAND_PANEL_GAP = 8
/** side 布局附属面板距 contentLocal 边缘的最小安全距离。 */
export const ISLAND_PANEL_EDGE = 8

export interface IslandAnchorRect extends LayoutRect {
  /** 岛水平中心（shell 用 translateX(-50%) 定位）。 */
  centerX: number
  /** 岛底边（视口局部逻辑 y，不含脚部留白）。 */
  bottom: number
}

export type IslandBubbleSide = 'right' | 'left' | 'above' | 'below'

export interface IslandBubblePlacement {
  left: number
  top: number
  side: IslandBubbleSide
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

/** 底岛锚定：contentLocal 内水平居中，底边留脚部留白，向上随形态长高。 */
export function anchorIslandBottom(input: {
  content: LayoutRect
  islandWidth: number
  islandHeight: number
  footClearance?: number
}): IslandAnchorRect {
  const { content, islandWidth, islandHeight } = input
  const clearance = input.footClearance ?? ISLAND_FOOT_CLEARANCE
  const maxX = content.x + Math.max(0, content.width - islandWidth)
  const x = clamp(content.x + (content.width - islandWidth) / 2, content.x, maxX)
  const bottomEdge = content.y + content.height - clearance
  const y = Math.max(content.y, bottomEdge - islandHeight)
  return { x, y, width: islandWidth, height: islandHeight, centerX: x + islandWidth / 2, bottom: y + islandHeight }
}

/** side 布局的 Ask / Sidecar 定位：依次右、左、上，并夹紧在 contentLocal 内。 */
export function placeIslandBubble(input: {
  anchor: LayoutRect
  width: number
  height: number
  content: LayoutRect
  gap?: number
  edge?: number
}): IslandBubblePlacement {
  const { anchor, width, height, content } = input
  const gap = input.gap ?? ISLAND_PANEL_GAP
  const edge = input.edge ?? ISLAND_PANEL_EDGE
  const minX = content.x + edge
  const maxX = content.x + content.width - edge - width
  const minY = content.y + edge
  const maxY = content.y + content.height - edge - height
  const right = anchor.x + anchor.width + gap
  if (right + width <= content.x + content.width - edge) {
    return { left: right, top: clamp(anchor.y + anchor.height / 2 - height / 2, minY, maxY), side: 'right' }
  }
  const left = anchor.x - gap - width
  if (left >= minX) {
    return { left, top: clamp(anchor.y + anchor.height / 2 - height / 2, minY, maxY), side: 'left' }
  }
  const above = anchor.y - gap - height
  return {
    left: clamp(anchor.x + anchor.width / 2 - width / 2, minX, maxX),
    top: Math.max(minY, above),
    side: 'above',
  }
}

export type IslandHistoryPlacement = 'left' | 'above'

/**
 * 历史卡定位：优先岛左侧底对齐；左侧放不下时改到岛上方并限高滚动。
 * 返回的 top 是历史卡顶边；maxHeight 为可用高度（窄屏滚动）。
 */
export function placeIslandHistory(input: {
  anchor: LayoutRect
  panelWidth: number
  panelHeight: number
  content: LayoutRect
  gap?: number
  edge?: number
}): { placement: IslandHistoryPlacement; left: number; top: number; width: number; maxHeight: number } {
  const { anchor, panelWidth, panelHeight, content } = input
  const gap = input.gap ?? ISLAND_PANEL_GAP
  const edge = input.edge ?? ISLAND_PANEL_EDGE
  const minX = content.x + edge
  const left = anchor.x - gap - panelWidth
  if (left >= minX) {
    const bottom = anchor.y + anchor.height
    const top = Math.max(content.y + edge, bottom - panelHeight)
    return { placement: 'left', left, top, width: panelWidth, maxHeight: bottom - top }
  }
  const width = Math.min(panelWidth, Math.max(0, content.width - edge * 2))
  const maxLeft = content.x + content.width - edge - width
  const top = content.y + edge
  return {
    placement: 'above',
    left: clamp(anchor.x + anchor.width / 2 - width / 2, minX, maxLeft),
    top,
    width,
    maxHeight: Math.max(0, anchor.y - gap - top),
  }
}

/** 取底岛可用的内容矩形：优先 A 冻结的 DisplayRegion.contentLocal，缺失时退回视口安全区。 */
export function islandContentRect(region: DisplayRegion | null | undefined, viewport: { width: number; height: number }): LayoutRect {
  if (region?.contentLocal && region.contentLocal.width > 0 && region.contentLocal.height > 0) return region.contentLocal
  if (region?.usableLocal && region.usableLocal.width > 0 && region.usableLocal.height > 0) return region.usableLocal
  return { x: 0, y: 0, width: viewport.width, height: viewport.height }
}

/** 歌词浮层在 side 布局下抬到底岛上方；空间不足时返回 null（调用方隐藏歌词）。 */
export function lyricsAboveIsland(input: {
  island: IslandAnchorRect
  lyricsHeight: number
  content: LayoutRect
  gap?: number
  edge?: number
}): { bottom: number; maxHeight: number } | null {
  const { island, lyricsHeight, content } = input
  const gap = input.gap ?? ISLAND_PANEL_GAP
  const edge = input.edge ?? ISLAND_PANEL_EDGE
  const bottom = island.y - gap
  const topLimit = content.y + edge
  if (bottom - lyricsHeight < topLimit) return null
  return { bottom, maxHeight: bottom - topLimit }
}

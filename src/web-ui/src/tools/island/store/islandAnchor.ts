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

/**
 * 底岛锚定：在可用区（v2 起为 usableLocal）水平居中，底边留脚部留白，向上随形态长高。
 * 窄屏时若与底部左右水滴水平重叠，则上移避让到障碍顶边之上（obstacleGap 默认=脚部留白）。
 */
export function anchorIslandBottom(input: {
  content: LayoutRect
  islandWidth: number
  islandHeight: number
  footClearance?: number
  /** 底部左右水滴（或其它底部障碍）的视口局部矩形；仅与岛水平重叠且与可用区相交时触发上移避让。 */
  dockSegments?: readonly LayoutRect[]
  /** 上移避让时岛底边与障碍顶边的间距；默认等于 footClearance。 */
  obstacleGap?: number
}): IslandAnchorRect {
  const { content, islandWidth, islandHeight } = input
  const clearance = input.footClearance ?? ISLAND_FOOT_CLEARANCE
  const obstacleGap = input.obstacleGap ?? clearance
  const maxX = content.x + Math.max(0, content.width - islandWidth)
  const x = clamp(content.x + (content.width - islandWidth) / 2, content.x, maxX)
  let bottomEdge = content.y + content.height - clearance
  const contentBottom = content.y + content.height
  let avoidTop: number | undefined
  for (const segment of input.dockSegments ?? []) {
    if (segment.width < 1 || segment.height < 1) continue
    // 隐藏（移出视口/可用区）的底栏段不参与避让。
    if (segment.y >= contentBottom || segment.y + segment.height <= content.y) continue
    const overlapsX = x < segment.x + segment.width && x + islandWidth > segment.x
    if (!overlapsX) continue
    const top = segment.y - obstacleGap
    avoidTop = avoidTop === undefined ? top : Math.min(avoidTop, top)
  }
  if (avoidTop !== undefined) bottomEdge = Math.min(bottomEdge, avoidTop)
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

/**
 * 取底岛可用的内容矩形：v2 纠偏后底岛按物理可用区 `usableLocal` 居中/夹紧（侧栏只承载中段应用，
 * 不再用全高 contentLocal 偏移底岛中心）；缺失时依次退回 contentLocal 与视口安全区。
 */
export function islandContentRect(region: DisplayRegion | null | undefined, viewport: { width: number; height: number }): LayoutRect {
  if (region?.usableLocal && region.usableLocal.width > 0 && region.usableLocal.height > 0) return region.usableLocal
  if (region?.contentLocal && region.contentLocal.width > 0 && region.contentLocal.height > 0) return region.contentLocal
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

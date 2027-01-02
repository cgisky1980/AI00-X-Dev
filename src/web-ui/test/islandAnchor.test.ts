import { describe, expect, it } from 'vitest'
import {
  ISLAND_FOOT_CLEARANCE,
  anchorIslandBottom,
  islandContentRect,
  lyricsAboveIsland,
  placeIslandBubble,
  placeIslandHistory,
} from '../src/tools/island/store/islandAnchor'

const L1 = { width: 112, height: 48 }
const L3 = { width: 332, height: 320 }

describe('底岛锚定（side 布局冻结样例）', () => {
  it('C3 窄屏 800×600 常驻左 56：L3 底边留脚部 14px，contentLocal 水平居中', () => {
    const content = { x: 56, y: 0, width: 744, height: 600 }
    const rect = anchorIslandBottom({ content, islandWidth: L3.width, islandHeight: L3.height })
    expect(rect).toMatchObject({ x: 262, y: 266, width: 332, height: 320, centerX: 428, bottom: 586 })
  })

  it('C3 智能模式无预留：contentLocal=usableLocal=(0,0,800,600)', () => {
    const rect = anchorIslandBottom({ content: { x: 0, y: 0, width: 800, height: 600 }, islandWidth: L3.width, islandHeight: L3.height })
    expect(rect).toMatchObject({ x: 234, y: 266, centerX: 400, bottom: 586 })
  })

  it('C4 拔屏后 DISPLAY1 content=(56,0,2504,1440)：L1 (1252,1378,112,48)', () => {
    const rect = anchorIslandBottom({ content: { x: 56, y: 0, width: 2504, height: 1440 }, islandWidth: L1.width, islandHeight: L1.height })
    expect(rect).toMatchObject({ x: 1252, y: 1378, width: 112, height: 48, centerX: 1308, bottom: 1426 })
  })

  it('C2a 主屏右停靠 64：L1 按 content 居中 x=1192', () => {
    const rect = anchorIslandBottom({ content: { x: 0, y: 0, width: 2496, height: 1440 }, islandWidth: L1.width, islandHeight: L1.height })
    expect(rect).toMatchObject({ x: 1192, y: 1378 })
  })

  it('C1 左副屏 150% + 底部系统栏：content=(56,0,1864,1152) 已扣系统栏', () => {
    const rect = anchorIslandBottom({ content: { x: 56, y: 0, width: 1864, height: 1152 }, islandWidth: L1.width, islandHeight: L1.height })
    expect(rect).toMatchObject({ x: 932, y: 1090, bottom: 1138 })
    expect(ISLAND_FOOT_CLEARANCE).toBe(14)
  })

  it('内容区过窄/过矮时夹紧在 contentLocal 内', () => {
    const rect = anchorIslandBottom({ content: { x: 10, y: 0, width: 300, height: 200 }, islandWidth: L3.width, islandHeight: L3.height })
    expect(rect.x).toBe(10)
    expect(rect.y).toBe(0)
  })
})

describe('Ask 气泡定位（side 布局：右→左→上，夹紧 contentLocal）', () => {
  it('C3 窄屏：右侧与左侧均不足时向上避让', () => {
    const content = { x: 56, y: 0, width: 744, height: 600 }
    const island = anchorIslandBottom({ content, islandWidth: L3.width, islandHeight: L3.height })
    expect(placeIslandBubble({ anchor: island, width: 320, height: 160, content }))
      .toEqual({ left: 268, top: 98, side: 'above' })
  })

  it('C3 智能模式：向上避让 (240,98)', () => {
    const content = { x: 0, y: 0, width: 800, height: 600 }
    const island = anchorIslandBottom({ content, islandWidth: L3.width, islandHeight: L3.height })
    expect(placeIslandBubble({ anchor: island, width: 320, height: 160, content }))
      .toEqual({ left: 240, top: 98, side: 'above' })
  })

  it('宽屏右侧空间足够时贴岛右侧并垂直居中', () => {
    const content = { x: 0, y: 0, width: 1600, height: 900 }
    const island = anchorIslandBottom({ content, islandWidth: L3.width, islandHeight: L3.height })
    const placed = placeIslandBubble({ anchor: island, width: 320, height: 160, content })
    expect(placed.side).toBe('right')
    expect(placed.left).toBe(island.x + island.width + 8)
    expect(placed.top).toBe(island.y + island.height / 2 - 80)
  })

  it('右侧不足翻左，左侧空间足够时贴岛左侧', () => {
    const content = { x: 0, y: 0, width: 1000, height: 900 }
    const island = { x: 620, y: 500, width: 332, height: 320 }
    const placed = placeIslandBubble({ anchor: island, width: 320, height: 160, content })
    expect(placed.side).toBe('left')
    expect(placed.left).toBe(island.x - 8 - 320)
  })
})

describe('历史卡与歌词（side 布局）', () => {
  it('宽屏优先贴岛左侧底对齐', () => {
    const content = { x: 0, y: 0, width: 1600, height: 900 }
    const island = anchorIslandBottom({ content, islandWidth: L3.width, islandHeight: L3.height })
    const placed = placeIslandHistory({ anchor: island, panelWidth: 384, panelHeight: 384, content })
    expect(placed.placement).toBe('left')
    expect(placed.left).toBe(island.x - 8 - 384)
    expect(placed.top + placed.maxHeight).toBe(island.bottom)
  })

  it('窄屏改到岛上方并限高滚动', () => {
    const content = { x: 56, y: 0, width: 744, height: 600 }
    const island = anchorIslandBottom({ content, islandWidth: L3.width, islandHeight: L3.height })
    const placed = placeIslandHistory({ anchor: island, panelWidth: 384, panelHeight: 384, content })
    expect(placed.placement).toBe('above')
    expect(placed.top).toBe(8)
    expect(placed.maxHeight).toBe(island.y - 8 - 8)
    expect(placed.left + placed.width).toBeLessThanOrEqual(content.x + content.width - 8)
  })

  it('歌词抬到岛上方，空间不足返回 null 以便隐藏', () => {
    const content = { x: 0, y: 0, width: 1600, height: 900 }
    const island = anchorIslandBottom({ content, islandWidth: L3.width, islandHeight: L3.height })
    expect(lyricsAboveIsland({ island, lyricsHeight: 200, content }))
      .toEqual({ bottom: island.y - 8, maxHeight: island.y - 8 - 8 })
    const short = { x: 0, y: 0, width: 1600, height: 400 }
    expect(lyricsAboveIsland({ island: anchorIslandBottom({ content: short, islandWidth: L3.width, islandHeight: L3.height }), lyricsHeight: 200, content: short })).toBeNull()
  })
})

describe('显示区域回退', () => {
  it('无 DisplayRegion 时退回视口矩形，不写未知几何', () => {
    expect(islandContentRect(null, { width: 1280, height: 720 })).toEqual({ x: 0, y: 0, width: 1280, height: 720 })
    const region = {
      contentLocal: { x: 56, y: 0, width: 744, height: 600 },
      usableLocal: { x: 0, y: 0, width: 800, height: 600 },
    } as never
    expect(islandContentRect(region, { width: 1280, height: 720 })).toEqual({ x: 56, y: 0, width: 744, height: 600 })
  })
})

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
  })

  it('v2 纠偏：优先 usableLocal（物理可用区中央），不被全高侧栏预留 contentLocal 偏移', () => {
    const region = {
      contentLocal: { x: 56, y: 0, width: 744, height: 600 },
      usableLocal: { x: 0, y: 0, width: 800, height: 600 },
    } as never
    expect(islandContentRect(region, { width: 1280, height: 720 })).toEqual({ x: 0, y: 0, width: 800, height: 600 })
  })

  it('usableLocal 缺失或为 0 时退回 contentLocal', () => {
    const region = {
      contentLocal: { x: 56, y: 0, width: 744, height: 600 },
      usableLocal: { x: 0, y: 0, width: 0, height: 0 },
    } as never
    expect(islandContentRect(region, { width: 1280, height: 720 })).toEqual({ x: 56, y: 0, width: 744, height: 600 })
  })
})

describe('v2 纠偏：usableLocal 居中与窄屏上移避让底部两段', () => {
  const usable = { x: 0, y: 0, width: 800, height: 600 }

  it('宽屏（3413×1440）左右水滴在两端，不与居中岛重叠：岛仍在可用区底部居中', () => {
    const content = { x: 0, y: 0, width: 3413, height: 1440 }
    const left = { x: 0, y: 1376, width: 260, height: 64 }
    const right = { x: 3113, y: 1376, width: 300, height: 64 }
    const island = anchorIslandBottom({
      content, islandWidth: L3.width, islandHeight: L3.height, dockSegments: [left, right],
    })
    expect(island.x).toBe((3413 - 332) / 2)
    expect(island.y).toBe(1440 - 14 - 320)
  })

  it('窄屏 800×600：岛居中在左右水滴之间（不重叠）时不需上移', () => {
    const left = { x: 0, y: 536, width: 220, height: 64 }
    const right = { x: 580, y: 536, width: 220, height: 64 }
    const island = anchorIslandBottom({
      content: usable, islandWidth: L3.width, islandHeight: L3.height, dockSegments: [left, right],
    })
    expect(island.x).toBe(234)
    expect(island.y).toBe(266)
  })

  it('窄屏左右水滴与岛水平重叠时上移避让到水滴顶边上方（留脚部/避让间距）', () => {
    const left = { x: 0, y: 536, width: 300, height: 64 }
    const right = { x: 500, y: 536, width: 300, height: 64 }
    const island = anchorIslandBottom({
      content: usable, islandWidth: L3.width, islandHeight: L3.height, dockSegments: [left, right],
    })
    expect(island.x).toBe(234)
    expect(island.bottom).toBe(536 - 14)
    expect(island.y).toBe(536 - 14 - 320)
  })

  it('只与一侧水滴重叠也上移；不同高度水滴取更高者（更小 y）', () => {
    const left = { x: 0, y: 536, width: 300, height: 64 }
    const right = { x: 500, y: 520, width: 300, height: 80 }
    const island = anchorIslandBottom({
      content: usable, islandWidth: L3.width, islandHeight: L3.height, dockSegments: [left],
    })
    expect(island.bottom).toBe(536 - 14)
    const both = anchorIslandBottom({
      content: usable, islandWidth: L3.width, islandHeight: L3.height, dockSegments: [left, right],
    })
    expect(both.bottom).toBe(520 - 14)
  })

  it('隐藏/移出可用区的底栏段（如智能隐藏时 transform 移出视口）不参与避让', () => {
    const hidden = { x: 0, y: 640, width: 300, height: 64 }
    const island = anchorIslandBottom({
      content: usable, islandWidth: L3.width, islandHeight: L3.height, dockSegments: [hidden],
    })
    expect(island.y).toBe(266)
  })

  it('避让后上方空间不足时岛顶夹紧可用区顶边', () => {
    const left = { x: 0, y: 300, width: 300, height: 64 }
    const island = anchorIslandBottom({
      content: usable, islandWidth: L3.width, islandHeight: L3.height, dockSegments: [left],
    })
    expect(island.y).toBe(0)
  })
})

describe('T04 边界：窄屏/极矮可用区/拔屏', () => {
  it('可用区比岛还窄时左缘夹紧 content.x，不越出可用区左边界', () => {
    const rect = anchorIslandBottom({
      content: { x: 56, y: 0, width: 200, height: 600 },
      islandWidth: L3.width, islandHeight: L3.height,
    })
    expect(rect.x).toBe(56)
    expect(rect.y).toBe(266)
  })

  it('极矮可用区（320 高）时岛顶夹紧 content.y，Ask 向上后夹紧顶部安全边', () => {
    const content = { x: 0, y: 0, width: 800, height: 320 }
    const island = anchorIslandBottom({ content, islandWidth: L3.width, islandHeight: L3.height })
    expect(island.y).toBe(0)
    const ask = placeIslandBubble({ anchor: island, width: 320, height: 160, content })
    expect(ask.side).toBe('above')
    expect(ask.top).toBe(8)
  })

  it('Ask 右侧恰好贴边（right+width === content.right-edge）时仍选右侧', () => {
    const content = { x: 0, y: 0, width: 1000, height: 600 }
    const anchor = { x: 100, y: 200, width: 112, height: 48 }
    const placed = placeIslandBubble({ anchor, width: 320, height: 160, content })
    expect(placed.side).toBe('right')
    expect(placed.left).toBe(220)
    const tight = { ...content, width: 220 + 320 + 8 }
    expect(placeIslandBubble({ anchor, width: 320, height: 160, content: tight }).side).toBe('right')
    expect(placeIslandBubble({ anchor, width: 320, height: 160, content: { ...tight, width: tight.width - 1 } }).side).toBe('above')
  })

  it('历史卡左侧恰好贴边时选 left；岛贴顶时上方限高为 0', () => {
    const content = { x: 0, y: 0, width: 1200, height: 600 }
    const anchor = { x: 8 + 384 + 8, y: 300, width: 112, height: 48 }
    expect(placeIslandHistory({ anchor, panelWidth: 384, panelHeight: 384, content }).placement).toBe('left')
    const topIsland = { x: 100, y: 0, width: 112, height: 48 }
    const above = placeIslandHistory({ anchor: topIsland, panelWidth: 384, panelHeight: 384, content })
    expect(above.placement).toBe('above')
    expect(above.maxHeight).toBe(0)
  })

  it('歌词恰好放下时不隐藏，少 1px 即隐藏', () => {
    const content = { x: 0, y: 0, width: 1200, height: 900 }
    const island = anchorIslandBottom({ content, islandWidth: L3.width, islandHeight: L3.height })
    const exact = island.y - 8 - 8
    expect(lyricsAboveIsland({ island, lyricsHeight: exact, content })).not.toBeNull()
    expect(lyricsAboveIsland({ island, lyricsHeight: exact + 1, content })).toBeNull()
  })

  it('拔屏前后同分辨率/不同 content 重新锚定结果不同，不缓存旧几何', () => {
    const before = anchorIslandBottom({ content: { x: 56, y: 0, width: 1864, height: 1152 }, islandWidth: L1.width, islandHeight: L1.height })
    const after = anchorIslandBottom({ content: { x: 56, y: 0, width: 2504, height: 1440 }, islandWidth: L1.width, islandHeight: L1.height })
    expect(before).toMatchObject({ x: 932, y: 1090 })
    expect(after).toMatchObject({ x: 1252, y: 1378 })
  })
})

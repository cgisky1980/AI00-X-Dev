import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../src/tools/island/store/islandTopicStore', () => ({
  useIslandTopicStore: { getState: () => ({ timeline: { id: 's1' }, getTopic: () => ({ id: 's1' }) }) },
}))

import {
  ISLAND_RESOURCE_MIME,
  addResourcesToDraft,
  clearIslandDraftReceipts,
  parseIslandResourceDrop,
  type IslandResourceItem,
} from '../src/tools/island/resourceDraft'
import { useIslandMaterials } from '../src/tools/island/store/islandMaterials'

const resources: Record<string, IslandResourceItem> = {
  a: { id: 'a', kind: 'text', label: '周报要点', text: '最近七天完成了三项工作' },
  b: { id: 'b', kind: 'file', label: '报告.pdf', files: ['C:/docs/report.pdf'] },
  c: { id: 'c', kind: 'image', label: '截图', image: 'data:image/png;base64,AAAA' },
  off: { id: 'off', kind: 'text', label: '离线项', text: '不可用', available: false },
  odd: { id: 'odd', kind: 'unknown-kind', label: '未知' },
}

function options(topic: { id: string }) {
  return {
    currentTopicId: () => topic.id,
    resolver: async (ids: string[]) => Object.fromEntries(ids.map(id => [id, resources[id]])),
  }
}

describe('F→D 加入草稿（冻结契约）', () => {
  beforeEach(() => {
    clearIslandDraftReceipts()
    useIslandMaterials.setState({ entries: {}, pending: undefined })
  })

  it('部分失败：a 有效、b 失效，按序只加有效项，ok=false，失败逐项原因', async () => {
    const topic = { id: 's1' }
    const result = await addResourcesToDraft({
      requestId: 'r1', target: { topicId: 's1' }, resourceIds: ['a', 'missing', 'off', 'odd', 'c'],
    }, options(topic))
    expect(result.ok).toBe(false)
    expect(result.added.map(item => item.resourceId)).toEqual(['a', 'c'])
    expect(result.failed).toEqual([
      { resourceId: 'missing', reason: 'unavailable' },
      { resourceId: 'off', reason: 'unavailable' },
      { resourceId: 'odd', reason: 'unsupported' },
    ])
    const draft = useIslandMaterials.getState().entries.s1
    expect(draft?.map(item => item.label)).toEqual(['周报要点', '截图'])
    expect(draft?.[0].selection).toContain('最近七天')
    expect(draft?.[0].resourceId).toBe('a')
  })

  it('重放 r1 不重复添加，返回同一结果', async () => {
    const topic = { id: 's1' }
    const request = { requestId: 'r1', target: { topicId: 's1' }, resourceIds: ['a', 'b'] }
    const first = await addResourcesToDraft(request, options(topic))
    const second = await addResourcesToDraft(request, options(topic))
    expect(first.ok).toBe(true)
    expect(second).toEqual(first)
    expect(useIslandMaterials.getState().entries.s1).toHaveLength(2)
  })

  it('目标切到 s2 后拒绝错投（wrong-target），不写入草稿', async () => {
    const topic = { id: 's2' }
    const result = await addResourcesToDraft({
      requestId: 'r2', target: { topicId: 's1' }, resourceIds: ['a'],
    }, options(topic))
    expect(result.ok).toBe(false)
    expect(result.added).toEqual([])
    expect(result.failed).toEqual([{ resourceId: 'a', reason: 'wrong-target' }])
    expect(useIslandMaterials.getState().entries.s1).toBeUndefined()
    expect(useIslandMaterials.getState().entries.s2).toBeUndefined()
  })

  it('异步解析期间切换会话：写入前重验，整单不落草稿', async () => {
    const topic = { id: 's1' }
    const resolver = async (ids: string[]) => {
      topic.id = 's2'
      return Object.fromEntries(ids.map(id => [id, resources[id]]))
    }
    const result = await addResourcesToDraft({
      requestId: 'r3', target: { topicId: 's1' }, resourceIds: ['a', 'b'],
    }, { currentTopicId: () => topic.id, resolver })
    expect(result.ok).toBe(false)
    expect(result.failed.every(item => item.reason === 'wrong-target')).toBe(true)
    expect(useIslandMaterials.getState().entries.s1).toBeUndefined()
  })

  it('同请求重复 ID 与草稿已有资源记为 duplicate，重试 b 用新请求', async () => {
    const topic = { id: 's1' }
    const first = await addResourcesToDraft({ requestId: 'r4', target: { topicId: 's1' }, resourceIds: ['a', 'a'] }, options(topic))
    expect(first.ok).toBe(false)
    expect(first.added.map(item => item.resourceId)).toEqual(['a'])
    expect(first.failed).toEqual([{ resourceId: 'a', reason: 'duplicate' }])
    const retry = await addResourcesToDraft({ requestId: 'r5', target: { topicId: 's1' }, resourceIds: ['a', 'b'] }, options(topic))
    expect(retry.failed).toEqual([{ resourceId: 'a', reason: 'duplicate' }])
    expect(retry.added.map(item => item.resourceId)).toEqual(['b'])
    expect(useIslandMaterials.getState().entries.s1).toHaveLength(2)
  })

  it('未注册解析器时不写入草稿（全部 unavailable）', async () => {
    const result = await addResourcesToDraft({
      requestId: 'r6', target: { topicId: 's1' }, resourceIds: ['a'],
    }, { currentTopicId: () => 's1' })
    expect(result.ok).toBe(false)
    expect(result.failed).toEqual([{ resourceId: 'a', reason: 'unavailable' }])
    expect(useIslandMaterials.getState().entries.s1).toBeUndefined()
  })

  it('只接受 application/x-ai00-resource 与 resourceIds 字段', () => {
    const payload = JSON.stringify({ resourceIds: ['a', 'b', '', 3], text: '不应读取' })
    expect(parseIslandResourceDrop(type => type === ISLAND_RESOURCE_MIME ? payload : '')).toEqual(['a', 'b'])
    expect(parseIslandResourceDrop(() => 'not-json')).toEqual([])
    expect(parseIslandResourceDrop(() => JSON.stringify({ ids: ['a'] }))).toEqual([])
  })

  it('话题切换后重放旧请求 r1 仍按 wrong-target 拒绝，不返回旧成功回执', async () => {
    const topic = { id: 's1' }
    const request = { requestId: 'r-replay-switch', target: { topicId: 's1' }, resourceIds: ['a'] }
    const first = await addResourcesToDraft(request, options(topic))
    expect(first.ok).toBe(true)
    topic.id = 's2'
    const replay = await addResourcesToDraft(request, options(topic))
    expect(replay.ok).toBe(false)
    expect(replay.failed).toEqual([{ resourceId: 'a', reason: 'wrong-target' }])
    expect(useIslandMaterials.getState().entries.s1).toHaveLength(1)
    expect(useIslandMaterials.getState().entries.s2).toBeUndefined()
  })

  it('解析器抛错时全部按 unavailable 处理且不写草稿，可换新请求重试', async () => {
    const topic = { id: 's1' }
    const failing = await addResourcesToDraft({
      requestId: 'r-throw', target: { topicId: 's1' }, resourceIds: ['a', 'b'],
    }, { currentTopicId: () => topic.id, resolver: async () => { throw new Error('store down') } })
    expect(failing.ok).toBe(false)
    expect(failing.failed).toEqual([
      { resourceId: 'a', reason: 'unavailable' },
      { resourceId: 'b', reason: 'unavailable' },
    ])
    expect(useIslandMaterials.getState().entries.s1).toBeUndefined()
    const retry = await addResourcesToDraft({
      requestId: 'r-throw-retry', target: { topicId: 's1' }, resourceIds: ['a', 'b'],
    }, options(topic))
    expect(retry.ok).toBe(true)
    expect(retry.added.map(item => item.resourceId)).toEqual(['a', 'b'])
  })

  it('非法 resourceId 记为 invalid；失败项用新请求单独重试只补失败项', async () => {
    const topic = { id: 's1' }
    const first = await addResourcesToDraft({
      requestId: 'r-invalid', target: { topicId: 's1' }, resourceIds: ['a', '', 'off', 'missing'],
    }, options(topic))
    expect(first.ok).toBe(false)
    expect(first.added.map(item => item.resourceId)).toEqual(['a'])
    expect(first.failed).toEqual([
      { resourceId: '', reason: 'invalid' },
      { resourceId: 'off', reason: 'unavailable' },
      { resourceId: 'missing', reason: 'unavailable' },
    ])
    const retry = await addResourcesToDraft({
      requestId: 'r-invalid-retry', target: { topicId: 's1' }, resourceIds: ['missing', 'b'],
    }, options(topic))
    expect(retry.ok).toBe(false)
    expect(retry.added.map(item => item.resourceId)).toEqual(['b'])
    expect(retry.failed).toEqual([{ resourceId: 'missing', reason: 'unavailable' }])
    const replay = await addResourcesToDraft({
      requestId: 'r-invalid-retry', target: { topicId: 's1' }, resourceIds: ['missing', 'b'],
    }, options(topic))
    expect(replay).toEqual(retry)
    expect(useIslandMaterials.getState().entries.s1?.map(item => item.resourceId)).toEqual(['a', 'b'])
  })
})

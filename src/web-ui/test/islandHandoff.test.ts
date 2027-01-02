import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearIslandHandoffState,
  runIslandHandoff,
  selectedHandoffText,
  type IslandHandoffDeps,
  type IslandHandoffRequest,
} from '../src/tools/island/store/islandHandoff'

function deps(overrides: Partial<IslandHandoffDeps> = {}): IslandHandoffDeps & {
  created: unknown[]
  focused: string[]
} {
  const created: unknown[] = []
  const focused: string[] = []
  return {
    created,
    focused,
    isTaskLive: () => true,
    focusExisting: (taskId: string) => { focused.push(taskId) },
    createNew: async (input: { requestId: string; title: string; text: string; sourceTopicId: string; messageIds: string[] }) => {
      created.push(input)
      return { taskId: 'task-new-1' }
    },
    ...overrides,
  }
}

const request = (overrides: Partial<IslandHandoffRequest> = {}): IslandHandoffRequest => ({
  requestId: 'handoff:t1:m1',
  sourceTopicId: 't1',
  messageIds: ['m1'],
  text: '整理最近七天的周报要点',
  target: { kind: 'new', workbenchId: 'tasks' },
  ...overrides,
})

describe('轻聊转工作台交接（T05）', () => {
  beforeEach(() => clearIslandHandoffState())

  it('连续点击两次（并发同 requestId）只建一次任务，两个调用得到同一 taskId', async () => {
    let resolve!: (value: { taskId: string }) => void
    const created: unknown[] = []
    const d = deps({
      createNew: (input: { requestId: string; title: string; text: string; sourceTopicId: string; messageIds: string[] }) => {
        created.push(input)
        return new Promise(resolveCreate => { resolve = resolveCreate })
      },
    })
    const first = runIslandHandoff(request(), d)
    const second = runIslandHandoff(request(), d)
    expect(created).toHaveLength(1)
    resolve({ taskId: 'task-1' })
    const [a, b] = await Promise.all([first, second])
    expect(a).toEqual({ ok: true, taskId: 'task-1', created: true })
    expect(b).toEqual(a)
    expect(created).toHaveLength(1)
    // 成功后再次点击命中回执，仍不新建。
    const third = await runIslandHandoff(request(), d)
    expect(third).toEqual(a)
    expect(created).toHaveLength(1)
  })

  it('只传选定消息范围与文本，不夹带整段会话', async () => {
    const d = deps()
    const result = await runIslandHandoff(request({
      messageIds: ['m2', 'm3'],
      text: '只把这两条转成任务',
    }), d)
    expect(result.ok).toBe(true)
    expect(d.created).toEqual([{
      requestId: 'handoff:t1:m1',
      title: '只把这两条转成任务',
      text: '只把这两条转成任务',
      sourceTopicId: 't1',
      messageIds: ['m2', 'm3'],
    }])
    expect(selectedHandoffText([
      { id: 'm1', role: 'user', text: '无关内容' },
      { id: 'm2', role: 'user', text: '第一条' },
      { id: 'm3', role: 'assistant', text: '第二条' },
    ], ['m2', 'm3', 'missing'])).toBe('用户：第一条\n助手：第二条')
  })

  it('已有任务只定位并复用 taskId，不新建；失效任务拒绝并可重试', async () => {
    const d = deps()
    const ok = await runIslandHandoff(request({ requestId: 'h-existing', target: { kind: 'existing', taskId: 'task-9' } }), d)
    expect(ok).toEqual({ ok: true, taskId: 'task-9', created: false })
    expect(d.focused).toEqual(['task-9'])
    expect(d.created).toHaveLength(0)

    const missing = await runIslandHandoff(request({ requestId: 'h-missing', target: { kind: 'existing', taskId: 'gone' } }), deps({ isTaskLive: () => false }))
    expect(missing).toMatchObject({ ok: false, reason: 'unavailable' })
  })

  it('建卡失败不缓存，可原样重试；非法请求被拒绝', async () => {
    let attempt = 0
    const d = deps({
      createNew: async () => {
        attempt++
        if (attempt === 1) return undefined
        return { taskId: 'task-retry' }
      },
    })
    const first = await runIslandHandoff(request({ requestId: 'h-retry' }), d)
    expect(first).toMatchObject({ ok: false, reason: 'failed' })
    const second = await runIslandHandoff(request({ requestId: 'h-retry' }), d)
    expect(second).toEqual({ ok: true, taskId: 'task-retry', created: true })
    expect(attempt).toBe(2)

    const bad = await runIslandHandoff(request({ requestId: ' ', text: '' }), d)
    expect(bad).toMatchObject({ ok: false, reason: 'invalid' })
    const otherWorkbench = await runIslandHandoff(request({
      requestId: 'h-bad-workbench', target: { kind: 'new', workbenchId: 'projects' as 'tasks' },
    }), d)
    expect(otherWorkbench).toMatchObject({ ok: false, reason: 'invalid' })
  })

  it('已有任务：并发双击只聚焦一次，完成后再次点击仍可重新定位，不新建任务', async () => {
    let release!: () => void
    let calls = 0
    const focused: string[] = []
    const d = deps({
      focusExisting: (taskId: string) => {
        focused.push(taskId)
        calls++
        if (calls === 1) return new Promise<void>(resolve => { release = resolve })
        return undefined
      },
    })
    const req = request({ requestId: 'h-existing-2', target: { kind: 'existing', taskId: 'task-9' } })
    const first = runIslandHandoff(req, d)
    const second = runIslandHandoff(req, d)
    expect(focused).toEqual(['task-9'])
    release()
    expect(await Promise.all([first, second])).toEqual([
      { ok: true, taskId: 'task-9', created: false },
      { ok: true, taskId: 'task-9', created: false },
    ])
    const again = await runIslandHandoff(req, d)
    expect(again).toEqual({ ok: true, taskId: 'task-9', created: false })
    expect(focused).toEqual(['task-9', 'task-9'])
    expect(d.created).toHaveLength(0)
  })

  it('定位既有任务抛错时失败不缓存，可重试', async () => {
    let attempts = 0
    const d = deps({
      focusExisting: () => {
        attempts++
        if (attempts === 1) throw new Error('window unavailable')
        return undefined
      },
    })
    const req = request({ requestId: 'h-existing-fail', target: { kind: 'existing', taskId: 'task-3' } })
    expect(await runIslandHandoff(req, d)).toMatchObject({ ok: false, reason: 'failed' })
    expect(await runIslandHandoff(req, d)).toEqual({ ok: true, taskId: 'task-3', created: false })
    expect(attempts).toBe(2)
  })

  it('requestId 前后空白归一：同键重放不重复建卡', async () => {
    const d = deps()
    const first = await runIslandHandoff(request({ requestId: '  h-space  ' }), d)
    const second = await runIslandHandoff(request({ requestId: 'h-space' }), d)
    expect(first).toEqual(second)
    expect(d.created).toHaveLength(1)
  })

  it('缺少目标任务、缺少来源会话或空文本时拒绝', async () => {
    const d = deps()
    expect(await runIslandHandoff(request({ requestId: 'h-no-task', target: { kind: 'existing', taskId: ' ' } }), d))
      .toMatchObject({ ok: false, reason: 'invalid' })
    expect(await runIslandHandoff(request({ requestId: 'h-no-topic', sourceTopicId: '' }), d))
      .toMatchObject({ ok: false, reason: 'invalid' })
    expect(await runIslandHandoff(request({ requestId: 'h-bad-msg', messageIds: [''] }), d))
      .toMatchObject({ ok: false, reason: 'invalid' })
    expect(d.created).toHaveLength(0)
  })
})

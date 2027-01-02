/**
 * D → 原有任务链路：轻聊转工作台 / 已有任务 / 新任务的交接契约（v1 冻结）。
 *
 * - 只传用户选定的内容（sourceTopicId + messageIds + text），不夹带整段会话；
 * - existing 只定位既有任务，复用 taskId，不新建；
 * - new 复用既有建任务路径，提交前同步锁 + requestId 回执，连续点击只建一次；
 * - 失败不缓存，释放锁后可重试；原 Ask 的 sessionId/rpcId/questionId 由作答链路保持。
 */
export type IslandHandoffTarget =
  | { kind: 'existing'; taskId: string }
  | { kind: 'new'; workbenchId: 'tasks' }

export interface IslandHandoffRequest {
  requestId: string
  sourceTopicId: string
  messageIds: string[]
  text: string
  target: IslandHandoffTarget
}

export interface IslandHandoffCreateInput {
  requestId: string
  title: string
  text: string
  sourceTopicId: string
  messageIds: string[]
}

export interface IslandHandoffDeps {
  /** 校验既有任务仍存在且未归档/未验收。 */
  isTaskLive: (taskId: string) => boolean
  /** 只定位并打开既有任务卡（不新建、不发送内容）。 */
  focusExisting: (taskId: string) => void | Promise<void>
  /** 复用既有建任务路径；返回 taskId 表示成功。 */
  createNew: (input: IslandHandoffCreateInput) => Promise<{ taskId: string } | undefined>
}

export type IslandHandoffResult =
  | { ok: true; taskId: string; created: boolean }
  | { ok: false; reason: 'invalid' | 'unavailable' | 'failed'; message?: string }

const receipts = new Map<string, Extract<IslandHandoffResult, { ok: true }>>()
const inFlight = new Map<string, Promise<IslandHandoffResult>>()
const MAX_RECEIPTS = 200

function validate(request: IslandHandoffRequest): string | undefined {
  if (!request || typeof request !== 'object') return '交接请求无效'
  if (typeof request.requestId !== 'string' || !request.requestId.trim()) return '缺少请求编号'
  if (typeof request.sourceTopicId !== 'string' || !request.sourceTopicId.trim()) return '缺少来源会话'
  if (!Array.isArray(request.messageIds) || !request.messageIds.every(id => typeof id === 'string' && id.trim())) return '消息范围无效'
  if (typeof request.text !== 'string' || !request.text.trim()) return '缺少要转交的内容'
  if (request.target?.kind === 'existing') {
    if (typeof request.target.taskId !== 'string' || !request.target.taskId.trim()) return '缺少目标任务'
  } else if (request.target?.kind === 'new') {
    if (request.target.workbenchId !== 'tasks') return '灵动岛只能新建任务工作台任务'
  } else {
    return '交接目标无效'
  }
  return undefined
}

/**
 * 执行交接。同一 requestId 成功回执幂等复用；并发调用共享同一个 Promise（同步锁）。
 * 失败不写回执，可原样重试。
 */
export function runIslandHandoff(request: IslandHandoffRequest, deps: IslandHandoffDeps): Promise<IslandHandoffResult> {
  const invalid = validate(request)
  if (invalid) return Promise.resolve({ ok: false, reason: 'invalid', message: invalid })
  const key = request.requestId.trim()
  // existing 只定位：每次点击都可重新聚焦既有任务，不写建卡回执；并发同 requestId 仍共享同一 Promise。
  if (request.target.kind === 'new') {
    const cached = receipts.get(key)
    if (cached) return Promise.resolve({ ...cached })
  }
  const running = inFlight.get(key)
  if (running) return running

  // 同步落锁：在第一个 await 之前占位，连续双击只执行一次。
  let settled = false
  const task = (async (): Promise<IslandHandoffResult> => {
    try {
      if (request.target.kind === 'existing') {
        const taskId = request.target.taskId.trim()
        if (!deps.isTaskLive(taskId)) return { ok: false, reason: 'unavailable', message: '目标任务已不可用' }
        await deps.focusExisting(taskId)
        return { ok: true as const, taskId, created: false }
      }
      const created = await deps.createNew({
        requestId: key,
        title: Array.from(request.text.trim().replace(/\s+/g, ' ')).slice(0, 24).join(''),
        text: request.text,
        sourceTopicId: request.sourceTopicId,
        messageIds: [...request.messageIds],
      })
      if (!created?.taskId) return { ok: false, reason: 'failed', message: '工作台建卡失败，请重试' }
      const result = { ok: true as const, taskId: created.taskId, created: true }
      remember(key, result)
      return result
    } catch (error) {
      return { ok: false, reason: 'failed', message: String(error) }
    } finally {
      settled = true
      inFlight.delete(key)
    }
  })()
  // 同步抛错时 IIFE 已在 finally 落定，不能把已结束的 Promise 留在锁表里。
  if (!settled) inFlight.set(key, task)
  return task
}

function remember(key: string, result: Extract<IslandHandoffResult, { ok: true }>) {
  receipts.set(key, result)
  if (receipts.size > MAX_RECEIPTS) {
    const oldest = receipts.keys().next().value
    if (oldest) receipts.delete(oldest)
  }
}

/** 只收集用户选定的消息内容，供转工作台任务说明使用；找不到的消息忽略。 */
export function selectedHandoffText(
  messages: readonly { id: string; role: string; text: string }[],
  messageIds: readonly string[],
): string {
  const byId = new Map(messages.map(message => [message.id, message]))
  return messageIds
    .map(id => byId.get(id))
    .filter((message): message is { id: string; role: string; text: string } => !!message && !!message.text.trim())
    .map(message => `${message.role === 'user' ? '用户' : '助手'}：${message.text.trim()}`)
    .join('\n')
}

/** 测试用：清空回执与在途锁。 */
export function clearIslandHandoffState() {
  receipts.clear()
  inFlight.clear()
}

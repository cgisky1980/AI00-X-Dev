import { useIslandMaterials, type IslandMaterial } from './store/islandMaterials'
import { useIslandTopicStore } from './store/islandTopicStore'

/** F → D 资源投放的拖拽 MIME；载荷 JSON 仅含 { resourceIds }。 */
export const ISLAND_RESOURCE_MIME = 'application/x-ai00-resource'

export type IslandDraftFailureReason = 'invalid' | 'unavailable' | 'duplicate' | 'unsupported' | 'wrong-target'

export interface IslandDraftRequest {
  requestId: string
  target: { topicId: string }
  resourceIds: string[]
}

export interface IslandDraftResult {
  requestId: string
  ok: boolean
  added: { resourceId: string; materialId: string }[]
  failed: { resourceId: string; reason: IslandDraftFailureReason }[]
}

/** 资源面板（F）提供的资源记录；D 只消费，不读取未授权正文。 */
export interface IslandResourceItem {
  id: string
  kind?: string
  label?: string
  text?: string
  files?: string[]
  folder?: string | null
  selection?: string | null
  image?: string
  window?: IslandMaterial['window']
  available?: boolean
}

export type IslandResourceResolver = (
  ids: string[],
) => Promise<Record<string, IslandResourceItem | undefined>> | Record<string, IslandResourceItem | undefined>

export interface IslandDraftOptions {
  currentTopicId?: () => string | undefined
  resolver?: IslandResourceResolver
}

let resourceResolver: IslandResourceResolver | undefined
const receipts = new Map<string, IslandDraftResult>()
const MAX_RECEIPTS = 200
const SUPPORTED_KINDS = new Set(['text', 'file', 'image', 'window', 'reference'])

/** 由 F/集成层注册资源查询实现；未注册时资源一律按 unavailable 返回，不写入草稿。 */
export function registerIslandResourceResolver(resolver?: IslandResourceResolver) {
  resourceResolver = resolver
}

function defaultTopicId(): string | undefined {
  const state = useIslandTopicStore.getState()
  return state.getTopic()?.id ?? state.timeline.id
}

function cloneResult(result: IslandDraftResult): IslandDraftResult {
  return {
    requestId: result.requestId,
    ok: result.ok,
    added: result.added.map(item => ({ ...item })),
    failed: result.failed.map(item => ({ ...item })),
  }
}

function remember(result: IslandDraftResult) {
  receipts.set(result.requestId, result)
  if (receipts.size > MAX_RECEIPTS) {
    const oldest = receipts.keys().next().value
    if (oldest) receipts.delete(oldest)
  }
}

function toMaterial(resourceId: string, item: IslandResourceItem): IslandMaterial | undefined {
  const kind = item.kind ?? (item.image ? 'image' : item.window ? 'window' : item.files?.length ? 'file' : item.folder ? 'folder' : item.text ? 'text' : 'reference')
  if (!SUPPORTED_KINDS.has(kind)) return undefined
  const label = (item.label ?? item.text ?? item.files?.[0] ?? item.id).toString().trim()
  if (kind === 'text') {
    const text = item.selection ?? item.text ?? ''
    if (!text.trim() && !label) return undefined
    return { id: crypto.randomUUID(), resourceId, label: label || '文本', selection: text }
  }
  if (kind === 'image') {
    if (!item.image) return undefined
    return { id: crypto.randomUUID(), resourceId, label: label || '图片', image: item.image }
  }
  if (kind === 'window') {
    if (!item.window) return undefined
    return { id: crypto.randomUUID(), resourceId, label: label || '窗口', window: item.window, files: item.files, folder: item.folder ?? null, selection: item.selection ?? null }
  }
  const files = Array.isArray(item.files) ? item.files.filter(path => typeof path === 'string' && path.trim()) : undefined
  if (!files?.length && !item.folder && !label) return undefined
  return { id: crypto.randomUUID(), resourceId, label: label || files?.[0] || '文件', files, folder: item.folder ?? null, selection: item.selection ?? null }
}

/**
 * F → D：把资源按序加入灵动岛当前草稿。
 *
 * - 只写草稿（IslandMaterials），绝不自动发送；
 * - 目标话题与当前岛话题不一致整单拒绝 wrong-target；异步解析后再校验一次；
 * - 同一 requestId 重放返回原结果，不重复添加；
 * - 草稿内已有同一资源、同请求重复 ID 记为 duplicate；
 * - 部分失败逐项返回原因，重试失败项使用新 requestId；ok 表示全部成功。
 */
export async function addResourcesToDraft(request: IslandDraftRequest, options: IslandDraftOptions = {}): Promise<IslandDraftResult> {
  const rawIds = Array.isArray(request?.resourceIds) ? request.resourceIds : []
  const requestId = typeof request?.requestId === 'string' ? request.requestId.trim() : ''
  const topicId = typeof request?.target?.topicId === 'string' ? request.target.topicId.trim() : ''
  const failAll = (reason: IslandDraftFailureReason): IslandDraftResult => ({
    requestId,
    ok: false,
    added: [],
    failed: rawIds.map(resourceId => ({ resourceId: typeof resourceId === 'string' ? resourceId : String(resourceId ?? ''), reason })),
  })

  const currentTopic = (options.currentTopicId ?? defaultTopicId)()
  if (!topicId || topicId !== currentTopic) return failAll('wrong-target')
  if (!requestId) return failAll('invalid')

  const cached = receipts.get(requestId)
  if (cached) return cloneResult(cached)

  const resolver = options.resolver ?? resourceResolver
  const draft = useIslandMaterials.getState().entries[topicId] ?? []
  const existing = new Set(draft.map(item => item.resourceId).filter((id): id is string => !!id))
  const failed: IslandDraftResult['failed'] = []
  const pending: string[] = []
  const seen = new Set<string>()
  for (const raw of rawIds) {
    const resourceId = typeof raw === 'string' ? raw.trim() : ''
    if (!resourceId) {
      failed.push({ resourceId: typeof raw === 'string' ? raw : String(raw ?? ''), reason: 'invalid' })
      continue
    }
    if (seen.has(resourceId)) {
      failed.push({ resourceId, reason: 'duplicate' })
      continue
    }
    seen.add(resourceId)
    if (existing.has(resourceId)) {
      failed.push({ resourceId, reason: 'duplicate' })
      continue
    }
    pending.push(resourceId)
  }

  let resolved: Record<string, IslandResourceItem | undefined> = {}
  if (pending.length) {
    if (!resolver) {
      for (const resourceId of pending) failed.push({ resourceId, reason: 'unavailable' })
      pending.length = 0
    } else {
      try {
        resolved = (await resolver(pending)) ?? {}
      } catch {
        resolved = {}
      }
      // 异步解析期间目标可能被切换：写入前重验，整单不落草稿。
      if ((options.currentTopicId ?? defaultTopicId)() !== topicId) return failAll('wrong-target')
    }
  }

  const added: IslandDraftResult['added'] = []
  const materials: IslandMaterial[] = []
  for (const resourceId of pending) {
    const item = resolved[resourceId]
    if (!item || item.available === false) {
      failed.push({ resourceId, reason: 'unavailable' })
      continue
    }
    const kind = item.kind ?? (item.image ? 'image' : item.window ? 'window' : item.files?.length ? 'file' : item.folder ? 'folder' : item.text ? 'text' : 'reference')
    if (!SUPPORTED_KINDS.has(kind)) {
      failed.push({ resourceId, reason: 'unsupported' })
      continue
    }
    const material = toMaterial(resourceId, { ...item, kind })
    if (!material) {
      failed.push({ resourceId, reason: 'invalid' })
      continue
    }
    materials.push(material)
    added.push({ resourceId, materialId: material.id })
  }
  if (materials.length) {
    useIslandMaterials.setState(state => ({
      entries: { ...state.entries, [topicId]: [...(state.entries[topicId] ?? []), ...materials] },
    }))
  }
  const result: IslandDraftResult = { requestId, ok: failed.length === 0, added, failed }
  remember(result)
  return cloneResult(result)
}

/** 解析拖放载荷：只认 application/x-ai00-resource 与 { resourceIds }，其余忽略。 */
export function parseIslandResourceDrop(getData: (type: string) => string): string[] {
  try {
    const raw = getData(ISLAND_RESOURCE_MIME)
    if (!raw) return []
    const data = JSON.parse(raw) as { resourceIds?: unknown }
    if (!Array.isArray(data?.resourceIds)) return []
    return data.resourceIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
  } catch {
    return []
  }
}

/** 测试/会话切换用：清空请求回执（不影响草稿内容）。 */
export function clearIslandDraftReceipts() {
  receipts.clear()
}

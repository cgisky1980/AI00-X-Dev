import React, { useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { resolveLocalChatRef } from '@/infrastructure/config/services/modelClass'
import { useIslandStore } from '../store/islandStore'
import { useAudioPlaybackStore } from '../../vrm/store/audioPlaybackStore'
import { MusicActivity } from './activities/MusicActivity'
import { NetworkRadio, RadioIslandRow, useRadioState } from '../../music-window/NetworkRadio'
import { useI18n } from '@/infrastructure/i18n'
import { ToolsActivity } from './activities/ToolsActivity'
import { AudioLines, Minus, Settings, Volume2, VolumeX, X } from 'lucide-react'
import { openDesktopSettings } from '@/app/scenes/settings/openDesktopSettings'
import { useHorizontalScroll } from '../hooks/useHorizontalScroll'
import { SoundIcon, soundIdFromPath } from '../../music-window/SoundIcon'
import { SfxSection } from '../../music-window/SfxSection'
import { WindowAPI } from '@/infrastructure/windows/WindowAPI'
import { refreshRegions } from '../../../infrastructure/overlay'
import { IslandEyes } from './activities/IslandEyes'
import { IslandChat, type IslandVoiceMode } from './IslandChat'
import { classifyIslandEmotion } from '../store/islandDispatch'
import type { IslandEmotion } from '../store/islandEmotion'
import { IslandAskBubble } from './IslandAskBubble'
import { IslandLimbs } from './IslandLimbs'
import { IslandGestureLayer } from './IslandGestureLayer'
import { useIslandGesture } from '../hooks/useIslandGesture'
import { useIslandQuestions, type IslandAsk } from './IslandQuestion'
import { askKeyOf, useIslandAskStore } from '../store/islandAskStore'
import { useIslandEnabled } from '../store/islandSettings'
import { dismissIslandNotice, pushIslandNotice, runIslandNotice, useIslandNoticeStore } from '../store/islandNoticeStore'
import { useIslandTopicStore } from '../store/islandTopicStore'
import { summonMaterial, useIslandMaterials, type IslandSummon } from '../store/islandMaterials'
import { addResourcesToDraft, parseIslandResourceDrop, ISLAND_RESOURCE_MIME, type IslandDraftFailureReason } from '../resourceDraft'
import { useDisplayRegion, useLayoutPreference, type LayoutRect } from '@/tools/desktopLayout'
import { ISLAND_FOOT_CLEARANCE, anchorIslandBottom, islandContentRect } from '../store/islandAnchor'
import './DynamicIsland.scss'

function truncate(text: string, max: number) {
  const chars = Array.from(text.trim())
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('')
}

const REACTION_EYES = {
  neutral: 'content', happy: 'happy', excited: 'excited', curious: 'curious',
  thinking: 'thinking', concerned: 'worried', sad: 'sad', surprised: 'surprised',
} as const
const REACTION_MOOD = {
  neutral: 'idle', happy: 'pleased', excited: 'pleased', curious: 'curious',
  thinking: 'processing', concerned: 'concerned', sad: 'concerned', surprised: 'curious',
} as const
type IslandReaction = keyof typeof REACTION_EYES

export const DynamicIsland: React.FC<{ dockEnabled?: boolean }> = ({ dockEnabled }) => {
  const { t } = useI18n('vrm')
  const enabled = useIslandEnabled()
  const radio = useRadioState()
  const asks = useIslandQuestions()
  const currentAsk = asks[0]
  const notices = useIslandNoticeStore(s => s.notices)
  /** 通知按严重度（error > warning > info）+ 新到优先排序；L2 单行待办只展示第一条。 */
  const sortedNotices = React.useMemo(() => {
    const rank = { error: 0, warning: 1, info: 2 } as const
    return [...notices].sort((a, b) => rank[a.tone] - rank[b.tone] || b.createdAt - a.createdAt)
  }, [notices])
  const primaryNotice = sortedNotices[0]
  const pendingAttention = asks.length > 0 || notices.length > 0
  const reply = useIslandTopicStore(s => s.timeline.messages.at(-1))
  const [reaction, setReaction] = React.useState<IslandReaction>()
  // 岛常驻层挂载即预热本地对话模型（Spark 等 GGUF）：llama-server 冷加载 3~8s，
  // 不预热就压在用户第一条消息的 facets 上（实测冷 8.4s、热 1.7s）。只确保引擎就绪，不产生推理。
  useEffect(() => {
    if (!enabled || !isTauri()) return
    void resolveLocalChatRef().then(ref => {
      if (/^(?:local-model:|gguf-local:)/.test(ref)) return invoke('local_model_warmup', { reference: ref })
    }).catch(() => {})
  }, [enabled])
  useEffect(() => {
    if (reply?.role !== 'assistant' || Date.now() - reply.at > 2500) { setReaction(undefined); return }
    const timeout = setTimeout(() => setReaction(undefined), 1800)
    if (reply.kind === 'progress') { setReaction('thinking'); return () => clearTimeout(timeout) }
    let cancelled = false
    const fallback: IslandReaction = /失败|无法|没能|未找到/.test(reply.text) ? 'concerned' : 'happy'
    void classifyIslandEmotion(reply.text).then(guess => {
      if (cancelled) return
      const label = guess?.label
      const confidence = label ? guess?.probabilities[label] ?? 0 : 0
      setReaction(label && label in REACTION_EYES && confidence >= 0.5 ? label as IslandReaction : fallback)
    }).catch(() => { if (!cancelled) setReaction(fallback) })
    return () => { cancelled = true; clearTimeout(timeout) }
  }, [reply])
  const [target, select] = React.useState<string>()
  const [showAskList, setShowAskList] = React.useState(false)
  const [voiceMode, setVoiceMode] = React.useState<IslandVoiceMode>('idle')
  const [voiceEmotion, setVoiceEmotion] = React.useState<IslandEmotion>('neutral')
  const updateVoice = useCallback((mode: IslandVoiceMode, emotion: IslandEmotion) => {
    setVoiceMode(mode)
    setVoiceEmotion(emotion)
  }, [])
  const [statusSlot, setStatusSlot] = React.useState<HTMLDivElement | null>(null)
  const openAskKey = useIslandAskStore(s => s.openKey)
  const eyes = useRef<HTMLButtonElement>(null)
  const pendingRow = useRef<HTMLButtonElement>(null)
  const hasOtherBgm = useAudioPlaybackStore((s) => s.channels.some((channel) => channel.kind === 'Bgm' && channel.state !== 'Stopped' && channel.duration_secs > 0))
  const channels = useAudioPlaybackStore((s) => s.channels)
  const scroll = useHorizontalScroll()
  const sfxVolume = useAudioPlaybackStore((s) => s.sfxVolume)
  const setSfxVolume = useAudioPlaybackStore((s) => s.setSfxVolume)
  const toggleSfxMute = useAudioPlaybackStore((s) => s.toggleSfxMute)
  const stopSound = useAudioPlaybackStore((s) => s.stopChannel)
  const playingSounds = channels.filter((channel) => channel.kind === 'Sfx' && channel.state === 'Playing')
  const state = useIslandStore((s) => s.state)
  const setState = useIslandStore((s) => s.setState)
  const setOverlayExpanded = useAudioPlaybackStore(
    (s) => s.setOverlayExpanded
  )
  const isPlaying = useAudioPlaybackStore((s) =>
    s.channels.some((c) => c.state === 'Playing')
  )
  const [panel, setPanel] = React.useState<'sounds' | 'radio' | 'tools' | null>(null)
  const [soundsTouched, setSoundsTouched] = React.useState(false)
  const [dragOver, setDragOver] = React.useState(false)
  const level: 1 | 2 | 3 = state === 'compact' ? 1 : state === 'voice' || panel ? 3 : 2
  const gestures = useIslandGesture(level, enabled, pendingAttention, state === 'voice' ? voiceMode : 'idle', voiceEmotion)
  const animation = gestures.active

  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const expansionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const islandRef = useRef<HTMLDivElement>(null)
  const centerRef = useRef(0.5)
  const sideCenter = useRef<number | null>(null)
  const positionRef = useRef<() => void>(() => {})
  const layoutPref = useLayoutPreference()
  const sideLayout = layoutPref.layout === 'side'
  const displayRegion = useDisplayRegion()
  const floating = useRef<{ x: number; y: number } | null>(null)
  /** side 布局底部左右水滴的视口局部矩形（窄屏与岛水平重叠时上移避让）。 */
  const dockSegments = useRef<LayoutRect[]>([])
  const flight = useRef(0)
  const dragRef = useRef<{ id: number; startX: number; startY: number; top: number; center: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)

  useEffect(() => {
    const island = islandRef.current
    const shell = shellRef.current
    if (!island || !shell) return
    // shell 负责屏幕定位与居中；岛本体只负责形态与内容。
    const position = () => {
      const half = island.offsetWidth / 2
      if (sideLayout) {
        // side 布局（v2 纠偏）：底岛在 usableLocal 底部居中，L2/L3 向上展开（底边固定）；
        // 窄屏与底部左右水滴水平重叠时上移避让；L3 拖动受可用范围限制。
        const content = islandContentRect(displayRegion, { width: window.innerWidth, height: window.innerHeight })
        const point = floating.current
        if (point) {
          const minX = content.x + half
          const maxX = content.x + content.width - half
          const left = Math.max(minX, Math.min(Math.max(minX, maxX), point.x))
          const maxTop = content.y + content.height - ISLAND_FOOT_CLEARANCE - island.offsetHeight
          const top = Math.max(content.y, Math.min(Math.max(content.y, maxTop), point.y))
          shell.style.left = `${left}px`
          shell.style.top = `${top}px`
          shell.style.bottom = 'auto'
        } else {
          const rect = anchorIslandBottom({
            content,
            islandWidth: island.offsetWidth,
            islandHeight: island.offsetHeight,
            dockSegments: dockSegments.current,
          })
          const minX = content.x + half
          const maxX = content.x + content.width - half
          const left = Math.max(minX, Math.min(Math.max(minX, maxX), sideCenter.current ?? rect.centerX))
          shell.style.left = `${left}px`
          shell.style.top = 'auto'
          shell.style.bottom = `${window.innerHeight - rect.bottom}px`
        }
        refreshRegions()
        return
      }
      const point = floating.current
      const left = Math.max(half, Math.min(window.innerWidth - half, point?.x ?? centerRef.current * window.innerWidth))
      shell.style.left = `${left}px`
      shell.style.top = point ? Math.max(8, Math.min(innerHeight - island.offsetHeight - 20, point.y)) + 'px' : ''
      shell.style.bottom = ''
      refreshRegions()
    }
    positionRef.current = position

    // side 布局：读取底栏左右两段实际边界（A 的 .ai-dock[data-layout="side"] 内 .ai-dock-drop--system/--status），
    // 用 ResizeObserver 跟踪尺寸/显隐变化；原布局不读取、不改动。
    const measureDock = () => {
      if (!sideLayout) {
        if (dockSegments.current.length) dockSegments.current = []
        return
      }
      const dock = document.querySelector<HTMLElement>('.ai-dock[data-layout="side"]')
      if (!dock) {
        if (dockSegments.current.length) {
          dockSegments.current = []
          positionRef.current()
        }
        return
      }
      const next: LayoutRect[] = []
      for (const selector of ['.ai-dock-drop--system', '.ai-dock-drop--status']) {
        const element = dock.querySelector<HTMLElement>(selector)
        if (!element) continue
        const rect = element.getBoundingClientRect()
        if (rect.width < 1 || rect.height < 1) continue
        // 隐藏（移出视口）的底栏段不参与避让。
        if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) continue
        next.push({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
      }
      const previous = dockSegments.current
      const changed = next.length !== previous.length || next.some((rect, index) => {
        const old = previous[index]
        return !old || old.x !== rect.x || old.y !== rect.y || old.width !== rect.width || old.height !== rect.height
      })
      if (!changed) return
      dockSegments.current = next
      positionRef.current()
    }

    const islandObserver = new ResizeObserver(position)
    islandObserver.observe(island)
    window.addEventListener('resize', position)

    let dockResizeObserver: ResizeObserver | undefined
    let dockMutationObserver: MutationObserver | undefined
    let bodyObserver: MutationObserver | undefined
    let observedDock: HTMLElement | null = null
    let measureFrame = 0
    const scheduleMeasure = () => {
      cancelAnimationFrame(measureFrame)
      measureFrame = requestAnimationFrame(measureDock)
    }
    const observeDock = () => {
      if (!sideLayout) return
      const dock = document.querySelector<HTMLElement>('.ai-dock[data-layout="side"]')
      if (dock === observedDock) return
      observedDock = dock
      dockResizeObserver?.disconnect()
      dockMutationObserver?.disconnect()
      scheduleMeasure()
      if (!dock) return
      dockResizeObserver = new ResizeObserver(scheduleMeasure)
      dockResizeObserver.observe(dock)
      dock.querySelectorAll<HTMLElement>('.ai-dock-drop--system, .ai-dock-drop--status')
        .forEach(element => dockResizeObserver?.observe(element))
      dockMutationObserver = new MutationObserver(scheduleMeasure)
      dockMutationObserver.observe(dock, { attributes: true, attributeFilter: ['class', 'style', 'data-layout', 'data-covered'] })
    }
    if (sideLayout) {
      measureDock()
      observeDock()
      bodyObserver = new MutationObserver(() => {
        if (!observedDock?.isConnected) observeDock()
      })
      bodyObserver.observe(document.body, { childList: true, subtree: true })
      window.addEventListener('resize', scheduleMeasure)
    }
    position()

    return () => {
      islandObserver.disconnect()
      window.removeEventListener('resize', position)
      dockResizeObserver?.disconnect()
      dockMutationObserver?.disconnect()
      bodyObserver?.disconnect()
      cancelAnimationFrame(measureFrame)
      window.removeEventListener('resize', scheduleMeasure)
    }
  }, [enabled, sideLayout, displayRegion])

  // 切换布局/显示区域：旧拖动坐标不跨布局继承，side 收起回到底中并重算命中区。
  useEffect(() => {
    floating.current = null
    sideCenter.current = null
    positionRef.current()
  }, [sideLayout, displayRegion?.revision])

  useEffect(() => {
    if (!enabled) return
    let disposed = false
    let sequence = 0
    const subscription = listen<IslandSummon>('island_summon', async ({ payload }) => {
      const generation = ++sequence
      const win = getCurrentWindow()
      const origin = await win.innerPosition()
      const scale = window.devicePixelRatio || await win.scaleFactor()
      const island = islandRef.current
      const shell = shellRef.current
      if (disposed || generation !== sequence || !shell || !island) return
      useIslandMaterials.getState().stage(summonMaterial(payload) ?? { id: crypto.randomUUID(), label: '桌面' })
      clearTimeout(hoverTimerRef.current ?? undefined)
      clearTimeout(expansionTimerRef.current ?? undefined)
      cancelAnimationFrame(flight.current)
      const rect = shell.getBoundingClientRect()
      const start = { x: rect.left + rect.width / 2, y: rect.top }
      const x = (payload.x - origin.x) / scale
      const y = (payload.y - origin.y) / scale
      const began = performance.now()
      const reduced = document.documentElement.dataset.motion === 'reduced' || (document.documentElement.dataset.motion !== 'full' && matchMedia('(prefers-reduced-motion: reduce)').matches)
      setState('voice')
      const move = (now: number) => {
        const t = reduced ? 1 : Math.min(1, (now - began) / 480)
        const ease = 1 - (1 - t) ** 3
        const half = island.offsetWidth / 2
        const content = islandContentRect(displayRegion, { width: innerWidth, height: innerHeight })
        const endX = sideLayout
          ? Math.max(content.x + half, Math.min(Math.max(content.x + half, content.x + content.width - half), x))
          : Math.max(half, Math.min(innerWidth - half, x))
        const endY = sideLayout
          ? Math.max(content.y, Math.min(Math.max(content.y, content.y + content.height - ISLAND_FOOT_CLEARANCE - island.offsetHeight), y - island.offsetHeight / 2))
          : Math.max(8, Math.min(innerHeight - island.offsetHeight - 20, y - island.offsetHeight / 2))
        const point = { x: start.x + (endX - start.x) * ease, y: Math.max(8, start.y + (endY - start.y) * ease - Math.sin(Math.PI * t) * 22) }
        floating.current = t < 1 ? point : { x: sideLayout ? endX : x, y: endY }
        shell.style.left = point.x + 'px'
        shell.style.top = point.y + 'px'
        shell.style.bottom = sideLayout ? 'auto' : ''
        refreshRegions()
        if (t < 1) flight.current = requestAnimationFrame(move)
      }
      flight.current = requestAnimationFrame(move)
    })
    return () => { disposed = true; cancelAnimationFrame(flight.current); void subscription.then(stop => stop()).catch(() => {}) }
  }, [enabled, setState, sideLayout, displayRegion])

  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary || !islandRef.current) return
    gestures.setDragging(true)
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    if (expansionTimerRef.current) clearTimeout(expansionTimerRef.current)
    suppressClick.current = false
    const rect = islandRef.current.getBoundingClientRect()
    cancelAnimationFrame(flight.current)
    const margin = shellRef.current ? parseFloat(getComputedStyle(shellRef.current).marginTop) : 0
    dragRef.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY, top: rect.top - margin, center: rect.left + rect.width / 2, moved: false }
    if (event.target instanceof Element) event.target.setPointerCapture(event.pointerId)
  }

  function moveDrag(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    const island = islandRef.current
    const shell = shellRef.current
    if (!drag || drag.id !== event.pointerId || !island || !shell) return
    const dx = event.clientX - drag.startX
    const dy = state === 'voice' ? event.clientY - drag.startY : 0
    if (!drag.moved && Math.hypot(dx, dy) < 6) return
    drag.moved = true
    suppressClick.current = true
    const half = island.offsetWidth / 2
    if (sideLayout) {
      const content = islandContentRect(displayRegion, { width: window.innerWidth, height: window.innerHeight })
      const minX = content.x + half
      const maxX = content.x + content.width - half
      const center = Math.max(minX, Math.min(Math.max(minX, maxX), drag.center + dx))
      if (state === 'voice') {
        const maxTop = content.y + content.height - ISLAND_FOOT_CLEARANCE - island.offsetHeight
        const y = Math.max(content.y, Math.min(Math.max(content.y, maxTop), drag.top + dy))
        floating.current = { x: center, y }
        shell.style.top = y + 'px'
        shell.style.bottom = 'auto'
      } else sideCenter.current = center
      shell.style.left = `${center}px`
      refreshRegions()
      return
    }
    const center = Math.max(half, Math.min(window.innerWidth - half, drag.center + dx))
    if (state === 'voice') {
      const y = Math.max(8, Math.min(innerHeight - island.offsetHeight - 20, drag.top + dy))
      floating.current = { x: center, y }
      shell.style.top = y + 'px'
    } else centerRef.current = center / window.innerWidth
    shell.style.left = `${center}px`
    refreshRegions()
  }

  function endDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.id === event.pointerId) {
      dragRef.current = null
      gestures.setDragging(false)
    }
  }

  // Sync island expanded state with audioPlaybackStore for polling
  useEffect(() => {
    setOverlayExpanded(state !== 'compact')
  }, [state, setOverlayExpanded])

  // Refresh no-penetrate regions after the 0.45s CSS transition completes.
  useEffect(() => {
    const timer = setTimeout(() => refreshRegions(), 500)
    return () => clearTimeout(timer)
  }, [state])

  useEffect(() => () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    if (expansionTimerRef.current) clearTimeout(expansionTimerRef.current)
  }, [])

  useEffect(() => {
    if (state !== 'expanded') setShowAskList(false)
  }, [state])

  const onMouseEnter = () => {
    gestures.setHovered(true)
    if (dragRef.current) return
    if (expansionTimerRef.current) clearTimeout(expansionTimerRef.current)
    if (state === 'compact') hoverTimerRef.current = setTimeout(() => setState('expanded'), 300)
  }

  const onMouseLeave = (event: React.MouseEvent<HTMLDivElement>) => {
    gestures.setHovered(false)
    if (dragRef.current) return
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    if (state !== 'expanded') return
    if (useIslandAskStore.getState().openKey || useIslandAskStore.getState().hover) return
    const island = event.currentTarget
    expansionTimerRef.current = setTimeout(() => {
      // 气泡打开或指针进入气泡时，跨过岛与气泡的间隙也不收起。
      if (useIslandAskStore.getState().openKey || useIslandAskStore.getState().hover) return
      if (island.dataset.panel) return
      if (island.querySelector('.network-radio__search-form :is(input, select):focus')) return
      setState('compact')
    }, 300)
  }

  const openMusicWindow = useCallback(() => {
    WindowAPI.open('music')
      .then(() => new Promise((resolve) => setTimeout(resolve, 800)))
      .then(() => emit('music://navigate', { section: 'online' })).catch((e) =>
      console.error('[DynamicIsland] open music window failed:', e),
    )
  }, [])
  const overview = state === 'expanded' && !panel
  const soundsOpen = panel === 'sounds'
  function openPanel(next: NonNullable<typeof panel>) {
    if (expansionTimerRef.current) clearTimeout(expansionTimerRef.current)
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    setState('expanded')
    setSoundsTouched(true)
    setPanel(next)
  }
  useEffect(() => {
    if (state !== 'expanded') { setPanel(null); setSoundsTouched(false) }
    const timer = setTimeout(refreshRegions, 500)
    return () => clearTimeout(timer)
  }, [state, panel])

  /** F 资源面板拖入 / 键盘加入都走 resourceDraft.addResourcesToDraft；这里只接收拖放并回执。 */
  async function dropResources(resourceIds: string[], topicId?: string) {
    const topic = useIslandTopicStore.getState()
    const targetTopicId = topicId ?? topic.getTopic()?.id ?? topic.timeline.id
    if (!targetTopicId || !resourceIds.length) return
    const result = await addResourcesToDraft({
      requestId: `island-drop-${crypto.randomUUID()}`,
      target: { topicId: targetTopicId },
      resourceIds,
    })
    if (result.added.length) {
      pushIslandNotice({
        title: '已加入草稿',
        message: `已加入 ${result.added.length} 项资源到本次对话草稿，发送前可随时移除。`,
        tone: 'info',
        duration: 3000,
      })
    }
    const retryable = result.failed.filter(item => item.reason !== 'duplicate' && item.reason !== 'wrong-target')
    if (result.failed.length) {
      const labels: Record<IslandDraftFailureReason, string> = {
        invalid: '无效', unavailable: '不可用', duplicate: '已在草稿', unsupported: '不支持', 'wrong-target': '会话已切换',
      }
      const detail = result.failed.map(item => `${item.resourceId}（${labels[item.reason]}）`).join('、')
      pushIslandNotice({
        title: result.added.length ? '部分资源未加入' : '资源未加入',
        message: `${detail}。${result.added.length ? '已加入项保留在草稿中。' : ''}`,
        tone: 'warning',
        duration: 6000,
        ...(retryable.length ? {
          actions: [{
            label: '重试失败项',
            variant: 'primary',
            onClick: () => { void dropResources(retryable.map(item => item.resourceId), targetTopicId) },
          }],
        } : {}),
      })
    }
  }

  function openAsk(ask: IslandAsk) {
    const key = askKeyOf(ask.sessionId, ask.rpcId)
    useIslandAskStore.getState().setOpen(key)
    useIslandAskStore.getState().setFocus(key)
    setShowAskList(false)
    // L2 点「回答」进入 L3，气泡贴着语音主界面。
    setState('voice')
  }

  function restoreEntryFocus() {
    requestAnimationFrame(() => (pendingRow.current ?? eyes.current)?.focus())
  }

  function handleEscape() {
    const askStore = useIslandAskStore.getState()
    if (askStore.openKey) {
      askStore.setOpen(undefined)
      askStore.setFocus(undefined)
      restoreEntryFocus()
      return
    }
    if (state === 'voice') {
      dock()
      return
    }
    if (state === 'expanded') {
      if (panel) {
        setPanel(null)
        return
      }
      setState('compact')
      requestAnimationFrame(() => eyes.current?.focus())
    }
  }

  function dock() {
    cancelAnimationFrame(flight.current)
    useIslandAskStore.getState().setOpen(undefined)
    useIslandAskStore.getState().setFocus(undefined)
    floating.current = null
    sideCenter.current = null
    if (shellRef.current) {
      if (sideLayout) {
        shellRef.current.style.left = ''
        shellRef.current.style.top = ''
        shellRef.current.style.bottom = ''
      } else {
        shellRef.current.style.left = centerRef.current * 100 + '%'
        shellRef.current.style.top = ''
        shellRef.current.style.bottom = ''
      }
    }
    setState('compact')
    if (sideLayout) {
      positionRef.current()
      requestAnimationFrame(() => positionRef.current())
    }
  }

  const stateClass = `dynamic-island--${state}`
  const playingClass = isPlaying ? ' dynamic-island--playing' : ''
  const attentionClass = pendingAttention ? ' dynamic-island--attention' : ''
  const dropClass = dragOver ? ' dynamic-island--drop' : ''
  const listAsks = currentAsk ? asks.slice(1) : []
  const listNotices = currentAsk ? sortedNotices : sortedNotices.slice(1)
  const extraPending = listAsks.length + listNotices.length

  if (!enabled) return null

  return createPortal(
    <>
      <div ref={shellRef} className="island-shell" data-level={level} data-layout={sideLayout ? 'side' : 'legacy'}>
        <div className="island-character">
        <div
          ref={islandRef}
          className={`dynamic-island no-penetrate ${stateClass}${playingClass}${attentionClass}${dropClass}`}
          data-sounds-open={state === 'expanded' && panel !== null}
          data-sounds-touched={soundsTouched}
          onMouseEnter={onMouseEnter}
          onMouseLeave={onMouseLeave}
          onDragOver={event => {
            if (!event.dataTransfer.types.includes(ISLAND_RESOURCE_MIME)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
            if (!dragOver) setDragOver(true)
          }}
          onDragLeave={event => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
            setDragOver(false)
          }}
          onDrop={event => {
            if (!event.dataTransfer.types.includes(ISLAND_RESOURCE_MIME)) return
            event.preventDefault()
            setDragOver(false)
            const ids = parseIslandResourceDrop(type => event.dataTransfer.getData(type))
            if (ids.length) void dropResources(ids)
          }}
          onFocus={() => { if (state === 'compact') setState('expanded') }}
          data-level={level}
          onPointerDown={e => {
            if (state === 'voice' && !dragRef.current && e.target instanceof Element
              && !e.target.closest('button, input, textarea, select, a, form, [role="dialog"]')) startDrag(e)
          }}
          onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}
          data-panel={panel ?? undefined}
          onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); handleEscape() } }}
        >
          {/* Single-page layout: L2 keeps music / sfx / tools rows; L3 only the
              voice panel. The Tools row hosts the plugin extension slot
              #ai00-island-slot, which stays in the DOM permanently — the plugin
              runtime discovers it once at startup and must not lose it. */}
          <div className="dynamic-island__content">
            <div className="dynamic-island__rows">
              <div className="island-level-head" onPointerDown={startDrag} onPointerMove={moveDrag}
                onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
                onClickCapture={event => {
                  if (event.detail && suppressClick.current) {
                    suppressClick.current = false
                    event.stopPropagation()
                  }
                }}>
                {state === 'voice' ? (
                  <div className="island-l3-head">
                    <div className="island-l3-eyes">
                      <IslandEyes playing={isPlaying} expression={animation?.action.eyes ?? (reaction ? REACTION_EYES[reaction] : voiceMode === 'processing' ? 'thinking' : openAskKey ? 'curious' : undefined)} />
                    </div>
                    <div ref={setStatusSlot} className="island-l3-status" />
                    <div className="island-l3-controls" onPointerDown={e => e.stopPropagation()}>
                      <button type="button" title="最小化" aria-label="最小化" onClick={dock}><Minus size={16} aria-hidden="true" /></button>
                      <button type="button" title="灵动岛设置" aria-label="灵动岛设置" onClick={() => {
                        void openDesktopSettings('island-assistant').catch(error => console.error('[DynamicIsland] 打开设置失败', error))
                      }}><Settings size={16} aria-hidden="true" /></button>
                    </div>
                  </div>
                ) : (
                  <>
                    <button ref={eyes} type="button" className="island-eyes-action"
                      aria-label={panel ? '返回功能组' : state === 'compact' ? '展开灵动岛' : '开启语音对话'}
                      aria-expanded={state !== 'compact'}
                      onPointerDown={e => e.stopPropagation()}
                      onClick={() => panel ? setPanel(null) : setState('voice')}><IslandEyes playing={isPlaying} expression={animation?.action.eyes} /></button>
                    {panel && <strong>{{ radio: '音乐电台', sounds: '环境音效', tools: '工具' }[panel]}</strong>}
                  </>
                )}
              </div>

              {overview && (currentAsk || primaryNotice) && (
                <div className="dynamic-island__pending">
                  {currentAsk ? (
                    <button ref={pendingRow} type="button" className="island-pending-row"
                      aria-label={`回答${currentAsk.title}的问题：${currentAsk.questions[0]?.question ?? ''}`}
                      onClick={() => openAsk(currentAsk)}>
                      <span className="island-pending-row__task">{currentAsk.title}</span>
                      <span className="island-pending-row__sep" aria-hidden="true">·</span>
                      <span className="island-pending-row__question">{truncate(currentAsk.questions[0]?.question ?? '', 26)}</span>
                      <span className="island-pending-row__action">回答 ›</span>
                    </button>
                  ) : primaryNotice ? (
                    <>
                      <button ref={pendingRow} type="button" className="island-pending-row" data-tone={primaryNotice.tone}
                        aria-label={`${primaryNotice.title}：${primaryNotice.message}`}
                        onClick={() => runIslandNotice(primaryNotice)}>
                        <span className="island-pending-row__task">{primaryNotice.title}</span>
                        <span className="island-pending-row__sep" aria-hidden="true">·</span>
                        <span className="island-pending-row__question">{truncate(primaryNotice.message, 26)}</span>
                        <span className="island-pending-row__action">{primaryNotice.actions?.[0]?.label ?? t('islandTasks.gotIt')} ›</span>
                      </button>
                      <button type="button" className="island-pending-dismiss"
                        aria-label={t('islandTasks.dismissNotice')} title={t('islandTasks.dismissNotice')}
                        onClick={() => dismissIslandNotice(primaryNotice.id)}>
                        <X size={12} aria-hidden="true" />
                      </button>
                    </>
                  ) : null}
                  {extraPending > 0 && (
                    <button type="button" className="island-pending-more"
                      aria-expanded={showAskList} onClick={() => setShowAskList(v => !v)}>
                      {t('islandTasks.pendingMore', { count: extraPending })}
                    </button>
                  )}
                  {showAskList && (listAsks.length > 0 || listNotices.length > 0) && (
                    <ul className="island-pending-list" aria-label={t('islandTasks.pendingList')}>
                      {listAsks.map(ask => (
                        <li key={askKeyOf(ask.sessionId, ask.rpcId)}>
                          <button type="button" onClick={() => openAsk(ask)}>
                            <strong>{ask.title}</strong>
                            <small>{truncate(ask.questions[0]?.question ?? '', 40)}</small>
                          </button>
                        </li>
                      ))}
                      {listNotices.map(notice => (
                        <li key={notice.id}>
                          <button type="button" onClick={() => runIslandNotice(notice)}>
                            <strong>{notice.title}</strong>
                            <small>{truncate(notice.message, 40)}</small>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <IslandChat
                visible={state === 'voice'}
                target={target}
                select={select}
                asks={asks}
                onOpenAsk={openAsk}
                onVoiceMode={updateVoice}
                statusSlot={statusSlot}
                openChat={() => setState('voice')}
              />

              {state !== 'voice' && (overview || panel === 'radio') && <div className="dynamic-island__row dynamic-island__row--music">
                {hasOtherBgm && radio.status === 'idle' ? <MusicActivity onOpenWindow={openMusicWindow} /> : <RadioIslandRow onBrowse={overview ? () => openPanel('radio') : undefined} />}
              </div>}
              {state !== 'voice' && state === 'expanded' && panel === 'radio' && <section id="island-radio-cards" className="island-sound-panel" aria-label={t('networkRadio.title')} onClick={event => event.stopPropagation()}>
                <NetworkRadio island />
              </section>}
              {state !== 'voice' && <div hidden={!overview && !soundsOpen} className="dynamic-island__row dynamic-island__row--sfx">
                {state === 'expanded' && <div className="dynamic-island__shortcuts" onClick={(event) => event.stopPropagation()}>
                  <button type="button" className="dynamic-island__sounds-button" aria-label={t('networkRadio.effects')} aria-expanded={soundsOpen} onClick={() => soundsOpen ? setPanel(null) : openPanel('sounds')}><AudioLines size={20} aria-hidden="true" /></button>
                  <div className="dynamic-island__playing-sounds" ref={scroll.ref} onMouseDown={scroll.onMouseDown}
                    onMouseMove={scroll.onMouseMove} onMouseUp={scroll.onMouseUp} onMouseLeave={scroll.onMouseLeave}
                    onWheel={scroll.onWheel}>{playingSounds.length === 0 && <small className="dynamic-island__sounds-empty">{t('networkRadio.noAmbient')}</small>}{playingSounds.map((channel) => (
                    <button key={channel.id} type="button" title={t('audio.list.stop') + ' · ' + soundIdFromPath(channel.source_path)} aria-label={t('audio.list.stop') + ' · ' + soundIdFromPath(channel.source_path)}
                      onClick={(event) => { if (!event.detail || !scroll.didDrag.current) void stopSound(channel.id) }}>
                      <SoundIcon soundId={soundIdFromPath(channel.source_path)} size={20} />
                    </button>
                  ))}</div>
                  <div className="dynamic-island__sound-level">
                    <button type="button" onClick={toggleSfxMute} aria-pressed={sfxVolume === 0} aria-label={t(sfxVolume > 0 ? 'audio.nowPlaying.mute' : 'audio.nowPlaying.unmute')}>
                      {sfxVolume > 0 ? <Volume2 size={16} /> : <VolumeX size={16} />}
                    </button>
                    <input type="range" min={0} max={1} step={0.01} value={sfxVolume}
                      aria-label={t('networkRadio.effects') + ' · ' + t('audio.list.volume')}
                      onChange={(event) => void setSfxVolume(event.currentTarget.valueAsNumber)} />
                  </div>

                </div>}
              </div>}
              {state !== 'voice' && state === 'expanded' && soundsOpen && <section id="island-sound-cards" className="island-sound-panel" aria-label={t('networkRadio.effects')} onClick={(event) => event.stopPropagation()}>
                <SfxSection />
              </section>}
              <div hidden={state === 'voice' || (!overview && panel !== 'tools')} className="dynamic-island__row dynamic-island__row--tools">
                <ToolsActivity placement={dockEnabled ? 'plugins' : 'island'} />
              </div>
            </div>
          </div>
        </div>
        {animation ? (
          <IslandGestureLayer
            key={animation.sequence}
            action={animation.action}
            level={level}
            reduced={gestures.reduced}
            sustain={gestures.sustain}
            releasing={gestures.releasing}
            suppressBodyMotion={gestures.suppressBodyMotion}
            onComplete={gestures.stop}
          />
        ) : <IslandLimbs
          key={currentAsk ? askKeyOf(currentAsk.sessionId, currentAsk.rpcId) : 'idle'}
          level={level}
          attention={level !== 2 && pendingAttention}
          mood={level !== 3 ? 'idle' : voiceMode === 'idle' ? (reaction ? REACTION_MOOD[reaction] : openAskKey ? 'curious' : 'idle')
            : voiceMode === 'speaking' && voiceEmotion === 'happy' ? 'pleased'
            : voiceMode === 'speaking' && (voiceEmotion === 'concerned' || voiceEmotion === 'curious' || voiceEmotion === 'calm') ? voiceEmotion
            : voiceMode}
        />}
        </div>
      </div>
      {openAskKey && (
        <IslandAskBubble
          anchor={islandRef.current}
          onClosed={restoreEntryFocus}
        />
      )}
    </>,
    document.body
  )
}

/**
 * Dock 任务栏补全件：系统托盘图标（Windows 11 原生托盘桥接）+ 时钟日期 + 日历面板。
 *
 * 托盘：Rust `tray_bridge` 通过 0x0 区域 + UIAutomation 读取/触发真实托盘图标；
 * 时钟：前端每秒刷新；点击展开月历面板（由 Dock 统一管理 open 状态以维持自动隐身）。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { TooltipContent, TooltipProvider, TooltipRoot, TooltipTrigger } from '@ai00-x/design-system/react'
import { refreshRegions } from '@/infrastructure/overlay'
import { createLogger } from '@/shared/utils/logger'
import { trayApi, type TrayIconInfo } from './trayApi'

const log = createLogger('DockTray')

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const CALENDAR_HEADERS = ['日', '一', '二', '三', '四', '五', '六']

function pad2(value: number): string {
  return value < 10 ? `0${value}` : `${value}`
}

function TrayGlyph({ item }: { item: TrayIconInfo }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (item.icon && item.icon !== failed) {
    return <img className="ai-dock__tray-image" src={item.icon} alt="" draggable={false}
      onError={() => setFailed(item.icon ?? null)} />
  }
  return <span aria-hidden="true">{Array.from(item.name.trim())[0]?.toUpperCase() ?? '·'}</span>
}

const TRAY_REFRESH_MS = 30000

export const TrayIcons: React.FC<{ native: boolean; active: boolean }> = ({ native, active }) => {
  const [icons, setIcons] = useState<TrayIconInfo[]>([])
  const activeRef = useRef(active)
  activeRef.current = active
  const refresh = useCallback(async () => {
    try {
      // 原生宿主直接返回全部注册项。兼容模式只被动读取，避免打开 Explorer 浮层抢焦点。
      setIcons(await trayApi.list(native))
    } catch (error) {
      log.debug('list tray icons failed', { error: String(error) })
    }
  }, [native])

  useEffect(() => {
    const frame = requestAnimationFrame(refreshRegions)
    return () => cancelAnimationFrame(frame)
  }, [icons])

  useEffect(() => {
    if (!active) return
    let disposed = false
    let timer: number | undefined
    const loop = async () => {
      if (!document.hidden) await refresh()
      if (!disposed) timer = window.setTimeout(() => void loop(), native ? 1000 : TRAY_REFRESH_MS)
    }
    void loop()
    return () => {
      disposed = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [active, refresh, native])

  const trigger = useCallback(
    async (icon: TrayIconInfo, rightClick: boolean, button: HTMLButtonElement, action?: string) => {
      try {
        const rect = button?.getBoundingClientRect()
        const top = button?.closest('.ai-dock-drop')?.getBoundingClientRect().top
        const scale = window.devicePixelRatio || 1
        const anchor: [number, number] | undefined = rect && top !== undefined
          ? [Math.round((rect.left + rect.width / 2) * scale), Math.round((top - 8) * scale)]
          : undefined
        const iconRect = [rect.left, rect.top, rect.width, rect.height].map(value => Math.round(value * scale))
        await trayApi.trigger(icon, rightClick, anchor, action, iconRect)
        if (action) return
        window.setTimeout(() => {
          if (activeRef.current) void refresh()
        }, 700)
      } catch (error) {
        log.debug('trigger tray icon failed', { error: String(error) })
      }
    },
    [refresh]
  )

  const hover = useRef<{ stop: () => void; move: () => void } | null>(null)
  const stopHover = useCallback(() => {
    hover.current?.stop()
    hover.current = null
  }, [])
  useEffect(() => {
    if (!active) stopHover()
    return stopHover
  }, [active, stopHover])

  const startHover = (icon: TrayIconInfo, button: HTMLButtonElement) => {
    stopHover()
    if (!icon.nativeId) return
    void trigger(icon, false, button, 'enter')
    let last = performance.now()
    const move = () => {
      if (!button.isConnected || !button.matches(':hover')) return stopHover()
      if (performance.now() - last < 60) return
      last = performance.now()
      void trigger(icon, false, button, 'move')
    }
    const timer = window.setInterval(move, 700)
    hover.current = {
      move,
      stop: () => {
        window.clearInterval(timer)
        void trigger(icon, false, button, 'leave')
      },
    }
  }

  if (!icons.length) return null
  return (
    <div className="ai-dock__tray" role="group" aria-label="系统托盘">
      <TooltipProvider delayDuration={250}>
        {icons.map((icon) => (
          <TooltipRoot key={icon.nativeId ?? icon.name} delayDuration={icon.customPopup ? 1200 : 250}>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="ai-dock__tray-btn"
                aria-label={icon.name}
                onPointerEnter={event => startHover(icon, event.currentTarget)}
                onPointerMove={() => hover.current?.move()}
                onPointerLeave={stopHover}
                onPointerDown={event => { if (event.button === 2) event.preventDefault() }}
                onDoubleClick={event => { if (icon.nativeId) void trigger(icon, false, event.currentTarget, 'double') }}
                onClick={event => void trigger(icon, false, event.currentTarget)}
                onContextMenu={event => {
                  event.preventDefault()
                  event.stopPropagation()
                  stopHover()
                  void trigger(icon, true, event.currentTarget)
                }}
              >
                <TrayGlyph item={icon} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={26} collisionPadding={12}
              className="ai-dock-tray-tip">{icon.name}</TooltipContent>
          </TooltipRoot>
        ))}
      </TooltipProvider>
    </div>
  )
}

interface DockClockProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export const DockClock: React.FC<DockClockProps> = ({ open, onOpenChange }) => {
  const [now, setNow] = useState(() => new Date())
  const [viewMonth, setViewMonth] = useState(
    () => new Date(new Date().getFullYear(), new Date().getMonth(), 1)
  )
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const clockButtonRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  // 点击组件外任意位置关闭日历面板；Esc 关闭并把焦点归还时钟按钮
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const wrap = wrapRef.current
      if (wrap && event.target instanceof Node && !wrap.contains(event.target)) {
        onOpenChange(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onOpenChange(false)
      clockButtonRef.current?.focus()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onOpenChange])

  const cells = useMemo(() => {
    const year = viewMonth.getFullYear()
    const month = viewMonth.getMonth()
    const firstWeekday = new Date(year, month, 1).getDay()
    const daysInMonth = new Date(year, month + 1, 0).getDate()
    const result: Array<{ day: number; inMonth: boolean; isToday: boolean }> = []
    const today = new Date()
    for (let i = 0; i < firstWeekday; i += 1) {
      result.push({ day: 0, inMonth: false, isToday: false })
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const isToday =
        year === today.getFullYear() && month === today.getMonth() && day === today.getDate()
      result.push({ day, inMonth: true, isToday })
    }
    return result
  }, [viewMonth])

  const timeText = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`
  const dateText = `${now.getFullYear()}/${now.getMonth() + 1}/${now.getDate()}`
  const fullText = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS[now.getDay()]} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`

  const shiftMonth = useCallback((delta: number) => {
    setViewMonth((prev) => new Date(prev.getFullYear(), prev.getMonth() + delta, 1))
  }, [])

  return (
    <div className="ai-dock__clock-wrap" ref={wrapRef}>
      <button
        ref={clockButtonRef}
        type="button"
        className={`ai-dock__clock${open ? ' ai-dock__clock--active' : ''}`}
        title={fullText}
        aria-expanded={open}
        onClick={() => {
          if (!open) {
            setViewMonth(new Date(now.getFullYear(), now.getMonth(), 1))
          }
          onOpenChange(!open)
        }}
      >
        <span className="ai-dock__clock-time">{timeText}</span>
        <span className="ai-dock__clock-date">{dateText}</span>
      </button>
      {open && (
        <div className="ai-dock__calendar no-penetrate" role="dialog" aria-label="日历">
          <div className="ai-dock__calendar-head">
            <button
              type="button"
              className="ai-dock__calendar-nav"
              aria-label="上个月"
              onClick={() => shiftMonth(-1)}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <span className="ai-dock__calendar-title">
              {viewMonth.getFullYear()}年{viewMonth.getMonth() + 1}月
            </span>
            <button
              type="button"
              className="ai-dock__calendar-nav"
              aria-label="下个月"
              onClick={() => shiftMonth(1)}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
          <div className="ai-dock__calendar-grid">
            {CALENDAR_HEADERS.map((label) => (
              <span key={label} className="ai-dock__calendar-weekday">
                {label}
              </span>
            ))}
            {cells.map((cell, index) => (
              <span
                key={`${cell.day}:${index}`}
                className={`ai-dock__calendar-day${!cell.inMonth ? ' ai-dock__calendar-day--empty' : ''}${
                  cell.isToday ? ' ai-dock__calendar-day--today' : ''
                }`}
              >
                {cell.inMonth ? cell.day : ''}
              </span>
            ))}
          </div>
          <div className="ai-dock__calendar-time">{fullText}</div>
        </div>
      )}
    </div>
  )
}

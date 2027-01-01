import React, { useCallback, useEffect, useRef } from 'react'
import { HISTORY_LENGTH } from './useSysmonSnapshot'

export type ChartTone = 'accent' | 'accent-300' | 'info' | 'success' | 'warning' | 'error' | 'muted'

export interface MiniChartSeries {
  values: number[]
  tone: ChartTone
}

interface MiniChartProps {
  series: MiniChartSeries[]
  /** 固定纵轴上限（如百分比 100）；缺省按数据自适应。 */
  fixedMax?: number
  /** 面积填充（仅单序列时生效）。 */
  fill?: boolean
  className?: string
}

function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1
  const exponent = Math.floor(Math.log10(value))
  const base = 10 ** exponent
  const scaled = value / base
  const nice = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10
  return nice * base
}

/** 轻量 canvas 曲线（token 色；无第三方图表库；数据从右侧生长）。 */
export const MiniChart: React.FC<MiniChartProps> = ({ series, fixedMax, fill = false, className }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const probeRef = useRef<HTMLSpanElement | null>(null)
  const tones = series.map((item) => item.tone)

  const resolveColor = useCallback((tone: ChartTone): string => {
    const probe = probeRef.current
    if (!probe) return ''
    probe.className = `sm-tone--${tone}`
    return getComputedStyle(probe).color || ''
  }, [])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    if (width <= 0 || height <= 0) return
    const dpr = window.devicePixelRatio || 1
    const pixelW = Math.round(width * dpr)
    const pixelH = Math.round(height * dpr)
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW
      canvas.height = pixelH
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    // 网格线（border-subtle，不参与图例）
    const gridColor = resolveColor('muted')
    ctx.globalAlpha = 0.18
    ctx.strokeStyle = gridColor
    ctx.lineWidth = 1
    for (let row = 1; row <= 3; row += 1) {
      const y = Math.round((height * row) / 4) + 0.5
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(width, y)
      ctx.stroke()
    }
    ctx.globalAlpha = 1

    const maxValue = series.reduce((acc, item) => {
      for (const value of item.values) acc = Math.max(acc, value)
      return acc
    }, 0)
    const top = fixedMax ?? niceMax(maxValue)
    const padTop = 4
    const padBottom = 2
    const usableH = Math.max(1, height - padTop - padBottom)

    series.forEach((item, index) => {
      const values = item.values
      if (values.length < 2) return
      const color = resolveColor(tones[index] ?? 'accent') || resolveColor('accent')
      const offset = HISTORY_LENGTH - values.length
      const points: Array<[number, number]> = values.map((value, i) => {
        const x = ((offset + i) / (HISTORY_LENGTH - 1)) * width
        const clamped = Math.max(0, Math.min(top, value))
        const y = padTop + (1 - clamped / top) * usableH
        return [x, y]
      })

      if (fill && index === 0) {
        ctx.beginPath()
        ctx.moveTo(points[0][0], height)
        for (const [x, y] of points) ctx.lineTo(x, y)
        ctx.lineTo(points[points.length - 1][0], height)
        ctx.closePath()
        ctx.fillStyle = color
        ctx.globalAlpha = 0.16
        ctx.fill()
        ctx.globalAlpha = 1
      }

      ctx.beginPath()
      points.forEach(([x, y], i) => {
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      })
      ctx.strokeStyle = color
      ctx.lineWidth = 1.5
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.stroke()
    })
  }, [series, tones, fixedMax, fill, resolveColor])

  useEffect(() => {
    draw()
  }, [draw])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => draw())
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [draw])

  // 皮肤/明暗切换时重绘（token 解析值随属性变化）
  useEffect(() => {
    const observer = new MutationObserver(() => draw())
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-skin', 'data-theme', 'data-theme-type'],
    })
    return () => observer.disconnect()
  }, [draw])

  return (
    <div className={`sm-chart${className ? ` ${className}` : ''}`}>
      <canvas ref={canvasRef} className="sm-chart__canvas" aria-hidden="true" />
      <span ref={probeRef} className="sm-color-probe sm-tone--accent" aria-hidden="true" />
    </div>
  )
}

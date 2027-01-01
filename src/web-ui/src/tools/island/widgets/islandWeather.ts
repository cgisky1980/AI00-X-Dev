import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getAi00sInternalToken } from '@ai00-x/shared'

/** 紧凑天气组件所需的精简天气数据（来自本地 2100 `/ai00-internal/weather`）。 */
export interface IslandWeather {
  place: string
  temperature: number | null
  description: string
  updatedAt: number
}

const WEATHER_TTL_MS = 10 * 60_000
const cache = new Map<string, { at: number; value: IslandWeather | null }>()
const pending = new Map<string, Promise<IslandWeather | null>>()

async function requestWeather(city: string): Promise<IslandWeather | null> {
  const base = import.meta.env.DEV ? 'http://127.0.0.1:2100' : window.location.origin
  const headers = {
    'Content-Type': 'application/json',
    'X-Ai00-Internal-Token': await getAi00sInternalToken(),
  }
  try {
    const response = await fetch(`${base}/ai00-internal/weather`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ city }),
      signal: AbortSignal.timeout(20000),
    })
    if (!response.ok) return null
    const data = (await response.json()) as {
      place?: string
      current?: { temperature?: number | null; description?: string | null }
    }
    const temperature =
      typeof data.current?.temperature === 'number' ? data.current.temperature : null
    return {
      place: data.place || city,
      temperature,
      description: data.current?.description || '',
      updatedAt: Date.now(),
    }
  } catch {
    return null
  }
}

/** 查询某城市当前天气（10 分钟内存缓存 + 同城并发去重）。 */
export function fetchIslandWeather(city: string): Promise<IslandWeather | null> {
  const key = city.trim().toLowerCase()
  if (!key || !isTauri()) return Promise.resolve(null)
  const cached = cache.get(key)
  if (cached && Date.now() - cached.at < WEATHER_TTL_MS) return Promise.resolve(cached.value)
  const inflight = pending.get(key)
  if (inflight) return inflight
  const task = requestWeather(key)
    .then((value) => {
      cache.set(key, { at: Date.now(), value })
      if (cache.size > 32) {
        const oldest = cache.keys().next().value
        if (oldest) cache.delete(oldest)
      }
      return value
    })
    .finally(() => {
      pending.delete(key)
    })
  pending.set(key, task)
  return task
}

/** 订阅某城市的当前天气，每 10 分钟刷新；城市为空时不请求。 */
export function useIslandWeather(city: string): IslandWeather | null {
  const [weather, setWeather] = useState<IslandWeather | null>(null)
  useEffect(() => {
    const key = city.trim()
    if (!key) {
      setWeather(null)
      return
    }
    let disposed = false
    const load = () => {
      void fetchIslandWeather(key).then((value) => {
        if (!disposed && value) setWeather(value)
      })
    }
    load()
    const timer = setInterval(load, WEATHER_TTL_MS)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [city])
  return weather
}

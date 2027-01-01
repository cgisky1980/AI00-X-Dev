import React, { useEffect, useState } from 'react'
import { AppWindow } from 'lucide-react'
import { dockApi } from '../dock/dockApi'

const iconCache = new Map<string, string | null>()
const iconPending = new Map<string, Promise<string | null>>()

function loadIcon(path: string): Promise<string | null> {
  if (iconCache.has(path)) return Promise.resolve(iconCache.get(path) ?? null)
  const pending = iconPending.get(path)
  if (pending) return pending
  const promise = dockApi
    .appIcon(path)
    .then((data) => {
      const value = data ?? null
      iconCache.set(path, value)
      return value
    })
    .catch(() => {
      iconCache.set(path, null)
      return null
    })
    .finally(() => {
      iconPending.delete(path)
    })
  iconPending.set(path, promise)
  return promise
}

/** 进程图标（复用 dock_app_icon 的 exe 图标提取与缓存；失败回退应用图标占位）。 */
export const SysIcon: React.FC<{ path: string | null | undefined; name: string; className?: string }> = ({
  path,
  name,
  className,
}) => {
  const [icon, setIcon] = useState<string | null>(() => (path ? iconCache.get(path) ?? null : null))
  useEffect(() => {
    if (!path) {
      setIcon(null)
      return
    }
    if (iconCache.has(path)) {
      setIcon(iconCache.get(path) ?? null)
      return
    }
    let cancelled = false
    void loadIcon(path).then((value) => {
      if (!cancelled) setIcon(value)
    })
    return () => {
      cancelled = true
    }
  }, [path])
  if (icon) {
    return <img className={className} src={icon} alt="" draggable={false} />
  }
  if (!path) {
    const letter = (name || '?').trim().charAt(0).toUpperCase() || '?'
    return (
      <span className={`${className ?? ''} sm-letter`} aria-hidden="true">
        {letter}
      </span>
    )
  }
  return <AppWindow className={className} aria-hidden="true" />
}

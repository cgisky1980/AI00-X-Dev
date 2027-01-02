import React, { useEffect, useState } from 'react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { dockApi } from '../dock/dockApi'

const IMAGE_EXT = /\.(ico|png|jpe?g|bmp|webp|svg)$/i
const iconCache = new Map<string, string | null>()
const iconPending = new Map<string, Promise<string | null>>()

function loadIcon(path: string): Promise<string | null> {
  if (iconCache.has(path)) return Promise.resolve(iconCache.get(path) ?? null)
  const pending = iconPending.get(path)
  if (pending) return pending
  const promise = (IMAGE_EXT.test(path)
    ? Promise.resolve(convertFileSrc(path))
    : dockApi.appIcon(path).then((data) => data ?? null)
  )
    .catch(() => null)
    .then((value) => {
      iconCache.set(path, value)
      return value
    })
    .finally(() => {
      iconPending.delete(path)
    })
  iconPending.set(path, promise)
  return promise
}

interface SoftwareIconProps {
  path: string | null | undefined
  name: string
  className?: string
}

/** 软件图标：exe 走 dock_app_icon 提取，.ico/.png 等图片走 asset 协议；失败回退首字母。 */
export const SoftwareIcon: React.FC<SoftwareIconProps> = ({ path, name, className }) => {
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
  const letter = (name || '?').trim().charAt(0).toUpperCase() || '?'
  return (
    <span className={`${className ?? ''} sw-letter`} aria-hidden="true">
      {letter}
    </span>
  )
}

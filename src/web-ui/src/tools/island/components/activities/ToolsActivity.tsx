import React, { useEffect, useState } from 'react'
import {
  Globe,
  FolderOpen,
  LayoutGrid,
  MessageCircle,
  MonitorSmartphone,
  Package,
} from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { WindowAPI } from '@/infrastructure/windows/WindowAPI'
import { useHorizontalScroll } from '../../hooks/useHorizontalScroll'
import './ToolsActivity.scss'

/**
 * ToolsActivity — 灵动岛第 3 行：功能按钮 dock。
 *
 * 单行 dock：内置按钮（桌面宠物切换 / 任务窗口 / 待办）+ 插件槽
 * `#ai00-island-slot`（overlay:island hook，与宿主按钮同行）。
 * 按钮少时居中；溢出时可拖动或滚轮左右滑动。
 */
export const ToolsActivity: React.FC<{ placement?: 'dock' | 'plugins' | 'island' }> = ({ placement = 'island' }) => {
  // Desktop pet visibility (local toggle state; migrated from MusicActivity
  // where it crowded the playback controls).
  const [underlayVisible, setUnderlayVisible] = useState(false)
  useEffect(() => {
    if (placement === 'plugins') return
    void invoke<boolean>('is_underlay_open').then(setUnderlayVisible).catch(() => {})
  }, [placement])
  const scroll = useHorizontalScroll()

  const actions = [
    {
      key: 'files',
      icon: FolderOpen,
      label: '文件管理器',
      onClick: () => {
        WindowAPI.open('files').catch(error => console.error('打开文件管理器失败', error))
      },
    },
    {
      key: 'software',
      icon: Package,
      label: '软件管理',
      onClick: () => {
        WindowAPI.open('software').catch(error => console.error('打开软件管理失败', error))
      },
    },
    {
      key: 'browser',
      icon: Globe,
      label: '浏览器',
      onClick: () => {
        WindowAPI.open('browser').catch(error => console.error('打开浏览器失败', error))
      },
    },
    {
      key: 'desktop',
      icon: MonitorSmartphone,
      label: '切换桌面',
      onClick: () => {
        const next = !underlayVisible
        setUnderlayVisible(next)
        invoke('execute_custom_command', {
          command: next ? 'show_underlay' : 'hide_underlay',
        }).catch(() => {})
      },
    },
    {
      key: 'chat',
      icon: MessageCircle,
      label: '聊天',
      onClick: () => {
        WindowAPI.open('community').catch(() => {})
      },
    },
    {
      key: 'workbench',
      icon: LayoutGrid,
      label: '工作台',
      onClick: () => {
        // 插件工作台的宿主窗口（左侧列表 / 右侧 scene:page）。
        WindowAPI.open('workbench').catch(() => {})
      },
    },
  ]

  return (
    <div className="tools-activity tools-activity--row">
      {/* Dock scroll viewport: drag / wheel scrolls horizontally; content
          centers itself when it fits (inner min-width: max-content). */}
      <div
        className="tools-activity__dock"
        ref={scroll.ref}
        onMouseDown={scroll.onMouseDown}
        onMouseMove={scroll.onMouseMove}
        onMouseUp={scroll.onMouseUp}
        onMouseLeave={scroll.onMouseLeave}
        onWheel={scroll.onWheel}
      >
        <div className="tools-activity__dock-inner">
          {placement !== 'plugins' && actions.map((a) => (
            <button
              key={a.key}
              className="tools-activity__btn"
              onClick={(e) => {
                e.stopPropagation()
                if (scroll.didDrag.current) return
                a.onClick()
              }}
              title={a.label}
              aria-label={a.label}
            >
              <a.icon size={18} strokeWidth={1.5} />
            </button>
          ))}
          {/* Plugin extension slot (overlay:island hook) */}
          {placement !== 'dock' && <div id="ai00-island-slot" className="tools-activity__plugin-slot" />}
        </div>
      </div>
    </div>
  )
}

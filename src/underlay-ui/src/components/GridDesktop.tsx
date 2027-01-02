import { useEffect, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { desktopDir, join } from "@tauri-apps/api/path"
import { openDesktopFile } from "@ai00-x/shared"
import { IconTooltip } from "@underlay/components/IconTooltip"
import { GridStack } from "gridstack"
import { useUnderlayDesktop } from "@underlay/desktop/UnderlayDesktopContext"
import { cn } from "@underlay/lib/utils"
import { dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter"
import { Lock, Unlock, Trash2, FolderOpen } from "lucide-react"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@ai00-x/design-system/react"
import { createRoot } from "react-dom/client"
import type { Root } from "react-dom/client"

import { DesktopCategory } from "@underlay/components/DesktopCategory"
import { DesktopShortcut } from "@underlay/components/DesktopShortcut"
import { SystemMonitorWidget } from "@underlay/components/SystemMonitorWidget"
import { ClockWidget } from "@underlay/components/ClockWidget"
import { DESKTOP_WIDGETS, DESKTOP_WIDGET_MAP } from "@underlay/components/widgets"
import { DesktopShelf } from "@underlay/components/DesktopShelf"
import { WidgetGallery } from "@underlay/components/WidgetGallery"
import { useGardenWidgetLanguage } from "@underlay/components/useGardenWidgetLanguage"
import { PluginWidget } from "@underlay/components/PluginWidget"
import { QL_STATE_EVENT, desktopSelection, toggleQuickLook } from "@underlay/lib/quicklookBridge"
import { listen } from "@tauri-apps/api/event"
import { isIframeHook } from "@ai00-x/shared"
import { ItemWrapper } from "@underlay/components/ItemWrapper"
import { storage } from "@underlay/lib/storage"
import { PLATFORM_DRAG_EVENT, type PlatformDrag } from "@underlay/lib/physics/PlatformManager"
import { getDesktopInsets, useDesktopInsets } from "@underlay/desktop/useDesktopInsets"

/** 是否是桌面小组件（系统监控 / 今日专注 / 新增 desktop widgets / 插件组件）。 */
function isWidgetPath(path: string): boolean {
  return path === "system-monitor"
    || path === "clock-widget"
    || path.startsWith("widget:")
    || path.startsWith("plugin:")
}

export function GridDesktop() {
  const { gridItems, updateGridItem, openPath, save, addToGrid, allItems, removeFromGrid, categories, deleteCategory, plugins, refresh } = useUnderlayDesktop()
  const zh = useGardenWidgetLanguage()

  const containerRef = useRef<HTMLDivElement | null>(null)
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const gridRef = useRef<GridStack | null>(null)
  const CELL_PX = 64
  const KEY_GRID_COLS = "ai00.desktop.grid_cols"
  const KEY_GRID_ROWS = "ai00.desktop.grid_rows"
  // The taskbar strip now comes from the desktop work area (grid container insets).
  const insets = useDesktopInsets()
  const calcGridRows = (height: number) => {
    const latest = getDesktopInsets()
    // Legacy fallback only shrank the row count by a 60px band; keep that on fallback.
    const topReserve = latest.available ? 0 : 60
    return Math.max(1, Math.floor((height - topReserve) / CELL_PX))
  }
  const calcGridCols = (width: number) => Math.max(1, Math.floor(width / CELL_PX))

  const [contextMenu, setContextMenu] = useState<{ path: string, locked: boolean, kind: "shortcut" | "category" | "widget" | "empty", categoryItems?: any[] } | null>(null)
  const [tooltipData, setTooltipData] = useState<{ x: number, y: number, label: string } | null>(null)
  const [renameTarget, setRenameTarget] = useState<{ path: string; name: string } | null>(null)
  const [renameDraft, setRenameDraft] = useState("")
  const [renameError, setRenameError] = useState("")

  // 桌面文件交互（选择 / 空格 QuickLook / 中键 QuickLook / F2 重命名 / Ctrl+V 粘贴截图）
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const openForPath = (path: string | null) => {
      if (!path) return
      const item = allItems.find((entry) => entry.path === path)
      if (item?.is_dir) return
      toggleQuickLook(path)
    }
    const onContainerClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      const itemEl = target.closest(".grid-stack-item") as HTMLElement | null
      container.querySelectorAll(".desktop-shortcut--selected").forEach((node) => node.classList.remove("desktop-shortcut--selected"))
      if (!itemEl || itemEl.dataset.reserved === "true") {
        desktopSelection.path = null
        return
      }
      const path = itemEl.dataset.path || ""
      if (!path || isWidgetPath(path)) {
        desktopSelection.path = null
        return
      }
      desktopSelection.path = path
      itemEl.querySelector(".grid-stack-item-content")?.classList.add("desktop-shortcut--selected")
    }
    const onContainerAuxClick = (event: MouseEvent) => {
      if (event.button !== 1) return
      const itemEl = (event.target as HTMLElement).closest(".grid-stack-item") as HTMLElement | null
      const path = itemEl?.dataset.path || desktopSelection.path
      if (!path || isWidgetPath(path)) return
      event.preventDefault()
      openForPath(path)
    }
    const isTypingTarget = (target: EventTarget | null) => {
      const el = target as HTMLElement | null
      return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return
      const selected = desktopSelection.path
      if (event.key === "Escape") return
      if (!selected) return
      if (event.code === "Space") {
        event.preventDefault()
        openForPath(selected)
      } else if (event.key === "F2") {
        event.preventDefault()
        const item = allItems.find((entry) => entry.path === selected)
        if (item) {
          setRenameError("")
          setRenameTarget({ path: item.path, name: item.name })
          setRenameDraft(item.name)
        }
      }
    }
    const onPaste = (event: ClipboardEvent) => {
      if (isTypingTarget(event.target)) return
      const items = event.clipboardData?.items
      if (!items) return
      for (const item of Array.from(items)) {
        if (!item.type.startsWith("image/")) continue
        const file = item.getAsFile()
        if (!file) continue
        event.preventDefault()
        const reader = new FileReader()
        reader.onload = () => {
          const dataUrl = typeof reader.result === "string" ? reader.result : ""
          if (!dataUrl) return
          void invoke<string>("desktop_save_clipboard_image", { dataBase64: dataUrl })
            .then(() => refresh(true))
            .catch(() => {})
        }
        reader.readAsDataURL(file)
        break
      }
    }
    container.addEventListener("click", onContainerClick)
    container.addEventListener("auxclick", onContainerAuxClick)
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("paste", onPaste)
    let disposed = false
    let unlistenState: (() => void) | null = null
    listen(QL_STATE_EVENT, () => {
      // overlay 侧关闭（按钮/ESC）时刷新桌面选中态即可（打开状态由 quicklookBridge 维护）
      container.querySelectorAll(".desktop-shortcut--selected").forEach((node) => node.classList.remove("desktop-shortcut--selected"))
    }).then((fn) => {
      if (disposed) fn()
      else unlistenState = fn
    }).catch(() => {})
    return () => {
      disposed = true
      container.removeEventListener("click", onContainerClick)
      container.removeEventListener("auxclick", onContainerAuxClick)
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("paste", onPaste)
      unlistenState?.()
    }
  }, [allItems, refresh])
  const isReservingRef = useRef(false)
  const isSyncingRef = useRef(false)
  // 缓存上一次写入的列数（storage.get 是异步的，这里用 ref 保持同步读取）
  const prevColsRef = useRef<number>(0)

  // Empty wallpaper and shelf cards are siblings of the pointer-transparent grid.
  useEffect(() => {
    const route = (event: MouseEvent) => {
      const el = event.target
      const wrapper = wrapperRef.current
      if (event.defaultPrevented || !wrapper || !(el instanceof Element) || wrapper.contains(el)) return
      if (el.closest('input,textarea,[contenteditable=true]')) return
      event.preventDefault()
      if (el.closest('[role=menu],[role=dialog]')) return
      const path = el.closest<HTMLElement>('[data-shelf-path]')?.dataset.shelfPath || ""
      setContextMenu({ path, locked: false, kind: path ? "shortcut" : "empty" })
      wrapper.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY, button: 2,
      }))
    }
    document.addEventListener("contextmenu", route)
    return () => document.removeEventListener("contextmenu", route)
  }, [])

  const onContextMenu = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement
    const itemEl = target.closest('.grid-stack-item') as HTMLElement | null
    if (!itemEl || itemEl.dataset.reserved === "true") {
      // 桌面空白：弹出「添加小组件」组件画廊
      setContextMenu({ path: "", locked: false, kind: "empty" })
      return
    }
    const path = itemEl.dataset.path || ""
    const locked = itemEl.getAttribute('gs-locked') === 'true' || itemEl.getAttribute('gs-no-move') === 'true'

    // Determine kind
    const isCategory = categories.some(c => c.id === path)
    let categoryItems: any[] = []

    if (isCategory) {
      const cat = categories.find(c => c.id === path)
      if (cat) {
        categoryItems = allItems.filter(i => cat.itemPaths.includes(i.path))
      }
    }

    const isWidget = isWidgetPath(path)
    setContextMenu({ path, locked, kind: isCategory ? "category" : (isWidget ? "widget" : "shortcut"), categoryItems })
  }

  // Drop Target for Drawer Items
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    return dropTargetForElements({
      element: el,
      onDrop: ({ source }) => {
        if (source.data.type === "icon" && typeof source.data.path === "string") {
          const path = source.data.path
          // Check if already exists
          if (gridItems.find(g => g.path === path)) return

          addToGrid(path)
        }
      }
    })
  }, [addToGrid, gridItems])

  // 从 storage 加载初始列数（替代 localStorage 同步读取）
  useEffect(() => {
    storage.get(KEY_GRID_COLS).then((v) => {
      prevColsRef.current = parseInt(v || "0") || 0
    }).catch(() => {})
  }, [])

  // GridStack Initialization and Sync
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    if (!gridRef.current) {
      const frame = wrapperRef.current ?? el // gridstack rewrites el's own height; measure the inset frame
      if (frame.clientWidth === 0) return // Wait for layout
      console.log(`[GridDesktop] Init: clientHeight=${frame.clientHeight}, clientWidth=${frame.clientWidth}`)
      const initialCols = calcGridCols(frame.clientWidth)
      const initialRows = calcGridRows(frame.clientHeight)
      gridRef.current = GridStack.init({
        float: true,
        column: initialCols,
        maxRow: initialRows,
        cellHeight: CELL_PX,
        minRow: initialRows,
        margin: 5,
        // 整个 content 可拖拽；颜色按钮通过 stopPropagation 避免触发拖拽。
        // 不支持 resize，大小由创建时指定（GridItem.w/h）。
        draggable: { handle: '.grid-stack-item-content', cancel: '.no-drag' },
        disableResize: true,
      }, el)

      try {
        storage.set(KEY_GRID_COLS, String(initialCols)).catch(() => {})
        storage.set(KEY_GRID_ROWS, String(initialRows)).catch(() => {})
        prevColsRef.current = initialCols
      } catch {}

      const grid = gridRef.current

      const readNode = (nodeEl: HTMLElement) => {
        const node = (nodeEl as unknown as { gridstackNode?: { x: number; y: number; w: number; h: number } }).gridstackNode
        return {
          x: node?.x ?? parseInt(nodeEl.getAttribute("gs-x") || "0", 10),
          y: node?.y ?? parseInt(nodeEl.getAttribute("gs-y") || "0", 10),
          w: node?.w ?? parseInt(nodeEl.getAttribute("gs-w") || "1", 10),
          h: node?.h ?? parseInt(nodeEl.getAttribute("gs-h") || "1", 10),
        }
      }
      const widgetElements = () => (Array.from(el.querySelectorAll('.grid-stack-item[data-path]')) as HTMLElement[])
        .filter((node) => isWidgetPath(node.dataset.path || ""))
      const clearMagnetic = () => {
        el.querySelectorAll('.grid-stack-item-content.widget-magnetic-target').forEach((node) => node.classList.remove('widget-magnetic-target'))
      }
      // 拖拽中：与当前组件相距 ≤1 格的小组件显示呼吸光晕（磁吸目标提示）
      const markMagneticTargets = (dragged: HTMLElement | null) => {
        clearMagnetic()
        if (!dragged) return
        const draggedPath = dragged.dataset.path || ""
        if (!draggedPath.startsWith("widget:") && draggedPath !== "system-monitor" && draggedPath !== "clock-widget") return
        const a = readNode(dragged)
        for (const other of widgetElements()) {
          if (other === dragged) continue
          const b = readNode(other)
          const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w), 0)
          const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h), 0)
          if (gapX <= 1 && gapY <= 1) {
            other.querySelector('.grid-stack-item-content')?.classList.add('widget-magnetic-target')
          }
        }
      }
      // 松手磁吸：拖到另一组件 1 格内时吸附到最近的相邻空位
      const snapMagnetic = (dragged: HTMLElement) => {
        const a = readNode(dragged)
        const cols = grid.getColumn()
        let best: { x: number; y: number; distance: number } | null = null
        for (const other of widgetElements()) {
          if (other === dragged) continue
          const b = readNode(other)
          const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w), 0)
          const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h), 0)
          if (gapX > 1 || gapY > 1) continue
          const candidates = [
            { x: b.x + b.w, y: b.y },
            { x: b.x - a.w, y: b.y },
            { x: b.x, y: b.y + b.h },
            { x: b.x, y: b.y - a.h },
          ]
          for (const candidate of candidates) {
            if (candidate.x < 0 || candidate.y < 0 || candidate.x + a.w > cols) continue
            if (candidate.x === a.x && candidate.y === a.y) return
            if (!grid.isAreaEmpty(candidate.x, candidate.y, a.w, a.h)) continue
            const distance = Math.abs(candidate.x - a.x) + Math.abs(candidate.y - a.y)
            if (!best || distance < best.distance) best = { x: candidate.x, y: candidate.y, distance }
          }
        }
        if (best && best.distance > 0 && best.distance <= 2) {
          grid.update(dragged, { x: best.x, y: best.y })
          const path = dragged.dataset.path || ""
          if (path) updateGridItem(path, { x: best.x, y: best.y })
        }
      }
      grid.on("drag", (_event, item: HTMLElement) => {
        const id = item.dataset.path
        const content = item.querySelector('.grid-stack-item-content')
        if (id && content) {
          window.dispatchEvent(new CustomEvent<PlatformDrag>(PLATFORM_DRAG_EVENT, {
            detail: { id, bounds: content.getBoundingClientRect() },
          }))
        }
        markMagneticTargets(item)
      })
      grid.on("dragstop", (_event, item: HTMLElement) => {
        clearMagnetic()
        window.dispatchEvent(new CustomEvent<PlatformDrag>(PLATFORM_DRAG_EVENT, { detail: null }))
        if (item && (item.dataset.path || "").startsWith("widget:")) snapMagnetic(item)
      })

      // Keep initial column constant to avoid position drift on resize
      grid.cellHeight(CELL_PX)

      const ensureReservedRing = () => {
        if (!containerRef.current || !gridRef.current) return
        if (isReservingRef.current) return

        isReservingRef.current = true
        try {
          const grid = gridRef.current
          // Wait for next tick to ensure grid is ready
          setTimeout(() => {
            try {
              const cols = grid.getColumn()
              // Check if container still exists
              if (!containerRef.current) return

              const frame = wrapperRef.current ?? containerRef.current
              const rowsFallback = calcGridRows(frame.clientHeight)
              const rows = Math.max(rowsFallback, parseInt(grid.el.getAttribute('gs-current-row') || '0') || 1)

              if (!cols || !rows) return

              // Don't enforce ring on very small grids or if locked
              if (cols < 3 || rows < 3) return

              // isReservingRef 已屏蔽布局回写，无需改动每个挂件的拖动权限。
              
              // Note: batchUpdate removed to prevent collision resolution loops during commit
              // grid.batchUpdate()

              // 1. Remove all existing ring widgets
              containerRef.current.querySelectorAll('.grid-stack-item[data-ring="true"]').forEach((n) => {
                grid.removeWidget(n as HTMLElement, true, false) // removeDOM=true, triggerEvent=false
              })

              // 2. Push regular items inside the ring
              const outOfBoundsItems: HTMLElement[] = []
              containerRef.current.querySelectorAll('.grid-stack-item').forEach((n) => {
                const elem = n as HTMLElement
                if (elem.dataset.reserved === 'true') return
                
                const x0 = parseInt(elem.getAttribute('gs-x') || '0')
                const y0 = parseInt(elem.getAttribute('gs-y') || '0')

                // Clamp to inner area
                const minX = 1
                const maxX = Math.max(1, cols - 2)
                const minY = 1
                const maxY = Math.max(1, rows - 2)

                let x1 = Math.max(minX, Math.min(x0, maxX))
                let y1 = Math.max(minY, Math.min(y0, maxY))

                if (x1 !== x0 || y1 !== y0) {
                   outOfBoundsItems.push(elem)
                }
              })

              // Sort by y then x to keep relative order roughly
              outOfBoundsItems.sort((a, b) => {
                 const ya = parseInt(a.getAttribute('gs-y') || '0')
                 const yb = parseInt(b.getAttribute('gs-y') || '0')
                 if (ya !== yb) return ya - yb
                 const xa = parseInt(a.getAttribute('gs-x') || '0')
                 const xb = parseInt(b.getAttribute('gs-x') || '0')
                 return xa - xb
              })

              for (const elem of outOfBoundsItems) {
                 // Find a free spot in the safe zone
                 const minX = 1
                 const maxX = Math.max(1, cols - 2)
                 const minY = 1
                 const maxY = Math.max(1, rows - 2)

                 let targetX = -1
                 let targetY = -1

                 // First try the clamped position
                 const x0 = parseInt(elem.getAttribute('gs-x') || '0')
                 const y0 = parseInt(elem.getAttribute('gs-y') || '0')
                 let x1 = Math.max(minX, Math.min(x0, maxX))
                 let y1 = Math.max(minY, Math.min(y0, maxY))
                 
                 if (grid.isAreaEmpty(x1, y1, 1, 1)) {
                    targetX = x1
                    targetY = y1
                 } else {
                    // Search for first empty spot
                    let found = false
                    for (let y = minY; y <= maxY; y++) {
                       for (let x = minX; x <= maxX; x++) {
                          if (grid.isAreaEmpty(x, y, 1, 1)) {
                             targetX = x
                             targetY = y
                             found = true
                             break
                          }
                       }
                       if (found) break
                    }
                 }

                 if (targetX !== -1 && targetY !== -1) {
                    grid.update(elem, { x: targetX, y: targetY })
                    const p = elem.dataset.path || ''
                    if (p) updateGridItem(p, { x: targetX, y: targetY })
                 } else {
                    console.warn("[GridDesktop] No space in safe zone for item", elem.dataset.path)
                    // Fallback: Force update to clamped position and hope GridStack handles it, 
                    // but usually this causes the loop. 
                    // Better to NOT move it and let it be overlapped by ring (less catastrophic)
                    // OR: Try to move it to clamped position but risk the loop. 
                    // Given the error is "Maximum call stack", avoiding the force update is safer.
                    // However, if we don't move it, the ring widget addition (Step 3) will verify if it's occupied.
                    // If it's occupied by this item, Step 3 won't add the ring widget.
                    // So the item will stay, and the ring will have a hole. This is acceptable failure mode.
                 }
              }

              // 3. Add ring widgets
              const added = new Set<string>()
              const addReserved = (x: number, y: number) => {
                const key = `${x},${y}`
                if (added.has(key)) return
                added.add(key)
                
                // Check if something is already there (should have been moved by step 2)
                // If something is stuck there, don't add the ring widget to avoid infinite collision loop
                const occupied = grid.getGridItems().find(n => {
                   return parseInt(n.getAttribute('gs-x') || '-1') === x && parseInt(n.getAttribute('gs-y') || '-1') === y
                })
                
                if (occupied && occupied.dataset.reserved !== 'true') {
                   console.warn(`[GridDesktop] Cannot add ring at ${x},${y}, occupied by ${occupied.dataset.path}`)
                   return
                }

                const item = document.createElement('div')
                item.className = 'grid-stack-item'
                item.setAttribute('gs-x', String(x))
                item.setAttribute('gs-y', String(y))
                item.setAttribute('gs-w', '1')
                item.setAttribute('gs-h', '1')
                item.setAttribute('gs-no-resize', 'true')
                item.setAttribute('gs-no-move', 'true')
                item.setAttribute('gs-locked', 'true')
                item.setAttribute('gs-auto-position', 'false')
                  ; (item as any).dataset.reserved = 'true'
                  ; (item as any).dataset.ring = 'true'
                const content = document.createElement("div")
                content.className = 'grid-stack-item-content absolute inset-0'
                content.style.opacity = '0'
                content.style.pointerEvents = 'auto'
                item.appendChild(content)
                containerRef.current!.appendChild(item)
                grid.makeWidget(item)
              }
              for (let x = 1; x < cols; x++) addReserved(x, 0)
              for (let x = 0; x < cols; x++) addReserved(x, rows - 1)
              for (let y = 1; y < rows - 1; y++) addReserved(0, y)
              for (let y = 1; y < rows - 1; y++) addReserved(cols - 1, y)

            } catch (e) {
              console.error("[GridDesktop] ensureReservedRing error:", e)
            } finally {
               // Extended lock release to prevent event race conditions
               setTimeout(() => {
                  isReservingRef.current = false
               }, 200)
            }
          }, 0)
        } catch (e) {
          isReservingRef.current = false
        }
      }

      const updateGridSize = () => {
        if (!containerRef.current || !gridRef.current) return
        const frame = wrapperRef.current ?? containerRef.current
        if (!frame.clientWidth || !frame.clientHeight) return
        const cols = calcGridCols(frame.clientWidth)
        const rows = calcGridRows(frame.clientHeight)
        console.log(`[GridDesktop] Resizing: clientHeight=${frame.clientHeight}, rows=${rows}, cols=${cols}`)

        const grid = gridRef.current

        // 1. Remove ring widgets BEFORE resizing grid to prevent collision loops during reflow
        containerRef.current.querySelectorAll('.grid-stack-item[data-ring="true"]').forEach((n) => {
            grid.removeWidget(n as HTMLElement, true, false)
        })

        // 2. Resize grid
        // DPI changes already affect the viewport. Move widgets without scaling their cell spans.
        // GridStack 12 在构造时复制 maxRow。WebView 从初始大小铺满桌面时，
        // 必须在重新排布前同步引擎，否则拖动仍受初始行数限制。
        grid.engine.maxRow = rows
        grid.updateOptions({ minRow: rows, maxRow: rows })
        grid.column(cols, 'move')
        
        // 3. Re-add ring widgets and enforce constraints
        ensureReservedRing()

        try {
          storage.set(KEY_GRID_COLS, String(cols)).catch(() => {})
          storage.set(KEY_GRID_ROWS, String(rows)).catch(() => {})
          prevColsRef.current = cols
        } catch {}
      }

      window.addEventListener('resize', updateGridSize)

      // Frame size changes when the taskbar strip (desktop insets) changes.
      const resizeObserver = new ResizeObserver(() => updateGridSize())
      resizeObserver.observe(wrapperRef.current ?? el)

      grid.on("change", (_e, items) => {
        if (isReservingRef.current || isSyncingRef.current) return
        items.forEach((it: any) => {
          const path = it.el?.dataset?.path
          if (!path) return
          updateGridItem(path, { x: it.x, y: it.y, w: it.w, h: it.h })
        })
        save()
      })

      // Add a static placeholder at (0,0) to prevent items from overlapping with the drawer button
      const placeholder = document.createElement("div")
      placeholder.className = "grid-stack-item grid-stack-placeholder-reserved"
      placeholder.setAttribute("gs-x", "0")
      placeholder.setAttribute("gs-y", "0")
      placeholder.setAttribute("gs-w", "1")
      placeholder.setAttribute("gs-h", "1")
      placeholder.setAttribute("gs-no-resize", "true")
      placeholder.setAttribute("gs-no-move", "true")
      placeholder.setAttribute("gs-locked", "true")
      placeholder.dataset.reserved = "true"

      const placeholderContent = document.createElement("div")
      placeholderContent.className = "grid-stack-item-content absolute inset-0"
      placeholderContent.style.opacity = "0"
      placeholderContent.style.pointerEvents = "auto"
      placeholder.appendChild(placeholderContent)

      el.appendChild(placeholder)
      grid.makeWidget(placeholder)

      ensureReservedRing()

      // Force initial layout check
      setTimeout(updateGridSize, 100)
    }

    const grid = gridRef.current
    if (!grid) return

    const frame = wrapperRef.current ?? el
    const currCols = calcGridCols(frame.clientWidth)
    const prevCols = prevColsRef.current
    if (prevCols > 0 && prevCols !== currCols) {
      const ratio = currCols / prevCols
      gridItems.forEach((gi) => {
        const w0 = gi.w ?? 1
        let x1 = Math.round(gi.x * ratio)
        if (x1 < 0) x1 = 0
        const maxX = Math.max(0, currCols - w0)
        if (x1 > maxX) x1 = maxX
        updateGridItem(gi.path, { x: x1 })
      })
      save()
    }
    storage.set(KEY_GRID_COLS, String(currCols)).catch(() => {})
    prevColsRef.current = currCols

    // Sync items (skip reserved placeholder)
    isSyncingRef.current = true
    try {
      const existing = new Set<string>()
      el.querySelectorAll(".grid-stack-item").forEach((n) => {
        const elem = n as HTMLElement
        if (elem.dataset.reserved === "true") return
        existing.add(elem.dataset.path || "")
      })

      gridItems.forEach((gi) => {
        let itemEl = el.querySelector(`.grid-stack-item[data-path="${gi.path.replace(/\\/g, '\\\\')}"]`) as HTMLElement

        if (itemEl) {
          // Update GridStack attributes if changed
          const currentX = itemEl.getAttribute('gs-x')
          const currentY = itemEl.getAttribute('gs-y')
          const currentW = itemEl.getAttribute('gs-w')
          const currentH = itemEl.getAttribute('gs-h')
          const currentLocked = itemEl.getAttribute('gs-locked')

          const newW = String(gi.w ?? 1)
          const newH = String(gi.h ?? 1)
          const newLocked = gi.locked ? 'true' : 'false'
          // 不支持 resize，大小由创建时指定
          const isResizable = false
          const newNoResize = 'true'

          const updateOpts: any = {}
          let needsUpdate = false

          if (currentX !== String(gi.x)) { updateOpts.x = gi.x; needsUpdate = true }
          if (currentY !== String(gi.y)) { updateOpts.y = gi.y; needsUpdate = true }
          if (currentW !== newW) { updateOpts.w = gi.w ?? 1; needsUpdate = true }
          if (currentH !== newH) { updateOpts.h = gi.h ?? 1; needsUpdate = true }
          if (currentLocked !== newLocked) {
            updateOpts.locked = !!gi.locked
            updateOpts.noMove = !!gi.locked
            needsUpdate = true
          }
          if (itemEl.getAttribute('gs-no-resize') !== newNoResize) {
            updateOpts.noResize = !isResizable
            needsUpdate = true
          }

          if (needsUpdate) {
            grid.update(itemEl, updateOpts)
            grid.movable(itemEl, !gi.locked)
            grid.resizable(itemEl, isResizable)
          }
        } else {
          // Create new widget
          const item = document.createElement("div")
          item.className = "grid-stack-item"
          item.setAttribute("gs-x", String(gi.x))
          item.setAttribute("gs-y", String(gi.y))
          item.setAttribute("gs-w", String((gi.kind === "category" || gi.kind === "widget") ? Math.max(gi.w ?? 1, 2) : (gi.w ?? 1)))
          item.setAttribute("gs-h", String((gi.kind === "category" || gi.kind === "widget") ? Math.max(gi.h ?? 1, 2) : (gi.h ?? 1)))

          if (gi.kind === "category") {
            item.setAttribute("gs-no-resize", "true")
            item.setAttribute("gs-min-w", "2")
            item.setAttribute("gs-min-h", "2")
          } else if (gi.kind === "widget") {
            item.setAttribute("gs-no-resize", "true")
            item.setAttribute("gs-min-w", "2")
            item.setAttribute("gs-min-h", "2")
          } else {
            // shortcut（最小 1x1）
            item.setAttribute("gs-no-resize", "true")
            item.setAttribute("gs-min-w", "1")
            item.setAttribute("gs-min-h", "1")
          }

          if (gi.locked) {
            item.setAttribute("gs-no-move", "true")
            item.setAttribute("gs-locked", "true")
          }
          item.dataset.path = gi.path

          const content = document.createElement("div")
          content.className = "grid-stack-item-content absolute inset-0 select-none cursor-pointer transition-all rounded group"
            content.style.pointerEvents = "auto"
          item.appendChild(content)

          grid.makeWidget(item)
          grid.movable(item, !gi.locked)
          grid.resizable(item, true)
          itemEl = item
        }

        // Render/Update React Component
        const contentEl = itemEl.querySelector('.grid-stack-item-content') as HTMLElement
        if (contentEl) {
          let root = (contentEl as any)._reactRoot as Root | undefined
          if (!root) {
            root = createRoot(contentEl)
              ; (contentEl as any)._reactRoot = root
          }

          if (gi.kind === "category") {
            const category = categories.find(c => c.id === gi.path)
            if (category) {
              root.render(
                <ItemWrapper
                  color={gi.color}
                  fallbackColor={category.color}
                  opacity={gi.opacity}
                  onColorChange={(c) => updateGridItem(gi.path, { color: c })}
                  onOpacityChange={(o) => updateGridItem(gi.path, { opacity: o })}
                >
                  <DesktopCategory
                    category={category}
                    onMouseEnter={(rect, label) => setTooltipData({ x: rect.left + rect.width / 2, y: rect.top, label })}
                    onMouseLeave={() => setTooltipData(null)}
                  />
                </ItemWrapper>
              )
            }
          } else if (gi.kind === "widget" && gi.path === "system-monitor") {
            root.render(
              <ItemWrapper
                className="garden-widget-surface"
                color={gi.color}
                opacity={gi.opacity}
                onColorChange={(c) => updateGridItem(gi.path, { color: c })}
                onOpacityChange={(o) => updateGridItem(gi.path, { opacity: o })}
              >
                <SystemMonitorWidget />
              </ItemWrapper>
            )
          } else if (gi.kind === "widget" && gi.path === "clock-widget") {
            root.render(
              <ItemWrapper
                className="garden-widget-surface"
                color={gi.color}
                opacity={gi.opacity}
                onColorChange={(c) => updateGridItem(gi.path, { color: c })}
                onOpacityChange={(o) => updateGridItem(gi.path, { opacity: o })}
              >
                <ClockWidget />
              </ItemWrapper>
            )
          } else if (gi.kind === "widget" && gi.path.startsWith("widget:")) {
            const def = DESKTOP_WIDGET_MAP[gi.path]
            if (def) {
              const WidgetComponent = def.Component
              root.render(
                <ItemWrapper
                  className="garden-widget-surface"
                  color={gi.color}
                  opacity={gi.opacity}
                  onColorChange={(c) => updateGridItem(gi.path, { color: c })}
                  onOpacityChange={(o) => updateGridItem(gi.path, { opacity: o })}
                >
                  <WidgetComponent
                    w={gi.w}
                    h={gi.h}
                    onResize={(width, height) => updateGridItem(gi.path, { w: width, h: height })}
                  />
                </ItemWrapper>
              )
            }
          } else if (gi.kind === "widget" && gi.path.startsWith("plugin:")) {
             const pluginId = gi.path.replace("plugin:", "")
             const plugin = plugins.find(p => p.manifest.id === pluginId)
             const underlayHook = plugin?.manifest.hooks?.["underlay:widget"]
             if (plugin && plugin.enabled && isIframeHook(underlayHook)) {
                root.render(
                  <ItemWrapper
                    color={gi.color}
                    opacity={gi.opacity}
                    onColorChange={(c) => updateGridItem(gi.path, { color: c })}
                    onOpacityChange={(o) => updateGridItem(gi.path, { opacity: o })}
                  >
                    <PluginWidget pluginId={pluginId} entryPath={underlayHook.path} />
                  </ItemWrapper>
                )
             } else {
                root.render(
                  <ItemWrapper
                    color={gi.color}
                    opacity={gi.opacity}
                    onColorChange={(c) => updateGridItem(gi.path, { color: c })}
                    onOpacityChange={(o) => updateGridItem(gi.path, { opacity: o })}
                  >
                    <div className="w-full h-full flex items-center justify-center bg-destructive/10 text-destructive text-xs">Plugin Error</div>
                  </ItemWrapper>
                )
             }
          } else {
            const meta = allItems.find((i) => i.path === gi.path)
            root.render(
              <ItemWrapper
                color={gi.color}
                opacity={gi.opacity}
                onColorChange={(c) => updateGridItem(gi.path, { color: c })}
                onOpacityChange={(o) => updateGridItem(gi.path, { opacity: o })}
              >
                <DesktopShortcut
                  item={meta}
                  path={gi.path}
                  onOpen={openPath}
                  onMouseEnter={(rect, label) => setTooltipData({ x: rect.left + rect.width / 2, y: rect.top, label })}
                  onMouseLeave={() => setTooltipData(null)}
                />
              </ItemWrapper>
            )
          }
        }
      })

      // Remove items not in state (except reserved placeholder)
      const toRemove: HTMLElement[] = []
      el.querySelectorAll(".grid-stack-item").forEach((n) => {
        const elem = n as HTMLElement
        // Skip the reserved placeholder at (0,0)
        if (elem.dataset.reserved === "true") return

        const p = elem.dataset.path || ""
        if (!gridItems.find((g) => g.path === p)) toRemove.push(elem)
      })
      toRemove.forEach((n) => grid.removeWidget(n))
    } finally {
      // Delay clearing flag to let gridstack finish any events
      setTimeout(() => {
        isSyncingRef.current = false
      }, 0)
    }

  }, [gridItems, updateGridItem, openPath, save, allItems, categories, plugins])

  const handleLock = () => {
    if (!contextMenu) return
    updateGridItem(contextMenu.path, { locked: !contextMenu.locked })
  }

  const handleAddWidget = (def: (typeof DESKTOP_WIDGETS)[number]) => {
    addToGrid(def.path, undefined, { kind: "widget", w: def.defaultW, h: def.defaultH })
    setContextMenu(null)
  }

  const submitRename = async () => {
    if (!renameTarget) return
    const next = renameDraft.trim()
    if (!next || /[\\/:*?"<>|]/.test(next) || next.endsWith(".")) {
      setRenameError(zh ? "请输入有效名称" : "Invalid name")
      return
    }
    if (next === renameTarget.name) {
      setRenameTarget(null)
      return
    }
    try {
      if (renameTarget.path) await invoke<string>("desktop_file_rename", { path: renameTarget.path, newName: next })
      else await invoke("create_directory", { request: { path: await join(await desktopDir(), next) } })
      desktopSelection.path = null
      setRenameTarget(null)
      await refresh(true)
    } catch (error) {
      setRenameError(String(error))
    }
  }

  const handleRemove = () => {
    if (!contextMenu) return
    if (contextMenu.kind === "category") {
      // For category, delete it completely (from drawer and grid)
      deleteCategory(contextMenu.path)
      removeFromGrid(contextMenu.path)
    } else {
      // For shortcut, just remove from grid
      removeFromGrid(contextMenu.path)
    }

    const el = containerRef.current?.querySelector(`.grid-stack-item[data-path="${contextMenu.path.replace(/\\/g, '\\\\')}"]`)
    if (el) {
      gridRef.current?.removeWidget(el as HTMLElement)
    }
    save()
    setContextMenu(null)
  }

  return (
    <>
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={wrapperRef}
          className="relative"
          style={{
            position: "absolute",
            top: insets.top,
            right: insets.right,
            bottom: insets.bottom,
            left: insets.left,
          }}
        >
          <div
            ref={containerRef}
            className={cn("grid-stack absolute inset-0 overflow-hidden")}
            style={{ height: "100%" }}
            onContextMenu={onContextMenu}
          />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-[160px] pointer-events-auto">
        {contextMenu?.kind === "empty" && (
          <>
            <ContextMenuItem onSelect={() => void desktopDir().then(p => openDesktopFile(p, true)).catch(e => window.alert(String(e)))}>
              {zh ? "打开桌面文件夹" : "Open desktop folder"}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => {
              setRenameTarget({ path: "", name: "" })
              setRenameDraft(zh ? "新建文件夹" : "New folder")
              setRenameError("")
            }}>{zh ? "新建文件夹" : "New folder"}</ContextMenuItem>
            <ContextMenuItem onSelect={() => void refresh(true)}>{zh ? "刷新" : "Refresh"}</ContextMenuItem>
            <ContextMenuSeparator />
            <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground">
              {zh ? "添加小组件" : "Add widget"}
            </div>
            {DESKTOP_WIDGETS.map((def) => {
              const WidgetIcon = def.icon
              const exists = gridItems.some((item) => item.path === def.path)
              return (
                <ContextMenuItem
                  key={def.path}
                  disabled={exists}
                  onClick={() => handleAddWidget(def)}
                >
                  <WidgetIcon className="w-4 h-4 mr-2" /> {zh ? def.label : def.labelEn}
                </ContextMenuItem>
              )
            })}
          </>
        )}
        {contextMenu?.kind === "shortcut" && (
          <>
          <ContextMenuItem disabled={!contextMenu} onClick={() => contextMenu && openPath(contextMenu.path)}>
            <FolderOpen className="w-4 h-4 mr-2" /> {zh ? "打开" : "Open"}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => {
            const name = contextMenu.path.split(/[\\/]/).pop() || ""
            setRenameTarget({ path: contextMenu.path, name })
            setRenameDraft(name)
            setRenameError("")
          }}>{zh ? "重命名" : "Rename"}</ContextMenuItem>
          <ContextMenuItem onSelect={() => void navigator.clipboard.writeText(contextMenu.path).catch(e => window.alert(String(e)))}>
            {zh ? "复制路径" : "Copy path"}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void invoke("file_context_menu", { path: contextMenu.path })
            .then(() => refresh(true)).catch(e => window.alert(String(e)))}>
            {zh ? "更多系统选项…" : "More system options…"}
          </ContextMenuItem>
          <ContextMenuSeparator />
          </>
        )}

        {contextMenu && contextMenu.kind !== "empty" && (
          <ContextMenuItem disabled={!contextMenu} onClick={handleLock}>
            {contextMenu.locked ? <Unlock className="w-4 h-4 mr-2" /> : <Lock className="w-4 h-4 mr-2" />} {contextMenu.locked ? (zh ? "解锁" : "Unlock") : (zh ? "锁定" : "Lock")}
          </ContextMenuItem>
        )}

        {contextMenu?.kind === "category" && (
          <>
            <ContextMenuItem disabled={!contextMenu} onClick={handleRemove} className="text-red-600 focus:text-red-700">
              <Trash2 className="w-4 h-4 mr-2" /> {zh ? "删除分类" : "Delete category"}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground">
              {zh ? "分类内容" : "Category items"}
            </div>
            {contextMenu.categoryItems && contextMenu.categoryItems.length > 0 ? (
              <div className="max-h-[200px] overflow-y-auto">
                {contextMenu.categoryItems.map((item: any) => (
                  <ContextMenuItem key={item.path} onClick={() => openPath(item.path)} className="gap-2">
                    {item.icon_base64 ? (
                      <img src={`data:image/png;base64,${item.icon_base64}`} className="w-4 h-4 object-contain" />
                    ) : (
                      <div className="w-4 h-4 bg-gray-200 rounded" />
                    )}
                    <span className="truncate max-w-[180px]">{item.name.replace(/\.(lnk|url)$/i, "")}</span>
                  </ContextMenuItem>
                ))}
              </div>
            ) : (
              <div className="px-2 py-1 text-xs text-muted-foreground">
                {zh ? "(空)" : "(empty)"}
              </div>
            )}
          </>
        )}

        {(contextMenu?.kind === "shortcut" || contextMenu?.kind === "widget") && (
          <ContextMenuItem disabled={!contextMenu} onClick={handleRemove} className="text-red-600 focus:text-red-700">
            <Trash2 className="w-4 h-4 mr-2" /> {zh ? "从桌面移除" : "Remove from desktop"}
          </ContextMenuItem>
        )}
      </ContextMenuContent>
      {tooltipData && <IconTooltip x={tooltipData.x} y={tooltipData.y} label={tooltipData.label} />}
    </ContextMenu>
    <DesktopShelf />
    <WidgetGallery />
    {renameTarget && (
      <div
        className="desktop-rename no-drag pointer-events-auto"
        role="dialog"
        aria-modal="true"
        aria-label={zh ? "重命名" : "Rename"}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="desktop-rename__card">
          <label htmlFor="desktop-rename-input">{renameTarget.path ? (zh ? "重命名" : "Rename") : (zh ? "新建文件夹" : "New folder")}</label>
          <input
            id="desktop-rename-input"
            onFocus={event => event.target.select()}
            autoFocus
            value={renameDraft}
            onChange={(event) => {
              setRenameDraft(event.target.value)
              setRenameError("")
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                void submitRename()
              } else if (event.key === "Escape") {
                event.preventDefault()
                setRenameTarget(null)
              }
              event.stopPropagation()
            }}
          />
          {renameError ? <p className="desktop-rename__error">{renameError}</p> : null}
          <div className="desktop-rename__actions">
            <button type="button" onClick={() => setRenameTarget(null)}>{zh ? "取消" : "Cancel"}</button>
            <button type="button" className="is-primary" onClick={() => void submitRename()}>{zh ? "确定" : "OK"}</button>
          </div>
        </div>
      </div>
    )}
    </>
  )
}

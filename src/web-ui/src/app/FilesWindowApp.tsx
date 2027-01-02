import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isStudioImage, isDesktopArchive, openDesktopFile } from '@ai00-x/shared'
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from '@ai00-x/design-system/react'
import { Grid3X3, LayoutGrid, List, Image as ImageIcon, FileArchive } from 'lucide-react'
import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { ArchiveCompressDialog, ArchiveTaskDialog, useArchiveJobs } from '@/tools/archive'
import { emit, listen } from '@tauri-apps/api/event'
import { desktopDir, documentDir, downloadDir, homeDir, join, pictureDir } from '@tauri-apps/api/path'
import { ArrowLeft, ArrowRight, ArrowUp, Columns2, Copy, File, Folder, FolderPlus, HardDrive, PanelRight, Pencil, Plus, RefreshCw, Search, X } from 'lucide-react'
import { workspaceAPI } from '@/infrastructure/api'
import type { ExplorerNodeDto } from '@/infrastructure/api/service-api/tauri-commands'
import './FilesWindowApp.scss'

type Tab = { id: number; history: string[]; at: number }
type Place = { label: string; path: string }
const current = (t: Tab) => t.history[t.at]
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p
const order = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const size = (n?: number | null) => n == null ? '—' : n < 1024 ? n + ' B' : n < 1048576 ? Math.ceil(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
const tab = (path: string, id: number): Tab => ({ id, history: [path], at: 0 })

type Mode = 'list' | 'icons' | 'large'
const modes = [['list', '列表', List], ['icons', '图标', Grid3X3], ['large', '大图标', LayoutGrid]] as const
const picture = (entry: ExplorerNodeDto) => !entry.isDirectory && isStudioImage(entry.name)

// Limit simultaneous full-image decodes across both panes.
const pending = new Set<() => Promise<void>>()
let running = 0
function drain() {
  for (const task of pending) {
    if (running >= 3) break
    pending.delete(task)
    running++
    void task().finally(() => { running--; drain() })
  }
}

function Thumbnail({ path, pixels }: { path: string; pixels: number }) {
  const frame = useRef<HTMLDivElement>(null)
  const [src, show] = useState('')
  const [broken, mark] = useState(false)
  useEffect(() => {
    let live = true
    let loaded = false
    const task = async () => {
      loaded = true
      try {
        const cached = await invoke<string>('image_studio_thumb', { path, size: pixels })
        if (live) show(convertFileSrc(cached))
      } catch {
        if (live) show(convertFileSrc(path))
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !loaded) { pending.add(task); drain() }
      else pending.delete(task)
    }, { rootMargin: '160px' })
    observer.observe(frame.current!)
    return () => { live = false; observer.disconnect(); pending.delete(task) }
  }, [path, pixels])
  return <div className="fm-art" ref={frame}>
    {src && !broken ? <img decoding="async" draggable={false} alt="" src={src} onError={() => mark(true)} /> : <ImageIcon />}
  </div>
}

function Preview({ item }: { item: ExplorerNodeDto }) {
  const [text, setText] = useState('')

  useEffect(() => {
    let live = true
    if (!item.isDirectory && !picture(item)) {
      invoke<{ text: string | null; kind: string; truncated: boolean }>('quicklook_probe', { path: item.path })
        .then(async info => {
          if (!live) return
          if (info.text != null) setText(info.text + (info.truncated ? '\n…' : ''))

        }).catch(error => { if (live) setText(String(error)) })
    }
    return () => { live = false }
  }, [item.path, item.isDirectory])
  return <aside className="fm-preview">
    {picture(item) ? <Thumbnail path={item.path} pixels={768} /> : item.isDirectory ? <Folder /> : <File />}
    <strong>{item.name}</strong>
    <small>{item.isDirectory ? '文件夹' : size(item.size)}</small>
    <small>{item.path}</small>
    {text && <pre>{text}</pre>}
  </aside>
}

function Pane({ archive, add, view, navigate, jump, preview, other, version, reload, focus, active }: {
  archive: ReturnType<typeof useArchiveJobs>
  add: (path: string, split?: boolean) => void
  view: Tab; navigate: (path: string) => void; jump: (offset: number) => void
  preview: boolean; other?: string; version: number; reload: () => void; focus: () => void; active: boolean
}) {
  const path = current(view)
  const [address, setAddress] = useState(path)
  const [entries, setEntries] = useState<ExplorerNodeDto[]>([])
  const [selection, setSelection] = useState<string[]>([])
  const selected = selection.at(-1)
  const anchor = useRef('')
  const [images, imagesOnly] = useState(false)
  const [target, context] = useState<ExplorerNodeDto | null>(null)
  const [preferences, remember] = useState<Record<string, Mode>>(() => {
    try { return JSON.parse(localStorage.getItem('files.views') || '{}') || {} } catch { return {} }
  })
  const autoGrid = entries.some(picture) && entries.filter(picture).length * 2 >= entries.filter(e => !e.isDirectory).length
  const mode = preferences[path] ?? (images || autoGrid ? 'large' : 'list')
  const change = (value: Mode) => {
    const next = { ...preferences, [path]: value }
    remember(next)
    try {
      const saved = JSON.parse(localStorage.getItem('files.views') || '{}')
      localStorage.setItem('files.views', JSON.stringify({ ...saved, [path]: value }))
    } catch { /* This pane can still switch views with storage disabled. */ }
  }
  const [query, filter] = useState('')
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<'new' | 'rename' | null>(null)
  const [name, setName] = useState('')
  const [limit, setLimit] = useState(180)
  const [sort, setSort] = useState<'name' | 'size' | 'date'>('name')
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setAddress(path)
    setSelection([])
    imagesOnly(false)
    anchor.current = ''
    filter('')
    setEdit(null)
  }, [path])
  useEffect(() => {
    let live = true
    setBusy(true)
    fail('')
    setEntries([])
    workspaceAPI.explorerGetChildren(path).then(rows => {
      if (live) setEntries(rows)
    }).catch(e => { if (live) fail(String(e)) }).finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [path, version])
  useEffect(() => { setSelection([]); anchor.current = '' }, [query, images, version])
  useEffect(() => { setLimit(180); list.current?.scrollTo(0, 0) }, [path, query, sort, version, images, mode])
  const rows = useMemo(() => {
    const term = query.trim().toLowerCase()
    return entries.filter(e => (!images || picture(e)) && e.name.toLowerCase().includes(term)).sort((a, b) =>
      Number(b.isDirectory) - Number(a.isDirectory) ||
      (sort === 'date' ? (b.lastModified ?? 0) - (a.lastModified ?? 0) : 0) ||
      (sort === 'size' ? (b.size ?? 0) - (a.size ?? 0) : 0) || order.compare(a.name, b.name))
  }, [entries, query, sort, images])
  const chosen = useMemo(() => new Set(selection), [selection])
  const pick = (entry: ExplorerNodeDto, ctrl = false, shift = false) => {
    const from = rows.findIndex(row => row.path === anchor.current)
    if (shift && from >= 0) {
      const to = rows.indexOf(entry)
      const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1).map(row => row.path)
      setSelection(from > to ? range.reverse() : range)
    } else {
      anchor.current = entry.path
      setSelection(!ctrl ? [entry.path] : chosen.has(entry.path) ? selection.filter(p => p !== entry.path) : [...selection, entry.path])
    }
  }
  const item = rows.find(e => e.path === selected)
  const open = (entry: ExplorerNodeDto) => {
    if (entry.isDirectory) navigate(entry.path)
    else void openDesktopFile(entry.path).catch(e => fail(String(e)))
  }
  const save = async () => {
    const value = name.trim()
    if (!value || /[\\/:*?"<>|]/.test(value) || value.endsWith('.')) return fail('请输入有效名称')
    try {
      if (edit === 'new') await workspaceAPI.createDirectory(await join(path, value))
      else if (item) await invoke('desktop_file_rename', { path: item.path, newName: value })
      setEdit(null)
      reload()
    } catch (e) { fail(String(e)) }
  }
  const transfer = async (move: boolean) => {
    if (!item || !other || other === path) return
    setBusy(true)
    try {
      if (move) {
        const target = await join(other, item.name)
        if ((await workspaceAPI.explorerGetChildren(other)).some(e => order.compare(e.name, item.name) === 0)) {
          throw new Error('目标已存在同名项目')
        }
        await workspaceAPI.renameFile(item.path, target)
      } else {
        const result = await workspaceAPI.pasteFiles([item.path], other, false)
        if (result.failedFiles.length) throw new Error(result.failedFiles[0].error)
      }
      reload()
    } catch (e) { fail(String(e)) } finally { setBusy(false) }
  }
  const parent = path.replace(/[\\/]+$/, '').replace(/[^\\/]+$/, '')
  return <section className="fm-pane" data-active={active} onPointerDown={focus} onFocus={focus}>
    <form onSubmit={e => { e.preventDefault(); if (address.trim()) navigate(address.trim()) }}>
      <button type="button" title="后退" disabled={!view.at} onClick={() => jump(-1)}><ArrowLeft /></button>
      <button type="button" title="前进" disabled={view.at === view.history.length - 1} onClick={() => jump(1)}><ArrowRight /></button>
      <button type="button" title="上一级" disabled={!parent || /^[a-z]:[\\/]?$/i.test(path) || path === '/'} onClick={() => navigate(parent)}><ArrowUp /></button>
      <input aria-label="地址" value={address} onFocus={e => e.target.select()} onChange={e => setAddress(e.target.value)} />
      <button type="button" title="刷新" onClick={reload}><RefreshCw /></button>
    </form>
    <div className="fm-actions">
      <button title="新建文件夹" onClick={() => { setEdit('new'); setName('新建文件夹') }}><FolderPlus /></button>
      <button title="重命名" disabled={!item || selection.length !== 1} onClick={() => { setEdit('rename'); setName(item?.name || '') }}><Pencil /></button>
      {other && <>
        <button disabled={busy || selection.length !== 1 || !item || item.isDirectory || other === path} title="复制文件到另一栏" onClick={() => void transfer(false)}><Copy />复制</button>
        <button disabled={busy || selection.length !== 1 || !item || other === path} title="移动到另一栏" onClick={() => void transfer(true)}>移动</button>
      </>}
      <Search /><input aria-label="筛选当前文件夹" placeholder="筛选当前文件夹" value={query} onChange={e => filter(e.target.value)} />
    </div>
    {edit && <form onSubmit={e => { e.preventDefault(); void save() }}>
      <input autoFocus aria-label="名称" value={name} onFocus={e => e.target.select()} onChange={e => setName(e.target.value)} />
      <button>确定</button><button type="button" onClick={() => setEdit(null)}>取消</button>
    </form>}
    {error && <div role="alert">{error}</div>}
    <div className="fm-actions fm-views">
      {modes.map(([id, label, Icon]) => <button key={id} title={label} aria-pressed={mode === id} onClick={() => change(id)}><Icon /></button>)}
      <button aria-pressed={images} onClick={() => { imagesOnly(!images); if (!images && mode === 'list') change('large') }}><ImageIcon />只看图片</button>
      <button title="切换排序" onClick={() => setSort(sort === 'name' ? 'date' : sort === 'date' ? 'size' : 'name')}>
        {sort === 'name' ? '名称 ↑' : sort === 'date' ? '修改时间 ↓' : '大小 ↓'}
      </button>
    </div>
    <div className="fm-body">
      <ContextMenu>
      <ContextMenuTrigger asChild>
      <div className="fm-list" data-mode={mode} ref={list} tabIndex={0}
        onClick={e => { if (e.target === e.currentTarget) setSelection([]) }}
        onContextMenu={e => {
          if (!(e.target as Element).closest('.fm-row')) { context(null); setSelection([]) }
        }}
        onKeyDown={e => {
          if (e.ctrlKey && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelection(rows.map(r => r.path)); return }
          if (e.key === 'F5') { e.preventDefault(); reload(); return }
          if (e.key === 'Escape') { setSelection([]); return }
          if (!item) return
          if (e.key === 'F2' && selection.length === 1) { setEdit('rename'); setName(item.name); return }
          if (e.key === ' ' && !item.isDirectory) {
            e.preventDefault()
            void emit('desktop://quicklook-open', { path: item.path }).catch(e => fail(String(e)))
            return
          }
          if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
          e.preventDefault()
          const cols = mode === 'list' ? 1 : getComputedStyle(e.currentTarget).gridTemplateColumns.split(' ').length
          const index = rows.indexOf(item) + (e.key === 'ArrowUp' ? -cols : e.key === 'ArrowDown' ? cols : e.key === 'ArrowLeft' ? -1 : 1)
          if (!rows[index]) return
          if (index >= limit) setLimit(index + 180)
          pick(rows[index], false, e.shiftKey)
          requestAnimationFrame(() => list.current?.querySelectorAll<HTMLButtonElement>('.fm-row')[index]?.focus())
        }}
        onScroll={e => {
          const el = e.currentTarget
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 240 && limit < rows.length) setLimit(v => v + 180)
        }}>
        {mode === 'list' && <div className="fm-header"><button onClick={() => setSort('name')}>名称 {sort === 'name' && '↑'}</button>
          <button onClick={() => setSort('size')}>大小 {sort === 'size' && '↓'}</button></div>}
        {rows.slice(0, limit).map(entry =>
          <button key={entry.path} className="fm-row" title={entry.name} aria-pressed={chosen.has(entry.path)}
            onContextMenu={() => { context(entry); if (!chosen.has(entry.path)) pick(entry) }}
            onClick={e => pick(entry, e.ctrlKey, e.shiftKey)} onDoubleClick={() => open(entry)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); open(entry) } }}>
            {entry.isDirectory ? <Folder className="fm-folder" /> : picture(entry)
              ? mode === 'list' ? <ImageIcon /> : <Thumbnail key={[mode, version, entry.lastModified].join(':')} path={entry.path} pixels={mode === 'large' ? 384 : 192} />
              : isDesktopArchive(entry.path) ? <FileArchive /> : <File />}
            <span>{entry.name}</span><small>{entry.isDirectory ? '文件夹' : size(entry.size)}</small>
          </button>)}
        {!rows.length && !error && <p>{busy ? '正在读取…' : query || images ? '没有匹配项' : '文件夹为空'}</p>}
      </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {target ? <>
          {selection.length === 1 && <>
            <ContextMenuItem onSelect={() => open(target)}>{picture(target) ? '用 Ai00-X 看图' : !target.isDirectory && isDesktopArchive(target.path) ? '查看并解压' : '打开'}</ContextMenuItem>
            {target.isDirectory && <>
              <ContextMenuItem onSelect={() => add(target.path)}>在新标签页打开</ContextMenuItem>
              <ContextMenuItem onSelect={() => add(target.path, true)}>在右栏打开</ContextMenuItem>
            </>}
            <ContextMenuItem onSelect={() => { setEdit('rename'); setName(target.name) }}>重命名</ContextMenuItem>
            {!target.isDirectory && isDesktopArchive(target.path) &&
              <ContextMenuItem onSelect={() => archive.extractToFolder(target.path)}>解压到同名文件夹</ContextMenuItem>}
          </>}
          <ContextMenuItem onSelect={() => archive.openCompressDialog({ paths: selection, isDirectory: selection.length === 1 && target.isDirectory })}>添加到压缩包…</ContextMenuItem>
          <ContextMenuItem onSelect={() => void navigator.clipboard.writeText(selection.join('\r\n')).catch(e => fail(String(e)))}>
            {selection.length > 1 ? '复制 ' + selection.length + ' 个路径' : '复制路径'}
          </ContextMenuItem>
          {selection.length === 1 && <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => void invoke('file_context_menu', { path: target.path }).then(reload).catch(e => fail(String(e)))}>
              更多系统选项…
            </ContextMenuItem>
          </>}
        </> : <>
          <ContextMenuItem onSelect={() => { setEdit('new'); setName('新建文件夹') }}>新建文件夹</ContextMenuItem>
          <ContextMenuItem onSelect={reload}>刷新</ContextMenuItem>
          <ContextMenuItem onSelect={() => void navigator.clipboard.writeText(path).catch(e => fail(String(e)))}>复制当前路径</ContextMenuItem>
          <ContextMenuSeparator />
          {modes.map(([id, label]) => <ContextMenuItem key={id} onSelect={() => change(id)}>{label}</ContextMenuItem>)}
        </>}
      </ContextMenuContent>
      </ContextMenu>
      {preview && (item ? <Preview key={item.path} item={item} /> :
        <aside className="fm-preview"><Folder /><strong>{base(path)}</strong>
          <small>{entries.filter(picture).length} 张图片 · {entries.filter(e => e.isDirectory).length} 个文件夹</small>
          <small>选择文件查看预览，按空格快速查看</small>
        </aside>)}
    </div>
    <footer>{rows.length} 个项目 {selection.length > 1 ? ' · 已选 ' + selection.length + ' 项' : item && ' · ' + item.name}</footer>
  </section>
}

export default function FilesWindowApp() {
  const [places, setPlaces] = useState<Place[]>([])
  const [tabs, setTabs] = useState<Tab[]>([])
  const [left, setLeft] = useState(0)
  const [right, setRight] = useState<number | null>(null)
  const [side, setSide] = useState(false)
  const [preview, showPreview] = useState(true)
  const [version, refresh] = useState(0)
  const [error, fail] = useState('')
  const archive = useArchiveJobs({ onCompleted: () => refresh(v => v + 1) })
  const request = archive.compressRequest
  const serial = useRef(0)
  const add = useCallback((path: string, split = false) => {
    const id = ++serial.current
    setTabs(old => [...old, tab(path, id)])
    if (split) setRight(id)
    else setLeft(id)
    setSide(split)
  }, [])
  useEffect(() => {
    let live = true
    const receive = (path: string) => {
      if (!live || !path) return
      add(path)
      void invoke('pref_remove', { key: 'files.openFolder' }).catch(e => fail(String(e)))
    }
    const listener = listen<{ key: string; value: string | null }>('kv_changed', event => {
      if (event.payload.key === 'files.openFolder' && event.payload.value) receive(event.payload.value)
    })
    void Promise.all([homeDir(), invoke<string | null>('pref_get', { key: 'files.openFolder' })])
      .then(([home, pending]) => {
        if (!live || serial.current) return
        if (pending) receive(pending)
        else add(home)
      }).catch(e => { if (live) fail(String(e)) })
    void Promise.all([homeDir(), desktopDir(), downloadDir(), documentDir(), pictureDir()].map(p => p.catch(() => '')))
      .then(paths => {
        if (live) setPlaces(old => [
          ...paths.map((path, i) => ({ path, label: ['个人目录', '桌面', '下载', '文档', '图片'][i] })).filter(p => p.path),
          ...old.filter(p => p.path === p.label),
        ])
      })
    void invoke<string[]>('image_library_list_drives').then(drives => {
      if (live) setPlaces(old => [...old.filter(p => !drives.includes(p.path)), ...drives.map(path => ({ label: path, path }))])
    }).catch(e => { if (live) fail(String(e)) })
    return () => { live = false; void listener.then(off => off()) }
  }, [add])
  const active = side && right != null ? right : left
  const selected = tabs.find(t => t.id === active)
  const navigate = (id: number, path: string) => setTabs(old => old.map(t =>
    t.id !== id || path === current(t) ? t : { ...t, history: [...t.history.slice(0, t.at + 1), path], at: t.at + 1 }))
  const close = (id: number) => {
    const rest = tabs.filter(t => t.id !== id)
    if (!rest.length) return
    if (right === id) { setRight(null); setSide(false) }
    if (left === id) {
      setLeft((rest.find(t => t.id !== right) || rest[0]).id)
      if (rest.length === 1) { setRight(null); setSide(false) }
    }
    setTabs(rest)
  }
  return <div className="fm" onContextMenu={e => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault() }}>
    <ArchiveCompressDialog isOpen={!!request} paths={request?.paths ?? []} isDirectory={!!request?.isDirectory}
      onClose={archive.closeCompressDialog} onConfirm={archive.confirmCompress} />
    <ArchiveTaskDialog task={archive.task} onCancel={() => void archive.cancelTask()} onClose={archive.dismissTask} />
    <nav>
      <div className="fm-actions">
        <button title="新标签页" disabled={!selected} onClick={() => selected && add(current(selected))}><Plus /></button>
        <button title="双栏" aria-pressed={right != null} onClick={() => {
          if (right != null) { setRight(null); setSide(false) }
          else if (selected) add(current(selected), true)
        }}><Columns2 /></button>
        <button title="预览" aria-pressed={preview} onClick={() => showPreview(!preview)}><PanelRight /></button>
      </div>
      <h3>标签页</h3>
      {tabs.map(t => <div className="fm-tab" key={t.id}>
        <button aria-pressed={t.id === active} title={current(t)} onClick={() => {
          if (t.id !== right) setLeft(t.id)
          setSide(t.id === right)
        }}><Folder /><span>{base(current(t))}</span></button>
        {tabs.length > 1 && <button title="关闭标签页" onClick={() => close(t.id)}><X /></button>}
      </div>)}
      <h3>常用位置</h3>
      {places.map(p => <button key={p.label} onClick={() => selected ? navigate(active, p.path) : add(p.path)}>
        {p.label === p.path ? <HardDrive /> : <Folder />}<span>{p.label}</span>
      </button>)}
    </nav>
    {error && <div role="alert">{error}</div>}
    {[left, right].map(id => {
      const view = tabs.find(t => t.id === id)
      const other = tabs.find(t => t.id === (id === left ? right : left))
      return view && <Pane archive={archive} add={add} key={view.id} view={view} navigate={p => navigate(view.id, p)}
        jump={offset => setTabs(old => old.map(t => t.id === id ? { ...t, at: t.at + offset } : t))}
        version={version} reload={() => refresh(v => v + 1)} active={active === id}
        focus={() => setSide(id === right)} other={other && current(other)} preview={preview && right == null} />
    })}
  </div>
}

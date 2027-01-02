import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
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

function Preview({ item }: { item: ExplorerNodeDto }) {
  const [text, setText] = useState('')
  const [image, setImage] = useState('')
  useEffect(() => {
    let live = true
    if (!item.isDirectory) {
      invoke<{ text: string | null; kind: string; truncated: boolean }>('quicklook_probe', { path: item.path })
        .then(async info => {
          if (!live) return
          if (info.text != null) setText(info.text + (info.truncated ? '\n…' : ''))
          if (info.kind === 'image') {
            const data = await invoke<string | null>('quicklook_thumbnail', { path: item.path, maxSize: 720 })
            if (live && data) setImage(data)
          }
        }).catch(error => { if (live) setText(String(error)) })
    }
    return () => { live = false }
  }, [item.path, item.isDirectory])
  return <aside className="fm-preview">
    {image ? <img src={image} alt={item.name} /> : item.isDirectory ? <Folder /> : <File />}
    <strong>{item.name}</strong>
    <small>{item.isDirectory ? '文件夹' : size(item.size)}</small>
    <small>{item.path}</small>
    {text && <pre>{text}</pre>}
  </aside>
}

function Pane({ view, navigate, jump, preview, other, version, reload, focus, active }: {
  view: Tab; navigate: (path: string) => void; jump: (offset: number) => void
  preview: boolean; other?: string; version: number; reload: () => void; focus: () => void; active: boolean
}) {
  const path = current(view)
  const [address, setAddress] = useState(path)
  const [entries, setEntries] = useState<ExplorerNodeDto[]>([])
  const [selected, select] = useState('')
  const [query, filter] = useState('')
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<'new' | 'rename' | null>(null)
  const [name, setName] = useState('')
  const [limit, setLimit] = useState(180)
  const [sort, setSort] = useState<'name' | 'size'>('name')
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setAddress(path)
    select('')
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
  useEffect(() => { setLimit(180); list.current?.scrollTo(0, 0) }, [path, query, sort, version])
  const rows = useMemo(() => {
    const term = query.trim().toLowerCase()
    return entries.filter(e => e.name.toLowerCase().includes(term)).sort((a, b) =>
      Number(b.isDirectory) - Number(a.isDirectory) ||
      (sort === 'size' ? (b.size ?? 0) - (a.size ?? 0) : 0) || order.compare(a.name, b.name))
  }, [entries, query, sort])
  const item = rows.find(e => e.path === selected)
  const open = (entry: ExplorerNodeDto) => {
    if (entry.isDirectory) navigate(entry.path)
    else void invoke('quicklook_open_path', { path: entry.path }).catch(e => fail(String(e)))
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
      <button title="重命名" disabled={!item} onClick={() => { setEdit('rename'); setName(item?.name || '') }}><Pencil /></button>
      {other && <>
        <button disabled={busy || !item || item.isDirectory || other === path} title="复制文件到另一栏" onClick={() => void transfer(false)}><Copy />复制</button>
        <button disabled={busy || !item || other === path} title="移动到另一栏" onClick={() => void transfer(true)}>移动</button>
      </>}
      <Search /><input aria-label="筛选当前文件夹" placeholder="筛选当前文件夹" value={query} onChange={e => filter(e.target.value)} />
    </div>
    {edit && <form onSubmit={e => { e.preventDefault(); void save() }}>
      <input autoFocus aria-label="名称" value={name} onFocus={e => e.target.select()} onChange={e => setName(e.target.value)} />
      <button>确定</button><button type="button" onClick={() => setEdit(null)}>取消</button>
    </form>}
    {error && <div role="alert">{error}</div>}
    <div className="fm-body">
      <div className="fm-list" ref={list} onScroll={e => {
        const el = e.currentTarget
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 240 && limit < rows.length) setLimit(v => v + 180)
      }}>
        <div className="fm-header"><button onClick={() => setSort('name')}>名称 {sort === 'name' && '↑'}</button>
          <button onClick={() => setSort('size')}>大小 {sort === 'size' && '↓'}</button></div>
        {rows.slice(0, limit).map(entry =>
          <button key={entry.path} className="fm-row" title={entry.name} aria-pressed={selected === entry.path}
            onClick={() => select(entry.path)} onDoubleClick={() => open(entry)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); open(entry) } }}>
            {entry.isDirectory ? <Folder className="fm-folder" /> : <File />}
            <span>{entry.name}</span><small>{entry.isDirectory ? '文件夹' : size(entry.size)}</small>
          </button>)}
        {!rows.length && !error && <p>{busy ? '正在读取…' : query ? '没有匹配项' : '文件夹为空'}</p>}
      </div>
      {preview && item && <Preview key={item.path} item={item} />}
    </div>
    <footer>{rows.length} 个项目 {item && ' · ' + item.name}</footer>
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
  return <div className="fm">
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
      return view && <Pane key={view.id} view={view} navigate={p => navigate(view.id, p)}
        jump={offset => setTabs(old => old.map(t => t.id === id ? { ...t, at: t.at + offset } : t))}
        version={version} reload={() => refresh(v => v + 1)} active={active === id}
        focus={() => setSide(id === right)} other={other && current(other)} preview={preview && right == null} />
    })}
  </div>
}

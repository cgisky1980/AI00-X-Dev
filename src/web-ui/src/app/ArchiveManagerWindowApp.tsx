/**
 * 归档管理器独立窗口：浏览归档条目树、预览单个条目、选择性解压、新建压缩包。
 *
 * 由 `openArchiveInManager(path)` 经 windowBus 意图 + 广播打开；也可在窗口内
 * 通过文件选择器打开归档。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Archive,
  ChevronDown,
  ChevronRight,
  File as FileIcon,
  Folder as FolderIcon,
  FolderOutput,
  Lock,
  PackagePlus,
  Search,
} from 'lucide-react'
import { archiveAPI } from '@/infrastructure/api'
import type {
  ArchiveCreateOutcome,
  ArchiveEntry,
  ArchiveExtractOutcome,
  ArchiveListing,
  ArchiveProgressEvent,
  ArchiveReadEntryResponse,
} from '@/infrastructure/api/service-api/ArchiveAPI'
import { takePendingIntents, subscribeWindowMessage } from '@/infrastructure/windows/windowBus'
import { useNotification } from '@/shared/notification-system'
import { basenamePath } from '@/shared/utils/pathUtils'
import { ArchiveCompressDialog } from '@/tools/archive/components/ArchiveCompressDialog'
import { ARCHIVE_MANAGER_OPEN_PATH } from '@/tools/archive/services/openArchiveManager'
import { formatBytes } from '@/tools/archive/utils'
import type { CompressOptions } from '@/tools/archive/types'
import './ArchiveManagerWindowApp.scss'

interface TreeNode {
  path: string
  name: string
  isDirectory: boolean
  size: number
  entry?: ArchiveEntry
  children: TreeNode[]
}

interface PreviewState {
  state: 'loading' | 'ready' | 'error'
  path: string
  kind?: 'text' | 'image' | 'binary'
  text?: string
  dataUrl?: string
  size?: number
  truncated?: boolean
  message?: string
}

interface JobState {
  jobId: string
  operation: 'extract' | 'create'
  status: 'running' | 'done' | 'error'
  progress: ArchiveProgressEvent | null
  extractOutcome?: ArchiveExtractOutcome
  createOutcome?: ArchiveCreateOutcome
  errorMessage?: string
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
}

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonc', 'log', 'csv', 'tsv', 'xml', 'yaml', 'yml', 'toml',
  'ini', 'cfg', 'conf', 'rs', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'html', 'htm', 'css',
  'scss', 'less', 'py', 'sh', 'bash', 'ps1', 'bat', 'cmd', 'c', 'cc', 'cpp', 'h', 'hpp', 'java',
  'go', 'rb', 'php', 'sql', 'vue', 'svelte', 'gitignore', 'env', 'lock',
])

function buildTree(entries: ArchiveEntry[]): TreeNode[] {
  const root: TreeNode = { path: '', name: '', isDirectory: true, size: 0, children: [] }
  const dirMap = new Map<string, TreeNode>([['', root]])
  const ensureDir = (path: string): TreeNode => {
    const existing = dirMap.get(path)
    if (existing) return existing
    const slash = path.lastIndexOf('/')
    const parentPath = slash >= 0 ? path.slice(0, slash) : ''
    const parent = ensureDir(parentPath)
    const node: TreeNode = {
      path,
      name: slash >= 0 ? path.slice(slash + 1) : path,
      isDirectory: true,
      size: 0,
      children: [],
    }
    parent.children.push(node)
    dirMap.set(path, node)
    return node
  }
  for (const entry of entries) {
    const clean = entry.path.replace(/\/+$/, '')
    if (!clean) continue
    if (entry.isDirectory) {
      const node = ensureDir(clean)
      node.entry = entry
      node.size = entry.size
      continue
    }
    const slash = clean.lastIndexOf('/')
    const parentPath = slash >= 0 ? clean.slice(0, slash) : ''
    const parent = ensureDir(parentPath)
    parent.children.push({
      path: clean,
      name: slash >= 0 ? clean.slice(slash + 1) : clean,
      isDirectory: false,
      size: entry.size,
      entry,
      children: [],
    })
  }
  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort(
      (a, b) =>
        Number(b.isDirectory) - Number(a.isDirectory) ||
        a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
    )
    nodes.forEach((node) => sortNodes(node.children))
  }
  sortNodes(root.children)
  return root.children
}

function buildPreview(response: ArchiveReadEntryResponse, path: string): PreviewState {
  const ext = path.toLowerCase().split('.').pop() ?? ''
  const mime = IMAGE_MIME[ext]
  if (mime) {
    return {
      state: 'ready',
      path,
      kind: 'image',
      dataUrl: `data:${mime};base64,${response.dataBase64}`,
      size: response.size,
      truncated: response.truncated,
    }
  }
  if (TEXT_EXTENSIONS.has(ext) || !ext) {
    const binary = atob(response.dataBase64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    return {
      state: 'ready',
      path,
      kind: 'text',
      text,
      size: response.size,
      truncated: response.truncated,
    }
  }
  return {
    state: 'ready',
    path,
    kind: 'binary',
    size: response.size,
    truncated: response.truncated,
  }
}

interface TreeRowsProps {
  nodes: TreeNode[]
  depth: number
  expanded: Set<string>
  toggleExpand: (path: string) => void
  selectedPaths: Set<string>
  toggleSelected: (path: string) => void
  activeEntryPath: string | null
  onActivate: (node: TreeNode) => void
}

const TreeRows: React.FC<TreeRowsProps> = ({
  nodes,
  depth,
  expanded,
  toggleExpand,
  selectedPaths,
  toggleSelected,
  activeEntryPath,
  onActivate,
}) => (
  <>
    {nodes.map((node) => {
      const open = expanded.has(node.path)
      const isActive = activeEntryPath === node.path
      return (
        <React.Fragment key={node.path}>
          <div
            className={`archive-window__row${isActive ? ' archive-window__row--active' : ''}`}
            style={{ paddingLeft: `${8 + depth * 16}px` }}
            role="treeitem"
            aria-expanded={node.isDirectory ? open : undefined}
          >
            {node.isDirectory ? (
              <button
                type="button"
                className="archive-window__chevron"
                aria-label={open ? 'collapse' : 'expand'}
                onClick={() => toggleExpand(node.path)}
              >
                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
            ) : (
              <span className="archive-window__chevron" />
            )}
            <input
              type="checkbox"
              checked={selectedPaths.has(node.path)}
              onChange={() => toggleSelected(node.path)}
              aria-label={node.path}
            />
            <button
              type="button"
              className="archive-window__row-main"
              title={node.path}
              onClick={() => onActivate(node)}
            >
              {node.isDirectory ? (
                <FolderIcon size={14} aria-hidden="true" />
              ) : (
                <FileIcon size={14} aria-hidden="true" />
              )}
              <span className="archive-window__row-name">{node.name}</span>
              {node.entry?.encrypted && <Lock size={12} aria-hidden="true" />}
            </button>
            <span className="archive-window__row-size">
              {node.isDirectory ? '—' : formatBytes(node.size)}
            </span>
          </div>
          {node.isDirectory && open && node.children.length > 0 && (
            <TreeRows
              nodes={node.children}
              depth={depth + 1}
              expanded={expanded}
              toggleExpand={toggleExpand}
              selectedPaths={selectedPaths}
              toggleSelected={toggleSelected}
              activeEntryPath={activeEntryPath}
              onActivate={onActivate}
            />
          )}
        </React.Fragment>
      )
    })}
  </>
)

const ARCHIVE_FILTERS = [
  {
    name: 'Archives',
    extensions: [
      'zip', '7z', 'tar', 'gz', 'tgz', 'bz2', 'tbz2', 'tbz', 'xz', 'txz', 'zst', 'tzst', 'rar',
    ],
  },
]

export default function ArchiveManagerWindowApp() {
  const { t } = useTranslation('panels/files')
  const notification = useNotification()
  const [archivePath, setArchivePath] = useState('')
  const [listing, setListing] = useState<ArchiveListing | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [needsPassword, setNeedsPassword] = useState(false)
  const [invalidPassword, setInvalidPassword] = useState(false)
  const [passwordInput, setPasswordInput] = useState('')
  const [passwordVersion, setPasswordVersion] = useState(0)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  const [activeEntryPath, setActiveEntryPath] = useState<string | null>(null)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [query, setQuery] = useState('')
  const [job, setJob] = useState<JobState | null>(null)
  const [compressRequest, setCompressRequest] = useState<{ paths: string[] } | null>(null)

  const appliedPasswordRef = useRef('')
  const createPasswordRef = useRef('')
  const pendingExtractRef = useRef<{ destination: string; entries: string[] | null } | null>(null)
  const tRef = useRef(t)
  tRef.current = t
  const notificationRef = useRef(notification)
  notificationRef.current = notification

  const openArchive = useCallback(async (path: string, passwordOverride?: string) => {
    if (!path) return
    const password = passwordOverride ?? appliedPasswordRef.current
    setArchivePath(path)
    setLoading(true)
    setError('')
    setListing(null)
    setSelectedPaths(new Set())
    setActiveEntryPath(null)
    setPreview(null)
    setQuery('')
    setJob(null)
    pendingExtractRef.current = null
    try {
      const value = await archiveAPI.list(path, password || undefined)
      setListing(value)
      setNeedsPassword(false)
      setInvalidPassword(false)
      setPasswordVersion((version) => version + 1)
      setExpanded(
        new Set(
          value.entries
            .filter((entry) => entry.isDirectory && !entry.path.replace(/\/+$/, '').includes('/'))
            .map((entry) => entry.path.replace(/\/+$/, ''))
        )
      )
    } catch (reason) {
      const message = String(reason)
      if (message.toLowerCase().includes('password required')) {
        setNeedsPassword(true)
        setInvalidPassword(Boolean(password))
      } else {
        setError(message)
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let live = true
    const pending = takePendingIntents<string>(ARCHIVE_MANAGER_OPEN_PATH)
    if (pending.length > 0) {
      void openArchive(pending[pending.length - 1])
    }
    const unsubscribe = subscribeWindowMessage((message) => {
      if (!live || message.type !== ARCHIVE_MANAGER_OPEN_PATH) return
      const path = message.payload
      if (typeof path === 'string' && path) {
        takePendingIntents<string>(ARCHIVE_MANAGER_OPEN_PATH)
        appliedPasswordRef.current = ''
        void openArchive(path)
      }
    })
    return () => {
      live = false
      unsubscribe()
    }
  }, [openArchive])

  useEffect(() => {
    let disposed = false
    const unlisteners: Array<() => void> = []
    const register = (promise: Promise<() => void>) => {
      promise
        .then((unlisten) => {
          if (disposed) unlisten()
          else unlisteners.push(unlisten)
        })
        .catch(() => {})
    }
    register(
      archiveAPI.onProgress((event) => {
        setJob((prev) =>
          prev && prev.jobId === event.jobId ? { ...prev, progress: event } : prev
        )
      })
    )
    register(
      archiveAPI.onDone((event) => {
        pendingExtractRef.current = null
        setJob((prev) => {
          if (!prev || prev.jobId !== event.jobId) return prev
          if (event.operation === 'extract' && event.extract) {
            return { ...prev, status: 'done', extractOutcome: event.extract }
          }
          if (event.operation === 'create' && event.create) {
            return { ...prev, status: 'done', createOutcome: event.create }
          }
          return { ...prev, status: 'done' }
        })
        const translate = tRef.current
        const notify = notificationRef.current
        if (event.operation === 'extract' && event.extract) {
          notify.success(
            translate('archive.manager.extractDoneToast', {
              files: event.extract.extractedFiles,
            })
          )
        } else if (event.operation === 'create' && event.create) {
          notify.success(
            translate('archive.manager.createDoneToast', {
              name: basenamePath(event.create.archivePath),
            })
          )
          appliedPasswordRef.current = createPasswordRef.current
          void openArchive(event.create.archivePath)
        }
      })
    )
    register(
      archiveAPI.onError((event) => {
        const translate = tRef.current
        const notify = notificationRef.current
        if (event.cancelled) {
          pendingExtractRef.current = null
          setJob(null)
          notify.info(translate('archive.notifications.cancelled'))
          return
        }
        if (event.code === 'password_required' || event.code === 'invalid_password') {
          if (event.code === 'invalid_password') {
            appliedPasswordRef.current = ''
          }
          setJob(null)
          setNeedsPassword(true)
          setInvalidPassword(event.code === 'invalid_password')
          return
        }
        setJob((prev) =>
          prev && prev.jobId === event.jobId
            ? { ...prev, status: 'error', errorMessage: event.message }
            : prev
        )
        notify.error(translate('archive.notifications.failed', { error: event.message }))
      })
    )
    return () => {
      disposed = true
      unlisteners.forEach((unlisten) => unlisten())
    }
  }, [openArchive])

  useEffect(() => {
    if (!archivePath || !activeEntryPath) {
      setPreview(null)
      return
    }
    const entry = listing?.entries.find(
      (item) => item.path.replace(/\/+$/, '') === activeEntryPath
    )
    if (!entry || entry.isDirectory) {
      setPreview(null)
      return
    }
    let cancelled = false
    setPreview({ state: 'loading', path: activeEntryPath })
    archiveAPI
      .readEntry(archivePath, entry.path, appliedPasswordRef.current || undefined, 2 * 1024 * 1024)
      .then((response) => {
        if (!cancelled) setPreview(buildPreview(response, activeEntryPath))
      })
      .catch((reason) => {
        if (cancelled) return
        const message = String(reason)
        if (message.toLowerCase().includes('password required')) {
          setNeedsPassword(true)
          setPreview(null)
        } else {
          setPreview({ state: 'error', path: activeEntryPath, message })
        }
      })
    return () => {
      cancelled = true
    }
  }, [archivePath, activeEntryPath, listing, passwordVersion])

  const tree = useMemo(() => (listing ? buildTree(listing.entries) : []), [listing])

  const flatMatches = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (!term || !listing) return []
    return listing.entries.filter((entry) => entry.path.toLowerCase().includes(term))
  }, [listing, query])

  const toggleExpand = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  const toggleSelected = useCallback((path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  const handleActivate = useCallback(
    (node: TreeNode) => {
      if (node.isDirectory) {
        toggleExpand(node.path)
        setActiveEntryPath(null)
      } else {
        setActiveEntryPath(node.path)
      }
    },
    [toggleExpand]
  )

  const pickArchive = useCallback(async () => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const picked = await open({
        multiple: false,
        directory: false,
        title: t('archive.manager.pickArchive'),
        filters: ARCHIVE_FILTERS,
      })
      if (typeof picked === 'string' && picked) {
        appliedPasswordRef.current = ''
        await openArchive(picked)
      }
    } catch (reason) {
      notification.error(t('archive.notifications.startFailed', { error: String(reason) }))
    }
  }, [notification, openArchive, t])

  const pickNewArchiveSources = useCallback(async () => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const picked = await open({
        multiple: true,
        directory: false,
        title: t('archive.manager.pickSources'),
      })
      const paths = Array.isArray(picked) ? picked : typeof picked === 'string' ? [picked] : []
      if (paths.length > 0) {
        setCompressRequest({ paths })
      }
    } catch (reason) {
      notification.error(t('archive.notifications.startFailed', { error: String(reason) }))
    }
  }, [notification, t])

  const startExtract = useCallback(
    async (destination: string, entries: string[] | null) => {
      if (!archivePath) return
      pendingExtractRef.current = { destination, entries }
      try {
        const { jobId } = await archiveAPI.extract({
          archivePath,
          destination,
          conflict: 'rename',
          ...(entries ? { entries } : {}),
          ...(appliedPasswordRef.current ? { password: appliedPasswordRef.current } : {}),
        })
        setJob({ jobId, operation: 'extract', status: 'running', progress: null })
      } catch (reason) {
        pendingExtractRef.current = null
        notification.error(t('archive.notifications.startFailed', { error: String(reason) }))
      }
    },
    [archivePath, notification, t]
  )

  const pickDestinationAndExtract = useCallback(
    async (entries: string[] | null) => {
      try {
        const { open } = await import('@tauri-apps/plugin-dialog')
        const picked = await open({
          directory: true,
          multiple: false,
          title: t('archive.notifications.pickDestination'),
        })
        if (typeof picked === 'string' && picked) {
          await startExtract(picked, entries)
        }
      } catch (reason) {
        notification.error(t('archive.notifications.startFailed', { error: String(reason) }))
      }
    },
    [notification, startExtract, t]
  )

  const confirmCompress = useCallback(
    async (options: CompressOptions) => {
      const request = compressRequest
      setCompressRequest(null)
      if (!request) return
      createPasswordRef.current = options.password ?? ''
      try {
        const { jobId } = await archiveAPI.create({
          sources: request.paths,
          destination: options.destination,
          format: options.format,
          compressionLevel: options.compressionLevel,
          conflict: options.conflict,
          ...(options.password ? { password: options.password } : {}),
        })
        setJob({
          jobId,
          operation: 'create',
          status: 'running',
          progress: null,
        })
      } catch (reason) {
        notification.error(t('archive.notifications.startFailed', { error: String(reason) }))
      }
    },
    [compressRequest, notification, t]
  )

  const submitPassword = useCallback(() => {
    const value = passwordInput
    if (!value) return
    appliedPasswordRef.current = value
    setPasswordInput('')
    setInvalidPassword(false)
    setNeedsPassword(false)
    const pendingExtract = pendingExtractRef.current
    if (pendingExtract) {
      void startExtract(pendingExtract.destination, pendingExtract.entries)
    } else if (archivePath) {
      void openArchive(archivePath, value)
    }
  }, [archivePath, openArchive, passwordInput, startExtract])

  const cancelJob = useCallback(() => {
    if (job && job.status === 'running' && job.jobId) {
      void archiveAPI.cancel(job.jobId).catch(() => {})
    }
  }, [job])

  const selectedCount = selectedPaths.size
  const running = job?.status === 'running'
  const progress = job?.progress ?? null
  const totalBytes = progress?.totalBytes ?? 0
  const processedBytes = progress?.processedBytes ?? 0
  const determinate = totalBytes > 0
  const percent = determinate ? Math.min(100, Math.round((processedBytes / totalBytes) * 100)) : 0

  return (
    <div className="archive-window">
      <header className="archive-window__toolbar">
        <div className="archive-window__actions">
          <button type="button" className="archive-window__btn" onClick={() => void pickArchive()}>
            <Archive size={14} aria-hidden="true" />
            {t('archive.manager.openArchive')}
          </button>
          <button type="button" className="archive-window__btn" onClick={() => void pickNewArchiveSources()}>
            <PackagePlus size={14} aria-hidden="true" />
            {t('archive.manager.newArchive')}
          </button>
        </div>
        <div className="archive-window__title" title={archivePath}>
          {archivePath || t('archive.manager.emptyTitle')}
        </div>
        {listing && (
          <div className="archive-window__summary">
            {listing.format.toUpperCase().replace('_', '.')} ·{' '}
            {t('archive.manager.entryCount', { count: listing.entries.length })} ·{' '}
            {formatBytes(listing.totalSize)}
          </div>
        )}
      </header>

      <div className="archive-window__extract-bar">
        <div className="archive-window__search">
          <Search size={14} aria-hidden="true" />
          <input
            value={query}
            placeholder={t('archive.manager.searchPlaceholder')}
            onChange={(event) => setQuery(event.target.value)}
            disabled={!listing}
          />
        </div>
        <button
          type="button"
          className="archive-window__btn"
          disabled={!listing || running}
          onClick={() => void pickDestinationAndExtract(null)}
        >
          <FolderOutput size={14} aria-hidden="true" />
          {t('archive.manager.extractAll')}
        </button>
        <button
          type="button"
          className="archive-window__btn"
          disabled={!listing || running || selectedCount === 0}
          onClick={() => void pickDestinationAndExtract(Array.from(selectedPaths))}
        >
          <FolderOutput size={14} aria-hidden="true" />
          {t('archive.manager.extractSelected', { count: selectedCount })}
        </button>
      </div>

      {needsPassword && (
        <div className="archive-window__password">
          <Lock size={14} aria-hidden="true" />
          <span>{t('archive.password.description')}</span>
          <input
            type="password"
            value={passwordInput}
            autoFocus
            placeholder={t('archive.password.placeholder')}
            onChange={(event) => {
              setPasswordInput(event.target.value)
              if (invalidPassword) setInvalidPassword(false)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                submitPassword()
              }
            }}
          />
          <button type="button" className="archive-window__btn" onClick={submitPassword}>
            {t('archive.password.confirm')}
          </button>
          {invalidPassword && (
            <span className="archive-window__password-error">{t('archive.password.invalid')}</span>
          )}
        </div>
      )}

      {job && (
        <div className="archive-window__job" role="status">
          {job.status === 'running' && (
            <>
              <span>
                {job.operation === 'extract'
                  ? t('archive.task.extracting')
                  : t('archive.task.compressing')}
              </span>
              <span className="archive-window__job-entry" title={progress?.currentEntry ?? undefined}>
                {progress?.currentEntry ?? ''}
              </span>
              <div
                className={`archive-window__track${
                  determinate ? '' : ' archive-window__track--indeterminate'
                }`}
              >
                <div
                  className="archive-window__fill"
                  style={determinate ? { width: `${percent}%` } : undefined}
                />
              </div>
              <button type="button" className="archive-window__linkbtn" onClick={cancelJob}>
                {t('archive.task.cancel')}
              </button>
            </>
          )}
          {job.status === 'done' && job.extractOutcome && (
            <span>
              {t('archive.task.extractResult', {
                files: job.extractOutcome.extractedFiles,
                size: formatBytes(job.extractOutcome.bytesWritten),
              })}{' '}
              {job.extractOutcome.destination}
            </span>
          )}
          {job.status === 'done' && job.createOutcome && (
            <span>
              {t('archive.task.createResult', {
                entries: job.createOutcome.entries,
                size: formatBytes(job.createOutcome.archiveBytes),
              })}{' '}
              {job.createOutcome.archivePath}
            </span>
          )}
          {job.status === 'error' && (
            <span className="archive-window__job-error">
              {job.errorMessage ?? t('archive.task.failed')}
            </span>
          )}
        </div>
      )}

      {error && (
        <div className="archive-window__error" role="alert">
          {error}
        </div>
      )}

      <div className="archive-window__body">
        <div className="archive-window__listwrap">
          {loading ? (
            <div className="archive-window__state">{t('archive.manager.loading')}</div>
          ) : !archivePath ? (
            <div className="archive-window__state">{t('archive.manager.emptyHint')}</div>
          ) : !listing ? (
            <div className="archive-window__state">{t('archive.manager.emptyHint')}</div>
          ) : query.trim() ? (
            flatMatches.length === 0 ? (
              <div className="archive-window__state">{t('archive.manager.noMatches')}</div>
            ) : (
              <div className="archive-window__rows" role="tree">
                {flatMatches.map((entry) => {
                  const clean = entry.path.replace(/\/+$/, '')
                  return (
                    <div
                      key={clean}
                      className={`archive-window__row${
                        activeEntryPath === clean ? ' archive-window__row--active' : ''
                      }`}
                    >
                      <span className="archive-window__chevron" />
                      <input
                        type="checkbox"
                        checked={selectedPaths.has(clean)}
                        onChange={() => toggleSelected(clean)}
                        aria-label={clean}
                      />
                      <button
                        type="button"
                        className="archive-window__row-main"
                        title={entry.path}
                        onClick={() => {
                          if (!entry.isDirectory) setActiveEntryPath(clean)
                        }}
                      >
                        {entry.isDirectory ? (
                          <FolderIcon size={14} aria-hidden="true" />
                        ) : (
                          <FileIcon size={14} aria-hidden="true" />
                        )}
                        <span className="archive-window__row-name">{entry.path}</span>
                        {entry.encrypted && <Lock size={12} aria-hidden="true" />}
                      </button>
                      <span className="archive-window__row-size">
                        {entry.isDirectory ? '—' : formatBytes(entry.size)}
                      </span>
                    </div>
                  )
                })}
              </div>
            )
          ) : tree.length === 0 ? (
            <div className="archive-window__state">{t('archive.manager.emptyArchive')}</div>
          ) : (
            <div className="archive-window__rows" role="tree">
              <TreeRows
                nodes={tree}
                depth={0}
                expanded={expanded}
                toggleExpand={toggleExpand}
                selectedPaths={selectedPaths}
                toggleSelected={toggleSelected}
                activeEntryPath={activeEntryPath}
                onActivate={handleActivate}
              />
            </div>
          )}
        </div>

        <aside className="archive-window__preview">
          {!preview ? (
            <div className="archive-window__state">{t('archive.manager.previewHint')}</div>
          ) : preview.state === 'loading' ? (
            <div className="archive-window__state">{t('archive.manager.previewLoading')}</div>
          ) : preview.state === 'error' ? (
            <div className="archive-window__error" role="alert">
              {preview.message}
            </div>
          ) : (
            <>
              <div className="archive-window__preview-head">
                <strong title={preview.path}>{basenamePath(preview.path)}</strong>
                <small>
                  {formatBytes(preview.size ?? 0)}
                  {preview.truncated ? ` · ${t('archive.manager.previewTruncated')}` : ''}
                </small>
              </div>
              {preview.kind === 'image' && preview.dataUrl ? (
                <img className="archive-window__preview-image" src={preview.dataUrl} alt={preview.path} />
              ) : preview.kind === 'text' ? (
                <pre className="archive-window__preview-text">
                  <code>{preview.text}</code>
                </pre>
              ) : (
                <div className="archive-window__state">{t('archive.manager.previewBinary')}</div>
              )}
            </>
          )}
        </aside>
      </div>

      <ArchiveCompressDialog
        isOpen={Boolean(compressRequest)}
        paths={compressRequest?.paths ?? []}
        isDirectory={false}
        onClose={() => setCompressRequest(null)}
        onConfirm={(options) => {
          void confirmCompress(options)
        }}
      />
    </div>
  )
}

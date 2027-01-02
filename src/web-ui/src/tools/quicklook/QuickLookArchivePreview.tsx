/**
 * QuickLook 归档预览：条目列表 + 解压入口（ZIP / 7Z / TAR.* / GZ / BZ2 / XZ / ZST / RAR）。
 *
 * 列表走 `archive_list`；解压走 `archive_extract_start`，监听
 * `archive://progress` / `archive://done` / `archive://error`。
 * 加密归档（ZIP 条目加密 / 7Z / RAR）在列表或解压报密码错误时就地弹出密码输入。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { File as FileIcon, Folder as FolderIcon, Link2, Lock } from 'lucide-react'
import { archiveAPI } from '@/infrastructure/api'
import type {
  ArchiveExtractOutcome,
  ArchiveListing,
  ArchiveProgressEvent,
} from '@/infrastructure/api/service-api/ArchiveAPI'
import { useI18n } from '@/infrastructure/i18n'
import { dirnameAbsolutePath, joinPath } from '@/shared/utils/pathUtils'
import { archiveStem, formatBytes } from '@/tools/archive/utils'
import './QuickLookArchivePreview.scss'

const MAX_PREVIEW_ENTRIES = 500

interface QuickLookJobState {
  jobId: string
  status: 'running' | 'done' | 'error'
  progress: ArchiveProgressEvent | null
  outcome?: ArchiveExtractOutcome
  errorMessage?: string
}

interface QuickLookArchivePreviewProps {
  path: string
  name: string
  onOpenDefault: () => void
}

export const QuickLookArchivePreview: React.FC<QuickLookArchivePreviewProps> = ({
  path,
  name,
  onOpenDefault,
}) => {
  const { t } = useI18n('vrm')
  const [listing, setListing] = useState<ArchiveListing | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [job, setJob] = useState<QuickLookJobState | null>(null)
  const [needsPassword, setNeedsPassword] = useState(false)
  const [invalidPassword, setInvalidPassword] = useState(false)
  const [passwordInput, setPasswordInput] = useState('')
  const jobRef = useRef<QuickLookJobState | null>(null)
  jobRef.current = job
  const appliedPasswordRef = useRef('')
  const pendingDestinationRef = useRef<string | null>(null)

  const loadListing = useCallback(
    async (passwordOverride?: string) => {
      const password = passwordOverride ?? appliedPasswordRef.current
      setLoading(true)
      setError('')
      try {
        const value = await archiveAPI.list(path, password || undefined)
        setListing(value)
        setNeedsPassword(false)
        setInvalidPassword(false)
      } catch (reason) {
        const message = String(reason)
        if (message.toLowerCase().includes('password required')) {
          setNeedsPassword(true)
          setInvalidPassword(Boolean(password))
          setListing(null)
        } else {
          setError(message)
        }
      } finally {
        setLoading(false)
      }
    },
    [path]
  )

  useEffect(() => {
    appliedPasswordRef.current = ''
    pendingDestinationRef.current = null
    setListing(null)
    setJob(null)
    setError('')
    setNeedsPassword(false)
    setInvalidPassword(false)
    setPasswordInput('')
    void loadListing()
  }, [loadListing])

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
        if (event.operation !== 'extract' || !event.extract) return
        const outcome = event.extract
        pendingDestinationRef.current = null
        setJob((prev) =>
          prev && prev.jobId === event.jobId
            ? { ...prev, status: 'done', outcome }
            : prev
        )
      })
    )
    register(
      archiveAPI.onError((event) => {
        if (
          event.code === 'password_required' ||
          event.code === 'invalid_password'
        ) {
          if (event.code === 'invalid_password') {
            appliedPasswordRef.current = ''
          }
          setJob((prev) => (prev && prev.jobId === event.jobId ? null : prev))
          setNeedsPassword(true)
          setInvalidPassword(event.code === 'invalid_password')
          return
        }
        setJob((prev) => {
          if (!prev || prev.jobId !== event.jobId) return prev
          if (event.cancelled) return null
          return { ...prev, status: 'error', errorMessage: event.message }
        })
      })
    )

    return () => {
      disposed = true
      for (const unlisten of unlisteners) unlisten()
      const current = jobRef.current
      if (current && current.status === 'running' && current.jobId) {
        void archiveAPI.cancel(current.jobId).catch(() => {})
      }
    }
  }, [])

  const startExtract = useCallback(
    async (destination: string, passwordOverride?: string) => {
      if (!destination) return
      const password = passwordOverride ?? appliedPasswordRef.current
      pendingDestinationRef.current = destination
      try {
        const { jobId } = await archiveAPI.extract({
          archivePath: path,
          destination,
          conflict: 'rename',
          ...(password ? { password } : {}),
        })
        setJob({ jobId, status: 'running', progress: null })
      } catch (reason) {
        pendingDestinationRef.current = null
        setJob({ jobId: '', status: 'error', progress: null, errorMessage: String(reason) })
      }
    },
    [path]
  )

  const extractHere = useCallback(() => {
    const destination = dirnameAbsolutePath(path)
    if (destination) void startExtract(destination)
  }, [path, startExtract])

  const extractToFolder = useCallback(() => {
    const parent = dirnameAbsolutePath(path)
    const folderName = archiveStem(path) || 'extracted'
    const destination = parent ? joinPath(parent, folderName) : folderName
    void startExtract(destination)
  }, [path, startExtract])

  const extractTo = useCallback(async () => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const picked = await open({
        directory: true,
        multiple: false,
        title: t('desktopQuickLook.archive.pickDestination'),
      })
      if (typeof picked === 'string' && picked) {
        await startExtract(picked)
      }
    } catch (reason) {
      setJob({ jobId: '', status: 'error', progress: null, errorMessage: String(reason) })
    }
  }, [startExtract, t])

  const submitPassword = useCallback(() => {
    const value = passwordInput
    if (!value) return
    appliedPasswordRef.current = value
    setPasswordInput('')
    setInvalidPassword(false)
    const pendingDestination = pendingDestinationRef.current
    if (pendingDestination) {
      void startExtract(pendingDestination, value)
    } else {
      void loadListing(value)
    }
  }, [passwordInput, startExtract, loadListing])

  const cancelJob = useCallback(() => {
    if (job && job.status === 'running' && job.jobId) {
      void archiveAPI.cancel(job.jobId).catch(() => {})
    }
  }, [job])

  const visibleEntries = useMemo(
    () => (listing ? listing.entries.slice(0, MAX_PREVIEW_ENTRIES) : []),
    [listing]
  )

  const running = job?.status === 'running'
  const progress = job?.progress ?? null
  const totalBytes = progress?.totalBytes ?? 0
  const processedBytes = progress?.processedBytes ?? 0
  const determinate = totalBytes > 0
  const percent = determinate ? Math.min(100, Math.round((processedBytes / totalBytes) * 100)) : 0
  const unsupported = error.includes('unsupported archive format')
  const summary = listing
    ? `${listing.format.toUpperCase().replace('_', '.')} · ${t('desktopQuickLook.archive.entryCount', {
        count: listing.entries.length,
      })} · ${formatBytes(listing.totalSize)}`
    : ''

  return (
    <div className="desktop-ql-archive">
      <div className="desktop-ql-archive__toolbar">
        <span className="desktop-ql-archive__summary" title={summary}>
          {loading ? t('desktopQuickLook.loading') : summary}
        </span>
        <div className="desktop-ql-archive__actions">
          <button
            type="button"
            className="desktop-ql-archive__btn"
            disabled={!listing || running}
            onClick={extractHere}
          >
            {t('desktopQuickLook.archive.extractHere')}
          </button>
          <button
            type="button"
            className="desktop-ql-archive__btn"
            disabled={!listing || running}
            onClick={extractToFolder}
          >
            {t('desktopQuickLook.archive.extractToFolder', {
              name: archiveStem(name) || 'extracted',
            })}
          </button>
          <button
            type="button"
            className="desktop-ql-archive__btn"
            disabled={!listing || running}
            onClick={() => {
              void extractTo()
            }}
          >
            {t('desktopQuickLook.archive.extractTo')}
          </button>
        </div>
      </div>

      {needsPassword && (
        <div className="desktop-ql-archive__password">
          <input
            type="password"
            value={passwordInput}
            autoFocus
            placeholder={t('desktopQuickLook.archive.passwordPlaceholder')}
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
          <button type="button" className="desktop-ql-archive__btn" onClick={submitPassword}>
            {t('desktopQuickLook.archive.passwordConfirm')}
          </button>
          {invalidPassword && (
            <span className="desktop-ql-archive__password-error">
              {t('desktopQuickLook.archive.passwordInvalid')}
            </span>
          )}
        </div>
      )}

      {job && job.status === 'running' && (
        <div className="desktop-ql-archive__progress" role="status">
          <div className="desktop-ql-archive__progress-head">
            <span>{t('desktopQuickLook.archive.extracting')}</span>
            <span className="desktop-ql-archive__entry" title={progress?.currentEntry ?? undefined}>
              {progress?.currentEntry ?? ''}
            </span>
            <button type="button" className="desktop-ql-archive__linkbtn" onClick={cancelJob}>
              {t('desktopQuickLook.archive.cancel')}
            </button>
          </div>
          <div
            className={`desktop-ql-archive__track${
              determinate ? '' : ' desktop-ql-archive__track--indeterminate'
            }`}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={determinate ? 100 : undefined}
            aria-valuenow={determinate ? percent : undefined}
          >
            <div
              className="desktop-ql-archive__fill"
              style={determinate ? { width: `${percent}%` } : undefined}
            />
          </div>
          <div className="desktop-ql-archive__stats">
            <span>
              {determinate
                ? `${formatBytes(processedBytes)} / ${formatBytes(totalBytes)}`
                : formatBytes(processedBytes)}
            </span>
          </div>
        </div>
      )}

      {job && job.status === 'done' && job.outcome && (
        <div className="desktop-ql-archive__result" role="status">
          <span>
            {t('desktopQuickLook.archive.extractDone', {
              files: job.outcome.extractedFiles,
              size: formatBytes(job.outcome.bytesWritten),
            })}
          </span>
          <span className="desktop-ql-archive__path" title={job.outcome.destination}>
            {job.outcome.destination}
          </span>
          {job.outcome.skippedEntries > 0 && (
            <span>{t('desktopQuickLook.archive.skipped', { count: job.outcome.skippedEntries })}</span>
          )}
        </div>
      )}

      {job && job.status === 'error' && (
        <div className="desktop-ql-archive__error" role="alert">
          {job.errorMessage ?? t('desktopQuickLook.archive.failed')}
        </div>
      )}

      <div className="desktop-ql-archive__listwrap">
        {loading ? (
          <div className="desktop-ql-archive__state">{t('desktopQuickLook.loading')}</div>
        ) : error ? (
          <div className="desktop-ql__fallback">
            <p>{unsupported ? t('desktopQuickLook.archive.unsupported') : error}</p>
            <button type="button" className="desktop-ql__primary" onClick={onOpenDefault}>
              {t('desktopQuickLook.openDefault')}
            </button>
          </div>
        ) : listing ? (
          visibleEntries.length === 0 ? (
            <div className="desktop-ql-archive__state">{t('desktopQuickLook.archive.empty')}</div>
          ) : (
            <div
              className="desktop-ql-archive__table"
              role="table"
              aria-label={t('desktopQuickLook.archive.listLabel')}
            >
              <div className="desktop-ql-archive__row desktop-ql-archive__row--head" role="row">
                <span role="columnheader">{t('desktopQuickLook.archive.columnName')}</span>
                <span role="columnheader">{t('desktopQuickLook.archive.columnSize')}</span>
                <span role="columnheader">{t('desktopQuickLook.archive.columnCompressed')}</span>
              </div>
              <div className="desktop-ql-archive__rows">
                {visibleEntries.map((entry, index) => (
                  <div
                    className="desktop-ql-archive__row"
                    role="row"
                    key={`${entry.path}-${index}`}
                  >
                    <span className="desktop-ql-archive__name" role="cell" title={entry.path}>
                      {entry.isDirectory ? (
                        <FolderIcon size={14} aria-hidden="true" />
                      ) : (
                        <FileIcon size={14} aria-hidden="true" />
                      )}
                      <span className="desktop-ql-archive__pathtext">{entry.path}</span>
                      {entry.encrypted && <Lock size={12} aria-hidden="true" />}
                      {entry.isSymlink && <Link2 size={12} aria-hidden="true" />}
                    </span>
                    <span className="desktop-ql-archive__num" role="cell">
                      {entry.isDirectory ? '—' : formatBytes(entry.size)}
                    </span>
                    <span className="desktop-ql-archive__num" role="cell">
                      {entry.compressedSize != null && !entry.isDirectory
                        ? formatBytes(entry.compressedSize)
                        : '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )
        ) : (
          <div className="desktop-ql-archive__state">{t('desktopQuickLook.loading')}</div>
        )}
      </div>

      {listing && listing.entries.length > MAX_PREVIEW_ENTRIES && (
        <div className="desktop-ql-archive__truncated">
          {t('desktopQuickLook.archive.truncated', {
            shown: MAX_PREVIEW_ENTRIES,
            total: listing.entries.length,
          })}
        </div>
      )}
    </div>
  )
}

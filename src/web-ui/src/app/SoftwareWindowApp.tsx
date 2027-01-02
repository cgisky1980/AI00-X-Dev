import React, { useCallback, useEffect, useRef, useState } from 'react'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { Boxes, History, Package, RefreshCw } from 'lucide-react'
import { Button, Modal, toastError, toastSuccess, toastWarning } from '@/component-library'
import { createLogger } from '@/shared/utils/logger'
import { useI18n } from '@/infrastructure/i18n/hooks/useI18n'
import { InstalledPage } from '@/tools/software-manager/InstalledPage'
import { OperationsPage } from '@/tools/software-manager/OperationsPage'
import { SoftwareIcon } from '@/tools/software-manager/SoftwareIcon'
import {
  PKGMGR_OPERATION_EVENT,
  UNINSTALL_LABEL_KEY,
  pkgmgrApi,
  type BackendInfo,
  type InstalledPackage,
  type OperationEvent,
  type OperationRecord,
  type UninstallMode,
} from '@/tools/software-manager/pkgmgrApi'
import './SoftwareWindowApp.scss'

const log = createLogger('SoftwareWindow')

type PageKey = 'installed' | 'operations'

/**
 * 「软件管理」独立窗口根组件（窗口 label = software）。
 * 数据来自 Rust `pkgmgr` 模块（注册表枚举 + winget 合并去重；卸载经 `pkgmgr://operation` 事件回报）。
 */
const SoftwareWindowApp: React.FC = () => {
  const { t } = useI18n('software')
  const [page, setPage] = useState<PageKey>('installed')
  const [packages, setPackages] = useState<InstalledPackage[]>([])
  const [backends, setBackends] = useState<BackendInfo[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<InstalledPackage[]>([])
  const [uninstallMode, setUninstallMode] = useState<UninstallMode>('silent')
  const [activeOp, setActiveOp] = useState<{ opId: string; packageName: string } | null>(null)
  const [operationLog, setOperationLog] = useState<OperationRecord[]>([])
  /** 已收到 finished 事件的 opId：避免「事件先于 invoke 返回到达」时又把进度条/忙碌态设回去。 */
  const finishedOpsRef = useRef<Set<string>>(new Set())

  const load = useCallback(async (refresh: boolean) => {
    if (refresh) {
      setRefreshing(true)
    } else {
      setLoading(true)
    }
    setError(null)
    try {
      const response = await pkgmgrApi.listInstalled(refresh)
      setPackages(response.packages)
      setBackends(response.backends)
      setWarnings(response.warnings)
      log.info(`Loaded ${response.packages.length} installed packages`)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.error('Failed to list installed packages', err)
      setError(message)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  const refreshLog = useCallback(async () => {
    try {
      const records = await pkgmgrApi.operationLog()
      setOperationLog(records)
    } catch (err) {
      log.error('Failed to load operation log', err)
    }
  }, [])

  useEffect(() => {
    void load(false)
    void refreshLog()
  }, [load, refreshLog])

  useEffect(() => {
    let disposed = false
    let unlisten: UnlistenFn | null = null
    void listen<OperationEvent>(PKGMGR_OPERATION_EVENT, (event) => {
      if (disposed) return
      const payload = event.payload
      switch (payload.phase) {
        case 'running':
          if (!finishedOpsRef.current.has(payload.opId)) {
            setActiveOp({ opId: payload.opId, packageName: payload.packageName })
          }
          break
        case 'succeeded':
          toastSuccess(t('uninstall.succeeded', { name: payload.packageName }))
          void refreshLog()
          break
        case 'failed':
          toastError(
            t('uninstall.failed', {
              name: payload.packageName,
              error: payload.error ?? '',
            })
          )
          void refreshLog()
          break
        case 'cancelled':
          toastWarning(t('uninstall.cancelled', { name: payload.packageName }))
          void refreshLog()
          break
        case 'finished':
          finishedOpsRef.current.add(payload.opId)
          setActiveOp((prev) => (prev && prev.opId === payload.opId ? null : prev))
          void load(true)
          void refreshLog()
          break
        default:
          break
      }
    }).then((fn) => {
      if (disposed) {
        fn()
      } else {
        unlisten = fn
      }
    })
    return () => {
      disposed = true
      if (unlisten) unlisten()
    }
  }, [load, refreshLog, t])

  const confirmUninstall = useCallback(async () => {
    if (pending.length === 0) return
    try {
      const response = await pkgmgrApi.uninstall(
        pending.map((pkg) => pkg.id),
        uninstallMode
      )
      // 快速失败的操作可能在 invoke 返回前就已发出 finished 事件，此时不能再设忙碌态
      if (!finishedOpsRef.current.has(response.opId)) {
        setActiveOp((prev) => prev ?? { opId: response.opId, packageName: pending[0].name })
      }
      toastSuccess(t('uninstall.started', { count: pending.length }))
      setPending([])
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.error('Failed to start uninstall', err)
      toastError(t('uninstall.startFailed', { error: message }))
    }
  }, [pending, uninstallMode, t])

  const cancelOperation = useCallback(async () => {
    if (!activeOp) return
    try {
      await pkgmgrApi.cancelOperation(activeOp.opId)
    } catch (err) {
      log.warn('Cancel operation failed', err)
      // 后端已无该进行中操作（多半是已结束但事件丢失）：兜底清除忙碌态，避免界面卡死
      setActiveOp((prev) => (prev && prev.opId === activeOp.opId ? null : prev))
      void refreshLog()
    }
  }, [activeOp, refreshLog])

  return (
    <div className="sw-app">
      <aside className="sw-nav">
        <div className="sw-nav__brand">
          <Package aria-hidden="true" className="sw-nav__brand-icon" />
          <span>{t('title')}</span>
        </div>
        <nav className="sw-nav__list" aria-label={t('title')}>
          <button
            type="button"
            className={`sw-nav__item${page === 'installed' ? ' sw-nav__item--active' : ''}`}
            aria-current={page === 'installed' ? 'page' : undefined}
            onClick={() => setPage('installed')}
          >
            <span className="sw-nav__icon">
              <Boxes aria-hidden="true" />
            </span>
            <span>{t('nav.installed')}</span>
          </button>
          <button
            type="button"
            className={`sw-nav__item${page === 'operations' ? ' sw-nav__item--active' : ''}`}
            aria-current={page === 'operations' ? 'page' : undefined}
            onClick={() => {
              setPage('operations')
              void refreshLog()
            }}
          >
            <span className="sw-nav__icon">
              <History aria-hidden="true" />
            </span>
            <span>{t('nav.operations')}</span>
          </button>
        </nav>
        <div className="sw-nav__foot">
          <span className="sw-nav__foot-label">{t('nav.backends')}</span>
          {backends.map((backend) => (
            <span
              key={backend.id}
              className={`sw-backend${backend.available ? '' : ' sw-backend--missing'}`}
              title={backend.detail ?? undefined}
            >
              <span className="sw-backend__dot" aria-hidden="true" />
              <span className="sw-backend__name">
                {backend.label}
                {backend.version ? ` ${backend.version}` : ''}
              </span>
              <span className="sw-backend__state">
                {backend.available ? t('installed.backendAvailable') : t('installed.backendMissing')}
              </span>
            </span>
          ))}
        </div>
      </aside>
      <main className="sw-main">
        <header className="sw-topbar">
          <h2 className="sw-topbar__title">
            {page === 'installed' ? t('installed.heading') : t('operations.heading')}
          </h2>
          <div className="sw-topbar__spacer" />
          {error && (
            <span className="sw-topbar__error" title={error}>
              {t('installed.loadFailed', { error })}
            </span>
          )}
          <Button
            variant="ghost"
            size="small"
            disabled={loading || refreshing}
            onClick={() => {
              if (page === 'installed') {
                void load(true)
              } else {
                void refreshLog()
              }
            }}
          >
            <RefreshCw aria-hidden="true" className="sw-topbar__icon" />
            {refreshing ? t('installed.refreshing') : t('installed.refresh')}
          </Button>
        </header>
        {activeOp && (
          <div className="sw-running" role="status">
            <RefreshCw aria-hidden="true" className="sw-running__icon" />
            <span className="sw-running__text">
              {t('uninstall.running', { name: activeOp.packageName })}
            </span>
            <Button variant="ghost" size="small" onClick={() => void cancelOperation()}>
              {t('uninstall.cancelOperation')}
            </Button>
          </div>
        )}
        {warnings.length > 0 && (
          <div className="sw-warnings" role="status">
            {warnings.map((warning) => (
              <span key={warning} className="sw-warning">
                {warning}
              </span>
            ))}
          </div>
        )}
        <div className="sw-content">
          {page === 'installed' ? (
            <InstalledPage
              packages={packages}
              loading={loading}
              busy={activeOp !== null}
              onRefresh={() => void load(true)}
              onRequestUninstall={setPending}
            />
          ) : (
            <OperationsPage records={operationLog} />
          )}
        </div>
      </main>

      <Modal
        isOpen={pending.length > 0}
        onClose={() => setPending([])}
        title={t('uninstall.title')}
        size="medium"
      >
        <div className="sw-dialog">
          <p className="sw-dialog__hint">
            {t('uninstall.confirmHint', { count: pending.length })}
          </p>
          <ul className="sw-dialog__list">
            {pending.map((pkg) => (
              <li key={pkg.id} className="sw-dialog__item">
                <SoftwareIcon path={pkg.iconPath} name={pkg.name} className="sw-dialog__icon" />
                <div className="sw-dialog__text">
                  <span className="sw-dialog__name" title={pkg.name}>
                    {pkg.name}
                  </span>
                  <span className="sw-dialog__meta">
                    {[pkg.publisher, pkg.version].filter(Boolean).join(' · ') || '—'}
                  </span>
                </div>
                <span className="sw-badge">
                  {t(UNINSTALL_LABEL_KEY[pkg.uninstallKind] ?? 'installed.uninstallKind.none')}
                </span>
              </li>
            ))}
          </ul>
          <div className="sw-dialog__modes" role="radiogroup" aria-label={t('uninstall.modeLabel')}>
            <label className={`sw-mode${uninstallMode === 'silent' ? ' sw-mode--active' : ''}`}>
              <input
                type="radio"
                name="sw-uninstall-mode"
                checked={uninstallMode === 'silent'}
                onChange={() => setUninstallMode('silent')}
              />
              <span className="sw-mode__text">
                <span className="sw-mode__title">{t('uninstall.modeSilent')}</span>
                <span className="sw-mode__hint">{t('uninstall.modeSilentHint')}</span>
              </span>
            </label>
            <label className={`sw-mode${uninstallMode === 'interactive' ? ' sw-mode--active' : ''}`}>
              <input
                type="radio"
                name="sw-uninstall-mode"
                checked={uninstallMode === 'interactive'}
                onChange={() => setUninstallMode('interactive')}
              />
              <span className="sw-mode__text">
                <span className="sw-mode__title">{t('uninstall.modeInteractive')}</span>
                <span className="sw-mode__hint">{t('uninstall.modeInteractiveHint')}</span>
              </span>
            </label>
          </div>
          <p className="sw-dialog__note">{t('uninstall.uacHint')}</p>
          <div className="sw-dialog__actions">
            <Button variant="ghost" size="small" onClick={() => setPending([])}>
              {t('uninstall.cancel')}
            </Button>
            <Button variant="danger" size="small" onClick={() => void confirmUninstall()}>
              {t('uninstall.confirm')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}

export default SoftwareWindowApp

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, PackageSearch, RefreshCw, Search, X } from 'lucide-react'
import { Button, confirmDialog, toastError, toastSuccess } from '@/component-library'
import { createLogger } from '@/shared/utils/logger'
import { useI18n } from '@/infrastructure/i18n/hooks/useI18n'
import { SoftwareIcon } from './SoftwareIcon'
import { UNINSTALL_LABEL_KEY, pkgmgrApi, type InstalledPackage } from './pkgmgrApi'
import './InstalledPage.scss'

const log = createLogger('SoftwareInstalled')

type SortKey = 'name' | 'version' | 'publisher' | 'size' | 'installDate' | 'source' | 'uninstall'
type SortDir = 'asc' | 'desc'

interface InstalledPageProps {
  packages: InstalledPackage[]
  loading: boolean
  busy: boolean
  onRefresh: () => void
  onRequestUninstall: (packages: InstalledPackage[]) => void
}

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit === 0 || value >= 100 ? 0 : 1)} ${units[unit]}`
}

const COLUMNS: Array<{ key: SortKey; labelKey: string; className: string }> = [
  { key: 'name', labelKey: 'installed.column.name', className: 'sw-table__col--name' },
  { key: 'version', labelKey: 'installed.column.version', className: 'sw-table__col--version' },
  { key: 'publisher', labelKey: 'installed.column.publisher', className: 'sw-table__col--publisher' },
  { key: 'size', labelKey: 'installed.column.size', className: 'sw-table__col--size' },
  { key: 'installDate', labelKey: 'installed.column.installDate', className: 'sw-table__col--date' },
  { key: 'source', labelKey: 'installed.column.source', className: 'sw-table__col--source' },
  { key: 'uninstall', labelKey: 'installed.column.uninstall', className: 'sw-table__col--uninstall' },
]

export const InstalledPage: React.FC<InstalledPageProps> = ({
  packages,
  loading,
  busy,
  onRefresh,
  onRequestUninstall,
}) => {
  const { t } = useI18n('software')
  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('name')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const selectAllRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev
      const eligible = new Set(
        packages.filter((pkg) => pkg.canUninstall && !pkg.stale).map((pkg) => pkg.id)
      )
      const next = new Set([...prev].filter((id) => eligible.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [packages])

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    const list = keyword
      ? packages.filter((pkg) =>
          [pkg.name, pkg.publisher, pkg.version, pkg.wingetId, pkg.installLocation]
            .filter(Boolean)
            .some((value) => String(value).toLowerCase().includes(keyword))
        )
      : packages
    const direction = sortDir === 'asc' ? 1 : -1
    const sortValue = (pkg: InstalledPackage): string | number => {
      switch (sortKey) {
        case 'version':
          return (pkg.version ?? '').toLowerCase()
        case 'publisher':
          return (pkg.publisher ?? '').toLowerCase()
        case 'size':
          return pkg.sizeBytes ?? -1
        case 'installDate':
          return pkg.installDate ?? ''
        case 'source':
          return pkg.source
        case 'uninstall':
          return pkg.uninstallKind
        default:
          return pkg.name.toLowerCase()
      }
    }
    return [...list].sort((a, b) => {
      const va = sortValue(a)
      const vb = sortValue(b)
      if (va < vb) return -direction
      if (va > vb) return direction
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase())
    })
  }, [packages, query, sortKey, sortDir])

  const selectable = useMemo(
    () => filtered.filter((pkg) => pkg.canUninstall && !pkg.stale),
    [filtered]
  )
  const allSelected = selectable.length > 0 && selectable.every((pkg) => selected.has(pkg.id))
  const someSelected = selectable.some((pkg) => selected.has(pkg.id))

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected && !allSelected
    }
  }, [someSelected, allSelected])

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((dir) => (dir === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortDir(key === 'size' || key === 'installDate' ? 'desc' : 'asc')
    }
  }

  const toggleRow = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }

  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allSelected) {
        selectable.forEach((pkg) => next.delete(pkg.id))
      } else {
        selectable.forEach((pkg) => next.add(pkg.id))
      }
      return next
    })
  }

  const cleanupStale = useCallback(
    async (pkg: InstalledPackage) => {
      const ok = await confirmDialog({
        title: t('cleanup.title'),
        message: t('cleanup.confirm', { name: pkg.name, id: pkg.id }),
        type: 'warning',
        confirmText: t('cleanup.confirmButton'),
        confirmDanger: true,
      })
      if (!ok) return
      try {
        await pkgmgrApi.cleanupRegistry(pkg.id)
        toastSuccess(t('cleanup.success', { name: pkg.name }))
        onRefresh()
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        log.error('Failed to clean stale registry entry', err)
        toastError(t('cleanup.failed', { error: message }))
      }
    },
    [t, onRefresh]
  )

  const selectedPackages = useMemo(
    () => packages.filter((pkg) => selected.has(pkg.id)),
    [packages, selected]
  )

  return (
    <div className="sw-installed">
      <div className="sw-toolbar">
        <div className="sw-search">
          <Search aria-hidden="true" className="sw-search__icon" />
          <input
            className="sw-search__input"
            type="search"
            value={query}
            placeholder={t('installed.searchPlaceholder')}
            aria-label={t('installed.searchPlaceholder')}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className="sw-search__clear"
              aria-label={t('installed.clearFilter')}
              onClick={() => setQuery('')}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        <span className="sw-toolbar__count">
          {query.trim()
            ? `${t('installed.filteredCount', { count: filtered.length })} / ${t('installed.count', { count: packages.length })}`
            : t('installed.count', { count: packages.length })}
        </span>
        <span className="sw-toolbar__spacer" />
        {selectedPackages.length > 0 && (
          <>
            <Button variant="ghost" size="small" onClick={() => setSelected(new Set())}>
              {t('installed.clearSelection')}
            </Button>
            <Button
              variant="danger"
              size="small"
              disabled={busy}
              onClick={() => onRequestUninstall(selectedPackages)}
            >
              {t('uninstall.batchAction', { count: selectedPackages.length })}
            </Button>
          </>
        )}
      </div>

      <div className="sw-table-wrap">
        {loading ? (
          <div className="sw-state">
            <RefreshCw aria-hidden="true" className="sw-state__icon" />
            <span className="sw-state__title">{t('installed.loading')}</span>
            <span className="sw-state__hint">{t('installed.loadingHint')}</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="sw-state">
            <PackageSearch aria-hidden="true" className="sw-state__icon" />
            <span className="sw-state__title">
              {packages.length === 0 ? t('installed.empty') : t('installed.emptyFiltered')}
            </span>
            {query.trim() ? (
              <Button variant="ghost" size="small" onClick={() => setQuery('')}>
                {t('installed.clearFilter')}
              </Button>
            ) : (
              <Button variant="ghost" size="small" onClick={onRefresh}>
                {t('installed.refresh')}
              </Button>
            )}
          </div>
        ) : (
          <table className="sw-table">
            <thead>
              <tr>
                <th className="sw-table__col--check">
                  <input
                    ref={selectAllRef}
                    type="checkbox"
                    className="sw-check"
                    checked={allSelected}
                    disabled={busy || selectable.length === 0}
                    aria-label={t('installed.selectAll')}
                    onChange={toggleAll}
                  />
                </th>
                {COLUMNS.map((column) => (
                  <th key={column.key} className={column.className}>
                    <button
                      type="button"
                      className={`sw-table__sort${sortKey === column.key ? ' sw-table__sort--active' : ''}`}
                      onClick={() => toggleSort(column.key)}
                    >
                      {t(column.labelKey)}
                      {sortKey === column.key &&
                        (sortDir === 'asc' ? (
                          <ArrowUp aria-hidden="true" className="sw-table__sort-arrow" />
                        ) : (
                          <ArrowDown aria-hidden="true" className="sw-table__sort-arrow" />
                        ))}
                    </button>
                  </th>
                ))}
                <th className="sw-table__col--actions">{t('installed.column.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((pkg) => (
                <tr
                  key={pkg.id}
                  className={`sw-table__row${selected.has(pkg.id) ? ' sw-table__row--selected' : ''}`}
                >
                  <td className="sw-table__col--check">
                    <input
                      type="checkbox"
                      className="sw-check"
                      checked={selected.has(pkg.id)}
                      disabled={!pkg.canUninstall || pkg.stale || busy}
                      aria-label={pkg.name}
                      onChange={() => toggleRow(pkg.id)}
                    />
                  </td>
                  <td className="sw-table__col--name">
                    <div className="sw-name">
                      <SoftwareIcon path={pkg.iconPath} name={pkg.name} className="sw-name__icon" />
                      <div className="sw-name__text">
                        <span className="sw-name__title" title={pkg.name}>
                          {pkg.name}
                        </span>
                        <span className="sw-name__meta">
                          {pkg.stale && (
                            <span className="sw-badge sw-badge--warn">{t('installed.stale')}</span>
                          )}
                          {pkg.protected && (
                            <span className="sw-badge sw-badge--warn">{t('installed.protected')}</span>
                          )}
                          {pkg.availableVersion && (
                            <span className="sw-badge sw-badge--accent">
                              {t('installed.updateAvailable', { version: pkg.availableVersion })}
                            </span>
                          )}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td className="sw-table__col--version">{pkg.version ?? '—'}</td>
                  <td className="sw-table__col--publisher" title={pkg.publisher ?? undefined}>
                    {pkg.publisher ?? '—'}
                  </td>
                  <td className="sw-table__col--size">{formatBytes(pkg.sizeBytes)}</td>
                  <td className="sw-table__col--date">{pkg.installDate ?? '—'}</td>
                  <td className="sw-table__col--source">
                    <span className="sw-badge">{t(`installed.source.${pkg.source}`)}</span>
                  </td>
                  <td className="sw-table__col--uninstall">
                    <span
                      className={`sw-badge${pkg.uninstallKind === 'none' ? ' sw-badge--muted' : ''}`}
                      title={pkg.uninstallPreview ?? t('installed.noUninstall')}
                    >
                      {t(UNINSTALL_LABEL_KEY[pkg.uninstallKind] ?? 'installed.uninstallKind.none')}
                    </span>
                  </td>
                  <td className="sw-table__col--actions">
                    {pkg.stale ? (
                      <Button
                        variant="ghost"
                        size="small"
                        disabled={busy}
                        title={t('cleanup.actionHint')}
                        onClick={() => void cleanupStale(pkg)}
                      >
                        {t('cleanup.action')}
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="small"
                        disabled={!pkg.canUninstall || busy}
                        title={
                          pkg.canUninstall
                            ? (pkg.uninstallPreview ?? undefined)
                            : pkg.protected
                              ? t('installed.protected')
                              : t('installed.noUninstall')
                        }
                        onClick={() => onRequestUninstall([pkg])}
                      >
                        {t('uninstall.action')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

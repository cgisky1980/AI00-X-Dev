import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw, Search, X } from 'lucide-react'
import { Button, toastError } from '@/component-library'
import {
  APP_TYPE_LABELS,
  START_TYPE_LABELS,
  sysmonProbeApi,
  type SysmonFileLock,
  type SysmonService,
  type SysmonStartupItem,
} from './sysmonProbeApi'
import './ProbePages.scss'

type ProbeTab = 'services' | 'startup' | 'locks'

const TABS: Array<[ProbeTab, string]> = [
  ['services', '服务'],
  ['startup', '启动项'],
  ['locks', '文件占用'],
]

const START_TYPES = ['auto', 'manual', 'disabled', 'boot', 'system'] as const

export const ServicesPage: React.FC = () => {
  const [tab, setTab] = useState<ProbeTab>('services')
  const [query, setQuery] = useState('')
  const [startTypeFilter, setStartTypeFilter] = useState<'all' | (typeof START_TYPES)[number]>('all')

  const [services, setServices] = useState<SysmonService[] | null>(null)
  const [servicesError, setServicesError] = useState<string | null>(null)

  const [startup, setStartup] = useState<SysmonStartupItem[] | null>(null)
  const [startupError, setStartupError] = useState<string | null>(null)

  const [lockPath, setLockPath] = useState('')
  const [locks, setLocks] = useState<SysmonFileLock[] | null>(null)
  const [locksError, setLocksError] = useState<string | null>(null)
  const [locksLoading, setLocksLoading] = useState(false)

  const loadServices = useCallback(async () => {
    try {
      setServices(await sysmonProbeApi.services())
      setServicesError(null)
    } catch (err) {
      setServicesError(String(err))
    }
  }, [])

  const loadStartup = useCallback(async () => {
    try {
      setStartup(await sysmonProbeApi.startupItems())
      setStartupError(null)
    } catch (err) {
      setStartupError(String(err))
    }
  }, [])

  useEffect(() => {
    void loadServices()
    void loadStartup()
  }, [loadServices, loadStartup])

  const filteredServices = useMemo(() => {
    const list = services ?? []
    const keyword = query.trim().toLowerCase()
    return list.filter((item) => {
      if (startTypeFilter !== 'all' && item.startType !== startTypeFilter) return false
      if (!keyword) return true
      return (
        item.name.toLowerCase().includes(keyword) ||
        item.displayName.toLowerCase().includes(keyword) ||
        (item.imagePath ?? '').toLowerCase().includes(keyword) ||
        (START_TYPE_LABELS[item.startType] ?? '').includes(keyword)
      )
    })
  }, [services, query, startTypeFilter])

  const filteredStartup = useMemo(() => {
    const list = startup ?? []
    const keyword = query.trim().toLowerCase()
    if (!keyword) return list
    return list.filter((item) => {
      return (
        item.name.toLowerCase().includes(keyword) ||
        item.command.toLowerCase().includes(keyword) ||
        item.location.toLowerCase().includes(keyword)
      )
    })
  }, [startup, query])

  const handleQueryLocks = useCallback(async () => {
    const path = lockPath.trim()
    if (!path) {
      toastError('请输入要查询的文件或文件夹路径')
      return
    }
    setLocksLoading(true)
    setLocksError(null)
    try {
      const result = await sysmonProbeApi.fileLocks(path)
      setLocks(result)
    } catch (err) {
      setLocks(null)
      setLocksError(String(err))
    } finally {
      setLocksLoading(false)
    }
  }, [lockPath])

  const handleRefresh = useCallback(() => {
    if (tab === 'services') void loadServices()
    else if (tab === 'startup') void loadStartup()
    else void handleQueryLocks()
  }, [tab, loadServices, loadStartup, handleQueryLocks])

  const switchTab = useCallback((next: ProbeTab) => {
    setTab(next)
    setQuery('')
  }, [])

  return (
    <div className="sm-probe">
      <div className="sm-toolbar">
        <div className="sm-segmented" role="tablist" aria-label="排查页签">
          {TABS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={`sm-segmented__item${tab === key ? ' sm-segmented__item--active' : ''}`}
              onClick={() => switchTab(key)}
            >
              {label}
            </button>
          ))}
        </div>
        {tab !== 'locks' && (
          <>
            <div className="sm-search">
              <Search aria-hidden="true" className="sm-search__icon" />
              <input
                className="sm-search__input"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={tab === 'services' ? '搜索服务名称、路径…' : '搜索启动项、命令、位置…'}
                spellCheck={false}
              />
              {query && (
                <button type="button" className="sm-search__clear" onClick={() => setQuery('')} aria-label="清空搜索">
                  <X aria-hidden="true" />
                </button>
              )}
            </div>
            {tab === 'services' && (
              <select
                className="sm-select sm-probe__filter"
                value={startTypeFilter}
                onChange={(event) =>
                  setStartTypeFilter(event.target.value as 'all' | (typeof START_TYPES)[number])
                }
              >
                <option value="all">全部启动类型</option>
                {START_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {START_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
        <div className="sm-toolbar__spacer" />
        <Button variant="ghost" size="small" onClick={handleRefresh}>
          <RefreshCw aria-hidden="true" className="sm-toolbar__icon" />
          刷新
        </Button>
      </div>

      {tab === 'services' && (
        <>
          {servicesError && <div className="sm-banner sm-banner--error">读取服务失败：{servicesError}</div>}
          <div className="sm-table-wrap">
            <table className="sm-table">
              <thead>
                <tr>
                  <th className="sm-table__col--svc-name">显示名称</th>
                  <th className="sm-table__col--svc-id">服务名称</th>
                  <th className="sm-table__col--svc-type">启动类型</th>
                  <th>可执行路径</th>
                </tr>
              </thead>
              <tbody>
                {services === null && (
                  <tr>
                    <td colSpan={4} className="sm-table__empty">
                      正在读取服务…
                    </td>
                  </tr>
                )}
                {services !== null && filteredServices.length === 0 && (
                  <tr>
                    <td colSpan={4} className="sm-table__empty">
                      没有匹配的服务
                    </td>
                  </tr>
                )}
                {filteredServices.map((item) => (
                  <tr key={item.name} className="sm-table__row sm-table__row--static">
                    <td className="sm-table__col--svc-name" title={item.displayName}>
                      {item.displayName}
                    </td>
                    <td className="sm-table__col--svc-id ds-data" title={item.name}>
                      {item.name}
                    </td>
                    <td className="sm-table__col--svc-type">
                      <span className={`sm-badge${item.startType === 'disabled' ? ' sm-badge--muted' : ''}`}>
                        {START_TYPE_LABELS[item.startType] ?? item.startType}
                      </span>
                    </td>
                    <td title={item.imagePath ?? ''}>{item.imagePath ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="sm-probe__hint">
            共 {services?.length ?? 0} 个服务（读取自服务注册表，只读）；查看启停控制请在后续版本使用。
          </p>
        </>
      )}

      {tab === 'startup' && (
        <>
          {startupError && <div className="sm-banner sm-banner--error">读取启动项失败：{startupError}</div>}
          <div className="sm-table-wrap">
            <table className="sm-table">
              <thead>
                <tr>
                  <th className="sm-table__col--st-name">名称</th>
                  <th className="sm-table__col--st-location">位置</th>
                  <th className="sm-table__col--st-kind">类型</th>
                  <th>命令 / 路径</th>
                </tr>
              </thead>
              <tbody>
                {startup === null && (
                  <tr>
                    <td colSpan={4} className="sm-table__empty">
                      正在读取启动项…
                    </td>
                  </tr>
                )}
                {startup !== null && filteredStartup.length === 0 && (
                  <tr>
                    <td colSpan={4} className="sm-table__empty">
                      没有匹配的启动项
                    </td>
                  </tr>
                )}
                {filteredStartup.map((item) => (
                  <tr key={`${item.location}:${item.name}`} className="sm-table__row sm-table__row--static">
                    <td className="sm-table__col--st-name" title={item.name}>
                      {item.name}
                    </td>
                    <td className="sm-table__col--st-location" title={item.location}>
                      {item.location}
                    </td>
                    <td className="sm-table__col--st-kind">
                      <span className="sm-badge">{item.kind === 'registry' ? '注册表' : '文件夹'}</span>
                    </td>
                    <td title={item.command}>{item.command}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="sm-probe__hint">
            共 {startup?.length ?? 0} 个启动项（Run / RunOnce 注册表与启动文件夹，只读）。
          </p>
        </>
      )}

      {tab === 'locks' && (
        <>
          <div className="sm-locks-form">
            <input
              className="sm-search__input sm-locks-input"
              value={lockPath}
              onChange={(event) => setLockPath(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void handleQueryLocks()
              }}
              placeholder="输入文件或文件夹完整路径，例如 C:\Windows\notepad.exe"
              spellCheck={false}
            />
            <Button variant="primary" size="small" isLoading={locksLoading} onClick={() => void handleQueryLocks()}>
              查询占用
            </Button>
          </div>
          {locksError && <div className="sm-banner sm-banner--error">{locksError}</div>}
          {locks !== null && (
            <div className="sm-table-wrap">
              <table className="sm-table">
                <thead>
                  <tr>
                    <th>进程</th>
                    <th className="sm-table__col--lock-type">类型</th>
                    <th className="sm-table__col--lock-pid">PID</th>
                  </tr>
                </thead>
                <tbody>
                  {locks.length === 0 && (
                    <tr>
                      <td colSpan={3} className="sm-table__empty">
                        没有进程占用该路径
                      </td>
                    </tr>
                  )}
                  {locks.map((item) => (
                    <tr key={`${item.pid}:${item.appName}`} className="sm-table__row sm-table__row--static">
                      <td title={item.appName}>{item.appName || '—'}</td>
                      <td className="sm-table__col--lock-type">
                        <span className="sm-badge">{APP_TYPE_LABELS[item.appType] ?? item.appType}</span>
                      </td>
                      <td className="sm-table__col--lock-pid ds-data">{item.pid}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="sm-probe__hint">
            使用 Windows Restart Manager 查询占用进程（等同资源监视器的「关联的句柄」），只读不关闭文件。
          </p>
        </>
      )}
    </div>
  )
}

export default ServicesPage

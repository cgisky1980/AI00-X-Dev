import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw, Search, X } from 'lucide-react'
import { Button, confirmDialog, toastError, toastSuccess } from '@/component-library'
import {
  sysmonProbeApi,
  type SysmonConnection,
} from './sysmonProbeApi'
import type { SysmonSnapshot } from './sysmonApi'
import './ProbePages.scss'

const POLL_MS = 3000

interface ConnectionsPageProps {
  snapshot: SysmonSnapshot | null
}

export const ConnectionsPage: React.FC<ConnectionsPageProps> = ({ snapshot }) => {
  const [connections, setConnections] = useState<SysmonConnection[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [protocolFilter, setProtocolFilter] = useState<'all' | 'tcp' | 'udp'>('all')

  const load = useCallback(async () => {
    try {
      const list = await sysmonProbeApi.connections()
      setConnections(list)
      setError(null)
    } catch (err) {
      setError(String(err))
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    const loop = async () => {
      if (!document.hidden) await load()
      if (!disposed) timer = window.setTimeout(() => void loop(), POLL_MS)
    }
    void loop()
    return () => {
      disposed = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [load])

  const processNames = useMemo(() => {
    const map = new Map<number, string>()
    for (const item of snapshot?.processes ?? []) {
      if (!map.has(item.pid)) map.set(item.pid, item.name)
    }
    return map
  }, [snapshot])

  const rows = useMemo(() => {
    const list = connections ?? []
    const keyword = query.trim().toLowerCase()
    return list
      .filter((item) => {
        if (protocolFilter === 'tcp' && !item.protocol.startsWith('tcp')) return false
        if (protocolFilter === 'udp' && !item.protocol.startsWith('udp')) return false
        if (!keyword) return true
        const processName = (processNames.get(item.pid) ?? '').toLowerCase()
        return (
          item.protocol.includes(keyword) ||
          item.localAddress.includes(keyword) ||
          String(item.localPort).includes(keyword) ||
          (item.remoteAddress ?? '').includes(keyword) ||
          String(item.remotePort ?? '').includes(keyword) ||
          (item.state ?? '').toLowerCase().includes(keyword) ||
          String(item.pid).includes(keyword) ||
          processName.includes(keyword)
        )
      })
      .sort((a, b) => {
        const stateRank = (state: string | null) => (state === 'ESTABLISHED' ? 0 : state === 'LISTEN' ? 1 : 2)
        return stateRank(a.state) - stateRank(b.state) || a.localPort - b.localPort
      })
  }, [connections, query, protocolFilter, processNames])

  const handleClose = useCallback(
    async (item: SysmonConnection) => {
      if (!item.remoteAddress || item.remotePort == null) return
      const processName = processNames.get(item.pid) ?? `PID ${item.pid}`
      const ok = await confirmDialog({
        title: '断开连接',
        message: `确定要断开 ${processName} 的连接 ${item.localAddress}:${item.localPort} → ${item.remoteAddress}:${item.remotePort} 吗？`,
        type: 'warning',
        confirmText: '断开',
        confirmDanger: true,
      })
      if (!ok) return
      try {
        await sysmonProbeApi.closeConnection(
          item.protocol,
          item.localAddress,
          item.localPort,
          item.remoteAddress,
          item.remotePort
        )
        toastSuccess('已断开连接')
        await load()
      } catch (err) {
        toastError(String(err))
      }
    },
    [load, processNames]
  )

  return (
    <div className="sm-probe">
      <div className="sm-toolbar">
        <div className="sm-segmented" role="tablist" aria-label="协议筛选">
          {(
            [
              ['all', '全部'],
              ['tcp', 'TCP'],
              ['udp', 'UDP'],
            ] as Array<['all' | 'tcp' | 'udp', string]>
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={protocolFilter === value}
              className={`sm-segmented__item${protocolFilter === value ? ' sm-segmented__item--active' : ''}`}
              onClick={() => setProtocolFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="sm-search">
          <Search aria-hidden="true" className="sm-search__icon" />
          <input
            className="sm-search__input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索端口、地址、状态、进程…"
            spellCheck={false}
          />
          {query && (
            <button type="button" className="sm-search__clear" onClick={() => setQuery('')} aria-label="清空搜索">
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="sm-toolbar__spacer" />
        <Button variant="ghost" size="small" onClick={() => void load()}>
          <RefreshCw aria-hidden="true" className="sm-toolbar__icon" />
          刷新
        </Button>
      </div>

      {error && <div className="sm-banner sm-banner--error">查询连接失败：{error}</div>}

      <div className="sm-table-wrap">
        <table className="sm-table">
          <thead>
            <tr>
              <th className="sm-table__col--proto">协议</th>
              <th className="sm-table__col--addr">本地地址</th>
              <th className="sm-table__col--addr">远端地址</th>
              <th className="sm-table__col--state">状态</th>
              <th className="sm-table__col--proc">进程</th>
              <th className="sm-table__col--act">操作</th>
            </tr>
          </thead>
          <tbody>
            {connections === null && (
              <tr>
                <td colSpan={6} className="sm-table__empty">
                  正在查询端口连接…
                </td>
              </tr>
            )}
            {connections !== null && rows.length === 0 && (
              <tr>
                <td colSpan={6} className="sm-table__empty">
                  没有匹配的连接
                </td>
              </tr>
            )}
            {rows.map((item) => {
              const processName = processNames.get(item.pid) ?? '—'
              const canClose = item.protocol === 'tcp' && item.remoteAddress && item.remotePort != null
              return (
                <tr key={`${item.protocol}:${item.localAddress}:${item.localPort}:${item.remoteAddress}:${item.remotePort}:${item.pid}`} className="sm-table__row">
                  <td className="sm-table__col--proto">
                    <span className="sm-badge">{item.protocol.toUpperCase()}</span>
                  </td>
                  <td className="sm-table__col--addr ds-data">
                    {item.localAddress}:{item.localPort}
                  </td>
                  <td className="sm-table__col--addr ds-data">
                    {item.remoteAddress ? `${item.remoteAddress}:${item.remotePort}` : '—'}
                  </td>
                  <td className="sm-table__col--state">{item.state ?? '—'}</td>
                  <td className="sm-table__col--proc">
                    <span className="sm-probe__proc" title={processName}>
                      {processName}
                      <span className="sm-probe__pid ds-data">PID {item.pid}</span>
                    </span>
                  </td>
                  <td className="sm-table__col--act">
                    {canClose && (
                      <Button variant="ghost" size="small" onClick={() => void handleClose(item)}>
                        断开
                      </Button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="sm-probe__hint">
        共 {connections?.length ?? 0} 个连接（TCP/UDP · IPv4/IPv6），每 3 秒自动刷新；断开连接通常需要管理员权限。
      </p>
    </div>
  )
}

export default ConnectionsPage

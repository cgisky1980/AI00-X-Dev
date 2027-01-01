import React, { useState } from 'react'
import { Activity, Gauge, ListTree, Network, Pause, Play, RefreshCw, Server } from 'lucide-react'
import { Button } from '@/component-library'
import { ConnectionsPage } from '@/tools/system-manager/ConnectionsPage'
import { PerformancePage } from '@/tools/system-manager/PerformancePage'
import { ProcessesPage } from '@/tools/system-manager/ProcessesPage'
import { ServicesPage } from '@/tools/system-manager/ServicesPage'
import { formatUptime } from '@/tools/system-manager/sysmonApi'
import { useSysmonSnapshot } from '@/tools/system-manager/useSysmonSnapshot'
import './SystemManagerWindowApp.scss'

type PageKey = 'processes' | 'performance' | 'connections' | 'services'

const NAV_ITEMS: Array<{ key: PageKey; label: string; icon: React.ReactNode }> = [
  { key: 'processes', label: '进程', icon: <ListTree aria-hidden="true" /> },
  { key: 'performance', label: '性能', icon: <Gauge aria-hidden="true" /> },
  { key: 'connections', label: '连接', icon: <Network aria-hidden="true" /> },
  { key: 'services', label: '服务与启动', icon: <Server aria-hidden="true" /> },
]

const PAGE_TITLES: Record<PageKey, string> = {
  processes: '进程',
  performance: '性能',
  connections: '连接与端口',
  services: '服务与启动项',
}

/**
 * 系统管理器窗口根组件（参考 Argus 的功能与信息架构，独立实现）。
 * 窗口 label = system-manager；数据来自 Rust `sysmon` 模块的 1s 快照。
 */
const SystemManagerWindowApp: React.FC = () => {
  const [page, setPage] = useState<PageKey>('processes')
  const { snapshot, history, error, paused, setPaused, refresh } = useSysmonSnapshot()
  const perf = snapshot?.perf

  return (
    <div className="sm-app">
      <aside className="sm-nav">
        <div className="sm-nav__brand">
          <Activity aria-hidden="true" className="sm-nav__brand-icon" />
          <span>系统管理器</span>
        </div>
        <nav className="sm-nav__list" aria-label="页面">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`sm-nav__item${page === item.key ? ' sm-nav__item--active' : ''}`}
              aria-current={page === item.key ? 'page' : undefined}
              onClick={() => setPage(item.key)}
            >
              <span className="sm-nav__icon">{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sm-nav__foot">
          <span className="ds-data">{perf ? `${perf.processCount} 个进程` : '采集中…'}</span>
          <span className="ds-data">
            {perf ? `运行 ${formatUptime(snapshot?.uptimeSecs ?? 0)}` : ''}
          </span>
        </div>
      </aside>
      <main className="sm-main">
        <header className="sm-topbar">
          <h2 className="sm-topbar__title">{PAGE_TITLES[page]}</h2>
          <div className="sm-topbar__spacer" />
          {error && <span className="sm-topbar__error">采集失败：{error}</span>}
          <Button variant="ghost" size="small" onClick={() => setPaused(!paused)}>
            {paused ? (
              <Play aria-hidden="true" className="sm-topbar__icon" />
            ) : (
              <Pause aria-hidden="true" className="sm-topbar__icon" />
            )}
            {paused ? '继续' : '暂停'}
          </Button>
          <Button variant="ghost" size="small" onClick={refresh}>
            <RefreshCw aria-hidden="true" className="sm-topbar__icon" />
            刷新
          </Button>
        </header>
        <div className="sm-content">
          {page === 'processes' && (
            <ProcessesPage snapshot={snapshot} history={history} onRefresh={refresh} />
          )}
          {page === 'performance' && <PerformancePage snapshot={snapshot} history={history} />}
          {page === 'connections' && <ConnectionsPage snapshot={snapshot} />}
          {page === 'services' && <ServicesPage />}
        </div>
      </main>
    </div>
  )
}

export default SystemManagerWindowApp

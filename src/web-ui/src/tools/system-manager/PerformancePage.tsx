import React, { useMemo } from 'react'
import { MiniChart } from './MiniChart'
import { formatBytes, formatPercent, formatRate, formatUptime, type SysmonSnapshot } from './sysmonApi'
import type { SysmonHistoryPoint } from './useSysmonSnapshot'
import './PerformancePage.scss'

interface PerformancePageProps {
  snapshot: SysmonSnapshot | null
  history: SysmonHistoryPoint[]
}

export const PerformancePage: React.FC<PerformancePageProps> = ({ snapshot, history }) => {
  const perf = snapshot?.perf
  const series = useMemo(
    () => ({
      cpu: history.map((point) => point.cpu),
      mem: history.map((point) => point.mem),
      diskRead: history.map((point) => point.diskRead),
      diskWrite: history.map((point) => point.diskWrite),
      netRx: history.map((point) => point.netRx),
      netTx: history.map((point) => point.netTx),
      gpu: history.map((point) => point.gpu),
    }),
    [history]
  )

  const memUsage =
    perf && perf.memTotalBytes > 0 ? (perf.memUsedBytes / perf.memTotalBytes) * 100 : 0
  const freqGhz = perf?.cpuFreqMhz != null ? (perf.cpuFreqMhz / 1000).toFixed(2) : '--'
  const gpuMemText =
    perf?.gpuMemUsedBytes != null
      ? `${formatBytes(perf.gpuMemUsedBytes)}${perf.gpuMemTotalBytes != null ? ` / ${formatBytes(perf.gpuMemTotalBytes)}` : ''}`
      : null

  return (
    <div className="sm-perf">
      <section className="sm-card sm-card--wide">
        <div className="sm-card__head">
          <div>
            <h3 className="sm-card__title">CPU</h3>
            <p className="sm-card__meta">
              {perf?.cpuCount ?? '--'} 个逻辑处理器 · 频率 {freqGhz} GHz
            </p>
          </div>
          <span className="sm-card__value">{formatPercent(perf?.cpuUsage ?? 0, 1)}</span>
        </div>
        <MiniChart
          series={[{ values: series.cpu, tone: 'accent' }]}
          fixedMax={100}
          fill
          className="sm-chart--large"
        />
        <div className="sm-cores">
          {(perf?.perCore ?? []).map((usage, core) => (
            <div key={core} className="sm-core">
              <span className="sm-core__label ds-data">CPU {core}</span>
              <div className="sm-core__track">
                <span
                  className="sm-core__bar"
                  style={{ width: `${Math.max(0, Math.min(100, usage))}%` }}
                />
              </div>
              <span className="sm-core__value ds-data">{formatPercent(usage)}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="sm-card">
        <div className="sm-card__head">
          <div>
            <h3 className="sm-card__title">内存</h3>
            <p className="sm-card__meta">
              {formatBytes(perf?.memUsedBytes ?? 0)} / {formatBytes(perf?.memTotalBytes ?? 0)}
            </p>
          </div>
          <span className="sm-card__value">{formatPercent(memUsage, 1)}</span>
        </div>
        <MiniChart series={[{ values: series.mem, tone: 'info' }]} fixedMax={100} fill className="sm-chart--medium" />
      </section>

      <section className="sm-card">
        <div className="sm-card__head">
          <div>
            <h3 className="sm-card__title">磁盘</h3>
            <p className="sm-card__meta">
              读 {formatRate(perf?.diskReadBytesPerSec ?? 0)} · 写 {formatRate(perf?.diskWriteBytesPerSec ?? 0)}
            </p>
          </div>
        </div>
        <MiniChart
          series={[
            { values: series.diskRead, tone: 'info' },
            { values: series.diskWrite, tone: 'warning' },
          ]}
          className="sm-chart--medium"
        />
      </section>

      <section className="sm-card">
        <div className="sm-card__head">
          <div>
            <h3 className="sm-card__title">网络</h3>
            <p className="sm-card__meta">
              下行 {formatRate(perf?.netRxBytesPerSec ?? 0)} · 上行 {formatRate(perf?.netTxBytesPerSec ?? 0)}
            </p>
          </div>
        </div>
        <MiniChart
          series={[
            { values: series.netRx, tone: 'success' },
            { values: series.netTx, tone: 'accent' },
          ]}
          className="sm-chart--medium"
        />
      </section>

      <section className="sm-card">
        <div className="sm-card__head">
          <div>
            <h3 className="sm-card__title">GPU</h3>
            <p className="sm-card__meta">{gpuMemText ? `显存 ${gpuMemText}` : '显存 --'}</p>
          </div>
          <span className="sm-card__value">
            {perf?.gpuUsage != null ? formatPercent(perf.gpuUsage) : '--'}
          </span>
        </div>
        <MiniChart series={[{ values: series.gpu, tone: 'error' }]} fixedMax={100} fill className="sm-chart--medium" />
      </section>

      <footer className="sm-perf__footer">
        <span>运行时间 {formatUptime(snapshot?.uptimeSecs ?? 0)}</span>
        <span>进程 {perf?.processCount ?? '--'}</span>
        <span>数据每秒刷新，曲线为最近 90 秒</span>
      </footer>
    </div>
  )
}

export default PerformancePage

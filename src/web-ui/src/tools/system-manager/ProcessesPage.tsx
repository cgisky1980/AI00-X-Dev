import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, RefreshCw, Search, X } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@ai00-x/design-system/react'
import { Button, Modal, confirmDialog, toastError, toastSuccess } from '@/component-library'
import { MiniChart } from './MiniChart'
import { SysIcon } from './SysIcon'
import {
  PRIORITY_OPTIONS,
  formatBytes,
  formatPercent,
  formatRate,
  processKey,
  statusLabel,
  sysmonApi,
  type SysmonPriority,
  type SysmonProcess,
  type SysmonSnapshot,
} from './sysmonApi'
import type { SysmonHistoryPoint } from './useSysmonSnapshot'
import './ProcessesPage.scss'

type ViewMode = 'flat' | 'app' | 'tree'
type SortKey = 'name' | 'pid' | 'cpu' | 'memory' | 'user' | 'status'
type SortDir = 'asc' | 'desc'

interface DisplayRow {
  kind: 'process' | 'group'
  key: string
  name: string
  iconPath: string | null
  process?: SysmonProcess
  groupKey?: string
  depth: number
  cpu: number
  memory: number
  pid?: number
  status?: string
  user?: string | null
  is32bit?: boolean | null
  isHung?: boolean
  childCount?: number
  expanded?: boolean
}

const COLUMNS: Array<{ key: SortKey | null; label: string; className: string }> = [
  { key: null, label: '', className: 'sm-table__col--check' },
  { key: 'name', label: '名称', className: 'sm-table__col--name' },
  { key: 'pid', label: 'PID', className: 'sm-table__col--pid' },
  { key: 'status', label: '状态', className: 'sm-table__col--status' },
  { key: 'cpu', label: 'CPU', className: 'sm-table__col--num' },
  { key: 'memory', label: '内存', className: 'sm-table__col--num' },
  { key: 'user', label: '用户', className: 'sm-table__col--user' },
]

interface ProcessesPageProps {
  snapshot: SysmonSnapshot | null
  history: SysmonHistoryPoint[]
  onRefresh: () => void
}

export const ProcessesPage: React.FC<ProcessesPageProps> = ({ snapshot, history, onRefresh }) => {
  const [viewMode, setViewMode] = useState<ViewMode>('flat')
  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('cpu')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())
  const [priorityOpen, setPriorityOpen] = useState(false)
  const [priorityTargets, setPriorityTargets] = useState<SysmonProcess[]>([])
  const [priorityValue, setPriorityValue] = useState<SysmonPriority>('normal')
  const [affinityOpen, setAffinityOpen] = useState(false)
  const [affinityTargets, setAffinityTargets] = useState<SysmonProcess[]>([])
  const [affinityBits, setAffinityBits] = useState<bigint>(0n)

  const processes = useMemo(() => snapshot?.processes ?? [], [snapshot])
  const perf = snapshot?.perf

  // 清理已退出进程的选中项
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev
      const alive = new Set(processes.map(processKey))
      let changed = false
      const next = new Set<string>()
      for (const key of prev) {
        if (alive.has(key)) next.add(key)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [processes])

  const selectedProcesses = useMemo(
    () => processes.filter((item) => selected.has(processKey(item))),
    [processes, selected]
  )

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return processes
    return processes.filter((item) => {
      return (
        item.name.toLowerCase().includes(keyword) ||
        String(item.pid).includes(keyword) ||
        (item.exePath ?? '').toLowerCase().includes(keyword) ||
        (item.user ?? '').toLowerCase().includes(keyword) ||
        item.status.includes(keyword) ||
        statusLabel(item.status).includes(keyword)
      )
    })
  }, [processes, query])

  const compareProcess = useCallback(
    (a: SysmonProcess, b: SysmonProcess): number => {
      let diff = 0
      switch (sortKey) {
        case 'name':
          diff = a.name.localeCompare(b.name)
          break
        case 'pid':
          diff = a.pid - b.pid
          break
        case 'cpu':
          diff = a.cpuPercent - b.cpuPercent
          break
        case 'memory':
          diff = a.memoryBytes - b.memoryBytes
          break
        case 'user':
          diff = (a.user ?? '').localeCompare(b.user ?? '')
          break
        case 'status':
          diff = statusLabel(a.status).localeCompare(statusLabel(b.status))
          break
      }
      return diff * (sortDir === 'asc' ? 1 : -1)
    },
    [sortKey, sortDir]
  )

  const toProcessRow = useCallback(
    (item: SysmonProcess, depth: number): DisplayRow => ({
      kind: 'process',
      key: processKey(item),
      name: item.name,
      iconPath: item.exePath,
      process: item,
      depth,
      cpu: item.cpuPercent,
      memory: item.memoryBytes,
      pid: item.pid,
      status: item.status,
      user: item.user,
      is32bit: item.is32bit,
      isHung: item.isHung,
    }),
    []
  )

  const rows = useMemo<DisplayRow[]>(() => {
    const dir = sortDir === 'asc' ? 1 : -1
    if (viewMode === 'flat') {
      return filtered
        .slice()
        .sort(compareProcess)
        .map((item) => toProcessRow(item, 0))
    }
    if (viewMode === 'tree') {
      const byPid = new Map<number, SysmonProcess>()
      for (const item of filtered) byPid.set(item.pid, item)
      const children = new Map<number, SysmonProcess[]>()
      const roots: SysmonProcess[] = []
      for (const item of filtered) {
        const parent = item.parentPid != null ? byPid.get(item.parentPid) : undefined
        if (parent && parent.pid !== item.pid) {
          const list = children.get(parent.pid) ?? []
          list.push(item)
          children.set(parent.pid, list)
        } else {
          roots.push(item)
        }
      }
      const output: DisplayRow[] = []
      const visited = new Set<number>()
      const walk = (list: SysmonProcess[], depth: number) => {
        list
          .slice()
          .sort(compareProcess)
          .forEach((item) => {
            if (visited.has(item.pid)) return
            visited.add(item.pid)
            output.push(toProcessRow(item, depth))
            const kids = children.get(item.pid)
            if (kids && kids.length > 0) walk(kids, depth + 1)
          })
      }
      walk(roots, 0)
      const remaining = filtered.filter((item) => !visited.has(item.pid))
      if (remaining.length > 0) walk(remaining, 0)
      return output
    }
    // 按应用聚合：组行 + 展开后的子进程行
    const grouped = new Map<string, SysmonProcess[]>()
    for (const item of filtered) {
      const groupKey = (item.exePath ?? item.name).toLowerCase()
      const list = grouped.get(groupKey) ?? []
      list.push(item)
      grouped.set(groupKey, list)
    }
    const entries = [...grouped.entries()].map(([groupKey, list]) => {
      const sorted = list.slice().sort(compareProcess)
      return {
        groupKey,
        sorted,
        first: sorted[0],
        totalCpu: list.reduce((sum, item) => sum + item.cpuPercent, 0),
        totalMemory: list.reduce((sum, item) => sum + item.memoryBytes, 0),
      }
    })
    entries.sort((a, b) => {
      switch (sortKey) {
        case 'name':
          return a.first.name.localeCompare(b.first.name) * dir
        case 'pid':
          return (a.first.pid - b.first.pid) * dir
        case 'memory':
          return (a.totalMemory - b.totalMemory) * dir
        case 'cpu':
        default:
          return (a.totalCpu - b.totalCpu) * dir
      }
    })
    const output: DisplayRow[] = []
    for (const entry of entries) {
      const groupKey = `group:${entry.groupKey}`
      const expanded = expandedGroups.has(groupKey)
      output.push({
        kind: 'group',
        key: groupKey,
        name: entry.first.name,
        iconPath: entry.first.exePath,
        groupKey,
        depth: 0,
        cpu: entry.totalCpu,
        memory: entry.totalMemory,
        childCount: entry.sorted.length,
        expanded,
      })
      if (expanded) {
        for (const item of entry.sorted) output.push(toProcessRow(item, 1))
      }
    }
    return output
  }, [filtered, viewMode, compareProcess, toProcessRow, expandedGroups, sortDir, sortKey])

  const visibleProcessKeys = useMemo(
    () => rows.filter((row) => row.kind === 'process' && row.process).map((row) => row.key),
    [rows]
  )
  const allVisibleSelected =
    visibleProcessKeys.length > 0 && visibleProcessKeys.every((key) => selected.has(key))

  const toggleSelect = useCallback((key: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const toggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      if (visibleProcessKeys.length === 0) return prev
      const allSelected = visibleProcessKeys.every((key) => prev.has(key))
      if (allSelected) {
        const next = new Set(prev)
        for (const key of visibleProcessKeys) next.delete(key)
        return next
      }
      const next = new Set(prev)
      for (const key of visibleProcessKeys) next.add(key)
      return next
    })
  }, [visibleProcessKeys])

  const toggleGroup = useCallback((groupKey: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }, [])

  const handleSort = useCallback((key: SortKey) => {
    setSortKey((prevKey) => {
      if (prevKey === key) {
        setSortDir((prevDir) => (prevDir === 'asc' ? 'desc' : 'asc'))
        return prevKey
      }
      setSortDir(key === 'name' || key === 'user' || key === 'status' ? 'asc' : 'desc')
      return key
    })
  }, [])

  const handleKill = useCallback(
    async (targets: SysmonProcess[], tree: boolean) => {
      if (targets.length === 0) return
      const title = tree ? '结束进程树' : '结束进程'
      const names = targets
        .slice(0, 3)
        .map((item) => `${item.name}（PID ${item.pid}）`)
        .join('、')
      const suffix = targets.length > 3 ? ` 等 ${targets.length} 个进程` : ''
      const ok = await confirmDialog({
        title,
        message: `确定要结束 ${names}${suffix} 吗？未保存的数据将会丢失。`,
        type: 'warning',
        confirmText: tree ? '结束进程树' : '结束进程',
        confirmDanger: true,
      })
      if (!ok) return
      let killedTotal = 0
      const errors: string[] = []
      for (const target of targets) {
        try {
          const killed = await sysmonApi.killProcess(target.pid, target.startTimeSecs, tree)
          killedTotal += killed.length
        } catch (error) {
          errors.push(String(error))
        }
      }
      if (killedTotal > 0) {
        toastSuccess(`已结束 ${killedTotal} 个进程`)
        setSelected(new Set())
      }
      if (errors.length > 0) {
        toastError(errors[0])
      }
      onRefresh()
    },
    [onRefresh]
  )

  const openPriority = useCallback((targets: SysmonProcess[]) => {
    if (targets.length === 0) return
    setPriorityTargets(targets)
    setPriorityValue('normal')
    setPriorityOpen(true)
  }, [])

  const applyPriority = useCallback(async () => {
    const targets = priorityTargets
    setPriorityOpen(false)
    let failures = 0
    for (const target of targets) {
      try {
        await sysmonApi.setPriority(target.pid, target.startTimeSecs, priorityValue)
      } catch (error) {
        failures += 1
        if (failures === 1) toastError(String(error))
      }
    }
    if (failures < targets.length) {
      toastSuccess(`已设置 ${targets.length - failures} 个进程的优先级`)
    }
    onRefresh()
  }, [onRefresh, priorityTargets, priorityValue])

  const openAffinity = useCallback(
    async (targets: SysmonProcess[]) => {
      if (targets.length === 0) return
      const cores = Math.max(1, perf?.cpuCount ?? 1)
      const allMask = (1n << BigInt(cores)) - 1n
      const first = targets[0]
      let mask = allMask
      try {
        const current = await sysmonApi.getAffinity(first.pid, first.startTimeSecs)
        if (typeof current === 'number' && current > 0) {
          mask = BigInt(current) & allMask
        }
      } catch {
        // 读取失败时以全部核心为初始值
      }
      setAffinityTargets(targets)
      setAffinityBits(mask)
      setAffinityOpen(true)
    },
    [perf?.cpuCount]
  )

  const toggleAffinityCore = useCallback((core: number) => {
    setAffinityBits((prev) => prev ^ (1n << BigInt(core)))
  }, [])

  const applyAffinity = useCallback(async () => {
    const targets = affinityTargets
    if (affinityBits === 0n) {
      toastError('至少选择一个 CPU 核心')
      return
    }
    const mask = Number(affinityBits)
    setAffinityOpen(false)
    let failures = 0
    for (const target of targets) {
      try {
        await sysmonApi.setAffinity(target.pid, target.startTimeSecs, mask)
      } catch (error) {
        failures += 1
        if (failures === 1) toastError(String(error))
      }
    }
    if (failures < targets.length) {
      toastSuccess(`已设置 ${targets.length - failures} 个进程的 CPU 亲和性`)
    }
    onRefresh()
  }, [affinityBits, affinityTargets, onRefresh])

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

  const coreCount = Math.min(64, Math.max(1, perf?.cpuCount ?? 1))

  return (
    <div className="sm-processes">
      <div className="sm-metrics">
        <div className="sm-metric">
          <div className="sm-metric__head">
            <span className="sm-metric__label">CPU</span>
            <span className="sm-metric__value">{formatPercent(perf?.cpuUsage ?? 0, 1)}</span>
          </div>
          <MiniChart series={[{ values: series.cpu, tone: 'accent' }]} fixedMax={100} fill />
        </div>
        <div className="sm-metric">
          <div className="sm-metric__head">
            <span className="sm-metric__label">内存</span>
            <span className="sm-metric__value">{formatPercent(series.mem[series.mem.length - 1] ?? 0)}</span>
          </div>
          <MiniChart series={[{ values: series.mem, tone: 'info' }]} fixedMax={100} fill />
        </div>
        <div className="sm-metric">
          <div className="sm-metric__head">
            <span className="sm-metric__label">磁盘</span>
            <span className="sm-metric__value">
              {formatRate((perf?.diskReadBytesPerSec ?? 0) + (perf?.diskWriteBytesPerSec ?? 0))}
            </span>
          </div>
          <MiniChart
            series={[
              { values: series.diskRead, tone: 'info' },
              { values: series.diskWrite, tone: 'warning' },
            ]}
          />
        </div>
        <div className="sm-metric">
          <div className="sm-metric__head">
            <span className="sm-metric__label">网络</span>
            <span className="sm-metric__value">
              {formatRate((perf?.netRxBytesPerSec ?? 0) + (perf?.netTxBytesPerSec ?? 0))}
            </span>
          </div>
          <MiniChart
            series={[
              { values: series.netRx, tone: 'success' },
              { values: series.netTx, tone: 'accent' },
            ]}
          />
        </div>
        <div className="sm-metric">
          <div className="sm-metric__head">
            <span className="sm-metric__label">GPU</span>
            <span className="sm-metric__value">
              {perf?.gpuUsage != null ? formatPercent(perf.gpuUsage) : '--'}
            </span>
          </div>
          <MiniChart series={[{ values: series.gpu, tone: 'error' }]} fixedMax={100} fill />
        </div>
      </div>

      <div className="sm-toolbar">
        <div className="sm-segmented" role="tablist" aria-label="进程视图">
          {(
            [
              ['flat', '列表'],
              ['app', '按应用'],
              ['tree', '进程树'],
            ] as Array<[ViewMode, string]>
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={viewMode === mode}
              className={`sm-segmented__item${viewMode === mode ? ' sm-segmented__item--active' : ''}`}
              onClick={() => setViewMode(mode)}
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
            placeholder="搜索名称、PID、路径、用户…"
            spellCheck={false}
          />
          {query && (
            <button type="button" className="sm-search__clear" onClick={() => setQuery('')} aria-label="清空搜索">
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="sm-toolbar__spacer" />
        {selectedProcesses.length > 0 && (
          <span className="sm-toolbar__count">已选 {selectedProcesses.length}</span>
        )}
        <Button
          variant="secondary"
          size="small"
          disabled={selectedProcesses.length === 0}
          onClick={() => openPriority(selectedProcesses)}
        >
          优先级
        </Button>
        <Button
          variant="secondary"
          size="small"
          disabled={selectedProcesses.length === 0}
          onClick={() => void openAffinity(selectedProcesses)}
        >
          亲和性
        </Button>
        <Button
          variant="danger"
          size="small"
          disabled={selectedProcesses.length === 0}
          onClick={() => void handleKill(selectedProcesses, false)}
        >
          结束进程
        </Button>
        <Button variant="ghost" size="small" onClick={onRefresh} aria-label="刷新">
          <RefreshCw aria-hidden="true" className="sm-toolbar__icon" />
        </Button>
      </div>

      <div className="sm-table-wrap">
        <table className="sm-table">
          <thead>
            <tr>
              {COLUMNS.map((column) => (
                <th key={column.label || 'check'} className={column.className}>
                  {column.key === null ? (
                    <input
                      type="checkbox"
                      className="sm-check"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAll}
                      aria-label="全选"
                    />
                  ) : (
                    <button
                      type="button"
                      className={`sm-table__sort${sortKey === column.key ? ' sm-table__sort--active' : ''}`}
                      onClick={() => handleSort(column.key as SortKey)}
                    >
                      {column.label}
                      {sortKey === column.key && (
                        <span className="sm-table__sort-arrow" aria-hidden="true">
                          {sortDir === 'asc' ? '▲' : '▼'}
                        </span>
                      )}
                    </button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {snapshot === null && (
              <tr>
                <td colSpan={COLUMNS.length} className="sm-table__empty">
                  正在采集系统数据…
                </td>
              </tr>
            )}
            {snapshot !== null && rows.length === 0 && (
              <tr>
                <td colSpan={COLUMNS.length} className="sm-table__empty">
                  没有匹配的进程
                </td>
              </tr>
            )}
            {rows.map((row) => {
              if (row.kind === 'group') {
                return (
                  <tr
                    key={row.key}
                    className="sm-table__row sm-table__row--group"
                    onClick={() => row.groupKey && toggleGroup(row.groupKey)}
                  >
                    <td className="sm-table__col--check" />
                    <td className="sm-table__col--name">
                      <span className="sm-table__name">
                        <button
                          type="button"
                          className="sm-table__expander"
                          aria-label={row.expanded ? '折叠' : '展开'}
                          onClick={(event) => {
                            event.stopPropagation()
                            if (row.groupKey) toggleGroup(row.groupKey)
                          }}
                        >
                          {row.expanded ? (
                            <ChevronDown aria-hidden="true" />
                          ) : (
                            <ChevronRight aria-hidden="true" />
                          )}
                        </button>
                        <SysIcon path={row.iconPath} name={row.name} className="sm-table__icon" />
                        <span className="sm-table__process-name">{row.name}</span>
                        <span className="sm-badge">{row.childCount} 个进程</span>
                      </span>
                    </td>
                    <td className="sm-table__col--pid">—</td>
                    <td className="sm-table__col--status">—</td>
                    <td className="sm-table__col--num ds-data">{formatPercent(row.cpu, 1)}</td>
                    <td className="sm-table__col--num ds-data">{formatBytes(row.memory)}</td>
                    <td className="sm-table__col--user">—</td>
                  </tr>
                )
              }
              const item = row.process
              if (!item) return null
              const checked = selected.has(row.key)
              const menuRow = (
                <tr
                  className={`sm-table__row${checked ? ' sm-table__row--selected' : ''}`}
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest('.sm-table__check-cell')) return
                    toggleSelect(row.key)
                  }}
                >
                  <td className="sm-table__col--check sm-table__check-cell">
                    <input
                      type="checkbox"
                      className="sm-check"
                      checked={checked}
                      onChange={() => toggleSelect(row.key)}
                      onClick={(event) => event.stopPropagation()}
                      aria-label={`选择 ${item.name}`}
                    />
                  </td>
                  <td className="sm-table__col--name">
                    <span
                      className="sm-table__name"
                      style={{ paddingLeft: `calc(var(--size-gap-2) * ${row.depth})` }}
                    >
                      <SysIcon path={row.iconPath} name={row.name} className="sm-table__icon" />
                      <span className="sm-table__process-name" title={item.exePath ?? item.name}>
                        {item.name}
                      </span>
                      {item.isHung && <span className="sm-badge sm-badge--warn">未响应</span>}
                      {item.is32bit === true && <span className="sm-badge">32 位</span>}
                    </span>
                  </td>
                  <td className="sm-table__col--pid ds-data">{item.pid}</td>
                  <td className="sm-table__col--status">{statusLabel(item.status)}</td>
                  <td className="sm-table__col--num ds-data">{formatPercent(item.cpuPercent, 1)}</td>
                  <td className="sm-table__col--num ds-data">{formatBytes(item.memoryBytes)}</td>
                  <td className="sm-table__col--user" title={item.user ?? ''}>
                    {item.user ?? '—'}
                  </td>
                </tr>
              )
              return (
                <ContextMenu key={row.key}>
                  <ContextMenuTrigger asChild>{menuRow}</ContextMenuTrigger>
                  <ContextMenuContent className="sm-menu">
                    <ContextMenuItem onSelect={() => void handleKill([item], false)}>
                      结束进程
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => void handleKill([item], true)}>
                      结束进程树
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => openPriority([item])}>
                      设置优先级…
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => void openAffinity([item])}>
                      设置 CPU 亲和性…
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              )
            })}
          </tbody>
        </table>
      </div>

      <Modal
        isOpen={priorityOpen}
        onClose={() => setPriorityOpen(false)}
        title="设置优先级"
        size="small"
      >
        <div className="sm-dialog">
          <p className="sm-dialog__hint">
            将为选中的 {priorityTargets.length} 个进程设置优先级（可能需要管理员权限）。
          </p>
          <select
            className="sm-select"
            value={priorityValue}
            onChange={(event) => setPriorityValue(event.target.value as SysmonPriority)}
          >
            {PRIORITY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <div className="sm-dialog__actions">
            <Button variant="ghost" size="small" onClick={() => setPriorityOpen(false)}>
              取消
            </Button>
            <Button variant="primary" size="small" onClick={() => void applyPriority()}>
              应用
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={affinityOpen}
        onClose={() => setAffinityOpen(false)}
        title="设置 CPU 亲和性"
        size="small"
      >
        <div className="sm-dialog">
          <p className="sm-dialog__hint">
            选择允许 {affinityTargets[0]?.name ?? '进程'} 使用的 CPU 核心
            {affinityTargets.length > 1 ? `（同时应用到选中的 ${affinityTargets.length} 个进程）` : ''}。
          </p>
          <div className="sm-affinity-grid">
            {Array.from({ length: coreCount }, (_, core) => {
              const checked = (affinityBits & (1n << BigInt(core))) !== 0n
              return (
                <label key={core} className={`sm-affinity-core${checked ? ' sm-affinity-core--on' : ''}`}>
                  <input
                    type="checkbox"
                    className="sm-check"
                    checked={checked}
                    onChange={() => toggleAffinityCore(core)}
                  />
                  <span>CPU {core}</span>
                </label>
              )
            })}
          </div>
          <div className="sm-dialog__actions">
            <Button
              variant="ghost"
              size="small"
              onClick={() => setAffinityBits((1n << BigInt(coreCount)) - 1n)}
            >
              全选
            </Button>
            <div className="sm-toolbar__spacer" />
            <Button variant="ghost" size="small" onClick={() => setAffinityOpen(false)}>
              取消
            </Button>
            <Button variant="primary" size="small" onClick={() => void applyAffinity()}>
              应用
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}

export default ProcessesPage

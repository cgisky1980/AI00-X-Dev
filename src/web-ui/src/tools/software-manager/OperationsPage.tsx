import React from 'react'
import { useI18n } from '@/infrastructure/i18n/hooks/useI18n'
import type { OperationRecord } from './pkgmgrApi'
import './OperationsPage.scss'

interface OperationsPageProps {
  records: OperationRecord[]
}

function formatTime(ms: number | null): string {
  if (!ms) return '—'
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 卸载操作记录页（最近的卸载结果与命令/错误信息）。 */
export const OperationsPage: React.FC<OperationsPageProps> = ({ records }) => {
  const { t } = useI18n('software')

  if (records.length === 0) {
    return (
      <div className="sw-ops">
        <div className="sw-state">
          <span className="sw-state__title">{t('operations.empty')}</span>
        </div>
      </div>
    )
  }

  const rows = [...records].reverse()

  return (
    <div className="sw-ops">
      <div className="sw-table-wrap">
        <table className="sw-table sw-ops__table">
          <thead>
            <tr>
              <th className="sw-ops__col--time">{t('operations.column.time')}</th>
              <th className="sw-ops__col--package">{t('operations.column.package')}</th>
              <th className="sw-ops__col--status">{t('operations.column.status')}</th>
              <th className="sw-ops__col--code">{t('operations.column.exitCode')}</th>
              <th className="sw-ops__col--command">{t('operations.column.command')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((record, index) => (
              <tr
                key={`${record.opId}-${record.packageId}-${record.startedAtMs}-${index}`}
                className="sw-table__row"
              >
                <td className="sw-ops__col--time">
                  {formatTime(record.finishedAtMs ?? record.startedAtMs)}
                </td>
                <td className="sw-ops__col--package" title={record.packageId}>
                  {record.packageName || record.packageId}
                </td>
                <td className="sw-ops__col--status">
                  <span
                    className={`sw-badge${
                      record.phase === 'failed'
                        ? ' sw-badge--error'
                        : record.phase === 'succeeded'
                          ? ' sw-badge--ok'
                          : ''
                    }`}
                    title={record.error ?? undefined}
                  >
                    {t(`operations.phase.${record.phase}`)}
                  </span>
                </td>
                <td className="sw-ops__col--code">{record.exitCode ?? '—'}</td>
                <td
                  className="sw-ops__col--command"
                  title={record.error ?? record.commandPreview ?? undefined}
                >
                  {record.error ?? record.commandPreview ?? '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

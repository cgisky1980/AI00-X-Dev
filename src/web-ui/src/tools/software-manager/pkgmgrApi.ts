import { invoke } from '@tauri-apps/api/core'

/** 软件源后端可用性（与 Rust `pkgmgr::types::BackendInfo` 对应）。 */
export interface BackendInfo {
  id: string
  label: string
  available: boolean
  version: string | null
  detail: string | null
}

/** 已安装软件条目（与 Rust `pkgmgr::types::InstalledPackage` 对应）。 */
export interface InstalledPackage {
  id: string
  name: string
  publisher: string | null
  version: string | null
  installDate: string | null
  sizeBytes: number | null
  source: string
  scope: string
  installLocation: string | null
  iconPath: string | null
  wingetId: string | null
  availableVersion: string | null
  uninstallKind: string
  uninstallPreview: string | null
  canUninstall: boolean
  protected: boolean
  /** 注册表残留：卸载程序文件已不存在，可清理注册表项。 */
  stale: boolean
}

export interface InstalledListResponse {
  packages: InstalledPackage[]
  backends: BackendInfo[]
  warnings: string[]
}

export type UninstallMode = 'silent' | 'interactive'

export interface OperationEvent {
  opId: string
  packageId: string
  packageName: string
  /** queued | running | succeeded | failed | cancelled | finished */
  phase: string
  exitCode: number | null
  error: string | null
  commandPreview: string | null
  timestampMs: number
}

export interface OperationRecord {
  opId: string
  packageId: string
  packageName: string
  phase: string
  exitCode: number | null
  error: string | null
  commandPreview: string | null
  startedAtMs: number
  finishedAtMs: number | null
}

export const PKGMGR_OPERATION_EVENT = 'pkgmgr://operation'

/** 卸载方式 → i18n 文案 key（software 命名空间）。 */
export const UNINSTALL_LABEL_KEY: Record<string, string> = {
  winget: 'installed.uninstallKind.winget',
  'registry-quiet': 'installed.uninstallKind.registryQuiet',
  registry: 'installed.uninstallKind.registry',
  none: 'installed.uninstallKind.none',
}

export const pkgmgrApi = {
  listInstalled: (refresh = false) =>
    invoke<InstalledListResponse>('pkgmgr_list_installed', { request: { refresh } }),
  backends: () => invoke<BackendInfo[]>('pkgmgr_backends'),
  uninstall: (packageIds: string[], mode: UninstallMode) =>
    invoke<{ opId: string }>('pkgmgr_uninstall', { request: { packageIds, mode } }),
  operationLog: () => invoke<OperationRecord[]>('pkgmgr_operation_log'),
  cancelOperation: (opId: string) =>
    invoke<void>('pkgmgr_cancel_operation', { request: { opId } }),
  cleanupRegistry: (packageId: string) =>
    invoke<void>('pkgmgr_cleanup_registry', { request: { packageId } }),
}

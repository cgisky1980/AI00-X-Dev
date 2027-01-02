import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import {
  audioDir,
  desktopDir,
  documentDir,
  downloadDir,
  homeDir,
  pictureDir,
  videoDir,
} from '@tauri-apps/api/path';
import type {
  ConflictItem,
  FbBatchRenameResponse,
  FbDrive,
  FbFolderSize,
  FbIndexProgress,
  FbIndexSearchResponse,
  FbIndexStatus,
  FbListDirResponse,
  FbRecycleItem,
  FbRecycleOutcome,
  FbProperties,
  OpDone,
  OpProgress,
  FbSearchResult,
  QuickLookProbe,
  SortKey,
  SortOrder,
} from './types';

export interface ListDirRequest {
  path: string;
  includeHidden?: boolean;
  sortBy?: SortKey;
  sortOrder?: SortOrder;
  offset?: number;
  limit?: number;
}

export interface TransferRequest {
  op: 'copy' | 'move';
  sources: string[];
  targetDir: string;
  decisions?: Record<string, 'replace' | 'skip' | 'rename'>;
  defaultConflict?: 'replace' | 'skip' | 'rename';
}

export interface DeleteRequest {
  paths: string[];
  permanent: boolean;
}

export const fbApi = {
  listDir: (request: ListDirRequest) =>
    invoke<FbListDirResponse>('fb_list_dir', { request }),
  drives: () => invoke<FbDrive[]>('fb_drives'),
  createDir: (parent: string, name: string) =>
    invoke<string>('fb_create_dir', { request: { parent, name } }),
  createFile: (parent: string, name: string, content?: string) =>
    invoke<string>('fb_create_file', { request: { parent, name, content } }),
  rename: (path: string, newName: string) =>
    invoke<string>('fb_rename', { request: { path, newName } }),
  batchRename: (items: { from: string; toName: string }[], skipConflicts: boolean) =>
    invoke<FbBatchRenameResponse>('fb_batch_rename', { request: { items, skipConflicts } }),
  checkConflicts: (sources: string[], targetDir: string) =>
    invoke<ConflictItem[]>('fb_check_conflicts', { request: { sources, targetDir } }),
  transferStart: (request: TransferRequest) =>
    invoke<{ jobId: string }>('fb_transfer_start', { request }),
  deleteStart: (request: DeleteRequest) =>
    invoke<{ jobId: string }>('fb_delete_start', { request }),
  cancelOp: (jobId: string) => invoke<boolean>('fb_op_cancel', { request: { jobId } }),
  pauseOp: (jobId: string, paused: boolean) =>
    invoke<boolean>('fb_op_pause', { request: { jobId, paused } }),
  openWith: (path: string) => invoke<void>('fb_open_with', { request: { path } }),
  properties: (path: string, hash = false) =>
    invoke<FbProperties>('fb_properties', { request: { path, hash } }),
  folderSize: (path: string) =>
    invoke<FbFolderSize>('fb_folder_size', { request: { path } }),
  thumbnail: (path: string, size = 256) =>
    invoke<string | null>('fb_thumbnail', { request: { path, size } }),
  openRecycleBin: () => invoke<void>('fb_open_recycle_bin'),
  runCommand: (program: string, args: string[], cwd?: string) =>
    invoke<void>('fb_run_command', {
      request: { program, args, ...(cwd ? { cwd } : {}) },
    }),
  recycleList: () => invoke<FbRecycleItem[]>('fb_recycle_list'),
  recycleRestore: (ids: string[]) =>
    invoke<FbRecycleOutcome>('fb_recycle_restore', { request: { ids } }),
  recycleDelete: (ids: string[]) =>
    invoke<FbRecycleOutcome>('fb_recycle_delete', { request: { ids } }),
  recycleEmpty: () => invoke<FbRecycleOutcome>('fb_recycle_empty'),
  indexStatus: () => invoke<FbIndexStatus>('fb_index_status'),
  indexStart: (roots?: string[], exclude?: string[]) =>
    invoke<void>('fb_index_start', {
      request: {
        ...(roots && roots.length > 0 ? { roots } : {}),
        ...(exclude && exclude.length > 0 ? { exclude } : {}),
      },
    }),
  indexStop: () => invoke<boolean>('fb_index_stop'),
  indexClear: () => invoke<void>('fb_index_clear'),
  indexSearch: (request: {
    query: string;
    limit?: number;
    offset?: number;
    extensions?: string[];
    minSize?: number;
    maxSize?: number;
    modifiedAfterMs?: number;
    modifiedBeforeMs?: number;
    kind?: 'file' | 'folder';
  }) => invoke<FbIndexSearchResponse>('fb_index_search', { request }),
  revealInExplorer: (path: string) =>
    invoke<void>('reveal_in_explorer', { request: { path } }),
  startWatch: (path: string, recursive = false) =>
    invoke<void>('start_file_watch', { path, recursive }),
  stopWatch: (path: string) => invoke<void>('stop_file_watch', { path }),
  pathExists: (path: string) => invoke<boolean>('check_path_exists', { request: { path } }),
  searchFiles: (request: {
    rootPath: string;
    pattern: string;
    searchContent?: boolean;
    searchId?: string;
    caseSensitive?: boolean;
    useRegex?: boolean;
    wholeWord?: boolean;
    maxResults?: number;
    includeDirectories?: boolean;
  }) => invoke<FbSearchResult[]>('search_files', { request }),
  cancelSearch: (searchId: string) => invoke<void>('cancel_search', { request: { searchId } }),
  gitRepository: (repositoryPath: string) =>
    invoke<{ path: string; name: string; current_branch: string }>('git_get_repository', {
      request: { repositoryPath },
    }),
  gitStatus: (repositoryPath: string) =>
    invoke<{
      staged: { path: string; status: string }[];
      unstaged: { path: string; status: string }[];
      untracked: string[];
      current_branch: string;
      ahead: number;
      behind: number;
    }>('git_get_status', { request: { repositoryPath } }),
  prefGet: (key: string) => invoke<string | null>('pref_get', { key }),
  prefSet: (key: string, value: string) => invoke<void>('pref_set', { key, value }),
  prefRemove: (key: string) => invoke<void>('pref_remove', { key }),
  openPath: (path: string) => invoke<void>('quicklook_open_path', { path }),
  openWorkbenchWindow: () => invoke<void>('open_app_window', { id: 'workbench' }),
  probe: (path: string) => invoke<QuickLookProbe>('quicklook_probe', { path }),
  shellMenu: (path: string) => invoke<void>('file_context_menu', { path }),
  emitQuickLook: (path: string, siblings?: string[]) =>
    emit('desktop://quicklook-open', {
      path,
      ...(siblings && siblings.length > 0 ? { siblings } : {}),
    }),
  convertFileSrc,
};

export function onOpProgress(callback: (event: OpProgress) => void): Promise<UnlistenFn> {
  return listen<OpProgress>('fb://op-progress', (event) => callback(event.payload));
}

export function onOpDone(callback: (event: OpDone) => void): Promise<UnlistenFn> {
  return listen<OpDone>('fb://op-done', (event) => callback(event.payload));
}

export interface FsChangeEvent {
  path: string;
  kind: string;
  from?: string;
}

export function onFsChanged(callback: (events: FsChangeEvent[]) => void): Promise<UnlistenFn> {
  return listen<FsChangeEvent[]>('file-system-changed', (event) => callback(event.payload));
}

export function onIndexProgress(callback: (event: FbIndexProgress) => void): Promise<UnlistenFn> {
  return listen<FbIndexProgress>('fb://index-progress', (event) => callback(event.payload));
}

export function onIndexUpdated(callback: (event: FbIndexProgress) => void): Promise<UnlistenFn> {
  return listen<FbIndexProgress>('fb://index-updated', (event) => callback(event.payload));
}

export interface PlaceInfo {
  id: 'home' | 'desktop' | 'downloads' | 'documents' | 'pictures' | 'music' | 'videos';
  path: string;
}

export async function resolvePlaces(): Promise<PlaceInfo[]> {
  const results = await Promise.allSettled([
    homeDir(),
    desktopDir(),
    downloadDir(),
    documentDir(),
    pictureDir(),
    audioDir(),
    videoDir(),
  ]);
  const ids: PlaceInfo['id'][] = [
    'home',
    'desktop',
    'downloads',
    'documents',
    'pictures',
    'music',
    'videos',
  ];
  const places: PlaceInfo[] = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled' && result.value) {
      places.push({ id: ids[index], path: result.value });
    }
  });
  return places;
}

/** 文件窗口内置特殊页面（回收站）的路径标识。 */
export const RECYCLE_PATH = 'fb://recycle';

export function isSpecialPath(path: string): boolean {
  return path === RECYCLE_PATH;
}

export function normalizePath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return trimmed;
  if (/^[a-zA-Z]:$/.test(trimmed)) return `${trimmed}\\`;
  if (trimmed === '/' || trimmed === '\\') return trimmed;
  if (/^[a-zA-Z]:[\\/]$/.test(trimmed)) return `${trimmed.slice(0, 2)}\\`;
  return trimmed.replace(/[\\/]+$/, '');
}

export function pathKey(path: string): string {
  return path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

export function dirname(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  if (/^[a-zA-Z]:$/.test(trimmed)) return `${trimmed}\\`;
  if (trimmed === '/' || trimmed === '') return trimmed;
  const index = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (index < 0) return trimmed;
  if (index === 0) return trimmed.slice(0, 1);
  const parent = trimmed.slice(0, index);
  if (/^[a-zA-Z]:$/.test(parent)) return `${parent}\\`;
  return parent;
}

export function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  const separator = dir.includes('\\') || /^[a-zA-Z]:/.test(dir) ? '\\' : '/';
  return dir.endsWith('\\') || dir.endsWith('/') ? `${dir}${name}` : `${dir}${separator}${name}`;
}

export function isRootPath(path: string): boolean {
  return path === '/' || /^[a-zA-Z]:[\\/]?$/.test(path);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function formatDate(ms: number): string {
  if (!ms) return '—';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function isImageName(name: string): boolean {
  return /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(name);
}

export function isVideoName(name: string): boolean {
  return /\.(mp4|mkv|mov|avi|webm|m4v|wmv|flv)$/i.test(name);
}

export function isAudioName(name: string): boolean {
  return /\.(mp3|wav|flac|ogg|m4a|aac|wma|opus)$/i.test(name);
}

export function isArchiveName(name: string): boolean {
  return /\.(zip|7z|tar|tgz|gz|bz2|xz|zst|rar)$/i.test(name);
}

export function isMarkdownName(name: string): boolean {
  return /\.(md|markdown)$/i.test(name);
}

export function isPdfName(name: string): boolean {
  return /\.pdf$/i.test(name);
}

export function isOfficeName(name: string): boolean {
  return /\.(doc|docx|xls|xlsx|ppt|pptx)$/i.test(name);
}

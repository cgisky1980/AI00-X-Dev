/**
 * Archive API — 客户端内置压缩/解压（zip / 7z / tar.* / gz / bz2 / xz / zst / rar 只解压）。
 *
 * 解压与压缩为异步任务：命令立即返回 jobId，进度与结果通过
 * `archive://progress` / `archive://done` / `archive://error` 事件广播。
 */

import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { api } from './ApiClient';
import { createTauriCommandError } from '../errors/TauriCommandError';

export type ArchiveFormat =
  | 'zip'
  | '7z'
  | 'tar'
  | 'tar_gz'
  | 'tar_bz2'
  | 'tar_xz'
  | 'tar_zst'
  | 'gz'
  | 'bz2'
  | 'xz'
  | 'zst'
  | 'rar';

export type ArchiveConflictPolicy = 'rename' | 'overwrite' | 'skip';
export type ArchivePhase = 'extracting' | 'compressing';

export interface ArchiveEntry {
  path: string;
  isDirectory: boolean;
  size: number;
  compressedSize: number | null;
  modified: number | null;
  encrypted: boolean;
  isSymlink: boolean;
}

export interface ArchiveListing {
  path: string;
  format: ArchiveFormat;
  entries: ArchiveEntry[];
  totalSize: number;
  totalCompressedSize: number | null;
}

export interface ArchiveExtractRequest {
  archivePath: string;
  destination: string;
  conflict?: ArchiveConflictPolicy;
  format?: ArchiveFormat;
  password?: string;
  /** 仅解压指定条目（目录路径会包含其子项）。 */
  entries?: string[];
}

export interface ArchiveCreateRequest {
  sources: string[];
  destination: string;
  format?: ArchiveFormat;
  compressionLevel?: number;
  conflict?: ArchiveConflictPolicy;
  password?: string;
}

export interface ArchiveJobStarted {
  jobId: string;
}

export interface ArchiveCancelResponse {
  cancelled: boolean;
}

export interface ArchiveReadEntryResponse {
  path: string;
  size: number;
  truncated: boolean;
  dataBase64: string;
}

export interface ArchiveExtractOutcome {
  destination: string;
  format: ArchiveFormat;
  extractedEntries: number;
  extractedFiles: number;
  skippedEntries: number;
  bytesWritten: number;
}

export interface ArchiveCreateOutcome {
  archivePath: string;
  format: ArchiveFormat;
  entries: number;
  sourceBytes: number;
  archiveBytes: number;
}

export interface ArchiveProgressEvent {
  jobId: string;
  phase: ArchivePhase;
  processedEntries: number;
  totalEntries: number;
  processedBytes: number;
  totalBytes: number;
  currentEntry: string | null;
}

export interface ArchiveDoneEvent {
  jobId: string;
  operation: 'extract' | 'create';
  extract: ArchiveExtractOutcome | null;
  create: ArchiveCreateOutcome | null;
}

export interface ArchiveErrorEvent {
  jobId: string;
  message: string;
  cancelled: boolean;
  code: string | null;
}

const ARCHIVE_PROGRESS_EVENT = 'archive://progress';
const ARCHIVE_DONE_EVENT = 'archive://done';
const ARCHIVE_ERROR_EVENT = 'archive://error';

export class ArchiveAPI {
  async list(path: string, password?: string): Promise<ArchiveListing> {
    try {
      return await api.invoke<ArchiveListing>('archive_list', {
        request: { path, ...(password ? { password } : {}) },
      });
    } catch (error) {
      throw createTauriCommandError('archive_list', error, { path });
    }
  }

  async readEntry(
    path: string,
    entryPath: string,
    password?: string,
    maxBytes?: number
  ): Promise<ArchiveReadEntryResponse> {
    try {
      return await api.invoke<ArchiveReadEntryResponse>('archive_read_entry', {
        request: {
          path,
          entryPath,
          ...(password ? { password } : {}),
          ...(maxBytes ? { maxBytes } : {}),
        },
      });
    } catch (error) {
      throw createTauriCommandError('archive_read_entry', error, { path, entryPath });
    }
  }

  async extract(request: ArchiveExtractRequest): Promise<ArchiveJobStarted> {
    try {
      return await api.invoke<ArchiveJobStarted>('archive_extract_start', { request });
    } catch (error) {
      throw createTauriCommandError('archive_extract_start', error, { request });
    }
  }

  async create(request: ArchiveCreateRequest): Promise<ArchiveJobStarted> {
    try {
      return await api.invoke<ArchiveJobStarted>('archive_create_start', { request });
    } catch (error) {
      throw createTauriCommandError('archive_create_start', error, { request });
    }
  }

  async cancel(jobId: string): Promise<ArchiveCancelResponse> {
    try {
      return await api.invoke<ArchiveCancelResponse>('archive_cancel', { request: { jobId } });
    } catch (error) {
      throw createTauriCommandError('archive_cancel', error, { jobId });
    }
  }

  onProgress(handler: (event: ArchiveProgressEvent) => void): Promise<UnlistenFn> {
    return listen<ArchiveProgressEvent>(ARCHIVE_PROGRESS_EVENT, (event) => handler(event.payload));
  }

  onDone(handler: (event: ArchiveDoneEvent) => void): Promise<UnlistenFn> {
    return listen<ArchiveDoneEvent>(ARCHIVE_DONE_EVENT, (event) => handler(event.payload));
  }

  onError(handler: (event: ArchiveErrorEvent) => void): Promise<UnlistenFn> {
    return listen<ArchiveErrorEvent>(ARCHIVE_ERROR_EVENT, (event) => handler(event.payload));
  }
}

export const archiveAPI = new ArchiveAPI();

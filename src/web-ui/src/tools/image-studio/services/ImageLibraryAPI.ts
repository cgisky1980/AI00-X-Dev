/** 内置看图系统图库索引（image-library）Tauri 命令封装。 */
import { invoke } from '@tauri-apps/api/core';
import type {
  LibraryQueryRequest,
  LibraryQueryResult,
  LibraryRoot,
  LibrarySearchRequest,
  LibrarySearchResponse,
  VectorStatus,
} from '../types';

export const ImageLibraryAPI = {
  roots: () => invoke<LibraryRoot[]>('image_library_roots'),
  addRoot: (path: string) => invoke<LibraryRoot>('image_library_add_root', { path }),
  removeRoot: (id: number) => invoke<void>('image_library_remove_root', { id }),
  listDrives: () => invoke<string[]>('image_library_list_drives'),
  scan: (rootId?: number | null) => invoke<void>('image_library_scan', { rootId: rootId ?? null }),
  cancelScan: () => invoke<void>('image_library_cancel_scan'),
  query: (request: LibraryQueryRequest) =>
    invoke<LibraryQueryResult>('image_library_query', { request }),
  search: (request: LibrarySearchRequest) =>
    invoke<LibrarySearchResponse>('image_library_search', { request }),
  indexVectors: (rootId?: number | null, limit?: number | null) =>
    invoke<void>('image_library_index_vectors', { rootId: rootId ?? null, limit: limit ?? null }),
  cancelVectors: () => invoke<void>('image_library_cancel_vectors'),
  vectorStatus: (rootId?: number | null) =>
    invoke<VectorStatus>('image_library_vector_status', { rootId: rootId ?? null }),
};

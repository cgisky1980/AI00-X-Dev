/**
 * 在独立归档管理器窗口（archive 窗口）中打开指定归档。
 *
 * 跨窗口时序：先 queueWindowIntent 落共享存储（冷启动取走），再广播给已打开的窗口，
 * 最后请求开窗（已开则聚焦复用）。
 */
import { WindowAPI } from '@/infrastructure/windows/WindowAPI';
import { publishWindowMessage, queueWindowIntent } from '@/infrastructure/windows/windowBus';

export const ARCHIVE_MANAGER_OPEN_PATH = 'archive-manager:open-path';

export function openArchiveInManager(path: string): void {
  if (!path) return;
  queueWindowIntent<string>(ARCHIVE_MANAGER_OPEN_PATH, path, 120_000);
  publishWindowMessage(ARCHIVE_MANAGER_OPEN_PATH, path);
  WindowAPI.open('archive').catch(() => {
    // 开窗失败静默（例如非 Tauri 环境）
  });
}

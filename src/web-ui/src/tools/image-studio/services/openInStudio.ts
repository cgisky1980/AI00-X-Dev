/**
 * 在内置看图器（image 窗口）中打开指定文件/目录。
 *
 * 跨窗口时序：先 queueWindowIntent 落共享存储（冷启动取走），再广播给已打开的窗口，
 * 最后请求开窗（已开则聚焦复用）。
 */
import { WindowAPI } from '@/infrastructure/windows/WindowAPI';
import { publishWindowMessage, queueWindowIntent } from '@/infrastructure/windows/windowBus';

export const IMAGE_STUDIO_OPEN_PATH = 'image-studio:open-path';

export function openImageInStudio(path: string): void {
  if (!path) return;
  queueWindowIntent<string>(IMAGE_STUDIO_OPEN_PATH, path, 120_000);
  publishWindowMessage(IMAGE_STUDIO_OPEN_PATH, path);
  WindowAPI.open('image').catch(() => {
    // 开窗失败静默（例如非 Tauri 环境）
  });
}

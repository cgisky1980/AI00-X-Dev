/**
 * 缩略图缓存（前端）：同路径去重 + 并发限流（默认 4 路），失败不缓存以便重试。
 * 磁盘缓存由 Rust `image_studio_thumb` 负责。
 */
import { invoke } from '@tauri-apps/api/core';

const MAX_CONCURRENT = 4;
const cache = new Map<string, Promise<string>>();
let active = 0;
const queue: Array<() => void> = [];

function acquire(): Promise<void> {
  if (active < MAX_CONCURRENT) {
    active += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    queue.push(() => {
      active += 1;
      resolve();
    });
  });
}

function release(): void {
  active -= 1;
  const next = queue.shift();
  if (next) next();
}

export function getThumbnail(path: string, size = 256): Promise<string> {
  const key = `${size}:${path}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const task = (async () => {
    await acquire();
    try {
      return await invoke<string>('image_studio_thumb', { path, size });
    } finally {
      release();
    }
  })();
  cache.set(key, task);
  task.catch(() => {
    cache.delete(key);
  });
  return task;
}

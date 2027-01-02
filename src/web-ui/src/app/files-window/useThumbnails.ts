import { useEffect, useState } from 'react';
import { fbApi } from './api';
import type { FbEntry } from './types';

const cache = new Map<string, string | null>();
const queue: Array<() => Promise<void>> = [];
let running = 0;
const MAX_CONCURRENT = 4;

function drain(): void {
  while (running < MAX_CONCURRENT && queue.length > 0) {
    const task = queue.shift();
    if (!task) break;
    running += 1;
    void task().finally(() => {
      running -= 1;
      drain();
    });
  }
}

function schedule(task: () => Promise<void>): void {
  queue.push(task);
  drain();
}

function thumbKey(entry: FbEntry, size: number): string {
  return `${entry.path}|${size}|${entry.modifiedMs}`;
}

/** 异步缩略图（图片解码 + Windows 系统缩略图），带内存缓存与并发上限。 */
export function useThumbnail(entry: FbEntry, size: number, enabled: boolean): string | null {
  const key = thumbKey(entry, size);
  const [src, setSrc] = useState<string | null>(() => cache.get(key) ?? null);

  useEffect(() => {
    if (!enabled) {
      setSrc(null);
      return;
    }
    if (cache.has(key)) {
      setSrc(cache.get(key) ?? null);
      return;
    }
    let live = true;
    schedule(async () => {
      try {
        const cachedPath = await fbApi.thumbnail(entry.path, size);
        const url = cachedPath ? fbApi.convertFileSrc(cachedPath) : null;
        cache.set(key, url);
        if (live) setSrc(url);
      } catch {
        cache.set(key, null);
        if (live) setSrc(null);
      }
    });
    return () => {
      live = false;
    };
  }, [key, enabled, entry.path, size]);

  return src;
}

export function clearThumbnailMemoryCache(): void {
  cache.clear();
}

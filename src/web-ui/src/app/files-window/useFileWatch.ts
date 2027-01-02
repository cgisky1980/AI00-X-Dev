import { useEffect, useRef } from 'react';
import { dirname, fbApi, isSpecialPath, onFsChanged, pathKey } from './api';

type Listener = () => void;

const listeners = new Map<string, Set<Listener>>();
const watcherRefs = new Map<string, { path: string; count: number }>();
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
let listenPromise: Promise<void> | null = null;

function ensureListener(): Promise<void> {
  if (listenPromise) return listenPromise;
  listenPromise = onFsChanged((events) => {
    const touched = new Set<string>();
    for (const event of events) {
      const candidates = [event.path, event.from].filter(
        (value): value is string => typeof value === 'string' && value.length > 0
      );
      for (const candidate of candidates) {
        const keys = [pathKey(candidate), pathKey(dirname(candidate))];
        for (const key of keys) {
          if (listeners.has(key)) touched.add(key);
        }
      }
    }
    for (const key of touched) {
      const existing = pendingTimers.get(key);
      if (existing) clearTimeout(existing);
      pendingTimers.set(
        key,
        setTimeout(() => {
          pendingTimers.delete(key);
          listeners.get(key)?.forEach((callback) => callback());
        }, 250)
      );
    }
  })
    .then(() => undefined)
    .catch(() => {
      listenPromise = null;
    });
  return listenPromise;
}

/** 监听目录变化（引用计数 + 防抖），回调在事件涉及该目录或其父目录时触发。 */
export function useFileWatch(path: string | undefined, onChange: () => void): void {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!path || isSpecialPath(path)) return;
    const key = pathKey(path);
    const listener: Listener = () => onChangeRef.current();
    let set = listeners.get(key);
    if (!set) {
      set = new Set();
      listeners.set(key, set);
    }
    set.add(listener);

    const existing = watcherRefs.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      watcherRefs.set(key, { path, count: 1 });
      void ensureListener()
        .then(() => fbApi.startWatch(path, false))
        .catch(() => {});
    }

    return () => {
      const currentSet = listeners.get(key);
      if (currentSet) {
        currentSet.delete(listener);
        if (currentSet.size === 0) listeners.delete(key);
      }
      const ref = watcherRefs.get(key);
      if (ref) {
        ref.count -= 1;
        if (ref.count <= 0) {
          watcherRefs.delete(key);
          void fbApi.stopWatch(ref.path).catch(() => {});
        }
      }
    };
  }, [path]);
}

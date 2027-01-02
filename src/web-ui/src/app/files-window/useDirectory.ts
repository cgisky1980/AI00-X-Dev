import { useCallback, useEffect, useRef, useState } from 'react';
import { fbApi, isSpecialPath } from './api';
import { useFilesWindowStore } from './store';
import type { FbEntry, SortKey, SortOrder } from './types';
import { useFileWatch } from './useFileWatch';

const PAGE_SIZE = 5000;
const MAX_PAGES = 40;

export interface DirectoryState {
  entries: FbEntry[];
  total: number;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

export function useDirectory(
  path: string,
  sortBy: SortKey,
  sortOrder: SortOrder,
  showHidden: boolean
): DirectoryState {
  const [entries, setEntries] = useState<FbEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(() => Boolean(path) && !isSpecialPath(path));
  const [error, setError] = useState<string | null>(null);
  const [localTick, setLocalTick] = useState(0);
  const refreshTick = useFilesWindowStore((state) => state.refreshTick);
  const generationRef = useRef(0);
  const lastPathRef = useRef('');

  const load = useCallback(
    async (silent: boolean) => {
      if (!path || isSpecialPath(path)) {
        setEntries([]);
        setTotal(0);
        setLoading(false);
        setError(null);
        return;
      }
      const generation = generationRef.current + 1;
      generationRef.current = generation;
      const pathChanged = lastPathRef.current !== path;
      lastPathRef.current = path;
      if (!silent || pathChanged) {
        setLoading(true);
        if (pathChanged) {
          setEntries([]);
          setTotal(0);
        }
      }
      setError(null);
      try {
        let collected: FbEntry[] = [];
        let offset = 0;
        let totalCount = 0;
        for (let page = 0; page < MAX_PAGES; page += 1) {
          const response = await fbApi.listDir({
            path,
            includeHidden: showHidden,
            sortBy,
            sortOrder,
            offset,
            limit: PAGE_SIZE,
          });
          if (generationRef.current !== generation) return;
          totalCount = response.total;
          if (response.entries.length > 0) {
            collected = page === 0 ? response.entries : [...collected, ...response.entries];
            setEntries(collected);
            setTotal(totalCount);
          }
          if (!response.hasMore || response.entries.length === 0) break;
          offset += response.entries.length;
        }
        if (generationRef.current !== generation) return;
        setEntries(collected);
        setTotal(totalCount);
      } catch (reason) {
        if (generationRef.current !== generation) return;
        const message = typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : String(reason);
        setError(message);
        if (pathChanged) {
          setEntries([]);
          setTotal(0);
        }
      } finally {
        if (generationRef.current === generation) {
          setLoading(false);
        }
      }
    },
    [path, showHidden, sortBy, sortOrder]
  );

  useEffect(() => {
    void load(false);
  }, [load, refreshTick, localTick]);

  useFileWatch(path, () => {
    void load(true);
  });

  const reload = useCallback(() => setLocalTick((value) => value + 1), []);

  return { entries, total, loading, error, reload };
}

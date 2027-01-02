/**
 * 图库检索状态（image-library）：根目录管理、扫描/向量索引进度、查询与语义搜索。
 *
 * 与 viewerStore 分离：图库结果列表独立存在，点击结果通过 viewerStore.openPath
 * 打开到单图查看，返回图库时结果与检索词仍在。
 */
import { create } from 'zustand';
import { ImageLibraryAPI } from '../services/ImageLibraryAPI';
import type {
  LibraryImageItem,
  LibraryRoot,
  LibrarySearchMode,
  ScanProgress,
  VectorProgress,
  VectorStatus,
} from '../types';

interface LibraryState {
  roots: LibraryRoot[];
  /** 检索/浏览的根目录过滤：null = 全部 */
  rootId: number | null;
  queryText: string;
  searchMode: LibrarySearchMode;
  results: LibraryImageItem[];
  scores: Record<string, { score: number; matchedBy: string }>;
  total: number;
  loading: boolean;
  error: string | null;
  degraded: boolean;
  notice: string | null;
  lastQueryWasSearch: boolean;
  scanning: ScanProgress | null;
  vectorProgress: VectorProgress | null;
  vectorStatus: VectorStatus | null;
  initialized: boolean;

  init: () => Promise<void>;
  refreshRoots: () => Promise<void>;
  refreshVectorStatus: () => Promise<void>;
  setRootId: (rootId: number | null) => void;
  setQueryText: (text: string) => void;
  setSearchMode: (mode: LibrarySearchMode) => void;
  loadList: () => Promise<void>;
  search: () => Promise<void>;
  findSimilar: (path: string) => Promise<void>;
  addRoot: (path: string) => Promise<LibraryRoot | null>;
  removeRoot: (id: number) => Promise<void>;
  startScan: (rootId?: number | null) => Promise<void>;
  cancelScan: () => Promise<void>;
  startIndexVectors: (rootId?: number | null) => Promise<void>;
  cancelVectors: () => Promise<void>;
  handleScanEvent: (progress: ScanProgress) => void;
  handleVectorEvent: (progress: VectorProgress) => void;
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  roots: [],
  rootId: null,
  queryText: '',
  searchMode: 'hybrid',
  results: [],
  scores: {},
  total: 0,
  loading: false,
  error: null,
  degraded: false,
  notice: null,
  lastQueryWasSearch: false,
  scanning: null,
  vectorProgress: null,
  vectorStatus: null,
  initialized: false,

  init: async () => {
    if (get().initialized) {
      await get().refreshRoots();
      await get().refreshVectorStatus();
      await get().loadList();
      return;
    }
    set({ initialized: true });
    await get().refreshRoots();
    await get().refreshVectorStatus();
    await get().loadList();
  },

  refreshRoots: async () => {
    try {
      const roots = await ImageLibraryAPI.roots();
      set({ roots });
    } catch (e) {
      set({ error: String(e) });
    }
  },

  refreshVectorStatus: async () => {
    try {
      const status = await ImageLibraryAPI.vectorStatus(get().rootId);
      set({ vectorStatus: status });
    } catch {
      // 忽略状态读取失败
    }
  },

  setRootId: (rootId) => {
    set({ rootId });
    void get().refreshVectorStatus();
    void get().loadList();
  },

  setQueryText: (queryText) => set({ queryText }),

  setSearchMode: (searchMode) => set({ searchMode }),

  loadList: async () => {
    set({ loading: true, error: null, degraded: false, notice: null });
    try {
      const { rootId, queryText } = get();
      const result = await ImageLibraryAPI.query({
        rootId,
        text: queryText.trim() || null,
        limit: 300,
      });
      set({
        results: result.items,
        total: result.total,
        scores: {},
        loading: false,
        lastQueryWasSearch: false,
      });
    } catch (e) {
      set({ loading: false, error: String(e) });
    }
  },

  search: async () => {
    const { rootId, queryText, searchMode } = get();
    if (!queryText.trim()) {
      await get().loadList();
      return;
    }
    set({ loading: true, error: null, degraded: false, notice: null });
    try {
      const response = await ImageLibraryAPI.search({
        query: queryText.trim(),
        rootId,
        mode: searchMode,
        limit: 100,
      });
      const scores: Record<string, { score: number; matchedBy: string }> = {};
      response.items.forEach((item) => {
        scores[item.path] = { score: item.score, matchedBy: item.matchedBy };
      });
      set({
        results: response.items,
        total: response.items.length,
        scores,
        loading: false,
        degraded: response.degraded,
        notice: response.message,
        lastQueryWasSearch: true,
      });
    } catch (e) {
      set({ loading: false, error: String(e) });
    }
  },

  findSimilar: async (path) => {
    set({ loading: true, error: null, degraded: false, notice: null });
    try {
      const response = await ImageLibraryAPI.search({
        imagePath: path,
        rootId: get().rootId,
        mode: 'semantic',
        limit: 60,
      });
      const scores: Record<string, { score: number; matchedBy: string }> = {};
      response.items.forEach((item) => {
        scores[item.path] = { score: item.score, matchedBy: item.matchedBy };
      });
      set({
        results: response.items,
        total: response.items.length,
        scores,
        loading: false,
        degraded: response.degraded,
        notice: response.message,
        lastQueryWasSearch: true,
      });
    } catch (e) {
      set({ loading: false, error: String(e) });
    }
  },

  addRoot: async (path) => {
    try {
      const root = await ImageLibraryAPI.addRoot(path);
      await get().refreshRoots();
      await get().refreshVectorStatus();
      return root;
    } catch (e) {
      set({ error: String(e) });
      return null;
    }
  },

  removeRoot: async (id) => {
    try {
      await ImageLibraryAPI.removeRoot(id);
      if (get().rootId === id) set({ rootId: null });
      await get().refreshRoots();
      await get().loadList();
    } catch (e) {
      set({ error: String(e) });
    }
  },

  startScan: async (rootId) => {
    set({ error: null, notice: null });
    try {
      await ImageLibraryAPI.scan(rootId ?? null);
    } catch (e) {
      set({ error: String(e) });
    }
  },

  cancelScan: async () => {
    try {
      await ImageLibraryAPI.cancelScan();
    } catch {
      // 忽略
    }
  },

  startIndexVectors: async (rootId) => {
    set({ error: null, notice: null });
    try {
      await ImageLibraryAPI.indexVectors(rootId ?? null, null);
    } catch (e) {
      set({ error: String(e) });
    }
  },

  cancelVectors: async () => {
    try {
      await ImageLibraryAPI.cancelVectors();
    } catch {
      // 忽略
    }
  },

  handleScanEvent: (progress) => {
    set({ scanning: progress });
    if (progress.phase === 'done' || progress.phase === 'cancelled' || progress.phase === 'error') {
      if (progress.phase === 'error' && progress.error) {
        set({ error: progress.error });
      }
      void get().refreshRoots();
      void get().refreshVectorStatus();
      void get().loadList();
    }
  },

  handleVectorEvent: (progress) => {
    set({ vectorProgress: progress });
    if (progress.phase === 'done' || progress.phase === 'cancelled' || progress.phase === 'error') {
      if (progress.phase === 'error' && progress.error) {
        set({ error: progress.error });
      }
      void get().refreshVectorStatus();
    }
  },
}));

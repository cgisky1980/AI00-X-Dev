/**
 * 内置看图系统（image-studio）状态。
 *
 * 缩放模型：
 * - `fitMode = true` 时实际缩放由 ViewerCore 依据容器与图片尺寸计算（fitScale），
 *   通过 `setDisplayZoom` 回写 `displayZoom`；
 * - `fitMode = false` 时使用手动 `zoom`（1 = 100% 原始像素）；
 * - `panX / panY` 为图片中心相对容器中心的偏移（px）。
 *
 * 目录视图：`allImages` 为目录原始列表，`images` 为按筛选/排序后的可见列表，
 * `index` 指向 `images`。
 */
import { create } from 'zustand';
import { ImageStudioAPI } from '../services/ImageStudioAPI';
import type {
  FolderEntry,
  FolderRef,
  ImageFileEntry,
  ImageFolderListing,
  SortDir,
  SortKey,
  ViewMode,
} from '../types';

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 32;

const FAVORITES_KEY = 'ai00-image-studio:favorites';
const RECENT_KEY = 'ai00-image-studio:recent';
const MAX_RECENT = 12;

export interface ImageSize {
  width: number;
  height: number;
}

interface ViewState {
  folder: string;
  folderName: string;
  parent: string | null;
  albumDir: string;
  folders: FolderEntry[];
  allImages: ImageFileEntry[];
  images: ImageFileEntry[];
  index: number;
  loading: boolean;
  error: string | null;
  viewMode: ViewMode;
  sortKey: SortKey;
  sortDir: SortDir;
  filterText: string;
  filterExt: string;
  favorites: FolderRef[];
  recent: FolderRef[];
  infoPanelOpen: boolean;
  fitMode: boolean;
  zoom: number;
  displayZoom: number;
  panX: number;
  panY: number;
  /** 视图旋转：0 / 90 / 180 / 270（仅查看，不落盘） */
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  imageSize: ImageSize | null;
  fullscreen: boolean;
}

interface ViewerActions {
  openAlbum: () => Promise<void>;
  openFolder: (path: string) => Promise<void>;
  openPath: (filePath: string) => Promise<void>;
  selectIndex: (index: number) => void;
  openImageAt: (index: number) => void;
  next: () => void;
  prev: () => void;
  setImageSize: (size: ImageSize | null) => void;
  setDisplayZoom: (zoom: number) => void;
  setPan: (panX: number, panY: number) => void;
  zoomBy: (factor: number) => void;
  zoomAtPoint: (factor: number, cx: number, cy: number) => void;
  zoomToActual: () => void;
  fitToWindow: () => void;
  toggleFitActual: () => void;
  rotate: (delta: number) => void;
  toggleFlipH: () => void;
  toggleFlipV: () => void;
  setFullscreen: (fullscreen: boolean) => void;
  setViewMode: (mode: ViewMode) => void;
  toggleViewMode: () => void;
  setSortKey: (key: SortKey) => void;
  toggleSortDir: () => void;
  setFilterText: (text: string) => void;
  setFilterExt: (ext: string) => void;
  toggleFavorite: () => void;
  removeFavorite: (path: string) => void;
  toggleInfoPanel: () => void;
}

export type ViewerState = ViewState & ViewerActions;

const RESET_VIEW: Pick<
  ViewState,
  'fitMode' | 'zoom' | 'displayZoom' | 'panX' | 'panY' | 'rotation' | 'flipH' | 'flipV' | 'imageSize'
> = {
  fitMode: true,
  zoom: 1,
  displayZoom: 1,
  panX: 0,
  panY: 0,
  rotation: 0,
  flipH: false,
  flipV: false,
  imageSize: null,
};

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

function readStoredFolders(key: string): FolderRef[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (v): v is FolderRef =>
        typeof v === 'object' &&
        v !== null &&
        typeof (v as FolderRef).path === 'string' &&
        typeof (v as FolderRef).name === 'string'
    );
  } catch {
    return [];
  }
}

function writeStoredFolders(key: string, list: FolderRef[]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, JSON.stringify(list));
    }
  } catch {
    // 忽略存储失败（隐私模式/配额）
  }
}

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/** 按筛选与排序生成可见列表，并尽量保持当前选中项。 */
function computeVisible(
  allImages: ImageFileEntry[],
  sortKey: SortKey,
  sortDir: SortDir,
  filterText: string,
  filterExt: string,
  preferredPath?: string
): { images: ImageFileEntry[]; index: number } {
  const needle = filterText.trim().toLowerCase();
  const filtered = allImages.filter((item) => {
    if (filterExt !== 'all' && item.ext !== filterExt) return false;
    if (needle && !item.name.toLowerCase().includes(needle)) return false;
    return true;
  });
  const direction = sortDir === 'asc' ? 1 : -1;
  const sorted = [...filtered].sort((a, b) => {
    let cmp: number;
    switch (sortKey) {
      case 'modified':
        cmp = a.modifiedMs - b.modifiedMs;
        break;
      case 'size':
        cmp = a.size - b.size;
        break;
      case 'type':
        cmp = a.ext.localeCompare(b.ext);
        break;
      default:
        cmp = compareNames(a.name, b.name);
        break;
    }
    if (cmp === 0) cmp = compareNames(a.name, b.name);
    return cmp * direction;
  });
  let index = 0;
  if (preferredPath) {
    const target = preferredPath.toLowerCase();
    const found = sorted.findIndex((item) => item.path.toLowerCase() === target);
    if (found >= 0) index = found;
  }
  return { images: sorted, index };
}

function mergeRecent(list: FolderRef[], entry: FolderRef): FolderRef[] {
  const next = [entry, ...list.filter((item) => item.path !== entry.path)].slice(0, MAX_RECENT);
  writeStoredFolders(RECENT_KEY, next);
  return next;
}

function stateFromListing(
  listing: ImageFolderListing,
  selectPath: string | undefined,
  base: Pick<ViewState, 'sortKey' | 'sortDir' | 'albumDir' | 'recent' | 'viewMode' | 'infoPanelOpen' | 'favorites'>
): Partial<ViewState> {
  const visible = computeVisible(listing.images, base.sortKey, base.sortDir, '', 'all', selectPath);
  const recent = mergeRecent(base.recent, {
    path: listing.dir,
    name: listing.name || listing.dir,
  });
  return {
    folder: listing.dir,
    folderName: listing.name,
    parent: listing.parent,
    folders: listing.folders,
    allImages: listing.images,
    images: visible.images,
    index: visible.index,
    loading: false,
    error: null,
    filterText: '',
    filterExt: 'all',
    recent,
    fullscreen: false,
    ...RESET_VIEW,
  };
}

export const useViewerStore = create<ViewerState>((set, get) => {
  const recompute = (patch: Partial<Pick<ViewState, 'sortKey' | 'sortDir' | 'filterText' | 'filterExt'>>) => {
    const state = get();
    const next = { ...state, ...patch };
    const currentPath = state.images[state.index]?.path;
    const visible = computeVisible(
      next.allImages,
      next.sortKey,
      next.sortDir,
      next.filterText,
      next.filterExt,
      currentPath
    );
    const sameCurrent = visible.images[visible.index]?.path === currentPath;
    set({
      ...patch,
      images: visible.images,
      index: visible.index,
      ...(sameCurrent ? {} : RESET_VIEW),
    });
  };

  const pickBase = () => {
    const state = get();
    return {
      sortKey: state.sortKey,
      sortDir: state.sortDir,
      albumDir: state.albumDir,
      recent: state.recent,
      viewMode: state.viewMode,
      infoPanelOpen: state.infoPanelOpen,
      favorites: state.favorites,
    };
  };

  return {
    folder: '',
    folderName: '',
    parent: null,
    albumDir: '',
    folders: [],
    allImages: [],
    images: [],
    index: 0,
    loading: false,
    error: null,
    viewMode: 'single',
    sortKey: 'name',
    sortDir: 'asc',
    filterText: '',
    filterExt: 'all',
    favorites: readStoredFolders(FAVORITES_KEY),
    recent: readStoredFolders(RECENT_KEY),
    infoPanelOpen: false,
    fullscreen: false,
    ...RESET_VIEW,

    openAlbum: async () => {
      set({ loading: true, error: null });
      try {
        const listing = await ImageStudioAPI.openAlbum();
        const base = pickBase();
        set({ albumDir: listing.dir });
        set(stateFromListing(listing, undefined, { ...base, albumDir: listing.dir }));
      } catch (e) {
        set({ loading: false, error: String(e) });
      }
    },

    openFolder: async (path) => {
      set({ loading: true, error: null });
      try {
        const listing = await ImageStudioAPI.listFolder(path);
        set(stateFromListing(listing, undefined, pickBase()));
      } catch (e) {
        set({ loading: false, error: String(e) });
      }
    },

    openPath: async (filePath) => {
      set({ loading: true, error: null });
      try {
        const listing = await ImageStudioAPI.openPath(filePath);
        set(stateFromListing(listing, filePath, pickBase()));
      } catch (e) {
        set({ loading: false, error: String(e) });
      }
    },

    selectIndex: (index) => {
      const { images } = get();
      if (index < 0 || index >= images.length) return;
      set({ index, ...RESET_VIEW });
    },

    openImageAt: (index) => {
      const { images } = get();
      if (index < 0 || index >= images.length) return;
      set({ index, viewMode: 'single', ...RESET_VIEW });
    },

    next: () => {
      const { images, index } = get();
      if (images.length === 0) return;
      set({ index: (index + 1) % images.length, ...RESET_VIEW });
    },

    prev: () => {
      const { images, index } = get();
      if (images.length === 0) return;
      set({ index: (index - 1 + images.length) % images.length, ...RESET_VIEW });
    },

    setImageSize: (imageSize) => set({ imageSize }),

    setDisplayZoom: (displayZoom) => set({ displayZoom }),

    setPan: (panX, panY) => set({ panX, panY }),

    zoomBy: (factor) => {
      const { displayZoom, panX, panY } = get();
      const base = displayZoom > 0 ? displayZoom : 1;
      const next = clampZoom(base * factor);
      if (Math.abs(next - base) < 1e-6) return;
      const ratio = next / base;
      set({
        fitMode: false,
        zoom: next,
        displayZoom: next,
        panX: panX * ratio,
        panY: panY * ratio,
      });
    },

    zoomAtPoint: (factor, cx, cy) => {
      const { displayZoom, panX, panY } = get();
      const base = displayZoom > 0 ? displayZoom : 1;
      const next = clampZoom(base * factor);
      if (Math.abs(next - base) < 1e-6) return;
      const ratio = next / base;
      set({
        fitMode: false,
        zoom: next,
        displayZoom: next,
        panX: cx - (cx - panX) * ratio,
        panY: cy - (cy - panY) * ratio,
      });
    },

    zoomToActual: () => {
      const { displayZoom, panX, panY } = get();
      const base = displayZoom > 0 ? displayZoom : 1;
      const ratio = 1 / base;
      set({
        fitMode: false,
        zoom: 1,
        displayZoom: 1,
        panX: panX * ratio,
        panY: panY * ratio,
      });
    },

    fitToWindow: () => set({ fitMode: true, panX: 0, panY: 0 }),

    toggleFitActual: () => {
      const { fitMode, displayZoom } = get();
      if (fitMode || Math.abs(displayZoom - 1) > 0.01) {
        get().zoomToActual();
      } else {
        get().fitToWindow();
      }
    },

    rotate: (delta) => {
      const rotation = ((get().rotation + delta) % 360 + 360) % 360;
      set({ rotation });
    },

    toggleFlipH: () => set({ flipH: !get().flipH }),

    toggleFlipV: () => set({ flipV: !get().flipV }),

    setFullscreen: (fullscreen) => set({ fullscreen }),

    setViewMode: (viewMode) => set({ viewMode }),

    toggleViewMode: () => {
      const order: ViewMode[] = ['single', 'grid', 'compare', 'library'];
      const next = order[(order.indexOf(get().viewMode) + 1) % order.length];
      set({ viewMode: next });
    },

    setSortKey: (sortKey) => recompute({ sortKey }),

    toggleSortDir: () => recompute({ sortDir: get().sortDir === 'asc' ? 'desc' : 'asc' }),

    setFilterText: (filterText) => recompute({ filterText }),

    setFilterExt: (filterExt) => recompute({ filterExt }),

    toggleFavorite: () => {
      const { folder, folderName, favorites } = get();
      if (!folder) return;
      const exists = favorites.some((item) => item.path === folder);
      const next = exists
        ? favorites.filter((item) => item.path !== folder)
        : [{ path: folder, name: folderName || folder }, ...favorites];
      writeStoredFolders(FAVORITES_KEY, next);
      set({ favorites: next });
    },

    removeFavorite: (path) => {
      const next = get().favorites.filter((item) => item.path !== path);
      writeStoredFolders(FAVORITES_KEY, next);
      set({ favorites: next });
    },

    toggleInfoPanel: () => set({ infoPanelOpen: !get().infoPanelOpen }),
  };
});

/**
 * 内置看图系统（image-studio）查看器状态。
 *
 * 缩放模型：
 * - `fitMode = true` 时实际缩放由 ViewerCore 依据容器与图片尺寸计算（fitScale），
 *   通过 `setDisplayZoom` 回写 `displayZoom`；
 * - `fitMode = false` 时使用手动 `zoom`（1 = 100% 原始像素）；
 * - `panX / panY` 为图片中心相对容器中心的偏移（px）。
 */
import { create } from 'zustand';
import { ImageStudioAPI } from '../services/ImageStudioAPI';
import type { ImageFileEntry, ImageFolderListing } from '../types';

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 32;

export interface ImageSize {
  width: number;
  height: number;
}

interface ViewState {
  folder: string;
  folderName: string;
  images: ImageFileEntry[];
  index: number;
  loading: boolean;
  error: string | null;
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

function listingToState(listing: ImageFolderListing, selectPath?: string): ViewState {
  let index = 0;
  if (selectPath) {
    const target = selectPath.toLowerCase();
    const found = listing.images.findIndex((item) => item.path.toLowerCase() === target);
    if (found >= 0) index = found;
  }
  return {
    folder: listing.dir,
    folderName: listing.name,
    images: listing.images,
    index,
    loading: false,
    error: null,
    fullscreen: false,
    ...RESET_VIEW,
  };
}

export const useViewerStore = create<ViewerState>((set, get) => {
  const loadFolder = async (path: string, selectPath?: string) => {
    set({ loading: true, error: null });
    try {
      const listing = await ImageStudioAPI.listFolder(path);
      set(listingToState(listing, selectPath));
    } catch (e) {
      set({ loading: false, error: String(e) });
    }
  };

  return {
    folder: '',
    folderName: '',
    images: [],
    index: 0,
    loading: false,
    error: null,
    fullscreen: false,
    ...RESET_VIEW,

    openAlbum: async () => {
      set({ loading: true, error: null });
      try {
        const listing = await ImageStudioAPI.openAlbum();
        set(listingToState(listing));
      } catch (e) {
        set({ loading: false, error: String(e) });
      }
    },

    openFolder: (path) => loadFolder(path),

    openPath: async (filePath) => {
      set({ loading: true, error: null });
      try {
        const listing = await ImageStudioAPI.openPath(filePath);
        set(listingToState(listing, filePath));
      } catch (e) {
        set({ loading: false, error: String(e) });
      }
    },

    selectIndex: (index) => {
      const { images } = get();
      if (index < 0 || index >= images.length) return;
      set({ index, ...RESET_VIEW });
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
  };
});

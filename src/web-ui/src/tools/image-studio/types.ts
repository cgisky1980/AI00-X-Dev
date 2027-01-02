/** 内置看图系统（image-studio）共享类型。 */

/** 目录内单张图片（Rust `image_studio_api` 返回）。 */
export interface ImageFileEntry {
  path: string;
  name: string;
  ext: string;
  size: number;
  modifiedMs: number;
}

/** 目录内子文件夹。 */
export interface FolderEntry {
  path: string;
  name: string;
}

/** 目录列表结果。 */
export interface ImageFolderListing {
  dir: string;
  name: string;
  parent: string | null;
  folders: FolderEntry[];
  images: ImageFileEntry[];
}

/** 亮度/RGB 直方图（32 分箱）。 */
export interface ImageHistogram {
  red: number[];
  green: number[];
  blue: number[];
  luma: number[];
}

/** 单张图片的基础元数据。 */
export interface ImageMetadata {
  path: string;
  name: string;
  ext: string;
  size: number;
  modifiedMs: number;
  width: number | null;
  height: number | null;
  hasAlpha: boolean | null;
  averageColor: [number, number, number] | null;
  histogram: ImageHistogram | null;
}

/** 视图模式：单图查看 / 缩略图墙 / 多图对比 / 图库检索。 */
export type ViewMode = 'single' | 'grid' | 'compare' | 'library';

/** 图库根目录。 */
export interface LibraryRoot {
  id: number;
  path: string;
  name: string;
  enabled: boolean;
  imageCount: number;
  lastScanAt: number | null;
}

/** 图库中的图片条目。 */
export interface LibraryImageItem {
  id: number;
  rootId: number;
  path: string;
  name: string;
  ext: string;
  size: number;
  mtimeMs: number;
  width: number | null;
  height: number | null;
  hasVector: boolean;
}

export interface LibraryQueryResult {
  total: number;
  items: LibraryImageItem[];
}

export interface LibraryQueryRequest {
  rootId?: number | null;
  text?: string | null;
  ext?: string | null;
  sort?: string | null;
  dir?: string | null;
  limit?: number | null;
  offset?: number | null;
}

export type LibrarySearchMode = 'keyword' | 'semantic' | 'hybrid';

export interface LibrarySearchRequest {
  query?: string | null;
  imagePath?: string | null;
  rootId?: number | null;
  ext?: string | null;
  mode?: LibrarySearchMode | null;
  limit?: number | null;
}

export interface LibrarySearchHit extends LibraryImageItem {
  score: number;
  matchedBy: 'keyword' | 'semantic' | 'hybrid';
}

export interface LibrarySearchResponse {
  items: LibrarySearchHit[];
  degraded: boolean;
  message: string | null;
}

export interface VectorStatus {
  space: string;
  total: number;
  indexed: number;
  pending: number;
  modelReady: boolean;
}

export interface ScanProgress {
  rootId: number;
  phase: 'scanning' | 'done' | 'cancelled' | 'error';
  scanned: number;
  added: number;
  updated: number;
  removed: number;
  skipped: number;
  currentDir: string | null;
  error: string | null;
}

export interface VectorProgress {
  phase: 'indexing' | 'done' | 'cancelled' | 'error';
  total: number;
  processed: number;
  indexed: number;
  failed: number;
  current: string | null;
  error: string | null;
}

/** 系统文件关联状态（Windows）。 */
export interface AssociationStatus {
  supported: boolean;
  registered: boolean;
  extensions: string[];
}

/** 格式转换/压缩（P3）。 */
export type ConvertFormat = 'jpeg' | 'png' | 'webp' | 'bmp' | 'gif' | 'ico';

export interface ConvertRequest {
  path: string;
  destination: string;
  format?: ConvertFormat | null;
  quality?: number | null;
  maxEdge?: number | null;
  overwrite?: boolean | null;
}

export interface ConvertResult {
  source: string;
  destination: string;
  format: string;
  width: number;
  height: number;
  sourceBytes: number;
  outputBytes: number;
}

export interface BatchConvertRequest {
  paths: string[];
  outputDir: string;
  format?: ConvertFormat | null;
  quality?: number | null;
  maxEdge?: number | null;
  nameSuffix?: string | null;
  overwrite?: boolean | null;
}

export interface ConvertProgress {
  phase: 'running' | 'done' | 'cancelled' | 'error';
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  current: string | null;
  output: string | null;
  error: string | null;
}

/** 基础编辑（P3-2）：裁剪 / 旋转 / 翻转 / 缩放 / 调色 / 锐化。 */
export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ResizeSpec {
  width: number;
  height: number;
}

export interface AdjustSpec {
  brightness: number;
  contrast: number;
  saturation: number;
  hue: number;
  gamma: number;
  sharpen: number;
}

export interface EditRequest {
  path: string;
  destination: string;
  overwrite?: boolean | null;
  format?: ConvertFormat | null;
  quality?: number | null;
  crop?: CropRect | null;
  rotate?: number | null;
  flipHorizontal?: boolean | null;
  flipVertical?: boolean | null;
  resize?: ResizeSpec | null;
  adjust?: AdjustSpec | null;
}

export interface EditResult {
  destination: string;
  format: string;
  width: number;
  height: number;
  outputBytes: number;
}

export type SortKey = 'name' | 'modified' | 'size' | 'type';
export type SortDir = 'asc' | 'desc';

/** 收藏/最近使用的文件夹引用。 */
export interface FolderRef {
  path: string;
  name: string;
}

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

/** 视图模式：单图查看 / 缩略图墙 / 多图对比。 */
export type ViewMode = 'single' | 'grid' | 'compare';

export type SortKey = 'name' | 'modified' | 'size' | 'type';
export type SortDir = 'asc' | 'desc';

/** 收藏/最近使用的文件夹引用。 */
export interface FolderRef {
  path: string;
  name: string;
}

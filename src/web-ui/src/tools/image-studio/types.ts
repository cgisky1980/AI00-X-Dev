/** 内置看图系统（image-studio）共享类型。 */

/** 目录内单张图片（Rust `image_studio_api` 返回）。 */
export interface ImageFileEntry {
  path: string;
  name: string;
  ext: string;
  size: number;
  modifiedMs: number;
}

/** 目录列表结果。 */
export interface ImageFolderListing {
  dir: string;
  name: string;
  parent: string | null;
  images: ImageFileEntry[];
}

/** 内置看图系统（image-studio）Tauri 命令封装。 */
import { invoke } from '@tauri-apps/api/core';
import type { ImageFolderListing } from '../types';

export const ImageStudioAPI = {
  /** 默认相册：应用自有目录 `<data>/album`（不存在则创建）。 */
  openAlbum: () => invoke<ImageFolderListing>('image_studio_open_album'),

  /** 列出指定目录内的图片（按文件名排序）。 */
  listFolder: (path: string) => invoke<ImageFolderListing>('image_studio_list_folder', { path }),

  /** 打开任意路径：目录 → 列出该目录；文件 → 列出所在目录（前端再按路径定位）。 */
  openPath: (path: string) => invoke<ImageFolderListing>('image_studio_open_path', { path }),
};

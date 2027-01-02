/** 内置看图系统（image-studio）Tauri 命令封装。 */
import { invoke } from '@tauri-apps/api/core';
import type {
  AssociationStatus,
  BatchConvertRequest,
  ConvertRequest,
  ConvertResult,
  EditRequest,
  EditResult,
  ImageFolderListing,
  ImageMetadata,
} from '../types';

export const ImageStudioAPI = {
  /** 默认相册：应用自有目录 `<data>/album`（不存在则创建）。 */
  openAlbum: () => invoke<ImageFolderListing>('image_studio_open_album'),

  /** 列出指定目录内的图片与子目录（按文件名排序）。 */
  listFolder: (path: string) => invoke<ImageFolderListing>('image_studio_list_folder', { path }),

  /** 打开任意路径：目录 → 列出该目录；文件 → 列出所在目录（前端再按路径定位）。 */
  openPath: (path: string) => invoke<ImageFolderListing>('image_studio_open_path', { path }),

  /** 获取/生成缩略图缓存文件路径（最长边 size，64–1024）。 */
  thumb: (path: string, size = 256) => invoke<string>('image_studio_thumb', { path, size }),

  /** 基础元数据 + 直方图。 */
  metadata: (path: string) => invoke<ImageMetadata>('image_studio_metadata', { path }),

  /** 系统文件关联状态（Windows 注册表 HKCU）。 */
  associationStatus: () => invoke<AssociationStatus>('image_studio_association_status'),
  registerAssociation: () => invoke<AssociationStatus>('image_studio_register_association'),
  unregisterAssociation: () => invoke<AssociationStatus>('image_studio_unregister_association'),
  /** 打开 Windows「默认应用」设置页。 */
  openDefaultAppsSettings: () => invoke<void>('image_studio_open_default_apps_settings'),

  /** 单张格式转换 / 压缩。 */
  convert: (request: ConvertRequest) => invoke<ConvertResult>('image_studio_convert', { request }),
  /** 批量转换 / 压缩（进度走 `image-studio://convert-progress` 事件）。 */
  batchConvert: (request: BatchConvertRequest) =>
    invoke<void>('image_studio_batch_convert', { request }),
  cancelConvert: () => invoke<void>('image_studio_cancel_convert'),

  /** 应用基础编辑（裁剪/旋转/翻转/缩放/调色/锐化）并另存。 */
  editApply: (request: EditRequest) => invoke<EditResult>('image_studio_edit_apply', { request }),
};

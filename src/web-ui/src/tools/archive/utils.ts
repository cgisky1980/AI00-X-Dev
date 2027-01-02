import type { ArchiveFormat } from '@/infrastructure/api/service-api/ArchiveAPI';
import { basenamePath, dirnameAbsolutePath, joinPath } from '@/shared/utils/pathUtils';

const ARCHIVE_SUFFIXES: Array<{ suffix: string; format: ArchiveFormat }> = [
  { suffix: '.tar.gz', format: 'tar_gz' },
  { suffix: '.tgz', format: 'tar_gz' },
  { suffix: '.tar.bz2', format: 'tar_bz2' },
  { suffix: '.tbz2', format: 'tar_bz2' },
  { suffix: '.tbz', format: 'tar_bz2' },
  { suffix: '.tar.xz', format: 'tar_xz' },
  { suffix: '.txz', format: 'tar_xz' },
  { suffix: '.tar.zst', format: 'tar_zst' },
  { suffix: '.tzst', format: 'tar_zst' },
  { suffix: '.tar', format: 'tar' },
  { suffix: '.zip', format: 'zip' },
  { suffix: '.7z', format: '7z' },
  { suffix: '.rar', format: 'rar' },
  { suffix: '.gz', format: 'gz' },
  { suffix: '.bz2', format: 'bz2' },
  { suffix: '.xz', format: 'xz' },
  { suffix: '.zst', format: 'zst' },
];

export const ARCHIVE_FORMAT_EXTENSION: Record<ArchiveFormat, string> = {
  zip: '.zip',
  '7z': '.7z',
  tar: '.tar',
  tar_gz: '.tar.gz',
  tar_bz2: '.tar.bz2',
  tar_xz: '.tar.xz',
  tar_zst: '.tar.zst',
  gz: '.gz',
  bz2: '.bz2',
  xz: '.xz',
  zst: '.zst',
  rar: '.rar',
};

/** 单文件压缩格式（只接受单个普通文件）。 */
export const SINGLE_FILE_FORMATS: ArchiveFormat[] = ['gz', 'bz2', 'xz', 'zst'];

/** 支持密码的格式（RAR 仅解压）。 */
export const PASSWORD_FORMATS: ArchiveFormat[] = ['zip', '7z'];

/** 仅解压、不可创建的格式。 */
export const EXTRACT_ONLY_FORMATS: ArchiveFormat[] = ['rar'];

export function isSingleFileFormat(format: ArchiveFormat): boolean {
  return SINGLE_FILE_FORMATS.includes(format);
}

export function supportsPassword(format: ArchiveFormat): boolean {
  return PASSWORD_FORMATS.includes(format);
}

export function detectArchiveFormatFromPath(path: string): ArchiveFormat | null {
  const lower = path.toLowerCase();
  for (const { suffix, format } of ARCHIVE_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      return format;
    }
  }
  return null;
}

export function isSupportedArchivePath(path: string): boolean {
  return detectArchiveFormatFromPath(path) !== null;
}

/** 去掉已知归档扩展名：`foo.tar.gz` -> `foo`，`foo.zip` -> `foo`。 */
export function stripArchiveExtension(name: string): string {
  const lower = name.toLowerCase();
  for (const { suffix } of ARCHIVE_SUFFIXES) {
    if (lower.endsWith(suffix) && name.length > suffix.length) {
      return name.slice(0, name.length - suffix.length);
    }
  }
  return name;
}

/** 归档路径的主名（去目录、去归档扩展名）。 */
export function archiveStem(path: string): string {
  return stripArchiveExtension(basenamePath(path));
}

/** 压缩默认输出路径：与源同目录，`<名称>.<ext>`；多源时为 `archive.<ext>`。 */
export function defaultArchiveDestination(paths: string[], format: ArchiveFormat): string {
  const extension = ARCHIVE_FORMAT_EXTENSION[format];
  const first = paths[0] ?? '';
  const parent = dirnameAbsolutePath(first);
  const stem = paths.length === 1 && first ? archiveStem(first) : 'archive';
  const name = `${stem || 'archive'}${extension}`;
  return parent ? joinPath(parent, name) : name;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[unit]}`;
}

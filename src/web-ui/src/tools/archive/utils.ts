import type { ArchiveFormat } from '@/infrastructure/api/service-api/ArchiveAPI';
import { basenamePath, dirnameAbsolutePath, joinPath } from '@/shared/utils/pathUtils';

const ARCHIVE_SUFFIXES: Array<{ suffix: string; format: ArchiveFormat }> = [
  { suffix: '.tar.gz', format: 'tar_gz' },
  { suffix: '.tgz', format: 'tar_gz' },
  { suffix: '.tar', format: 'tar' },
  { suffix: '.zip', format: 'zip' },
  { suffix: '.gz', format: 'gz' },
];

export const ARCHIVE_FORMAT_EXTENSION: Record<ArchiveFormat, string> = {
  zip: '.zip',
  tar: '.tar',
  tar_gz: '.tar.gz',
  gz: '.gz',
};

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

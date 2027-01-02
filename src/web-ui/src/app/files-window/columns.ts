import type { ColumnKey } from './types';

export const DEFAULT_COLUMN_WIDTHS: Record<ColumnKey, number> = {
  name: 260,
  size: 96,
  modified: 148,
  type: 88,
};

export const ALL_COLUMNS: ColumnKey[] = ['name', 'size', 'modified', 'type'];

export const COLUMN_META: Record<ColumnKey, { labelKey: string; className: string }> = {
  name: { labelKey: 'columns.name', className: 'fb-col-name' },
  size: { labelKey: 'columns.size', className: 'fb-col-size' },
  modified: { labelKey: 'columns.modified', className: 'fb-col-date' },
  type: { labelKey: 'columns.type', className: 'fb-col-type' },
};

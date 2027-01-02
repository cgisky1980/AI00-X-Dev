import { useCallback, useEffect, useMemo, useState } from 'react';
import { File as FileIcon, Folder, Recycle, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { confirmDialog, toastError, toastSuccess } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { dirname, fbApi, formatBytes, formatDate } from '../api';
import { useFilesWindowStore } from '../store';
import type { FbRecycleItem } from '../types';

type RecycleSortKey = 'name' | 'originalPath' | 'deletedMs' | 'size';
type SortOrder = 'asc' | 'desc';

function compareItems(left: FbRecycleItem, right: FbRecycleItem, key: RecycleSortKey): number {
  switch (key) {
    case 'deletedMs':
      return left.deletedMs - right.deletedMs;
    case 'size':
      return left.size - right.size;
    case 'originalPath':
      return left.originalPath.localeCompare(right.originalPath, undefined, { numeric: true, sensitivity: 'base' });
    default:
      return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' });
  }
}

export function RecycleBinPage() {
  const { t } = useI18n('files-window');
  const refreshTick = useFilesWindowStore((state) => state.refreshTick);
  const [items, setItems] = useState<FbRecycleItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [sortBy, setSortBy] = useState<RecycleSortKey>('deletedMs');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fbApi.recycleList();
      setItems(list);
      setError(null);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const totalSize = useMemo(
    () => items.reduce((sum, item) => sum + (item.isDirectory ? 0 : item.size), 0),
    [items]
  );

  const visible = useMemo(() => {
    const term = filter.trim().toLowerCase();
    const filtered = term
      ? items.filter(
          (item) =>
            item.name.toLowerCase().includes(term) || item.originalPath.toLowerCase().includes(term)
        )
      : items;
    const direction = sortOrder === 'asc' ? 1 : -1;
    return [...filtered].sort((left, right) => compareItems(left, right, sortBy) * direction);
  }, [items, filter, sortBy, sortOrder]);

  const toggleSort = (key: RecycleSortKey) => {
    if (key === sortBy) {
      setSortOrder((value) => (value === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortOrder(key === 'deletedMs' || key === 'size' ? 'desc' : 'asc');
    }
  };

  const sortMark = (key: RecycleSortKey) => (key === sortBy ? (sortOrder === 'asc' ? ' ↑' : ' ↓') : '');

  const restore = async (item: FbRecycleItem) => {
    if (busyId) return;
    setBusyId(item.id);
    try {
      const outcome = await fbApi.recycleRestore([item.id]);
      if (outcome.failed.length > 0) {
        toastError(t('recycle.restoreFailed', { message: outcome.failed[0].message }));
      } else {
        toastSuccess(t('recycle.restored', { name: item.name }));
        useFilesWindowStore.getState().bumpRefresh();
      }
      await load();
    } catch (reason) {
      toastError(String(reason));
    } finally {
      setBusyId(null);
    }
  };

  const removeItem = async (item: FbRecycleItem) => {
    if (busyId) return;
    const ok = await confirmDialog({
      title: t('recycle.deleteConfirmTitle'),
      message: t('recycle.deleteConfirmMessage', { name: item.name }),
      type: 'warning',
      confirmDanger: true,
      confirmText: t('recycle.deletePermanent'),
      cancelText: t('dialog.cancel'),
    });
    if (!ok) return;
    setBusyId(item.id);
    try {
      const outcome = await fbApi.recycleDelete([item.id]);
      if (outcome.failed.length > 0) {
        toastError(t('recycle.deleteFailed', { message: outcome.failed[0].message }));
      } else {
        toastSuccess(t('recycle.deleted', { name: item.name }));
      }
      await load();
    } catch (reason) {
      toastError(String(reason));
    } finally {
      setBusyId(null);
    }
  };

  const emptyBin = async () => {
    if (busyId || items.length === 0) return;
    const ok = await confirmDialog({
      title: t('recycle.emptyConfirmTitle'),
      message: t('recycle.emptyConfirmMessage', { count: items.length }),
      type: 'warning',
      confirmDanger: true,
      confirmText: t('recycle.emptyBin'),
      cancelText: t('dialog.cancel'),
    });
    if (!ok) return;
    setBusyId('__empty__');
    try {
      const outcome = await fbApi.recycleEmpty();
      if (outcome.failed.length > 0) {
        toastError(t('recycle.deleteFailed', { message: outcome.failed[0].message }));
      } else {
        toastSuccess(t('recycle.emptied', { count: outcome.done.length }));
      }
      await load();
    } catch (reason) {
      toastError(String(reason));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fb-recycle">
      <div className="fb-recycle__bar">
        <div className="fb-recycle__summary">
          <strong>{t('recycle.title')}</strong>
          <span>{t('recycle.summary', { count: items.length, size: formatBytes(totalSize) })}</span>
        </div>
        <input
          className="fb-input fb-recycle__filter"
          value={filter}
          placeholder={t('recycle.filterPlaceholder')}
          aria-label={t('recycle.filterPlaceholder')}
          onChange={(event) => setFilter(event.target.value)}
        />
        <button
          type="button"
          className="fb-btn fb-btn--small"
          title={t('recycle.refresh')}
          aria-label={t('recycle.refresh')}
          disabled={loading || busyId !== null}
          onClick={() => void load()}
        >
          <RefreshCw size={12} />
        </button>
        <button
          type="button"
          className="fb-btn fb-btn--small fb-btn--danger"
          disabled={items.length === 0 || busyId !== null}
          onClick={() => void emptyBin()}
        >
          <Trash2 size={12} />
          <span>{t('recycle.emptyBin')}</span>
        </button>
      </div>

      {error && <p className="fb-dialog__error">{t('recycle.loadFailed', { message: error })}</p>}

      {loading && items.length === 0 ? (
        <p className="fb-dialog__hint">{t('recycle.loading')}</p>
      ) : visible.length === 0 ? (
        <div className="fb-recycle__empty">
          <Recycle size={40} className="fb-preview__icon" />
          <p>{items.length === 0 ? t('recycle.empty') : t('recycle.noMatch')}</p>
        </div>
      ) : (
        <div className="fb-recycle__table" role="table" aria-label={t('recycle.title')}>
          <div className="fb-recycle__head" role="row">
            <button type="button" className="fb-recycle__sort" onClick={() => toggleSort('name')}>
              {t('recycle.colName')}
              {sortMark('name')}
            </button>
            <button type="button" className="fb-recycle__sort" onClick={() => toggleSort('originalPath')}>
              {t('recycle.colOriginal')}
              {sortMark('originalPath')}
            </button>
            <button type="button" className="fb-recycle__sort" onClick={() => toggleSort('deletedMs')}>
              {t('recycle.colDeleted')}
              {sortMark('deletedMs')}
            </button>
            <button type="button" className="fb-recycle__sort" onClick={() => toggleSort('size')}>
              {t('recycle.colSize')}
              {sortMark('size')}
            </button>
            <span aria-hidden="true" />
          </div>
          <ul className="fb-recycle__list">
            {visible.map((item) => (
              <li key={item.id} className="fb-recycle__row" role="row">
                <span className="fb-recycle__name" title={item.originalPath}>
                  {item.isDirectory ? (
                    <Folder size={15} className="fb-entry-icon fb-entry-icon--folder" />
                  ) : (
                    <FileIcon size={15} className="fb-entry-icon" />
                  )}
                  <span>{item.name}</span>
                  {!item.exists && <small className="fb-recycle__missing">{t('recycle.missing')}</small>}
                </span>
                <span className="fb-recycle__path fb-data" title={item.originalPath}>
                  {dirname(item.originalPath)}
                </span>
                <span className="fb-recycle__date fb-data">{formatDate(item.deletedMs)}</span>
                <span className="fb-recycle__size fb-data">
                  {item.isDirectory ? '—' : formatBytes(item.size)}
                </span>
                <span className="fb-recycle__row-actions">
                  <button
                    type="button"
                    className="fb-btn fb-btn--small"
                    disabled={!item.exists || busyId !== null}
                    onClick={() => void restore(item)}
                  >
                    <RotateCcw size={12} />
                    <span>{t('recycle.restore')}</span>
                  </button>
                  <button
                    type="button"
                    className="fb-btn fb-btn--small"
                    disabled={busyId !== null}
                    onClick={() => void removeItem(item)}
                  >
                    <Trash2 size={12} />
                    <span>{t('recycle.deletePermanent')}</span>
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="fb-recycle__foot">
        <button
          type="button"
          className="fb-linkbtn"
          onClick={() => void fbApi.openRecycleBin().catch(() => {})}
        >
          {t('recycle.openSystem')}
        </button>
      </div>
    </div>
  );
}

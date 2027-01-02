import { useCallback, useEffect, useRef, useState } from 'react';
import { Database, File as FileIcon, FileArchive, Folder, Image as ImageIcon, Search, Square, Trash2 } from 'lucide-react';
import { Modal, toastError } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import * as actions from '../actions';
import { tr } from '../actions';
import {
  dirname,
  fbApi,
  formatBytes,
  formatDate,
  isArchiveName,
  isImageName,
  onIndexProgress,
} from '../api';
import type { FbIndexEntry, FbIndexStatus } from '../types';

const SEARCH_DEBOUNCE_MS = 250;
const RESULT_LIMIT = 100;

function EntryIcon({ entry }: { entry: FbIndexEntry }) {
  if (entry.isDirectory) return <Folder size={16} className="fb-entry-icon fb-entry-icon--folder" />;
  if (isArchiveName(entry.name)) return <FileArchive size={16} className="fb-entry-icon" />;
  if (isImageName(entry.name)) return <ImageIcon size={16} className="fb-entry-icon" />;
  return <FileIcon size={16} className="fb-entry-icon" />;
}

export function GlobalSearchDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n('files-window');
  const [status, setStatus] = useState<FbIndexStatus | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FbIndexEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 初始状态 + 索引进度事件
  useEffect(() => {
    let disposed = false;
    fbApi
      .indexStatus()
      .then((value) => {
        if (!disposed) setStatus(value);
      })
      .catch(() => {});
    const offPromise = onIndexProgress((event) => {
      if (disposed) return;
      if (event.error) {
        toastError(tr('globalSearch.failed', { message: event.error }));
      }
      setStatus((prev) => ({
        state: event.state,
        indexed: event.indexed,
        current: event.current,
        roots: prev?.roots ?? [],
        lastBuiltMs: event.state === 'scanning' ? 0 : (prev?.lastBuiltMs ?? 0),
      }));
      if (event.state !== 'scanning') {
        fbApi
          .indexStatus()
          .then((value) => {
            if (!disposed) setStatus(value);
          })
          .catch(() => {});
      }
    });
    return () => {
      disposed = true;
      void offPromise.then((off) => off()).catch(() => {});
    };
  }, []);

  const runSearch = useCallback(async (term: string) => {
    const trimmed = term.trim();
    const seq = ++seqRef.current;
    if (!trimmed) {
      setResults([]);
      setTotal(0);
      setSearched(false);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    try {
      const response = await fbApi.indexSearch({ query: trimmed, limit: RESULT_LIMIT });
      if (seq !== seqRef.current) return;
      setResults(response.results);
      setTotal(response.total);
      setSearched(true);
      setActiveIndex(0);
      setError(null);
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(String(err));
      setResults([]);
      setTotal(0);
      setSearched(true);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  // 输入防抖搜索
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      void runSearch('');
      return;
    }
    const timer = window.setTimeout(() => {
      void runSearch(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, runSearch]);

  // 索引构建完成后自动重跑当前查询
  const indexState = status?.state;
  useEffect(() => {
    if (indexState === 'ready' && query.trim()) {
      void runSearch(query);
    }
  }, [indexState, query, runSearch]);

  const startIndex = useCallback(async () => {
    setError(null);
    setStatus((prev) => ({
      state: 'scanning',
      indexed: 0,
      current: '',
      roots: prev?.roots ?? [],
      lastBuiltMs: 0,
    }));
    try {
      await fbApi.indexStart();
    } catch (err) {
      toastError(tr('globalSearch.failed', { message: String(err) }));
      fbApi
        .indexStatus()
        .then(setStatus)
        .catch(() => {});
    }
  }, []);

  const stopIndex = useCallback(async () => {
    try {
      await fbApi.indexStop();
    } catch (err) {
      toastError(tr('globalSearch.failed', { message: String(err) }));
    }
  }, []);

  const clearIndex = useCallback(async () => {
    try {
      await fbApi.indexClear();
      setStatus((prev) => ({
        state: 'idle',
        indexed: 0,
        current: '',
        roots: prev?.roots ?? [],
        lastBuiltMs: 0,
      }));
      seqRef.current += 1;
      setQuery('');
      setResults([]);
      setTotal(0);
      setSearched(false);
      setError(null);
    } catch (err) {
      toastError(tr('globalSearch.failed', { message: String(err) }));
    }
  }, []);

  const openEntry = useCallback(
    (entry: FbIndexEntry) => {
      if (entry.isDirectory) {
        actions.navigateActive(entry.path);
      } else {
        void actions.openWithDefault(entry.path);
      }
      onClose();
    },
    [onClose]
  );

  const locateEntry = useCallback(
    (entry: FbIndexEntry) => {
      actions.navigateActive(entry.isDirectory ? entry.path : dirname(entry.path));
      onClose();
    },
    [onClose]
  );

  const scanning = status?.state === 'scanning';
  const indexed = status?.indexed ?? 0;
  const hasIndex = indexed > 0 && !scanning;

  return (
    <Modal isOpen onClose={onClose} title={t('globalSearch.title')} size="large">
      <div className="fb-dialog fb-gsearch">
        <div className="fb-gsearch__status">
          <span className="fb-gsearch__status-icon" aria-hidden="true">
            <Database size={16} />
          </span>
          <div className="fb-gsearch__status-text">
            {scanning ? (
              <>
                <span className="fb-gsearch__status-main">
                  {t('globalSearch.scanning', { count: indexed.toLocaleString() })}
                </span>
                {status?.current && (
                  <span className="fb-gsearch__status-sub fb-data">{status.current}</span>
                )}
              </>
            ) : hasIndex ? (
              <>
                <span className="fb-gsearch__status-main">
                  {t('globalSearch.ready', { count: indexed.toLocaleString() })}
                </span>
                <span className="fb-gsearch__status-sub">
                  {t('globalSearch.lastBuilt', { time: formatDate(status?.lastBuiltMs ?? 0) })}
                </span>
              </>
            ) : (
              <span className="fb-gsearch__status-main">{t('globalSearch.idle')}</span>
            )}
          </div>
          <div className="fb-gsearch__status-actions">
            {scanning ? (
              <button type="button" className="fb-btn fb-btn--small" onClick={() => void stopIndex()}>
                <Square size={12} />
                <span>{t('globalSearch.stop')}</span>
              </button>
            ) : (
              <button
                type="button"
                className="fb-btn fb-btn--small fb-btn--primary"
                onClick={() => void startIndex()}
              >
                <Search size={12} />
                <span>{t(hasIndex ? 'globalSearch.rebuild' : 'globalSearch.build')}</span>
              </button>
            )}
            {hasIndex && (
              <button type="button" className="fb-btn fb-btn--small" onClick={() => void clearIndex()}>
                <Trash2 size={12} />
                <span>{t('globalSearch.clear')}</span>
              </button>
            )}
          </div>
        </div>

        <input
          ref={inputRef}
          className="fb-input fb-gsearch__input"
          value={query}
          placeholder={t('globalSearch.placeholder')}
          aria-label={t('globalSearch.placeholder')}
          disabled={scanning && indexed === 0}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              onClose();
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              setActiveIndex((value) => Math.min(value + 1, Math.max(results.length - 1, 0)));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setActiveIndex((value) => Math.max(value - 1, 0));
            } else if (event.key === 'Enter') {
              event.preventDefault();
              const entry = results[activeIndex];
              if (entry) openEntry(entry);
            }
          }}
        />

        {error && <p className="fb-dialog__error">{t('globalSearch.failed', { message: error })}</p>}

        {!hasIndex && !scanning && !query.trim() && (
          <p className="fb-dialog__hint">{t('globalSearch.noIndex')}</p>
        )}

        {hasIndex && searched && !loading && !error && (
          <p className="fb-dialog__hint">
            {results.length < total
              ? t('globalSearch.resultSummaryLimited', {
                  shown: results.length,
                  total: total.toLocaleString(),
                })
              : t('globalSearch.resultSummary', { count: total.toLocaleString() })}
          </p>
        )}
        {loading && <p className="fb-dialog__hint">{t('globalSearch.searching')}</p>}

        {results.length > 0 && (
          <ul className="fb-gsearch__list" role="listbox" aria-label={t('globalSearch.results')}>
            {results.map((entry, index) => (
              <li
                key={entry.path}
                className={`fb-gsearch__item${index === activeIndex ? ' is-active' : ''}`}
                role="option"
                aria-selected={index === activeIndex}
              >
                <button
                  type="button"
                  className="fb-gsearch__main"
                  title={entry.path}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => openEntry(entry)}
                >
                  <span className="fb-gsearch__icon">
                    <EntryIcon entry={entry} />
                  </span>
                  <span className="fb-gsearch__text">
                    <span className="fb-gsearch__name">{entry.name}</span>
                    <span className="fb-gsearch__path fb-data">{dirname(entry.path)}</span>
                  </span>
                </button>
                {!entry.isDirectory && (
                  <span className="fb-gsearch__meta">
                    <span className="fb-gsearch__size fb-data">{formatBytes(entry.size)}</span>
                    <button
                      type="button"
                      className="fb-btn fb-btn--small"
                      onClick={() => locateEntry(entry)}
                    >
                      {t('globalSearch.locate')}
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        {hasIndex && searched && !loading && !error && results.length === 0 && (
          <p className="fb-dialog__hint">{t('globalSearch.empty')}</p>
        )}

        <p className="fb-dialog__hint fb-gsearch__foot">{t('globalSearch.hint')}</p>
      </div>
    </Modal>
  );
}

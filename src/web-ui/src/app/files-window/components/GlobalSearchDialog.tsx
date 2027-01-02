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
  onIndexUpdated,
} from '../api';
import { useFilesWindowStore } from '../store';
import type { FbIndexEntry, FbIndexStatus } from '../types';

const SEARCH_DEBOUNCE_MS = 250;
const RESULT_LIMIT = 100;
const HISTORY_KEY = 'ai00x.filesWindow.searchHistory';
const HISTORY_LIMIT = 10;

function loadHistory(): string[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string').slice(0, HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function saveHistory(list: string[]): void {
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch {
    // 忽略本地存储写入失败
  }
}

interface ParsedIndexQuery {
  text: string;
  extensions?: string[];
  minSize?: number;
  maxSize?: number;
  modifiedAfterMs?: number;
  modifiedBeforeMs?: number;
  kind?: 'file' | 'folder';
  hasFilter: boolean;
}

const SIZE_UNITS: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
};

function parseSizeValue(raw: string): number | null {
  const match = /^(\d+(?:\.\d+)?)(b|kb|mb|gb|tb)?$/i.exec(raw.trim());
  if (!match) return null;
  const value = Number(match[1]);
  const unit = (match[2] ?? 'b').toLowerCase();
  if (!Number.isFinite(value)) return null;
  return Math.round(value * (SIZE_UNITS[unit] ?? 1));
}

function parseDurationMs(raw: string): number | null {
  const match = /^(\d+)(m|h|d|w)$/i.exec(raw.trim());
  if (!match) return null;
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multiplier =
    unit === 'm'
      ? 60_000
      : unit === 'h'
        ? 3_600_000
        : unit === 'd'
          ? 86_400_000
          : 7 * 86_400_000;
  return value * multiplier;
}

/** 解析搜索语法子集：`ext:md,jpg` `*.md` `size:>1mb` `size:100kb..1mb` `dm:7d` `dm:<30d` `type:file|folder` `file:name` `folder:name`，其余词作为名称关键字。 */
function parseIndexQuery(raw: string): ParsedIndexQuery {
  const words: string[] = [];
  const extensions: string[] = [];
  let minSize: number | undefined;
  let maxSize: number | undefined;
  let modifiedAfterMs: number | undefined;
  let modifiedBeforeMs: number | undefined;
  let kind: 'file' | 'folder' | undefined;
  let hasFilter = false;
  const now = Date.now();
  for (const token of raw.trim().split(/\s+/).filter(Boolean)) {
    const lower = token.toLowerCase();
    const wildcard = /^\*\.([a-z0-9]+)$/i.exec(token);
    if (wildcard) {
      extensions.push(wildcard[1].toLowerCase());
      hasFilter = true;
      continue;
    }
    if (lower.startsWith('folder:') || lower.startsWith('file:')) {
      const isFolder = lower.startsWith('folder:');
      const value = token.slice(isFolder ? 7 : 5).trim();
      if (value) {
        kind = isFolder ? 'folder' : 'file';
        words.push(value);
        hasFilter = true;
        continue;
      }
    }
    if (lower.startsWith('ext:')) {
      const list = token
        .slice(4)
        .split(',')
        .map((value) => value.trim().replace(/^\./, '').toLowerCase())
        .filter(Boolean);
      if (list.length > 0) {
        extensions.push(...list);
        hasFilter = true;
        continue;
      }
      words.push(token);
      continue;
    }
    if (lower.startsWith('size:')) {
      const value = token.slice(5);
      const range = value.split('..');
      if (range.length === 2) {
        const lo = parseSizeValue(range[0]);
        const hi = parseSizeValue(range[1]);
        if (lo != null || hi != null) {
          if (lo != null) minSize = lo;
          if (hi != null) maxSize = hi;
          hasFilter = true;
          continue;
        }
      }
      const cmp = /^(>=|<=|>|<|=)?(.+)$/.exec(value);
      const amount = cmp ? parseSizeValue(cmp[2]) : null;
      if (cmp && amount != null) {
        const op = cmp[1] ?? '>=';
        if (op === '>') minSize = amount + 1;
        else if (op === '>=') minSize = amount;
        else if (op === '<') maxSize = Math.max(0, amount - 1);
        else if (op === '<=') maxSize = amount;
        else {
          minSize = amount;
          maxSize = amount;
        }
        hasFilter = true;
        continue;
      }
      words.push(token);
      continue;
    }
    if (lower.startsWith('dm:')) {
      const value = token.slice(3);
      const before = value.startsWith('<');
      const span = parseDurationMs(before || value.startsWith('>') ? value.slice(1) : value);
      if (span != null) {
        if (before) modifiedBeforeMs = now - span;
        else modifiedAfterMs = now - span;
        hasFilter = true;
        continue;
      }
      words.push(token);
      continue;
    }
    if (lower.startsWith('type:')) {
      const value = lower.slice(5);
      if (value === 'file') {
        kind = 'file';
        hasFilter = true;
        continue;
      }
      if (value === 'folder' || value === 'dir' || value === 'directory') {
        kind = 'folder';
        hasFilter = true;
        continue;
      }
      words.push(token);
      continue;
    }
    words.push(token);
  }
  const result: ParsedIndexQuery = { text: words.join(' ').trim(), hasFilter };
  if (extensions.length > 0) result.extensions = Array.from(new Set(extensions));
  if (minSize != null) result.minSize = minSize;
  if (maxSize != null) result.maxSize = maxSize;
  if (modifiedAfterMs != null) result.modifiedAfterMs = modifiedAfterMs;
  if (modifiedBeforeMs != null) result.modifiedBeforeMs = modifiedBeforeMs;
  if (kind) result.kind = kind;
  return result;
}

function EntryIcon({ entry }: { entry: FbIndexEntry }) {
  if (entry.isDirectory) return <Folder size={16} className="fb-entry-icon fb-entry-icon--folder" />;
  if (isArchiveName(entry.name)) return <FileArchive size={16} className="fb-entry-icon" />;
  if (isImageName(entry.name)) return <ImageIcon size={16} className="fb-entry-icon" />;
  return <FileIcon size={16} className="fb-entry-icon" />;
}

export function GlobalSearchDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n('files-window');
  const indexExclude = useFilesWindowStore((state) => state.settings.indexExclude);
  const [status, setStatus] = useState<FbIndexStatus | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FbIndexEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [history, setHistory] = useState<string[]>(() => loadHistory());
  const inputRef = useRef<HTMLInputElement>(null);
  const seqRef = useRef(0);

  const rememberQuery = useCallback(
    (term: string) => {
      const trimmed = term.trim();
      if (!trimmed) return;
      const next = [trimmed, ...history.filter((item) => item !== trimmed)].slice(0, HISTORY_LIMIT);
      setHistory(next);
      saveHistory(next);
    },
    [history]
  );

  const clearHistory = useCallback(() => {
    setHistory([]);
    saveHistory([]);
  }, []);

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
    const parsed = parseIndexQuery(term);
    const seq = ++seqRef.current;
    if (!parsed.text && !parsed.hasFilter) {
      setResults([]);
      setTotal(0);
      setSearched(false);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    try {
      const response = await fbApi.indexSearch({
        query: parsed.text,
        limit: RESULT_LIMIT,
        ...(parsed.extensions ? { extensions: parsed.extensions } : {}),
        ...(parsed.minSize != null ? { minSize: parsed.minSize } : {}),
        ...(parsed.maxSize != null ? { maxSize: parsed.maxSize } : {}),
        ...(parsed.modifiedAfterMs != null ? { modifiedAfterMs: parsed.modifiedAfterMs } : {}),
        ...(parsed.modifiedBeforeMs != null ? { modifiedBeforeMs: parsed.modifiedBeforeMs } : {}),
        ...(parsed.kind ? { kind: parsed.kind } : {}),
      });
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

  // 增量索引更新（后台监听目录变化）后刷新计数并重跑当前查询
  const queryRef = useRef('');
  queryRef.current = query;
  useEffect(() => {
    let disposed = false;
    const offPromise = onIndexUpdated((event) => {
      if (disposed) return;
      setStatus((prev) =>
        prev ? { ...prev, state: event.state, indexed: event.indexed, current: event.current } : prev
      );
      if (queryRef.current.trim()) void runSearch(queryRef.current);
    });
    return () => {
      disposed = true;
      void offPromise.then((off) => off()).catch(() => {});
    };
  }, [runSearch]);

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
      await fbApi.indexStart(undefined, indexExclude);
    } catch (err) {
      toastError(tr('globalSearch.failed', { message: String(err) }));
      fbApi
        .indexStatus()
        .then(setStatus)
        .catch(() => {});
    }
  }, [indexExclude]);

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
              if (entry) {
                rememberQuery(query);
                openEntry(entry);
              }
            }
          }}
        />

        {error && <p className="fb-dialog__error">{t('globalSearch.failed', { message: error })}</p>}

        {!query.trim() && history.length > 0 && (
          <div className="fb-gsearch__history">
            <div className="fb-gsearch__history-head">
              <span>{t('globalSearch.history')}</span>
              <button type="button" className="fb-linkbtn" onClick={clearHistory}>
                {t('globalSearch.clearHistory')}
              </button>
            </div>
            <ul className="fb-gsearch__history-list">
              {history.map((item) => (
                <li key={item}>
                  <button
                    type="button"
                    className="fb-gsearch__history-item"
                    title={item}
                    onClick={() => setQuery(item)}
                  >
                    {item}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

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
                  onClick={() => {
                    rememberQuery(query);
                    openEntry(entry);
                  }}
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
                      onClick={() => {
                        rememberQuery(query);
                        locateEntry(entry);
                      }}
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

        <p className="fb-dialog__hint">{t('globalSearch.syntaxHint')}</p>
        <p className="fb-dialog__hint fb-gsearch__foot">{t('globalSearch.hint')}</p>
      </div>
    </Modal>
  );
}

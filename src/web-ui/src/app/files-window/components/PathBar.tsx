import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@ai00-x/design-system/react';
import { ArrowLeft, ArrowRight, ArrowUp, ChevronDown, History, Pencil, RefreshCw } from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import { basename, dirname, fbApi, isRootPath, isSpecialPath, joinPath, normalizePath, RECYCLE_PATH } from '../api';
import { useFilesWindowStore } from '../store';

interface PathBarProps {
  path: string;
  canBack: boolean;
  canForward: boolean;
  history: string[];
  historyIndex: number;
  onJumpTo: (index: number) => void;
  onBack: () => void;
  onForward: () => void;
  onUp: () => void;
  onNavigate: (path: string) => void;
  onRefresh: () => void;
  focusRef?: MutableRefObject<(() => void) | null>;
}

interface Segment {
  label: string;
  path: string;
}

function buildSegments(rawPath: string): Segment[] {
  if (!rawPath) return [];
  const path = normalizePath(rawPath);
  const segments: Segment[] = [];
  const driveMatch = /^([a-zA-Z]:)[\\/]?/.exec(path);
  let rest = path;
  let prefix = '';
  if (driveMatch) {
    prefix = `${driveMatch[1]}\\`;
    segments.push({ label: driveMatch[1], path: prefix });
    rest = path.slice(driveMatch[0].length);
  } else if (path.startsWith('/')) {
    prefix = '/';
    segments.push({ label: '/', path: '/' });
    rest = path.slice(1);
  }
  const parts = rest.split(/[\\/]+/).filter(Boolean);
  let current = prefix;
  for (const part of parts) {
    current = current.endsWith('\\') || current.endsWith('/') ? `${current}${part}` : `${current}\\${part}`;
    segments.push({ label: part, path: current });
  }
  return segments;
}

export function PathBar({
  path,
  canBack,
  canForward,
  history,
  historyIndex,
  onJumpTo,
  onBack,
  onForward,
  onUp,
  onNavigate,
  onRefresh,
  focusRef,
}: PathBarProps) {
  const { t } = useI18n('files-window');
  const recent = useFilesWindowStore((state) => state.recent);
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState(path);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [suggestionIndex, setSuggestionIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setAddress(path);
    setEditing(false);
    setSuggestions([]);
  }, [path]);

  const startEditing = useCallback(() => {
    if (isSpecialPath(path)) return;
    setAddress(path);
    setEditing(true);
    setSuggestionIndex(-1);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [path]);

  useEffect(() => {
    if (!focusRef) return;
    focusRef.current = startEditing;
    return () => {
      focusRef.current = null;
    };
  }, [focusRef, startEditing]);

  // 地址栏输入建议：最近位置 + 同级目录前缀匹配（防抖）
  useEffect(() => {
    if (!editing) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const value = address.trim();
      const result: string[] = [];
      const push = (item: string) => {
        if (item && !result.includes(item)) result.push(item);
      };
      if (!value) {
        recent.slice(0, 10).forEach(push);
      } else {
        const lower = value.toLowerCase();
        recent
          .filter((item) => item.toLowerCase().startsWith(lower))
          .slice(0, 6)
          .forEach(push);
        const parent = dirname(value);
        const base = basename(value).toLowerCase();
        if (parent && parent !== value) {
          try {
            const response = await fbApi.listDir({
              path: parent,
              includeHidden: false,
              sortBy: 'name',
              sortOrder: 'asc',
              limit: 1000,
            });
            if (cancelled) return;
            response.entries
              .filter((entry) => entry.isDirectory && entry.name.toLowerCase().startsWith(base))
              .slice(0, 8)
              .forEach((entry) => push(joinPath(parent, entry.name)));
          } catch {
            // 父目录不可读时仅保留最近位置建议
          }
        }
      }
      if (!cancelled) {
        setSuggestions(result.slice(0, 12));
        setSuggestionIndex(-1);
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [address, editing, recent]);

  const segments = useMemo(
    () => (path === RECYCLE_PATH ? [{ label: t('recycle.title'), path: RECYCLE_PATH }] : buildSegments(path)),
    [path, t]
  );
  const parent = useMemo(() => {
    if (!path || isRootPath(path) || isSpecialPath(path)) return '';
    const computed = dirname(path);
    return computed === path ? '' : computed;
  }, [path]);

  const commit = useCallback(
    (value?: string) => {
      const next = (value ?? address).trim();
      if (next) onNavigate(normalizePath(next));
      setEditing(false);
      setSuggestions([]);
    },
    [address, onNavigate]
  );

  const backEntries = useMemo(
    () =>
      history
        .slice(0, historyIndex)
        .map((item, index) => ({ item, index }))
        .reverse(),
    [history, historyIndex]
  );
  const forwardEntries = useMemo(
    () =>
      history
        .slice(historyIndex + 1)
        .map((item, offset) => ({ item, index: historyIndex + 1 + offset })),
    [history, historyIndex]
  );

  return (
    <div className="fb-pathbar" data-fb-region="pathbar">
      <div className="fb-pathbar__nav">
        <button
          type="button"
          className="fb-iconbtn"
          title={t('pathBar.back')}
          aria-label={t('pathBar.back')}
          disabled={!canBack}
          onClick={onBack}
        >
          <ArrowLeft size={15} />
        </button>
        {backEntries.length > 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="fb-iconbtn fb-iconbtn--tiny"
                title={t('toolbar.backHistory')}
                aria-label={t('toolbar.backHistory')}
              >
                <ChevronDown size={10} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>{t('toolbar.backHistory')}</DropdownMenuLabel>
              {backEntries.map(({ item, index }) => (
                <DropdownMenuItem key={`${index}-${item}`} onSelect={() => onJumpTo(index)}>
                  <span className="fb-menu__path">{item || t('pathBar.empty')}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <button
          type="button"
          className="fb-iconbtn"
          title={t('pathBar.forward')}
          aria-label={t('pathBar.forward')}
          disabled={!canForward}
          onClick={onForward}
        >
          <ArrowRight size={15} />
        </button>
        {forwardEntries.length > 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="fb-iconbtn fb-iconbtn--tiny"
                title={t('toolbar.forwardHistory')}
                aria-label={t('toolbar.forwardHistory')}
              >
                <ChevronDown size={10} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>{t('toolbar.forwardHistory')}</DropdownMenuLabel>
              {forwardEntries.map(({ item, index }) => (
                <DropdownMenuItem key={`${index}-${item}`} onSelect={() => onJumpTo(index)}>
                  <span className="fb-menu__path">{item || t('pathBar.empty')}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <button
          type="button"
          className="fb-iconbtn"
          title={t('pathBar.up')}
          aria-label={t('pathBar.up')}
          disabled={!parent}
          onClick={onUp}
        >
          <ArrowUp size={15} />
        </button>
      </div>
      {editing ? (
        <div className="fb-pathbar__editwrap">
          <form
            className="fb-pathbar__form"
            onSubmit={(event) => {
              event.preventDefault();
              commit();
            }}
          >
            <input
              ref={inputRef}
              className="fb-pathbar__input"
              aria-label={t('pathBar.address')}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              onBlur={() => {
                window.setTimeout(() => {
                  if (!inputRef.current?.matches(':focus')) {
                    setEditing(false);
                    setSuggestions([]);
                  }
                }, 120);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setEditing(false);
                  setSuggestions([]);
                } else if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  setSuggestionIndex((value) => Math.min(value + 1, suggestions.length - 1));
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  setSuggestionIndex((value) => Math.max(value - 1, -1));
                } else if (event.key === 'Tab') {
                  const picked = suggestionIndex >= 0 ? suggestions[suggestionIndex] : suggestions[0];
                  if (picked) {
                    event.preventDefault();
                    setAddress(picked);
                  }
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  if (suggestionIndex >= 0 && suggestions[suggestionIndex]) {
                    commit(suggestions[suggestionIndex]);
                  } else {
                    commit();
                  }
                }
              }}
            />
          </form>
          {suggestions.length > 0 && (
            <ul className="fb-pathbar__suggest" role="listbox" aria-label={t('toolbar.suggestions')}>
              {suggestions.map((item, index) => (
                <li key={item}>
                  <button
                    type="button"
                    className={`fb-pathbar__suggest-item${index === suggestionIndex ? ' is-active' : ''}`}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      commit(item);
                    }}
                  >
                    <span>{item}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="fb-pathbar__crumbs" onDoubleClick={startEditing}>
          {segments.length === 0 ? (
            <span className="fb-pathbar__empty">{t('pathBar.empty')}</span>
          ) : (
            segments.map((segment, index) => (
              <span className="fb-pathbar__crumb-wrap" key={segment.path}>
                {index > 0 && <span className="fb-pathbar__sep">›</span>}
                <button
                  type="button"
                  className="fb-pathbar__crumb"
                  title={segment.path}
                  onClick={() => onNavigate(segment.path)}
                >
                  {segment.label}
                </button>
              </span>
            ))
          )}
          <button
            type="button"
            className="fb-iconbtn fb-pathbar__edit"
            title={t('pathBar.address')}
            aria-label={t('pathBar.address')}
            onClick={startEditing}
          >
            <Pencil size={13} />
          </button>
        </div>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="fb-iconbtn"
            title={t('pathBar.history')}
            aria-label={t('pathBar.history')}
          >
            <History size={15} />
            <ChevronDown size={11} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>{t('pathBar.recent')}</DropdownMenuLabel>
          {recent.length === 0 ? (
            <DropdownMenuItem disabled>{t('pathBar.empty')}</DropdownMenuItem>
          ) : (
            recent.map((item) => (
              <DropdownMenuItem key={item} onSelect={() => onNavigate(item)}>
                <span className="fb-menu__path">{item}</span>
              </DropdownMenuItem>
            ))
          )}
          {recent.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  try {
                    window.localStorage.removeItem('ai00x.filesWindow.recent');
                  } catch {
                    // ignore
                  }
                  useFilesWindowStore.setState({ recent: [] });
                }}
              >
                {t('pathBar.clearHistory')}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        className="fb-iconbtn"
        title={t('pathBar.refresh')}
        aria-label={t('pathBar.refresh')}
        onClick={onRefresh}
      >
        <RefreshCw size={14} />
      </button>
    </div>
  );
}

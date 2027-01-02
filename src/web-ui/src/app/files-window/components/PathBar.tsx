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
import { basename, isRootPath, normalizePath } from '../api';
import { useFilesWindowStore } from '../store';

interface PathBarProps {
  path: string;
  canBack: boolean;
  canForward: boolean;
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
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setAddress(path);
    setEditing(false);
  }, [path]);

  const startEditing = useCallback(() => {
    setAddress(path);
    setEditing(true);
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

  const segments = useMemo(() => buildSegments(path), [path]);
  const parent = useMemo(() => {
    if (!path || isRootPath(path)) return '';
    const trimmed = path.replace(/[\\/]+$/, '');
    const index = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
    if (index < 0) return '';
    const value = trimmed.slice(0, index);
    if (/^[a-zA-Z]:$/.test(value)) return `${value}\\`;
    return value || '/';
  }, [path]);

  const commit = useCallback(() => {
    const next = address.trim();
    if (next) onNavigate(normalizePath(next));
    setEditing(false);
  }, [address, onNavigate]);

  return (
    <div className="fb-pathbar">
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
            onBlur={() => setEditing(false)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setEditing(false);
              }
            }}
          />
        </form>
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
      <span className="fb-pathbar__current" title={path}>
        {basename(path)}
      </span>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowUp,
  FileText,
  Folder,
  FolderOutput,
  Lock,
  X,
} from 'lucide-react';
import { archiveAPI } from '@/infrastructure/api';
import type { ArchiveListing } from '@/infrastructure/api/service-api/ArchiveAPI';
import { useI18n } from '@/infrastructure/i18n';
import * as actions from '../actions';
import { basename, dirname, formatBytes, formatDate, isImageName } from '../api';

interface ArchivePanelProps {
  archivePath: string;
  innerPath: string;
  history: string[];
  onNavigate: (innerPath: string) => void;
  onBack: () => void;
  onUp: () => void;
  onExit: () => void;
}

interface DirItem {
  kind: 'dir' | 'file';
  name: string;
  /** 归档内路径（目录无尾部斜杠，便于导航与面包屑） */
  path: string;
  /** 归档条目原始路径（解压/读取用） */
  rawPath: string;
  size: number;
  compressedSize: number | null;
  modified: number | null;
  encrypted: boolean;
}

const MAX_PREVIEW_BYTES = 256 * 1024;

function normalizeEntryPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
}

function decodeBase64(base64: string): Uint8Array {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function buildItems(listing: ArchiveListing, innerPath: string): DirItem[] {
  const prefix = innerPath ? `${innerPath.replace(/\/+$/, '')}/` : '';
  const map = new Map<string, DirItem>();
  for (const entry of listing.entries) {
    const normalized = normalizeEntryPath(entry.path);
    if (!normalized || !normalized.startsWith(prefix)) continue;
    const remainder = normalized.slice(prefix.length);
    if (!remainder) continue;
    const parts = remainder.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    const name = parts[0];
    if (parts.length > 1 || entry.isDirectory) {
      const key = `dir:${name}`;
      const existing = map.get(key);
      const dirPath = prefix ? `${prefix}${name}` : name;
      if (existing) {
        existing.size += entry.size;
      } else {
        map.set(key, {
          kind: 'dir',
          name,
          path: dirPath,
          rawPath: `${dirPath}/`,
          size: entry.size,
          compressedSize: null,
          modified: entry.modified,
          encrypted: false,
        });
      }
      continue;
    }
    map.set(`file:${name}`, {
      kind: 'file',
      name,
      path: normalized,
      rawPath: entry.path,
      size: entry.size,
      compressedSize: entry.compressedSize,
      modified: entry.modified,
      encrypted: entry.encrypted,
    });
  }
  return Array.from(map.values()).sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'dir' ? -1 : 1;
    return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

interface PreviewState {
  loading: boolean;
  kind?: 'text' | 'image' | 'binary';
  text?: string;
  imageUrl?: string;
  truncated?: boolean;
  error?: string;
}

export function ArchivePanel({
  archivePath,
  innerPath,
  history,
  onNavigate,
  onBack,
  onUp,
  onExit,
}: ArchivePanelProps) {
  const { t } = useI18n('files-window');
  const [listing, setListing] = useState<ArchiveListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [needsPassword, setNeedsPassword] = useState(false);
  const [invalidPassword, setInvalidPassword] = useState(false);
  const [selected, setSelected] = useState<DirItem | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const previewTokenRef = useRef(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    setSelected(null);
    setPreview(null);
    archiveAPI
      .list(archivePath, password || undefined)
      .then((value) => {
        if (!live) return;
        setListing(value);
        setNeedsPassword(false);
        setInvalidPassword(false);
      })
      .catch((reason: unknown) => {
        if (!live) return;
        const message = typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : String(reason);
        if (message.toLowerCase().includes('password required')) {
          setNeedsPassword(true);
          setInvalidPassword(Boolean(password));
          setListing(null);
        } else if (message.toLowerCase().includes('invalid password')) {
          setNeedsPassword(true);
          setInvalidPassword(true);
          setListing(null);
        } else {
          setError(message);
          setListing(null);
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [archivePath, password]);

  const items = useMemo(() => (listing ? buildItems(listing, innerPath) : []), [listing, innerPath]);

  const openItem = useCallback(
    (item: DirItem) => {
      if (item.kind === 'dir') {
        setSelected(null);
        setPreview(null);
        onNavigate(item.path);
        return;
      }
      setSelected(item);
      const token = previewTokenRef.current + 1;
      previewTokenRef.current = token;
      setPreview({ loading: true });
      archiveAPI
        .readEntry(archivePath, item.rawPath, password || undefined, MAX_PREVIEW_BYTES)
        .then((response) => {
          if (previewTokenRef.current !== token) return;
          const bytes = decodeBase64(response.dataBase64);
          if (isImageName(item.name)) {
            setPreview({
              loading: false,
              kind: 'image',
              imageUrl: `data:image/${item.name.toLowerCase().endsWith('.svg') ? 'svg+xml' : item.name.split('.').pop()?.toLowerCase()};base64,${response.dataBase64}`,
              truncated: response.truncated,
            });
            return;
          }
          const hasBinary = bytes.subarray(0, Math.min(bytes.length, 4096)).includes(0);
          if (hasBinary) {
            setPreview({ loading: false, kind: 'binary' });
            return;
          }
          const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
          setPreview({ loading: false, kind: 'text', text, truncated: response.truncated });
        })
        .catch((reason: unknown) => {
          if (previewTokenRef.current !== token) return;
          setPreview({
            loading: false,
            error: typeof reason === 'string' ? reason : String(reason),
          });
        });
    },
    [archivePath, onNavigate, password]
  );

  const submitPassword = () => {
    const value = passwordInput.trim();
    if (!value) return;
    setPassword(value);
    setPasswordInput('');
  };

  const segments = innerPath.split('/').filter(Boolean);
  const archiveName = basename(archivePath);

  return (
    <div className="fb-archive">
      <div className="fb-archive__bar">
        <button
          type="button"
          className="fb-iconbtn"
          title={t('archive.back')}
          aria-label={t('archive.back')}
          disabled={history.length === 0}
          onClick={onBack}
        >
          <ArrowLeft size={15} />
        </button>
        <button
          type="button"
          className="fb-iconbtn"
          title={t('archive.up')}
          aria-label={t('archive.up')}
          disabled={!innerPath}
          onClick={onUp}
        >
          <ArrowUp size={15} />
        </button>
        <span className="fb-archive__crumbs">
          <Archive size={14} className="fb-sidebar__icon" />
          <button type="button" className="fb-pathbar__crumb" title={archivePath} onClick={() => onNavigate('')}>
            {archiveName}
          </button>
          {segments.map((segment, index) => (
            <span key={`${segment}-${index}`} className="fb-pathbar__crumb-wrap">
              <span className="fb-pathbar__sep">›</span>
              <button
                type="button"
                className="fb-pathbar__crumb"
                onClick={() => onNavigate(segments.slice(0, index + 1).join('/'))}
              >
                {segment}
              </button>
            </span>
          ))}
        </span>
        {listing && (
          <span className="fb-archive__meta fb-data">
            {listing.format.toUpperCase()} · {t('archive.entries', { count: listing.entries.length })} ·{' '}
            {formatBytes(listing.totalSize)}
          </span>
        )}
        <button
          type="button"
          className="fb-btn fb-btn--small"
          title={t('archive.extractHere')}
          onClick={() => actions.extractArchiveHere(archivePath)}
        >
          <FolderOutput size={13} />
          {t('archive.extractHere')}
        </button>
        <button
          type="button"
          className="fb-btn fb-btn--small"
          title={t('archive.extractToFolder')}
          onClick={() => actions.extractArchiveToFolder(archivePath)}
        >
          {t('archive.extractToFolder')}
        </button>
        <button type="button" className="fb-btn fb-btn--small" onClick={onExit}>
          <X size={13} />
          {t('archive.exit')}
        </button>
      </div>

      {needsPassword ? (
        <form
          className="fb-archive__gate"
          onSubmit={(event) => {
            event.preventDefault();
            submitPassword();
          }}
        >
          <Lock size={28} className="fb-preview__icon" />
          <strong>{t('archive.password')}</strong>
          <input
            type="password"
            className="fb-input fb-archive__password"
            value={passwordInput}
            placeholder={t('archive.passwordPlaceholder')}
            autoFocus
            onChange={(event) => setPasswordInput(event.target.value)}
          />
          {invalidPassword && <span className="fb-dialog__error">{t('archive.failed', { message: 'invalid password' })}</span>}
          <button type="submit" className="fb-btn fb-btn--primary fb-btn--small">
            {t('archive.unlock')}
          </button>
        </form>
      ) : error ? (
        <div className="fb-pane__state fb-pane__state--error" role="alert">
          <p>{t('archive.failed', { message: error })}</p>
          <button type="button" className="fb-linkbtn" onClick={onExit}>
            {t('archive.exit')}
          </button>
        </div>
      ) : loading ? (
        <div className="fb-pane__state">{t('archive.loading')}</div>
      ) : (
        <div className="fb-archive__body">
          <div className="fb-archive__list" role="listbox">
            {items.length === 0 ? (
              <div className="fb-pane__state">{t('archive.empty')}</div>
            ) : (
              items.map((item) => (
                <div
                  key={`${item.kind}:${item.path}`}
                  className={`fb-archive__item${selected?.path === item.path ? ' is-selected' : ''}`}
                  role="option"
                  aria-selected={selected?.path === item.path}
                  title={item.path}
                  onClick={() => openItem(item)}
                  onDoubleClick={() => {
                    if (item.kind === 'dir') onNavigate(item.path);
                  }}
                >
                  <span className="fb-archive__name">
                    {item.kind === 'dir' ? (
                      <Folder size={14} className="fb-entry-icon fb-entry-icon--folder" />
                    ) : item.encrypted ? (
                      <Lock size={14} className="fb-entry-icon" />
                    ) : (
                      <FileText size={14} className="fb-entry-icon" />
                    )}
                    <span>{item.name}</span>
                  </span>
                  <span className="fb-archive__size fb-data">
                    {item.kind === 'file' ? formatBytes(item.size) : ''}
                  </span>
                  <span className="fb-archive__date fb-data">{formatDate(item.modified ?? 0)}</span>
                  {item.kind === 'file' && (
                    <button
                      type="button"
                      className="fb-btn fb-btn--small"
                      title={t('archive.extractEntry')}
                      onClick={(event) => {
                        event.stopPropagation();
                        actions.extractArchiveEntries(archivePath, [item.rawPath], dirname(archivePath));
                      }}
                    >
                      {t('archive.extractEntry')}
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
          {selected && preview && (
            <div className="fb-archive__preview">
              <strong className="fb-preview__name" title={selected.name}>
                {selected.name}
              </strong>
              {preview.loading ? (
                <span className="fb-dialog__hint">{t('archive.loading')}</span>
              ) : preview.error ? (
                <span className="fb-dialog__error">{preview.error}</span>
              ) : preview.kind === 'image' && preview.imageUrl ? (
                <img className="fb-preview__image" src={preview.imageUrl} alt={selected.name} />
              ) : preview.kind === 'binary' ? (
                <span className="fb-dialog__hint">{t('archive.binary')}</span>
              ) : (
                <pre className="fb-preview__text">{preview.text}</pre>
              )}
              {preview.truncated && <span className="fb-dialog__hint">{t('archive.truncated')}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

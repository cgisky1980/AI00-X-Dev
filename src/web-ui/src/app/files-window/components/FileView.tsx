import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Database,
  File as FileIcon,
  FileArchive,
  FileCode,
  FileCog,
  FileSpreadsheet,
  FileText,
  FileType,
  Folder,
  Image as ImageIcon,
  Music,
  Presentation,
  Video,
} from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import { formatBytes, formatDate, isArchiveName, isImageName } from '../api';
import { getInternalDrag, setInternalDrag } from '../dragState';
import { ALL_COLUMNS, COLUMN_META, DEFAULT_COLUMN_WIDTHS } from '../columns';
import type { ColumnKey, ColumnWidths, FbEntry, GitFileState, GroupBy, SortKey, SortOrder, ViewMode } from '../types';
import { useThumbnail } from '../useThumbnails';

const ROW_HEIGHT = 30;
const GROUP_HEADER_HEIGHT = 28;
const LIST_COLUMN_WIDTH = 220;

const GIT_LETTER: Record<GitFileState, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: '?',
  conflict: '!',
};

interface FlatItem {
  kind: 'header' | 'entry';
  key: string;
  label?: string;
  count?: number;
  entry?: FbEntry;
}

interface FileViewProps {
  path: string;
  entries: FbEntry[];
  view: ViewMode;
  sortBy: SortKey;
  sortOrder: SortOrder;
  showExtensions: boolean;
  showThumbnails: boolean;
  selection: Set<string>;
  cursorPath: string | null;
  columnWidths: ColumnWidths;
  visibleColumns: ColumnKey[];
  onColumnResize: (key: ColumnKey, width: number) => void;
  compareOf?: (entry: FbEntry) => 'same' | 'different' | 'only' | undefined;
  compareLabels?: { same: string; different: string; only: string };
  groupBy: GroupBy;
  iconSize?: number;
  onIconZoom?: (delta: number) => void;
  depthMap?: Map<string, number>;
  inlineExpanded?: Set<string>;
  onToggleInline?: (entry: FbEntry) => void;
  gitOf?: (entry: FbEntry) => GitFileState | undefined;
  onSelect: (entry: FbEntry, modifiers: { ctrl: boolean; shift: boolean }) => void;
  onClearSelection: () => void;
  onOpen: (entry: FbEntry) => void;
  onContextMenu: (entry: FbEntry | null) => void;
  onSort: (key: SortKey) => void;
  onStartDrag: (entry: FbEntry, event: React.DragEvent) => void;
  onDropOn: (targetDir: string, mode: 'copy' | 'move') => void;
  onCursorMove: (entry: FbEntry, modifiers: { shift: boolean; ctrl: boolean }) => void;
  onMarqueeSelect: (paths: string[], additive: boolean) => void;
  onFocusPane: () => void;
}

function displayName(entry: FbEntry, showExtensions: boolean): string {
  if (showExtensions || entry.isDirectory || !entry.extension) return entry.name;
  const suffix = `.${entry.extension}`;
  if (entry.name.toLowerCase().endsWith(suffix.toLowerCase()) && entry.name.length > suffix.length) {
    return entry.name.slice(0, -suffix.length);
  }
  return entry.name;
}

function typeLabel(entry: FbEntry, folderLabel: string, fileLabel: string): string {
  if (entry.isDirectory) return folderLabel;
  if (entry.extension) return entry.extension.toUpperCase();
  return fileLabel;
}

const ICON_BY_EXT: Record<string, typeof FileIcon> = {
  txt: FileText,
  md: FileText,
  markdown: FileText,
  log: FileText,
  doc: FileText,
  docx: FileText,
  odt: FileText,
  rtf: FileText,
  pdf: FileType,
  ts: FileCode,
  tsx: FileCode,
  js: FileCode,
  jsx: FileCode,
  mjs: FileCode,
  cjs: FileCode,
  json: FileCode,
  jsonc: FileCode,
  rs: FileCode,
  py: FileCode,
  go: FileCode,
  java: FileCode,
  c: FileCode,
  h: FileCode,
  cc: FileCode,
  cpp: FileCode,
  hpp: FileCode,
  cs: FileCode,
  rb: FileCode,
  php: FileCode,
  html: FileCode,
  htm: FileCode,
  xml: FileCode,
  css: FileCode,
  scss: FileCode,
  less: FileCode,
  vue: FileCode,
  svelte: FileCode,
  yaml: FileCode,
  yml: FileCode,
  toml: FileCode,
  sh: FileCode,
  bash: FileCode,
  ps1: FileCode,
  sql: FileCode,
  xls: FileSpreadsheet,
  xlsx: FileSpreadsheet,
  xlsm: FileSpreadsheet,
  ods: FileSpreadsheet,
  csv: FileSpreadsheet,
  ppt: Presentation,
  pptx: Presentation,
  odp: Presentation,
  mp3: Music,
  wav: Music,
  flac: Music,
  ogg: Music,
  m4a: Music,
  aac: Music,
  mp4: Video,
  mkv: Video,
  avi: Video,
  mov: Video,
  webm: Video,
  m4v: Video,
  wmv: Video,
  epub: BookOpen,
  mobi: BookOpen,
  db: Database,
  sqlite: Database,
  sqlite3: Database,
  exe: FileCog,
  msi: FileCog,
  bat: FileCog,
  cmd: FileCog,
  dll: FileCog,
  ini: FileCog,
  cfg: FileCog,
  conf: FileCog,
};

export function EntryIcon({ entry, size = 16 }: { entry: FbEntry; size?: number }) {
  if (entry.isDirectory) return <Folder size={size} className="fb-entry-icon fb-entry-icon--folder" />;
  if (isArchiveName(entry.name)) return <FileArchive size={size} className="fb-entry-icon" />;
  if (isImageName(entry.name)) return <ImageIcon size={size} className="fb-entry-icon" />;
  const Icon = (entry.extension && ICON_BY_EXT[entry.extension.toLowerCase()]) || FileIcon;
  return <Icon size={size} className="fb-entry-icon" />;
}

interface TileProps {
  entry: FbEntry;
  label: string;
  compare?: 'same' | 'different' | 'only';
  compareLabel?: string;
  git?: GitFileState;
  gitLabel?: string;
  selected: boolean;
  cursor: boolean;
  artHeight: number;
  thumbSize: number;
  showExtensions: boolean;
  showThumbnails: boolean;
  onSelect: (entry: FbEntry, modifiers: { ctrl: boolean; shift: boolean }) => void;
  onOpen: (entry: FbEntry) => void;
  onContextMenu: (entry: FbEntry | null) => void;
  onStartDrag: (entry: FbEntry, event: React.DragEvent) => void;
  onDropOn: (targetDir: string, mode: 'copy' | 'move') => void;
}

function Tile({
  entry,
  label,
  compare,
  compareLabel,
  git,
  gitLabel,
  selected,
  cursor,
  artHeight,
  thumbSize,
  showExtensions,
  showThumbnails,
  onSelect,
  onOpen,
  onContextMenu,
  onStartDrag,
  onDropOn,
}: TileProps) {
  const thumb = useThumbnail(entry, thumbSize, showThumbnails && !entry.isDirectory);
  const className = `fb-tile${selected ? ' is-selected' : ''}${cursor ? ' is-cursor' : ''}`;
  const glyphSize = Math.max(24, Math.min(96, Math.round(artHeight * 0.55)));
  return (
    <div
      className={className}
      role="option"
      aria-selected={selected}
      aria-label={label}
      draggable
      data-fb-path={entry.path}
      data-fb-drop-target={entry.isDirectory ? entry.path : undefined}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(entry, { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey });
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onOpen(entry);
      }}
      onContextMenu={() => onContextMenu(entry)}
      onDragStart={(event) => onStartDrag(entry, event)}
      onDragOver={(event) => {
        if (!entry.isDirectory) return;
        const drag = getInternalDrag();
        if (!drag || drag.sourceDir === entry.path) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';
      }}
      onDrop={(event) => {
        if (!entry.isDirectory) return;
        const drag = getInternalDrag();
        if (!drag || drag.sourceDir === entry.path) return;
        event.preventDefault();
        event.stopPropagation();
        setInternalDrag(null);
        onDropOn(entry.path, event.ctrlKey ? 'copy' : 'move');
      }}
    >
      <div className="fb-tile__art" style={{ height: artHeight }}>
        {entry.isDirectory ? (
          <Folder size={glyphSize} className="fb-entry-icon fb-entry-icon--folder" />
        ) : thumb ? (
          <img src={thumb} alt="" draggable={false} />
        ) : (
          <EntryIcon entry={entry} size={glyphSize} />
        )}
      </div>
      <span className="fb-tile__name">{displayName(entry, showExtensions)}</span>
      {compare && compareLabel && (
        <span className={`fb-cmp fb-cmp--${compare} fb-tile__cmp`} title={compareLabel} aria-label={compareLabel}>
          {compare === 'same' ? '=' : compare === 'different' ? '≠' : '±'}
        </span>
      )}
      {git && (
        <span className={`fb-git fb-git--${git} fb-tile__git`} title={gitLabel} aria-label={gitLabel}>
          {GIT_LETTER[git]}
        </span>
      )}
    </div>
  );
}

function readDrag(event: React.DragEvent): { paths: string[]; sourceDir: string } | null {
  const drag = getInternalDrag();
  if (drag) return drag;
  try {
    const raw = event.dataTransfer.getData('application/x-ai00x-fb');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { paths?: string[]; sourceDir?: string };
    if (!Array.isArray(parsed.paths) || typeof parsed.sourceDir !== 'string') return null;
    return { paths: parsed.paths, sourceDir: parsed.sourceDir };
  } catch {
    return null;
  }
}

export function FileView({
  path,
  entries,
  view,
  sortBy,
  sortOrder,
  showExtensions,
  showThumbnails,
  selection,
  cursorPath,
  columnWidths,
  visibleColumns,
  onColumnResize,
  compareOf,
  compareLabels,
  groupBy,
  iconSize,
  onIconZoom,
  depthMap,
  inlineExpanded,
  onToggleInline,
  gitOf,
  onSelect,
  onClearSelection,
  onOpen,
  onContextMenu,
  onSort,
  onStartDrag,
  onDropOn,
  onCursorMove,
  onMarqueeSelect,
  onFocusPane,
}: FileViewProps) {
  const { t } = useI18n('files-window');
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [resizing, setResizing] = useState<{ key: ColumnKey; width: number } | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(
    null
  );
  const [hover, setHover] = useState<{
    path: string;
    left: number;
    top: number;
    below: boolean;
  } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const hoverPathRef = useRef<string | null>(null);
  const typeBufferRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const isGrid = view === 'icons' || view === 'large' || view === 'photos';
  const large = view === 'large' || view === 'photos';
  const horizontalList = view === 'list';

  useEffect(() => {
    setCollapsedGroups(new Set());
  }, [path, groupBy]);

  const effectiveWidths = useMemo(() => {
    const merged: Record<ColumnKey, number> = { ...DEFAULT_COLUMN_WIDTHS, ...columnWidths };
    if (resizing) merged[resizing.key] = resizing.width;
    return merged;
  }, [columnWidths, resizing]);

  const shownColumns = useMemo(() => {
    const visible = ALL_COLUMNS.filter((key) => visibleColumns.includes(key));
    return visible.length > 0 ? visible : ALL_COLUMNS;
  }, [visibleColumns]);

  const gridTemplate = useMemo(
    () =>
      shownColumns
        .map((key) => (key === 'name' ? `minmax(${effectiveWidths.name}px, 1fr)` : `${effectiveWidths[key]}px`))
        .join(' '),
    [shownColumns, effectiveWidths]
  );

  const startResize = useCallback(
    (event: React.PointerEvent, key: ColumnKey) => {
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const startWidth = effectiveWidths[key];
      let latest = startWidth;
      const onMove = (moveEvent: PointerEvent) => {
        latest = Math.min(600, Math.max(48, startWidth + (moveEvent.clientX - startX)));
        setResizing({ key, width: latest });
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        setResizing(null);
        onColumnResize(key, latest);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [effectiveWidths, onColumnResize]
  );

  const entryByPath = useMemo(() => new Map(entries.map((entry) => [entry.path, entry])), [entries]);

  const ariaLabelOf = useCallback(
    (entry: FbEntry) => {
      const parts = [entry.name];
      parts.push(
        entry.isDirectory
          ? t('types.folder')
          : entry.extension
            ? `${entry.extension.toUpperCase()} ${t('types.file')}`
            : t('types.file')
      );
      if (!entry.isDirectory) parts.push(formatBytes(entry.size));
      parts.push(formatDate(entry.modifiedMs));
      if (entry.isReadonly) parts.push(t('dialog.properties.readonly'));
      if (entry.isHidden) parts.push(t('dialog.properties.hidden'));
      if (entry.isSymlink) parts.push(t('tooltip.symlink'));
      return parts.join(' · ');
    },
    [t]
  );

  const clearHover = useCallback(() => {
    if (hoverTimerRef.current != null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    hoverPathRef.current = null;
    setHover(null);
  }, []);

  useEffect(() => clearHover, [clearHover, path, view]);

  const handleHoverMove = useCallback(
    (event: React.MouseEvent) => {
      const target = (event.target as Element | null)?.closest('[data-fb-path]') as HTMLElement | null;
      const hoveredPath = target?.getAttribute('data-fb-path') ?? null;
      if (!hoveredPath || !target) {
        if (hoverPathRef.current) clearHover();
        return;
      }
      if (hoverPathRef.current === hoveredPath) return;
      if (hoverTimerRef.current != null) window.clearTimeout(hoverTimerRef.current);
      hoverPathRef.current = hoveredPath;
      const rect = target.getBoundingClientRect();
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        const entry = entryByPath.get(hoveredPath);
        if (!entry) return;
        const below = window.innerHeight - rect.bottom > 240;
        const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - 360));
        setHover({
          path: hoveredPath,
          left,
          top: below ? rect.bottom + 8 : Math.max(8, rect.top - 8),
          below,
        });
      }, 520);
    },
    [clearHover, entryByPath]
  );

  const hoverEntry = hover ? entryByPath.get(hover.path) ?? null : null;
  const hoverKind = hoverEntry
    ? hoverEntry.isDirectory
      ? t('types.folder')
      : isArchiveName(hoverEntry.name)
        ? t('tooltip.archive')
        : isImageName(hoverEntry.name)
          ? t('tooltip.image')
          : hoverEntry.extension
            ? `${hoverEntry.extension.toUpperCase()} ${t('types.file')}`
            : t('types.file')
    : '';

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    setWidth(element.clientWidth);
    setHeight(element.clientHeight);
    const observer = new ResizeObserver((records) => {
      for (const record of records) {
        setWidth(record.contentRect.width);
        setHeight(record.contentRect.height);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [path, view]);

  const tileWidth = isGrid
    ? Math.max(64, Math.min(256, iconSize ?? (large ? 168 : 104)))
    : 104;
  const tileHeight = isGrid ? tileWidth + (large ? 20 : 24) : 128;
  const columns = Math.max(1, Math.floor(Math.max(width - 16, tileWidth) / tileWidth));
  const rowCount = isGrid ? Math.ceil(entries.length / columns) : entries.length;

  const flatItems = useMemo<FlatItem[]>(() => {
    if (isGrid || groupBy === 'none' || view !== 'details') {
      return entries.map((entry) => ({ kind: 'entry', key: entry.path, entry }));
    }
    const groups = new Map<string, { label: string; entries: FbEntry[] }>();
    for (const entry of entries) {
      let key: string;
      let label: string;
      if (groupBy === 'modified') {
        if (!entry.modifiedMs) {
          key = 'unknown';
          label = '—';
        } else {
          const date = new Date(entry.modifiedMs);
          key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
          label = key;
        }
      } else if (entry.isDirectory) {
        key = 'dir';
        label = t('types.folder');
      } else {
        const labelText = entry.extension ? entry.extension.toUpperCase() : t('types.file');
        key = `ext:${labelText.toLowerCase()}`;
        label = labelText;
      }
      const existing = groups.get(key);
      if (existing) existing.entries.push(entry);
      else groups.set(key, { label, entries: [entry] });
    }
    const items: FlatItem[] = [];
    for (const [key, group] of groups) {
      items.push({ kind: 'header', key: `h:${key}`, label: group.label, count: group.entries.length });
      if (!collapsedGroups.has(key)) {
        for (const entry of group.entries) {
          items.push({ kind: 'entry', key: entry.path, entry });
        }
      }
    }
    return items;
  }, [collapsedGroups, entries, groupBy, isGrid, t, view]);

  const rowsPerColumn = Math.max(1, Math.floor((height > 0 ? height - 4 : 400) / ROW_HEIGHT));
  const listColumnCount = Math.max(1, Math.ceil(entries.length / rowsPerColumn));

  const flatIndexByPath = useMemo(() => {
    const map = new Map<string, number>();
    flatItems.forEach((item, index) => {
      if (item.kind === 'entry' && item.entry) map.set(item.entry.path, index);
    });
    return map;
  }, [flatItems]);

  const estimateSize = useCallback(
    (index: number) => {
      if (isGrid) return tileHeight;
      const item = flatItems[index];
      return item?.kind === 'header' ? GROUP_HEADER_HEIGHT : ROW_HEIGHT;
    },
    [flatItems, isGrid, tileHeight]
  );

  const virtualizer = useVirtualizer({
    count: horizontalList ? listColumnCount : isGrid ? rowCount : flatItems.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: horizontalList ? () => LIST_COLUMN_WIDTH : estimateSize,
    horizontal: horizontalList,
    overscan: isGrid ? 4 : horizontalList ? 2 : 14,
  });

  useEffect(() => {
    virtualizer.measure();
    // 分组折叠/展开或列宽变化后重新测量行高
  }, [flatItems, virtualizer]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !isGrid || !onIconZoom) return;
    const handler = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      onIconZoom(event.deltaY < 0 ? 16 : -16);
    };
    element.addEventListener('wheel', handler, { passive: false });
    return () => element.removeEventListener('wheel', handler);
  }, [isGrid, onIconZoom]);

  const cursorIndex = useMemo(() => {
    if (!cursorPath) return -1;
    return entries.findIndex((entry) => entry.path === cursorPath);
  }, [entries, cursorPath]);

  const moveCursor = useCallback(
    (index: number, shift: boolean, ctrl: boolean) => {
      if (index < 0 || index >= entries.length) return;
      const entry = entries[index];
      onCursorMove(entry, { shift, ctrl });
      const rowIndex = horizontalList
        ? Math.floor(index / rowsPerColumn)
        : isGrid
          ? Math.floor(index / columns)
          : flatIndexByPath.get(entry.path) ?? index;
      virtualizer.scrollToIndex(rowIndex, { align: 'auto' });
    },
    [columns, entries, flatIndexByPath, horizontalList, isGrid, onCursorMove, rowsPerColumn, virtualizer]
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (entries.length === 0) return;
      const current = cursorIndex >= 0 ? cursorIndex : 0;
      const shift = event.shiftKey;
      const ctrl = event.ctrlKey || event.metaKey;
      if (event.key === ' ' && ctrl) {
        // Ctrl+Space：切换当前光标项的选中状态（资源管理器习惯）
        event.preventDefault();
        event.stopPropagation();
        const entry = entries[cursorIndex] ?? entries[0];
        if (entry) onSelect(entry, { ctrl: true, shift: false });
        return;
      }
      if (!ctrl && !event.altKey && !event.metaKey && event.key.length === 1 && event.key !== ' ') {
        // 类型跳转：输入字母/数字定位到下一个以该前缀开头的项目
        const now = Date.now();
        if (now - typeBufferRef.current.at > 700) typeBufferRef.current.text = '';
        typeBufferRef.current.text += event.key.toLowerCase();
        typeBufferRef.current.at = now;
        const query = typeBufferRef.current.text;
        const startIndex = cursorIndex >= 0 ? cursorIndex + 1 : 0;
        const ordered = [...entries.slice(startIndex), ...entries.slice(0, startIndex)];
        const match = ordered.find((entry) => entry.name.toLowerCase().startsWith(query));
        if (match) {
          event.preventDefault();
          event.stopPropagation();
          const index = entries.findIndex((entry) => entry.path === match.path);
          moveCursor(index, false, false);
        }
        return;
      }
      let next: number | null = null;
      const pageSize = Math.max(
        1,
        horizontalList
          ? Math.floor((scrollRef.current?.clientWidth ?? 600) / LIST_COLUMN_WIDTH)
          : Math.floor((scrollRef.current?.clientHeight ?? 400) / (isGrid ? tileHeight : ROW_HEIGHT))
      );
      switch (event.key) {
        case 'ArrowDown':
          next = horizontalList ? current + 1 : isGrid ? current + columns : current + 1;
          break;
        case 'ArrowUp':
          next = horizontalList ? current - 1 : isGrid ? current - columns : current - 1;
          break;
        case 'ArrowRight':
          if (horizontalList) next = current + rowsPerColumn;
          else if (isGrid) next = current + 1;
          break;
        case 'ArrowLeft':
          if (horizontalList) next = current - rowsPerColumn;
          else if (isGrid) next = current - 1;
          break;
        case 'Home':
          next = horizontalList ? current - (current % rowsPerColumn) : 0;
          break;
        case 'End':
          next = horizontalList
            ? Math.min(entries.length - 1, current - (current % rowsPerColumn) + rowsPerColumn - 1)
            : entries.length - 1;
          break;
        case 'PageDown':
          next = current + pageSize * (horizontalList ? rowsPerColumn : isGrid ? columns : 1);
          break;
        case 'PageUp':
          next = current - pageSize * (horizontalList ? rowsPerColumn : isGrid ? columns : 1);
          break;
        case 'Enter': {
          event.preventDefault();
          const entry = entries[cursorIndex] ?? entries[0];
          if (entry) onOpen(entry);
          return;
        }
        default:
          return;
      }
      if (next == null) return;
      event.preventDefault();
      event.stopPropagation();
      const clamped = Math.min(Math.max(next, 0), entries.length - 1);
      moveCursor(clamped, shift, ctrl);
    },
    [columns, cursorIndex, entries, horizontalList, isGrid, moveCursor, onOpen, onSelect, rowsPerColumn, tileHeight]
  );

  const handleScrollContextMenu = (event: React.MouseEvent) => {
    const target = event.target as Element;
    if (!target.closest('[data-fb-path]')) {
      onClearSelection();
      onContextMenu(null);
    }
  };

  const renderRow = (entry: FbEntry) => {
    const selected = selection.has(entry.path);
    const cursor = cursorPath === entry.path;
    const cmp = compareOf?.(entry);
    const depth = depthMap?.get(entry.path) ?? 0;
    const git = gitOf?.(entry);
    return (
      <div
        key={entry.path}
        className={`fb-row${selected ? ' is-selected' : ''}${cursor ? ' is-cursor' : ''}`}
        role="option"
        aria-selected={selected}
        aria-label={ariaLabelOf(entry)}
        draggable
        data-fb-path={entry.path}
        data-fb-drop-target={entry.isDirectory ? entry.path : undefined}
        style={
          view === 'details'
            ? {
                gridTemplateColumns: gridTemplate,
                paddingLeft: depth
                  ? `calc(var(--size-gap-2) + ${depth} * var(--size-gap-4))`
                  : undefined,
              }
            : undefined
        }
        onClick={(event) => {
          event.stopPropagation();
          onSelect(entry, { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey });
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          onOpen(entry);
        }}
        onContextMenu={() => onContextMenu(entry)}
        onDragStart={(event) => onStartDrag(entry, event)}
        onDragOver={(event) => {
          if (!entry.isDirectory) return;
          const drag = readDrag(event);
          if (!drag || drag.sourceDir === entry.path) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';
        }}
        onDrop={(event) => {
          if (!entry.isDirectory) return;
          const drag = readDrag(event);
          if (!drag || drag.sourceDir === entry.path) return;
          event.preventDefault();
          event.stopPropagation();
          setInternalDrag(null);
          onDropOn(entry.path, event.ctrlKey ? 'copy' : 'move');
        }}
      >
        <span className="fb-row__name">
          {view === 'details' && onToggleInline && entry.isDirectory && (
            <button
              type="button"
              className="fb-row__twisty"
              aria-label="toggle"
              onClick={(event) => {
                event.stopPropagation();
                onToggleInline(entry);
              }}
            >
              {inlineExpanded?.has(entry.path) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          )}
          <EntryIcon entry={entry} />
          <span className="fb-row__label">{displayName(entry, showExtensions)}</span>
          {git && (
            <span className={`fb-git fb-git--${git}`} title={t(`git.${git}`)} aria-label={t(`git.${git}`)}>
              {GIT_LETTER[git]}
            </span>
          )}
          {cmp && compareLabels && (
            <span
              className={`fb-cmp fb-cmp--${cmp}`}
              title={compareLabels[cmp]}
              aria-label={compareLabels[cmp]}
            >
              {cmp === 'same' ? '=' : cmp === 'different' ? '≠' : '±'}
            </span>
          )}
        </span>
        {view === 'details' && shownColumns.includes('size') && (
          <span className="fb-row__size fb-data">{entry.isDirectory ? '' : formatBytes(entry.size)}</span>
        )}
        {view === 'details' && shownColumns.includes('modified') && (
          <span className="fb-row__date fb-data">{formatDate(entry.modifiedMs)}</span>
        )}
        {view === 'details' && shownColumns.includes('type') && (
          <span className="fb-row__type">{typeLabel(entry, t('types.folder'), t('types.file'))}</span>
        )}
        {view === 'list' && (
          <span className="fb-row__size fb-data">{entry.isDirectory ? '' : formatBytes(entry.size)}</span>
        )}
      </div>
    );
  };

  return (
    <div className={`fb-view fb-view--${view}`}>
      {view === 'details' && (
        <div className="fb-details-head" role="row" style={{ gridTemplateColumns: gridTemplate }}>
          {shownColumns.map((key) => (
            <div key={key} className={`fb-details-head__cell ${COLUMN_META[key].className}`}>
              <button
                type="button"
                className={`fb-details-head__btn${sortBy === key ? ' is-sorted' : ''}`}
                onClick={() => onSort(key)}
              >
                {t(COLUMN_META[key].labelKey)}
                {sortBy === key && <span className="fb-sort-mark">{sortOrder === 'asc' ? '↑' : '↓'}</span>}
              </button>
              {key !== 'type' && (
                <span
                  className="fb-col-resizer"
                  role="separator"
                  aria-orientation="vertical"
                  onPointerDown={(event) => startResize(event, key)}
                />
              )}
            </div>
          ))}
        </div>
      )}
      <div
        ref={scrollRef}
        className="fb-view__scroll"
        role="listbox"
        aria-multiselectable="true"
        aria-label={t('a11y.fileList')}
        data-fb-region-focus
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onFocus={onFocusPane}
        onMouseOver={handleHoverMove}
        onMouseLeave={clearHover}
        onScroll={clearHover}
        onDragStart={clearHover}
        onContextMenu={(event) => {
          clearHover();
          handleScrollContextMenu(event);
        }}
        onMouseDown={(event) => {
          clearHover();
          if (event.button !== 0) return;
          const target = event.target as Element;
          if (target.closest('[data-fb-path]')) return;
          const container = scrollRef.current;
          if (!container) return;
          const rect = container.getBoundingClientRect();
          const startX = event.clientX;
          const startY = event.clientY;
          let latest = { left: 0, top: 0, width: 0, height: 0 };
          let moved = false;
          const onMove = (moveEvent: MouseEvent) => {
            const left = Math.min(startX, moveEvent.clientX);
            const top = Math.min(startY, moveEvent.clientY);
            const width = Math.abs(moveEvent.clientX - startX);
            const height = Math.abs(moveEvent.clientY - startY);
            if (width > 3 || height > 3) moved = true;
            latest = {
              left: left - rect.left + container.scrollLeft,
              top: top - rect.top + container.scrollTop,
              width,
              height,
            };
            setMarquee(latest);
          };
          const onUp = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
            setMarquee(null);
            if (!moved) {
              onClearSelection();
              return;
            }
            const boxLeft = rect.left + latest.left - container.scrollLeft;
            const boxTop = rect.top + latest.top - container.scrollTop;
            const boxRight = boxLeft + latest.width;
            const boxBottom = boxTop + latest.height;
            const paths: string[] = [];
            container.querySelectorAll('[data-fb-path]').forEach((element) => {
              const box = element.getBoundingClientRect();
              if (box.left < boxRight && box.right > boxLeft && box.top < boxBottom && box.bottom > boxTop) {
                const path = element.getAttribute('data-fb-path');
                if (path) paths.push(path);
              }
            });
            onMarqueeSelect(paths, event.ctrlKey || event.metaKey);
          };
          window.addEventListener('mousemove', onMove);
          window.addEventListener('mouseup', onUp);
        }}
      >
        {entries.length === 0 ? (
          <div className="fb-view__empty" />
        ) : isGrid ? (
          <div className="fb-vgrid" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const start = item.index * columns;
              const rowEntries = entries.slice(start, start + columns);
              return (
                <div
                  key={item.key}
                  className="fb-vgrid__row"
                  style={{
                    transform: `translateY(${item.start}px)`,
                    height: item.size,
                    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                  }}
                >
                  {rowEntries.map((entry) => (
                    <Tile
                      key={entry.path}
                      entry={entry}
                      label={ariaLabelOf(entry)}
                      compare={compareOf?.(entry)}
                      compareLabel={(() => {
                        const cmp = compareOf?.(entry);
                        return cmp && compareLabels ? compareLabels[cmp] : undefined;
                      })()}
                      selected={selection.has(entry.path)}
                      cursor={cursorPath === entry.path}
                      git={gitOf?.(entry)}
                      gitLabel={(() => {
                        const state = gitOf?.(entry);
                        return state ? t(`git.${state}`) : undefined;
                      })()}
                      artHeight={Math.max(48, tileWidth - (large ? 8 : 12))}
                      thumbSize={Math.max(64, Math.min(512, tileWidth))}
                      showExtensions={showExtensions}
                      showThumbnails={showThumbnails}
                      onSelect={onSelect}
                      onOpen={onOpen}
                      onContextMenu={onContextMenu}
                      onStartDrag={onStartDrag}
                      onDropOn={onDropOn}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        ) : horizontalList ? (
          <div className="fb-hlist" style={{ width: virtualizer.getTotalSize(), height: '100%' }}>
            {virtualizer.getVirtualItems().map((column) => {
              const start = column.index * rowsPerColumn;
              const colEntries = entries.slice(start, start + rowsPerColumn);
              return (
                <div
                  key={column.key}
                  className="fb-hlist__col"
                  style={{ transform: `translateX(${column.start}px)`, width: column.size }}
                >
                  {colEntries.map((entry) => renderRow(entry))}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="fb-vlist" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const item = flatItems[virtualItem.index];
              if (!item) return null;
              if (item.kind === 'header') {
                const groupKey = item.key.slice(2);
                const collapsed = collapsedGroups.has(groupKey);
                return (
                  <div
                    key={item.key}
                    className="fb-vlist__item"
                    style={{ transform: `translateY(${virtualItem.start}px)`, height: virtualItem.size }}
                  >
                    <button
                      type="button"
                      className="fb-group-head"
                      aria-expanded={!collapsed}
                      onClick={() =>
                        setCollapsedGroups((previous) => {
                          const next = new Set(previous);
                          if (next.has(groupKey)) next.delete(groupKey);
                          else next.add(groupKey);
                          return next;
                        })
                      }
                    >
                      <span className="fb-group-head__arrow">{collapsed ? '▸' : '▾'}</span>
                      <span>{item.label}</span>
                      <small className="fb-data">{item.count}</small>
                    </button>
                  </div>
                );
              }
              return (
                <div
                  key={item.key}
                  className="fb-vlist__item"
                  style={{ transform: `translateY(${virtualItem.start}px)`, height: virtualItem.size }}
                >
                  {item.entry ? renderRow(item.entry) : null}
                </div>
              );
            })}
          </div>
        )}
        {marquee && (
          <div
            className="fb-marquee"
            style={{
              left: marquee.left,
              top: marquee.top,
              width: marquee.width,
              height: marquee.height,
            }}
          />
        )}
      </div>
      {hover &&
        hoverEntry &&
        createPortal(
          <div
            className="fb-hovertip"
            role="tooltip"
            style={{
              left: hover.left,
              top: hover.top,
              transform: hover.below ? undefined : 'translateY(-100%)',
            }}
          >
            <div className="fb-hovertip__head">
              <EntryIcon entry={hoverEntry} size={18} />
              <span className="fb-hovertip__name">{hoverEntry.name}</span>
            </div>
            <dl className="fb-hovertip__meta">
              <dt>{t('tooltip.type')}</dt>
              <dd>{hoverKind}</dd>
              {!hoverEntry.isDirectory && (
                <>
                  <dt>{t('tooltip.size')}</dt>
                  <dd className="fb-data">{formatBytes(hoverEntry.size)}</dd>
                </>
              )}
              <dt>{t('tooltip.modified')}</dt>
              <dd className="fb-data">{formatDate(hoverEntry.modifiedMs)}</dd>
              <dt>{t('tooltip.created')}</dt>
              <dd className="fb-data">{formatDate(hoverEntry.createdMs)}</dd>
              <dt>{t('tooltip.location')}</dt>
              <dd className="fb-hovertip__path">{hoverEntry.path}</dd>
            </dl>
            {(hoverEntry.isReadonly || hoverEntry.isHidden || hoverEntry.isSymlink) && (
              <div className="fb-hovertip__flags">
                {hoverEntry.isReadonly && <span>{t('dialog.properties.readonly')}</span>}
                {hoverEntry.isHidden && <span>{t('dialog.properties.hidden')}</span>}
                {hoverEntry.isSymlink && <span>{t('tooltip.symlink')}</span>}
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
}

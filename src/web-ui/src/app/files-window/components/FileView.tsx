import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { File as FileIcon, FileArchive, Folder, Image as ImageIcon } from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import { formatBytes, formatDate, isArchiveName, isImageName } from '../api';
import { getInternalDrag, setInternalDrag } from '../dragState';
import type { FbEntry, SortKey, SortOrder, ViewMode } from '../types';
import { useThumbnail } from '../useThumbnails';

const ROW_HEIGHT = 30;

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
  onSelect: (entry: FbEntry, modifiers: { ctrl: boolean; shift: boolean }) => void;
  onClearSelection: () => void;
  onOpen: (entry: FbEntry) => void;
  onContextMenu: (entry: FbEntry | null) => void;
  onSort: (key: SortKey) => void;
  onStartDrag: (entry: FbEntry, event: React.DragEvent) => void;
  onDropOn: (targetDir: string, mode: 'copy' | 'move') => void;
  onCursorMove: (entry: FbEntry, modifiers: { shift: boolean; ctrl: boolean }) => void;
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

function EntryIcon({ entry, size = 16 }: { entry: FbEntry; size?: number }) {
  if (entry.isDirectory) return <Folder size={size} className="fb-entry-icon fb-entry-icon--folder" />;
  if (isArchiveName(entry.name)) return <FileArchive size={size} className="fb-entry-icon" />;
  if (isImageName(entry.name)) return <ImageIcon size={size} className="fb-entry-icon" />;
  return <FileIcon size={size} className="fb-entry-icon" />;
}

interface TileProps {
  entry: FbEntry;
  selected: boolean;
  cursor: boolean;
  large: boolean;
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
  selected,
  cursor,
  large,
  showExtensions,
  showThumbnails,
  onSelect,
  onOpen,
  onContextMenu,
  onStartDrag,
  onDropOn,
}: TileProps) {
  const thumbSize = large ? 384 : 192;
  const thumb = useThumbnail(entry, thumbSize, showThumbnails && !entry.isDirectory);
  const className = `fb-tile${selected ? ' is-selected' : ''}${cursor ? ' is-cursor' : ''}`;
  return (
    <div
      className={className}
      role="option"
      aria-selected={selected}
      title={entry.name}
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
      <div className="fb-tile__art">
        {entry.isDirectory ? (
          <Folder size={large ? 56 : 38} className="fb-entry-icon fb-entry-icon--folder" />
        ) : thumb ? (
          <img src={thumb} alt="" draggable={false} />
        ) : (
          <EntryIcon entry={entry} size={large ? 48 : 34} />
        )}
      </div>
      <span className="fb-tile__name">{displayName(entry, showExtensions)}</span>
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
  onSelect,
  onClearSelection,
  onOpen,
  onContextMenu,
  onSort,
  onStartDrag,
  onDropOn,
  onCursorMove,
  onFocusPane,
}: FileViewProps) {
  const { t } = useI18n('files-window');
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const isGrid = view === 'icons' || view === 'large';
  const large = view === 'large';

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver((records) => {
      for (const record of records) {
        setWidth(record.contentRect.width);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [path, view]);

  const tileWidth = large ? 168 : 104;
  const tileHeight = large ? 188 : 128;
  const columns = Math.max(1, Math.floor(Math.max(width - 16, tileWidth) / tileWidth));
  const rowCount = isGrid ? Math.ceil(entries.length / columns) : entries.length;

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => (isGrid ? tileHeight : ROW_HEIGHT),
    overscan: isGrid ? 4 : 14,
  });

  const cursorIndex = useMemo(() => {
    if (!cursorPath) return -1;
    return entries.findIndex((entry) => entry.path === cursorPath);
  }, [entries, cursorPath]);

  const moveCursor = useCallback(
    (index: number, shift: boolean, ctrl: boolean) => {
      if (index < 0 || index >= entries.length) return;
      const entry = entries[index];
      onCursorMove(entry, { shift, ctrl });
      const rowIndex = isGrid ? Math.floor(index / columns) : index;
      virtualizer.scrollToIndex(rowIndex, { align: 'auto' });
    },
    [columns, entries, isGrid, onCursorMove, virtualizer]
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (entries.length === 0) return;
      const current = cursorIndex >= 0 ? cursorIndex : 0;
      const shift = event.shiftKey;
      const ctrl = event.ctrlKey || event.metaKey;
      let next: number | null = null;
      const pageSize = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 400) / (isGrid ? tileHeight : ROW_HEIGHT)));
      switch (event.key) {
        case 'ArrowDown':
          next = isGrid ? current + columns : current + 1;
          break;
        case 'ArrowUp':
          next = isGrid ? current - columns : current - 1;
          break;
        case 'ArrowRight':
          if (isGrid) next = current + 1;
          break;
        case 'ArrowLeft':
          if (isGrid) next = current - 1;
          break;
        case 'Home':
          next = 0;
          break;
        case 'End':
          next = entries.length - 1;
          break;
        case 'PageDown':
          next = current + pageSize * (isGrid ? columns : 1);
          break;
        case 'PageUp':
          next = current - pageSize * (isGrid ? columns : 1);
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
    [columns, cursorIndex, entries, isGrid, moveCursor, onOpen, tileHeight]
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
    return (
      <div
        key={entry.path}
        className={`fb-row${selected ? ' is-selected' : ''}${cursor ? ' is-cursor' : ''}`}
        role="option"
        aria-selected={selected}
        title={entry.name}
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
          <EntryIcon entry={entry} />
          <span className="fb-row__label">{displayName(entry, showExtensions)}</span>
        </span>
        {view === 'details' && (
          <>
            <span className="fb-row__size fb-data">{entry.isDirectory ? '' : formatBytes(entry.size)}</span>
            <span className="fb-row__date fb-data">{formatDate(entry.modifiedMs)}</span>
            <span className="fb-row__type">{typeLabel(entry, t('types.folder'), t('types.file'))}</span>
          </>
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
        <div className="fb-details-head" role="row">
          {(
            [
              ['name', 'columns.name', 'fb-col-name'],
              ['size', 'columns.size', 'fb-col-size'],
              ['modified', 'columns.modified', 'fb-col-date'],
              ['type', 'columns.type', 'fb-col-type'],
            ] as [SortKey, string, string][]
          ).map(([key, labelKey, className]) => (
            <button
              key={key}
              type="button"
              className={`fb-details-head__cell ${className}${sortBy === key ? ' is-sorted' : ''}`}
              onClick={() => onSort(key)}
            >
              {t(labelKey)}
              {sortBy === key && <span className="fb-sort-mark">{sortOrder === 'asc' ? '↑' : '↓'}</span>}
            </button>
          ))}
        </div>
      )}
      <div
        ref={scrollRef}
        className="fb-view__scroll"
        role="listbox"
        aria-multiselectable="true"
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onFocus={onFocusPane}
        onContextMenu={handleScrollContextMenu}
        onClick={(event) => {
          if (event.target === event.currentTarget) onClearSelection();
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
                      selected={selection.has(entry.path)}
                      cursor={cursorPath === entry.path}
                      large={large}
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
        ) : (
          <div className="fb-vlist" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const entry = entries[item.index];
              return (
                <div
                  key={item.key}
                  className="fb-vlist__item"
                  style={{ transform: `translateY(${item.start}px)`, height: item.size }}
                >
                  {renderRow(entry)}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

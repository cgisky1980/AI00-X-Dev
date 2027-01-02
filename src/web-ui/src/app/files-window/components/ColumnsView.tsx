import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Folder } from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import { fbApi, pathKey } from '../api';
import { getInternalDrag, setInternalDrag } from '../dragState';
import { useFilesWindowStore } from '../store';
import type { FbEntry } from '../types';

interface ColumnsViewProps {
  path: string;
  entries: FbEntry[];
  selection: Set<string>;
  cursorPath: string | null;
  showHidden: boolean;
  showExtensions: boolean;
  onNavigate: (path: string) => void;
  onSelect: (entry: FbEntry, modifiers: { ctrl: boolean; shift: boolean }) => void;
  onOpen: (entry: FbEntry) => void;
  onContextMenu: (entry: FbEntry) => void;
  onDropOn: (targetDir: string, mode: 'copy' | 'move') => void;
}

function columnPathsOf(path: string): string[] {
  if (!path) return [];
  const driveMatch = /^([a-zA-Z]:)[\\/]?/.exec(path);
  let root = '';
  let rest = path;
  if (driveMatch) {
    root = `${driveMatch[1]}\\`;
    rest = path.slice(driveMatch[0].length);
  } else if (path.startsWith('/')) {
    root = '/';
    rest = path.slice(1);
  } else {
    return [path];
  }
  const parts = rest.split(/[\\/]+/).filter(Boolean);
  const result: string[] = [root];
  let current = root;
  for (const part of parts) {
    current =
      current.endsWith('\\') || current.endsWith('/') ? `${current}${part}` : `${current}\\${part}`;
    result.push(current);
  }
  return result;
}

function displayName(entry: FbEntry, showExtensions: boolean): string {
  if (showExtensions || entry.isDirectory || !entry.extension) return entry.name;
  const suffix = `.${entry.extension}`;
  if (entry.name.toLowerCase().endsWith(suffix.toLowerCase()) && entry.name.length > suffix.length) {
    return entry.name.slice(0, -suffix.length);
  }
  return entry.name;
}

export function ColumnsView({
  path,
  entries,
  selection,
  cursorPath,
  showHidden,
  showExtensions,
  onNavigate,
  onSelect,
  onOpen,
  onContextMenu,
  onDropOn,
}: ColumnsViewProps) {
  const { t } = useI18n('files-window');
  const refreshTick = useFilesWindowStore((state) => state.refreshTick);
  const [childrenByDir, setChildrenByDir] = useState<Record<string, FbEntry[]>>({});
  const scrollRef = useRef<HTMLDivElement>(null);

  const allPaths = useMemo(() => columnPathsOf(path), [path]);
  const ancestors = useMemo(() => allPaths.slice(0, -1), [allPaths]);

  useEffect(() => {
    let live = true;
    ancestors.forEach((dir) => {
      fbApi
        .listDir({
          path: dir,
          includeHidden: showHidden,
          sortBy: 'name',
          sortOrder: 'asc',
          limit: 2000,
        })
        .then((response) => {
          if (!live) return;
          setChildrenByDir((previous) => ({
            ...previous,
            [pathKey(dir)]: response.entries.filter((entry) => entry.isDirectory),
          }));
        })
        .catch(() => {
          if (live) {
            setChildrenByDir((previous) => ({ ...previous, [pathKey(dir)]: [] }));
          }
        });
    });
    return () => {
      live = false;
    };
  }, [ancestors, showHidden, refreshTick]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    requestAnimationFrame(() => {
      element.scrollLeft = element.scrollWidth;
    });
  }, [path]);

  const dropProps = (dirPath: string) => ({
    'data-fb-drop-target': dirPath,
    onDragOver: (event: React.DragEvent) => {
      const drag = getInternalDrag();
      if (!drag || drag.sourceDir === dirPath) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';
    },
    onDrop: (event: React.DragEvent) => {
      const drag = getInternalDrag();
      if (!drag || drag.sourceDir === dirPath) return;
      event.preventDefault();
      event.stopPropagation();
      setInternalDrag(null);
      onDropOn(dirPath, event.ctrlKey ? 'copy' : 'move');
    },
  });

  return (
    <div className="fb-columns" ref={scrollRef}>
      {ancestors.map((dir, index) => {
        const children = childrenByDir[pathKey(dir)] ?? [];
        const nextPath = allPaths[index + 1] ?? '';
        return (
          <div className="fb-columns__col" key={dir}>
            {children.map((entry) => {
              const isActive = pathKey(entry.path) === pathKey(nextPath);
              return (
                <div
                  key={entry.path}
                  className={`fb-columns__row${isActive ? ' is-active' : ''}`}
                  title={entry.name}
                  onClick={() => onNavigate(entry.path)}
                  {...dropProps(entry.path)}
                >
                  <Folder size={14} className="fb-entry-icon fb-entry-icon--folder" />
                  <span className="fb-columns__name">{entry.name}</span>
                </div>
              );
            })}
          </div>
        );
      })}
      <div className="fb-columns__col fb-columns__col--current">
        {entries.length === 0 ? (
          <div className="fb-columns__empty">{t('empty.folder')}</div>
        ) : (
          entries.map((entry) => {
            const selected = selection.has(entry.path);
            const cursor = cursorPath === entry.path;
            return (
              <div
                key={entry.path}
                className={`fb-columns__row${selected ? ' is-selected' : ''}${cursor ? ' is-cursor' : ''}`}
                title={entry.name}
                data-fb-path={entry.path}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelect(entry, { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey });
                }}
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  onOpen(entry);
                }}
                onContextMenu={() => onContextMenu(entry)}
                {...(entry.isDirectory ? dropProps(entry.path) : {})}
              >
                {entry.isDirectory ? (
                  <Folder size={14} className="fb-entry-icon fb-entry-icon--folder" />
                ) : (
                  <FileText size={14} className="fb-entry-icon" />
                )}
                <span className="fb-columns__name">{displayName(entry, showExtensions)}</span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

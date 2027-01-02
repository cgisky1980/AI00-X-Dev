import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ContextMenu,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@ai00-x/design-system/react';
import {
  ArrowDownUp,
  Check,
  ClipboardPaste,
  Copy,
  Eye,
  EyeOff,
  FilePlus,
  FolderPlus,
  Grid3X3,
  LayoutGrid,
  List,
  PanelRight,
  Pencil,
  Scissors,
  Trash2,
} from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import * as actions from '../actions';
import { pathKey } from '../api';
import { getInternalDrag, setInternalDrag } from '../dragState';
import { registerPaneApi } from '../paneRegistry';
import { useFilesWindowStore } from '../store';
import type { FbEntry, Side, SortKey, SortOrder, TabState, ViewMode } from '../types';
import { useDirectory } from '../useDirectory';
import { FileView } from './FileView';
import { PaneContextMenu } from './PaneContextMenu';
import { PathBar } from './PathBar';
import { PreviewPane } from './PreviewPane';
import { StatusBar } from './StatusBar';

interface PaneProps {
  side: Side;
  tab: TabState;
  isActive: boolean;
  showPreview: boolean;
  previewWidth: number;
}

const VIEW_OPTIONS: { id: ViewMode; icon: typeof List; labelKey: string }[] = [
  { id: 'details', icon: List, labelKey: 'toolbar.views.details' },
  { id: 'list', icon: ArrowDownUp, labelKey: 'toolbar.views.list' },
  { id: 'icons', icon: Grid3X3, labelKey: 'toolbar.views.icons' },
  { id: 'large', icon: LayoutGrid, labelKey: 'toolbar.views.large' },
];

const SORT_OPTIONS: { key: SortKey; labelKey: string }[] = [
  { key: 'name', labelKey: 'toolbar.sortBy.name' },
  { key: 'size', labelKey: 'toolbar.sortBy.size' },
  { key: 'modified', labelKey: 'toolbar.sortBy.modified' },
  { key: 'type', labelKey: 'toolbar.sortBy.type' },
];

export function Pane({ side, tab, isActive, showPreview, previewWidth }: PaneProps) {
  const { t } = useI18n('files-window');
  const settings = useFilesWindowStore((state) => state.settings);
  const folderPrefs = useFilesWindowStore((state) => state.folderPrefs);
  const clipboard = useFilesWindowStore((state) => state.clipboard);
  const path = tab.path;
  const prefs = folderPrefs[pathKey(path)] ?? {};
  const view: ViewMode = prefs.view ?? settings.defaultView;
  const sortBy: SortKey = prefs.sortBy ?? 'name';
  const sortOrder: SortOrder = prefs.sortOrder ?? 'asc';

  const directory = useDirectory(path, sortBy, sortOrder, settings.showHidden);
  const [filter, setFilter] = useState('');
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [cursorPath, setCursorPath] = useState<string | null>(null);
  const [anchorPath, setAnchorPath] = useState<string | null>(null);
  const [contextTarget, setContextTarget] = useState<FbEntry | null>(null);

  const filterInputRef = useRef<HTMLInputElement>(null);
  const addressFocusRef = useRef<(() => void) | null>(null);
  const listFocusRef = useRef<(() => void) | null>(null);
  const paneRootRef = useRef<HTMLElement>(null);

  const filteredEntries = useMemo(() => {
    const term = filter.trim().toLowerCase();
    if (!term) return directory.entries;
    return directory.entries.filter((entry) => entry.name.toLowerCase().includes(term));
  }, [directory.entries, filter]);

  useEffect(() => {
    setFilter('');
    setSelection(new Set());
    setCursorPath(null);
    setAnchorPath(null);
    setContextTarget(null);
  }, [path]);

  useEffect(() => {
    const available = new Set(directory.entries.map((entry) => entry.path));
    setSelection((previous) => {
      let changed = false;
      const next = new Set<string>();
      previous.forEach((item) => {
        if (available.has(item)) next.add(item);
        else changed = true;
      });
      return changed ? next : previous;
    });
    setCursorPath((previous) => (previous && available.has(previous) ? previous : null));
    setAnchorPath((previous) => (previous && available.has(previous) ? previous : null));
  }, [directory.entries]);

  const selectedEntries = useMemo(
    () => filteredEntries.filter((entry) => selection.has(entry.path)),
    [filteredEntries, selection]
  );
  const cursorEntry = useMemo(
    () => filteredEntries.find((entry) => entry.path === cursorPath) ?? null,
    [filteredEntries, cursorPath]
  );
  const folderCounts = useMemo(() => {
    let folders = 0;
    let files = 0;
    for (const entry of directory.entries) {
      if (entry.isDirectory) folders += 1;
      else files += 1;
    }
    return { folders, files };
  }, [directory.entries]);

  const handleSelect = useCallback(
    (entry: FbEntry, modifiers: { ctrl: boolean; shift: boolean }) => {
      setCursorPath(entry.path);
      if (modifiers.shift && anchorPath) {
        const from = filteredEntries.findIndex((item) => item.path === anchorPath);
        const to = filteredEntries.findIndex((item) => item.path === entry.path);
        if (from >= 0 && to >= 0) {
          const [lo, hi] = from <= to ? [from, to] : [to, from];
          setSelection(new Set(filteredEntries.slice(lo, hi + 1).map((item) => item.path)));
          return;
        }
      }
      if (modifiers.ctrl) {
        setSelection((previous) => {
          const next = new Set(previous);
          if (next.has(entry.path)) next.delete(entry.path);
          else next.add(entry.path);
          return next;
        });
        setAnchorPath(entry.path);
        return;
      }
      setSelection(new Set([entry.path]));
      setAnchorPath(entry.path);
    },
    [anchorPath, filteredEntries]
  );

  const handleCursorMove = useCallback(
    (entry: FbEntry, modifiers: { shift: boolean; ctrl: boolean }) => {
      setCursorPath(entry.path);
      if (modifiers.shift && anchorPath) {
        const from = filteredEntries.findIndex((item) => item.path === anchorPath);
        const to = filteredEntries.findIndex((item) => item.path === entry.path);
        if (from >= 0 && to >= 0) {
          const [lo, hi] = from <= to ? [from, to] : [to, from];
          setSelection(new Set(filteredEntries.slice(lo, hi + 1).map((item) => item.path)));
          return;
        }
      }
      if (modifiers.ctrl) return;
      setSelection(new Set([entry.path]));
      setAnchorPath(entry.path);
    },
    [anchorPath, filteredEntries]
  );

  const handleClearSelection = useCallback(() => {
    setSelection(new Set());
    setCursorPath(null);
    setAnchorPath(null);
  }, []);

  const selectAll = useCallback(() => {
    setSelection(new Set(filteredEntries.map((entry) => entry.path)));
    if (filteredEntries.length > 0) setCursorPath(filteredEntries[0].path);
  }, [filteredEntries]);

  const invertSelection = useCallback(() => {
    setSelection((previous) => {
      const next = new Set<string>();
      filteredEntries.forEach((entry) => {
        if (!previous.has(entry.path)) next.add(entry.path);
      });
      return next;
    });
  }, [filteredEntries]);

  const handleOpen = useCallback(
    (entry: FbEntry) => {
      if (entry.isDirectory) {
        useFilesWindowStore.getState().navigate(tab.id, entry.path);
      } else {
        void actions.openEntry(entry);
      }
    },
    [tab.id]
  );

  const handleContextMenu = useCallback(
    (entry: FbEntry | null) => {
      useFilesWindowStore.getState().setActiveSide(side);
      if (!entry) {
        setContextTarget(null);
        return;
      }
      setContextTarget(entry);
      if (!selection.has(entry.path)) {
        setSelection(new Set([entry.path]));
        setCursorPath(entry.path);
        setAnchorPath(entry.path);
      }
    },
    [selection, side]
  );

  const handleStartDrag = useCallback(
    (entry: FbEntry, event: React.DragEvent) => {
      let paths: string[];
      if (selection.has(entry.path)) {
        paths = filteredEntries.filter((item) => selection.has(item.path)).map((item) => item.path);
      } else {
        paths = [entry.path];
        setSelection(new Set([entry.path]));
        setCursorPath(entry.path);
        setAnchorPath(entry.path);
      }
      const payload = { paths, sourceDir: path };
      setInternalDrag(payload);
      event.dataTransfer.effectAllowed = 'copyMove';
      event.dataTransfer.setData('application/x-ai00x-fb', JSON.stringify(payload));
      event.dataTransfer.setData('text/plain', paths.join('\n'));
    },
    [filteredEntries, path, selection]
  );

  const handleDropOn = useCallback((targetDir: string, mode: 'copy' | 'move') => {
    const drag = getInternalDrag();
    if (!drag) return;
    setInternalDrag(null);
    void actions.startTransfer(mode, drag.paths, targetDir);
  }, []);

  const focusPane = useCallback(() => {
    useFilesWindowStore.getState().setActiveSide(side);
  }, [side]);

  const latest = useRef({
    path,
    entries: filteredEntries,
    selection,
    cursorPath,
    selectAll,
    invertSelection,
    reload: directory.reload,
    view,
    navigate: (target: string) => useFilesWindowStore.getState().navigate(tab.id, target),
    updatePrefs: (patch: { view?: ViewMode }) =>
      useFilesWindowStore.getState().updateFolderPrefs(path, patch),
  });
  useEffect(() => {
    latest.current = {
      path,
      entries: filteredEntries,
      selection,
      cursorPath,
      selectAll,
      invertSelection,
      reload: directory.reload,
      view,
      navigate: (target: string) => useFilesWindowStore.getState().navigate(tab.id, target),
      updatePrefs: (patch: { view?: ViewMode }) =>
        useFilesWindowStore.getState().updateFolderPrefs(path, patch),
    };
  });

  useEffect(() => {
    return registerPaneApi(side, {
      getPath: () => latest.current.path,
      getEntries: () => latest.current.entries,
      getSelectedPaths: () => Array.from(latest.current.selection),
      getSelectedEntries: () =>
        latest.current.entries.filter((entry) => latest.current.selection.has(entry.path)),
      getCursorEntry: () =>
        latest.current.entries.find((entry) => entry.path === latest.current.cursorPath) ?? null,
      setSelection: (paths) => setSelection(new Set(paths)),
      selectAll: () => latest.current.selectAll(),
      invertSelection: () => latest.current.invertSelection(),
      focus: () => listFocusRef.current?.(),
      focusAddress: () => addressFocusRef.current?.(),
      focusFilter: () => filterInputRef.current?.focus(),
      toggleView: (nextView) => {
        const target = nextView ?? (latest.current.view === 'details' ? 'icons' : 'details');
        latest.current.updatePrefs({ view: target });
      },
      reload: () => latest.current.reload(),
    });
  }, [side]);

  useEffect(() => {
    listFocusRef.current = () => {
      const scroll = paneRootRef.current?.querySelector<HTMLElement>('.fb-view__scroll');
      scroll?.focus();
    };
  }, []);

  const updateView = (next: ViewMode) => {
    useFilesWindowStore.getState().updateFolderPrefs(path, { view: next });
  };

  const setSort = (key: SortKey, order: SortOrder) => {
    useFilesWindowStore.getState().updateFolderPrefs(path, { sortBy: key, sortOrder: order });
  };

  const handleSort = (key: SortKey) => {
    const nextOrder: SortOrder = sortBy === key && sortOrder === 'asc' ? 'desc' : 'asc';
    setSort(key, nextOrder);
  };

  const sortLabel = t(SORT_OPTIONS.find((option) => option.key === sortBy)?.labelKey ?? 'toolbar.sortBy.name');
  const activeTabId = tab.id;
  const canBack = tab.index > 0;
  const canForward = tab.index < tab.history.length - 1;

  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (!open) setContextTarget(null);
      }}
    >
      <section
        ref={paneRootRef}
        className={`fb-pane${isActive ? ' is-active' : ''}`}
        data-fb-pane={side}
        data-fb-drop-target={path}
        onPointerDown={() => focusPane()}
        onContextMenuCapture={() => focusPane()}
      >
        <PathBar
          path={path}
          canBack={canBack}
          canForward={canForward}
          onBack={() => useFilesWindowStore.getState().jump(activeTabId, -1)}
          onForward={() => useFilesWindowStore.getState().jump(activeTabId, 1)}
          onUp={actions.goUp}
          onNavigate={(target) => useFilesWindowStore.getState().navigate(activeTabId, target)}
          onRefresh={actions.refreshActive}
          focusRef={addressFocusRef}
        />

        <div className="fb-toolbar">
          <button
            type="button"
            className="fb-iconbtn"
            title={t('toolbar.newFolder')}
            aria-label={t('toolbar.newFolder')}
            onClick={() => actions.beginNewFolder(path)}
          >
            <FolderPlus size={15} />
          </button>
          <button
            type="button"
            className="fb-iconbtn"
            title={t('toolbar.newFile')}
            aria-label={t('toolbar.newFile')}
            onClick={() => actions.beginNewFile(path)}
          >
            <FilePlus size={15} />
          </button>
          <button
            type="button"
            className="fb-iconbtn"
            title={t('toolbar.rename')}
            aria-label={t('toolbar.rename')}
            disabled={selectedEntries.length === 0 && !cursorEntry}
            onClick={() => actions.beginRename()}
          >
            <Pencil size={15} />
          </button>
          <button
            type="button"
            className="fb-iconbtn"
            title={t('toolbar.delete')}
            aria-label={t('toolbar.delete')}
            disabled={selectedEntries.length === 0 && !cursorEntry}
            onClick={() => void actions.deleteSelection(false)}
          >
            <Trash2 size={15} />
          </button>
          <span className="fb-toolbar__sep" />
          <button
            type="button"
            className="fb-iconbtn"
            title={t('toolbar.cut')}
            aria-label={t('toolbar.cut')}
            disabled={selectedEntries.length === 0}
            onClick={() => actions.copySelection(true)}
          >
            <Scissors size={15} />
          </button>
          <button
            type="button"
            className="fb-iconbtn"
            title={t('toolbar.copy')}
            aria-label={t('toolbar.copy')}
            disabled={selectedEntries.length === 0}
            onClick={() => actions.copySelection(false)}
          >
            <Copy size={15} />
          </button>
          <button
            type="button"
            className="fb-iconbtn"
            title={t('toolbar.paste')}
            aria-label={t('toolbar.paste')}
            disabled={clipboard.paths.length === 0}
            onClick={() => void actions.paste()}
          >
            <ClipboardPaste size={15} />
          </button>
          <span className="fb-toolbar__sep" />
          {VIEW_OPTIONS.map(({ id, icon: Icon, labelKey }) => (
            <button
              key={id}
              type="button"
              className="fb-iconbtn"
              aria-pressed={view === id}
              title={t(labelKey)}
              aria-label={t(labelKey)}
              onClick={() => updateView(id)}
            >
              <Icon size={15} />
            </button>
          ))}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="fb-toolbar__btn"
                title={t('toolbar.sort')}
                aria-label={t('toolbar.sort')}
              >
                <ArrowDownUp size={14} />
                <span>{sortLabel}</span>
                <span className="fb-sort-mark">{sortOrder === 'asc' ? '↑' : '↓'}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>{t('toolbar.sort')}</DropdownMenuLabel>
              {SORT_OPTIONS.map((option) => (
                <DropdownMenuItem key={option.key} onSelect={() => setSort(option.key, sortBy === option.key ? sortOrder : 'asc')}>
                  <span className="fb-menu__check">{sortBy === option.key && <Check size={13} />}</span>
                  {t(option.labelKey)}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setSort(sortBy, 'asc')}>
                <span className="fb-menu__check">{sortOrder === 'asc' && <Check size={13} />}</span>
                {t('toolbar.sortAsc')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSort(sortBy, 'desc')}>
                <span className="fb-menu__check">{sortOrder === 'desc' && <Check size={13} />}</span>
                {t('toolbar.sortDesc')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type="button"
            className="fb-iconbtn"
            aria-pressed={settings.showHidden}
            title={t('toolbar.showHidden')}
            aria-label={t('toolbar.showHidden')}
            onClick={() => actions.toggleHidden()}
          >
            {settings.showHidden ? <Eye size={15} /> : <EyeOff size={15} />}
          </button>
          <button
            type="button"
            className="fb-iconbtn"
            aria-pressed={settings.previewVisible}
            title={t('toolbar.preview')}
            aria-label={t('toolbar.preview')}
            onClick={() => actions.togglePreview()}
          >
            <PanelRight size={15} />
          </button>
          <div className="fb-toolbar__filter">
            <input
              ref={filterInputRef}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={t('toolbar.filter')}
              aria-label={t('toolbar.filter')}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setFilter('');
                  filterInputRef.current?.blur();
                }
              }}
            />
          </div>
        </div>

        <ContextMenuTrigger asChild>
          <div
            className="fb-pane__body"
            onDragOver={(event) => {
              const drag = getInternalDrag();
              if (!drag || drag.sourceDir === path) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';
            }}
            onDrop={(event) => {
              const drag = getInternalDrag();
              if (!drag || drag.sourceDir === path) return;
              event.preventDefault();
              setInternalDrag(null);
              void actions.startTransfer(event.ctrlKey ? 'copy' : 'move', drag.paths, path);
            }}
          >
            <div className="fb-pane__main">
              {directory.error ? (
                <div className="fb-pane__state fb-pane__state--error" role="alert">
                  <p>{t('toast.loadFailed', { message: directory.error })}</p>
                  <button type="button" className="fb-linkbtn" onClick={directory.reload}>
                    {t('commands.refresh')}
                  </button>
                </div>
              ) : directory.loading && filteredEntries.length === 0 ? (
                <div className="fb-pane__state">{t('empty.loading')}</div>
              ) : filteredEntries.length === 0 ? (
                <div className="fb-pane__state">
                  {filter ? t('empty.filter') : t('empty.folder')}
                </div>
              ) : (
                <FileView
                  path={path}
                  entries={filteredEntries}
                  view={view}
                  sortBy={sortBy}
                  sortOrder={sortOrder}
                  showExtensions={settings.showExtensions}
                  showThumbnails={settings.showThumbnails}
                  selection={selection}
                  cursorPath={cursorPath}
                  onSelect={handleSelect}
                  onClearSelection={handleClearSelection}
                  onOpen={handleOpen}
                  onContextMenu={handleContextMenu}
                  onSort={handleSort}
                  onStartDrag={handleStartDrag}
                  onDropOn={handleDropOn}
                  onCursorMove={handleCursorMove}
                  onFocusPane={focusPane}
                />
              )}
            </div>
            {showPreview && (
              <div className="fb-pane__preview" style={{ width: previewWidth }}>
                <div
                  className="fb-pane__resizer"
                  role="separator"
                  aria-orientation="vertical"
                  onPointerDown={(event) => {
                    event.preventDefault();
                    const startX = event.clientX;
                    const startWidth = previewWidth;
                    const onMove = (moveEvent: PointerEvent) => {
                      const next = Math.min(640, Math.max(180, startWidth - (moveEvent.clientX - startX)));
                      useFilesWindowStore.getState().updateSettings({ previewWidth: next });
                    };
                    const onUp = () => {
                      window.removeEventListener('pointermove', onMove);
                      window.removeEventListener('pointerup', onUp);
                    };
                    window.addEventListener('pointermove', onMove);
                    window.addEventListener('pointerup', onUp);
                  }}
                />
                <PreviewPane
                  entry={cursorEntry ?? selectedEntries[0] ?? null}
                  panePath={path}
                  folderCounts={folderCounts}
                />
              </div>
            )}
          </div>
        </ContextMenuTrigger>
        <PaneContextMenu target={contextTarget} selection={selectedEntries} panePath={path} />

        <StatusBar total={directory.total} entries={directory.entries} selectedEntries={selectedEntries} />
      </section>
    </ContextMenu>
  );
}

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
  AlertTriangle,
  ArrowDownUp,
  ArrowLeftRight,
  Check,
  ClipboardPaste,
  Columns2,
  Copy,
  Eye,
  EyeOff,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  GitCompare,
  Grid3X3,
  Image as ImageIcon,
  ImageOff,
  LayoutGrid,
  List,
  PanelRight,
  Pencil,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  SearchX,
  Trash2,
  X,
} from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import * as actions from '../actions';
import { basename, dirname, fbApi, isArchiveName, isImageName, joinPath, pathKey, RECYCLE_PATH } from '../api';
import { getInternalDrag, setInternalDrag } from '../dragState';
import { registerPaneApi } from '../paneRegistry';
import { useFilesWindowStore } from '../store';
import { ALL_COLUMNS } from '../columns';
import type {
  ColumnKey,
  FbEntry,
  FbSearchResult,
  FbSearchState,
  GitFileState,
  Side,
  SortKey,
  SortOrder,
  TabState,
  ViewMode,
} from '../types';
import { useDirectory } from '../useDirectory';
import { ArchivePanel } from './ArchivePanel';
import { ColumnsView } from './ColumnsView';
import { FileView } from './FileView';
import { HomePage } from './HomePage';
import { PaneContextMenu } from './PaneContextMenu';
import { PathBar } from './PathBar';
import { PreviewPane } from './PreviewPane';
import { RecycleBinPage } from './RecycleBinPage';
import { SearchPanel } from './SearchPanel';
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
  { id: 'photos', icon: ImageIcon, labelKey: 'toolbar.views.photos' },
  { id: 'columns', icon: Columns2, labelKey: 'toolbar.views.columns' },
];

const SORT_OPTIONS: { key: SortKey; labelKey: string }[] = [
  { key: 'name', labelKey: 'toolbar.sortBy.name' },
  { key: 'size', labelKey: 'toolbar.sortBy.size' },
  { key: 'modified', labelKey: 'toolbar.sortBy.modified' },
  { key: 'type', labelKey: 'toolbar.sortBy.type' },
];

const tabFilterMemory = new Map<string, string>();

export function Pane({ side, tab, isActive, showPreview, previewWidth }: PaneProps) {
  const { t } = useI18n('files-window');
  const settings = useFilesWindowStore((state) => state.settings);
  const folderPrefs = useFilesWindowStore((state) => state.folderPrefs);
  const clipboard = useFilesWindowStore((state) => state.clipboard);
  const tabs = useFilesWindowStore((state) => state.tabs);
  const rightTabs = useFilesWindowStore((state) => state.rightTabs);
  const leftId = useFilesWindowStore((state) => state.leftId);
  const rightId = useFilesWindowStore((state) => state.rightId);
  const paneTabs = useMemo(
    () =>
      side === 'right'
        ? tabs.filter((item) => rightTabs.includes(item.id))
        : tabs.filter((item) => !rightTabs.includes(item.id)),
    [side, tabs, rightTabs]
  );
  const path = tab.path;
  const otherTab = tabs.find((item) => item.id === (side === 'left' ? rightId : leftId));
  const otherPath = rightId && otherTab ? otherTab.path : '';
  const prefs = folderPrefs[pathKey(path)] ?? {};
  const view: ViewMode = prefs.view ?? settings.defaultView;
  const sortBy: SortKey = prefs.sortBy ?? 'name';
  const sortOrder: SortOrder = prefs.sortOrder ?? 'asc';
  const columnWidths = prefs.columnWidths ?? {};
  const visibleColumns = prefs.visibleColumns ?? ALL_COLUMNS;
  const groupBy = prefs.groupBy ?? 'none';
  const iconSize = prefs.iconSize;

  const directory = useDirectory(path, sortBy, sortOrder, settings.showHidden);
  const [filter, setFilter] = useState(() => tabFilterMemory.get(tab.id) ?? '');
  const [diffOnly, setDiffOnly] = useState(false);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [cursorPath, setCursorPath] = useState<string | null>(null);
  const [anchorPath, setAnchorPath] = useState<string | null>(null);
  const [contextTarget, setContextTarget] = useState<FbEntry | null>(null);
  const [otherEntries, setOtherEntries] = useState<FbEntry[]>([]);
  const [search, setSearch] = useState<FbSearchState | null>(null);
  const [archiveNav, setArchiveNav] = useState<{
    archivePath: string;
    innerPath: string;
    history: string[];
  } | null>(null);
  const [inlineExpanded, setInlineExpanded] = useState<Set<string>>(new Set());
  const [inlineChildren, setInlineChildren] = useState<Record<string, FbEntry[]>>({});
  const [gitMap, setGitMap] = useState<Record<string, GitFileState>>({});
  const [gitBranch, setGitBranch] = useState('');

  const filterInputRef = useRef<HTMLInputElement>(null);
  const lastPathRef = useRef(path);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const focusSearchOnOpenRef = useRef(false);
  const addressFocusRef = useRef<(() => void) | null>(null);
  const listFocusRef = useRef<(() => void) | null>(null);
  const paneRootRef = useRef<HTMLElement>(null);

  const compareEnabled = settings.comparePanes && Boolean(rightId) && Boolean(otherPath) && path !== '';
  const refreshTick = useFilesWindowStore((state) => state.refreshTick);

  useEffect(() => {
    if (!compareEnabled || !otherPath) {
      setOtherEntries([]);
      return;
    }
    let live = true;
    fbApi
      .listDir({
        path: otherPath,
        includeHidden: settings.showHidden,
        sortBy: 'name',
        sortOrder: 'asc',
        limit: 5000,
      })
      .then((response) => {
        if (live) setOtherEntries(response.entries);
      })
      .catch(() => {
        if (live) setOtherEntries([]);
      });
    return () => {
      live = false;
    };
  }, [compareEnabled, otherPath, settings.showHidden, refreshTick]);

  const otherByName = useMemo(
    () => new Map(otherEntries.map((entry) => [entry.name.toLowerCase(), entry])),
    [otherEntries]
  );

  const compareOf = useCallback(
    (entry: FbEntry): 'same' | 'different' | 'only' | undefined => {
      if (!compareEnabled) return undefined;
      const other = otherByName.get(entry.name.toLowerCase());
      if (!other) return 'only';
      if (other.isDirectory !== entry.isDirectory) return 'different';
      if (entry.isDirectory) return 'same';
      return other.size === entry.size && other.modifiedMs === entry.modifiedMs ? 'same' : 'different';
    },
    [compareEnabled, otherByName]
  );

  const baseEntries = useMemo(() => {
    const term = filter.trim().toLowerCase();
    let result =
      view === 'photos'
        ? directory.entries.filter((entry) => !entry.isDirectory && isImageName(entry.name))
        : directory.entries;
    if (term) {
      result = result.filter((entry) => entry.name.toLowerCase().includes(term));
    }
    if (compareEnabled && diffOnly) {
      result = result.filter((entry) => compareOf(entry) !== 'same');
    }
    return result;
  }, [compareEnabled, compareOf, diffOnly, directory.entries, filter, view]);

  const inlineActive = view === 'details' && groupBy === 'none' && inlineExpanded.size > 0;
  const { filteredEntries, depthMap } = useMemo(() => {
    if (!inlineActive) {
      return { filteredEntries: baseEntries, depthMap: new Map<string, number>() };
    }
    const list: FbEntry[] = [];
    const depths = new Map<string, number>();
    const walk = (source: FbEntry[], depth: number) => {
      for (const entry of source) {
        list.push(entry);
        depths.set(entry.path, depth);
        if (entry.isDirectory && inlineExpanded.has(entry.path)) {
          const children = inlineChildren[entry.path];
          if (children) walk(children, depth + 1);
        }
      }
    };
    walk(baseEntries, 0);
    return { filteredEntries: list, depthMap: depths };
  }, [baseEntries, inlineActive, inlineChildren, inlineExpanded]);

  const toggleInline = useCallback((entry: FbEntry) => {
    if (!entry.isDirectory) return;
    setInlineExpanded((previous) => {
      const next = new Set(previous);
      const key = entry.path;
      if (next.has(key)) {
        next.delete(key);
        const prefix = `${key.toLowerCase()}\\`;
        for (const item of Array.from(next)) {
          if (item.toLowerCase().startsWith(prefix)) next.delete(item);
        }
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (inlineExpanded.size === 0) return;
    let live = true;
    const dirs = Array.from(inlineExpanded);
    void (async () => {
      for (const dir of dirs) {
        try {
          const response = await fbApi.listDir({
            path: dir,
            includeHidden: settings.showHidden,
            sortBy,
            sortOrder,
            limit: 1000,
          });
          if (!live) return;
          setInlineChildren((previous) => ({ ...previous, [dir]: response.entries }));
        } catch {
          if (live) setInlineChildren((previous) => ({ ...previous, [dir]: [] }));
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [inlineExpanded, refreshTick, settings.showHidden, sortBy, sortOrder]);

  useEffect(() => {
    if (!settings.showGitStatus || !path) {
      setGitMap({});
      setGitBranch('');
      return;
    }
    let live = true;
    void (async () => {
      try {
        const repo = await fbApi.gitRepository(path);
        if (!live || !repo?.path) return;
        const status = await fbApi.gitStatus(repo.path);
        if (!live) return;
        const repoRoot = repo.path.replace(/[\\/]+$/, '');
        const map: Record<string, GitFileState> = {};
        const classify = (raw: string): GitFileState => {
          if (raw.includes('?')) return 'untracked';
          if (raw.includes('D')) return 'deleted';
          if (raw.includes('A')) return 'added';
          if (raw.includes('R')) return 'renamed';
          return 'modified';
        };
        const put = (relativePath: string, rawStatus: string) => {
          const absolute = joinPath(repoRoot, relativePath.replace(/\//g, '\\'));
          map[pathKey(absolute)] = classify(rawStatus);
        };
        for (const item of [...status.staged, ...status.unstaged]) put(item.path, item.status ?? 'M');
        for (const item of status.untracked) put(item, '?');
        setGitMap(map);
        setGitBranch(status.current_branch ?? '');
      } catch {
        if (live) {
          setGitMap({});
          setGitBranch('');
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [path, refreshTick, settings.showGitStatus]);

  const gitOf = useCallback(
    (entry: FbEntry): GitFileState | undefined => {
      if (!settings.showGitStatus) return undefined;
      const key = pathKey(entry.path);
      if (gitMap[key]) return gitMap[key];
      if (entry.isDirectory) {
        const prefix = `${key}\\`;
        for (const [itemKey, state] of Object.entries(gitMap)) {
          if (itemKey.startsWith(prefix)) return state === 'untracked' ? 'untracked' : 'modified';
        }
      }
      return undefined;
    },
    [gitMap, settings.showGitStatus]
  );

  useEffect(() => {
    tabFilterMemory.set(tab.id, filter);
  }, [tab.id, filter]);

  useEffect(() => {
    if (lastPathRef.current === path) return;
    lastPathRef.current = path;
    setFilter('');
    setDiffOnly(false);
    setInlineExpanded(new Set());
    setInlineChildren({});
    setSelection(new Set());
    setCursorPath(null);
    setAnchorPath(null);
    setContextTarget(null);
    setArchiveNav(null);
    setSearch((previous) => {
      if (previous?.loading && previous.searchId) {
        void fbApi.cancelSearch(previous.searchId).catch(() => {});
      }
      return null;
    });
  }, [path]);

  useEffect(() => {
    if (search && focusSearchOnOpenRef.current) {
      focusSearchOnOpenRef.current = false;
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [search]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string }>).detail;
      if (detail?.path) {
        setArchiveNav({ archivePath: detail.path, innerPath: '', history: [] });
      }
    };
    window.addEventListener('fb-open-archive', handler);
    return () => window.removeEventListener('fb-open-archive', handler);
  }, []);

  const archiveNavigate = useCallback((inner: string) => {
    setArchiveNav((previous) =>
      previous
        ? { ...previous, innerPath: inner, history: [...previous.history, previous.innerPath] }
        : previous
    );
  }, []);

  const archiveBack = useCallback(() => {
    setArchiveNav((previous) => {
      if (!previous || previous.history.length === 0) return previous;
      const history = [...previous.history];
      const innerPath = history.pop() ?? '';
      return { ...previous, innerPath, history };
    });
  }, []);

  const archiveUp = useCallback(() => {
    setArchiveNav((previous) => {
      if (!previous || !previous.innerPath) return previous;
      const parts = previous.innerPath.split('/').filter(Boolean);
      parts.pop();
      return { ...previous, innerPath: parts.join('/'), history: [...previous.history, previous.innerPath] };
    });
  }, []);

  const archiveExit = useCallback(() => setArchiveNav(null), []);

  const focusSearch = useCallback(() => {
    setSearch((previous) => {
      if (previous) return previous;
      focusSearchOnOpenRef.current = true;
      return {
        query: '',
        content: true,
        caseSensitive: false,
        useRegex: false,
        wholeWord: false,
        searchId: '',
        loading: false,
        results: [],
        error: null,
        truncated: false,
        limit: 300,
        executed: false,
      };
    });
    requestAnimationFrame(() => {
      if (searchInputRef.current) {
        focusSearchOnOpenRef.current = false;
        searchInputRef.current.focus();
      }
    });
  }, []);

  const closeSearch = useCallback(() => {
    setSearch((previous) => {
      if (previous?.loading && previous.searchId) {
        void fbApi.cancelSearch(previous.searchId).catch(() => {});
      }
      return null;
    });
  }, []);

  const updateSearch = useCallback((patch: Partial<FbSearchState>) => {
    setSearch((previous) => (previous ? { ...previous, ...patch } : previous));
  }, []);

  const runSearch = useCallback(async () => {
    if (!search) return;
    const query = search.query.trim();
    if (!query) return;
    const searchId = `fb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const limit = 300;
    setSearch({
      ...search,
      loading: true,
      error: null,
      executed: true,
      searchId,
      limit,
      results: [],
      truncated: false,
    });
    try {
      const results = await fbApi.searchFiles({
        rootPath: path,
        pattern: query,
        searchContent: search.content,
        searchId,
        caseSensitive: search.caseSensitive,
        useRegex: search.useRegex,
        wholeWord: search.wholeWord,
        maxResults: limit,
        includeDirectories: true,
      });
      setSearch((previous) =>
        previous && previous.searchId === searchId
          ? { ...previous, loading: false, results, truncated: results.length >= limit }
          : previous
      );
    } catch (reason) {
      const message =
        typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : String(reason);
      setSearch((previous) =>
        previous && previous.searchId === searchId ? { ...previous, loading: false, error: message } : previous
      );
    }
  }, [path, search]);

  const openSearchResult = useCallback(
    (result: FbSearchResult) => {
      if (result.isDirectory) {
        closeSearch();
        useFilesWindowStore.getState().navigate(tab.id, result.path);
        return;
      }
      const dot = result.name.lastIndexOf('.');
      const extension = dot > 0 ? result.name.slice(dot + 1).toLowerCase() : null;
      void actions.openEntry({
        name: result.name,
        path: result.path,
        isDirectory: false,
        isSymlink: false,
        isHidden: false,
        isReadonly: false,
        size: 0,
        modifiedMs: 0,
        createdMs: 0,
        extension,
      });
    },
    [closeSearch, tab.id]
  );

  const openSearchLocation = useCallback(
    (result: FbSearchResult) => {
      closeSearch();
      useFilesWindowStore.getState().navigate(tab.id, dirname(result.path));
    },
    [closeSearch, tab.id]
  );

  useEffect(() => {
    const available = new Set(directory.entries.map((entry) => entry.path));
    Object.values(inlineChildren).forEach((children) => {
      children.forEach((entry) => available.add(entry.path));
    });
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
  }, [directory.entries, inlineChildren]);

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

  const handleMarqueeSelect = useCallback(
    (paths: string[], additive: boolean) => {
      if (paths.length === 0) {
        if (!additive) handleClearSelection();
        return;
      }
      setSelection((previous) => {
        const next = additive ? new Set(previous) : new Set<string>();
        paths.forEach((path) => next.add(path));
        return next;
      });
      setCursorPath(paths[0]);
      setAnchorPath(paths[0]);
    },
    [handleClearSelection]
  );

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
      } else if (isArchiveName(entry.name)) {
        setArchiveNav({ archivePath: entry.path, innerPath: '', history: [] });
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
    focusSearch,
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
      focusSearch,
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
      focusSearch: () => latest.current.focusSearch(),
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

  const handleColumnResize = (key: ColumnKey, width: number) => {
    useFilesWindowStore.getState().updateFolderPrefs(path, {
      columnWidths: { ...columnWidths, [key]: width },
    });
  };

  const toggleColumn = (key: ColumnKey) => {
    const next = visibleColumns.includes(key)
      ? visibleColumns.filter((item) => item !== key)
      : ALL_COLUMNS.filter((item) => visibleColumns.includes(item) || item === key);
    if (!next.includes('name')) next.unshift('name');
    useFilesWindowStore.getState().updateFolderPrefs(path, { visibleColumns: next });
  };

  const setGroupBy = (value: 'none' | 'type' | 'modified') => {
    useFilesWindowStore.getState().updateFolderPrefs(path, { groupBy: value });
  };

  const handleIconZoom = (delta: number) => {
    const current = iconSize ?? (view === 'large' ? 168 : 104);
    const next = Math.max(64, Math.min(256, current + delta));
    useFilesWindowStore.getState().updateFolderPrefs(path, { iconSize: next });
  };

  const sortLabel = t(SORT_OPTIONS.find((option) => option.key === sortBy)?.labelKey ?? 'toolbar.sortBy.name');
  const activeTabId = tab.id;
  const canBack = tab.index > 0;
  const canForward = tab.index < tab.history.length - 1;

  const renderPaneTabs = () => (
    <div className="fb-panetabs" role="tablist" aria-label={t('sidebar.tabs')}>
      {paneTabs.map((item) => {
        const active = item.id === tab.id;
        return (
          <div
            key={item.id}
            className={`fb-panetab${active ? ' is-active' : ''}`}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-ai00x-tab', item.id);
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('application/x-ai00x-tab')) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
            }}
            onDrop={(event) => {
              const fromId = event.dataTransfer.getData('application/x-ai00x-tab');
              if (!fromId || fromId === item.id) return;
              event.preventDefault();
              event.stopPropagation();
              const state = useFilesWindowStore.getState();
              const fromRight = state.rightTabs.includes(fromId);
              if (fromRight === (side === 'right')) state.reorderTabs(fromId, item.id);
              else state.assignTabToPane(fromId, side);
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              className="fb-panetab__main"
              title={item.path || t('pathBar.empty')}
              onClick={() => useFilesWindowStore.getState().assignTabToPane(item.id, side)}
            >
              <Folder size={12} className="fb-entry-icon fb-entry-icon--folder" />
              <span>{item.title || basename(item.path) || t('pathBar.empty')}</span>
            </button>
            {paneTabs.length > 1 && !item.pinned && (
              <button
                type="button"
                className="fb-iconbtn fb-panetab__close"
                title={t('sidebar.closeTab')}
                aria-label={t('sidebar.closeTab')}
                onClick={(event) => {
                  event.stopPropagation();
                  useFilesWindowStore.getState().closeTab(item.id);
                }}
              >
                <X size={11} />
              </button>
            )}
          </div>
        );
      })}
      <button
        type="button"
        className="fb-iconbtn fb-panetab__add"
        title={t('sidebar.newTab')}
        aria-label={t('sidebar.newTab')}
        onClick={() => {
          useFilesWindowStore
            .getState()
            .addTab(path, side === 'right' ? { split: true } : undefined);
        }}
      >
        <Plus size={13} />
      </button>
    </div>
  );

  if (path === '') {
    return (
      <section
        className={`fb-pane fb-pane--home${isActive ? ' is-active' : ''}`}
        data-fb-pane={side}
        onPointerDown={() => focusPane()}
      >
        {renderPaneTabs()}
        <PathBar
          path={path}
          canBack={canBack}
          canForward={canForward}
          history={tab.history}
          historyIndex={tab.index}
          onJumpTo={(index) => useFilesWindowStore.getState().jumpTo(activeTabId, index)}
          onBack={() => useFilesWindowStore.getState().jump(activeTabId, -1)}
          onForward={() => useFilesWindowStore.getState().jump(activeTabId, 1)}
          onUp={actions.goUp}
          onNavigate={(target) => useFilesWindowStore.getState().navigate(activeTabId, target)}
          onRefresh={actions.refreshActive}
          focusRef={addressFocusRef}
        />
        <div className="fb-pane__home">
          <HomePage onNavigate={(target) => useFilesWindowStore.getState().navigate(activeTabId, target)} />
        </div>
      </section>
    );
  }

  if (path === RECYCLE_PATH) {
    return (
      <section
        className={`fb-pane fb-pane--recycle${isActive ? ' is-active' : ''}`}
        data-fb-pane={side}
        onPointerDown={() => focusPane()}
      >
        {renderPaneTabs()}
        <PathBar
          path={path}
          canBack={canBack}
          canForward={canForward}
          history={tab.history}
          historyIndex={tab.index}
          onJumpTo={(index) => useFilesWindowStore.getState().jumpTo(activeTabId, index)}
          onBack={() => useFilesWindowStore.getState().jump(activeTabId, -1)}
          onForward={() => useFilesWindowStore.getState().jump(activeTabId, 1)}
          onUp={actions.goUp}
          onNavigate={(target) => useFilesWindowStore.getState().navigate(activeTabId, target)}
          onRefresh={actions.refreshActive}
          focusRef={addressFocusRef}
        />
        <div className="fb-pane__home">
          <RecycleBinPage />
        </div>
      </section>
    );
  }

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
        {renderPaneTabs()}
        <PathBar
          path={path}
          canBack={canBack}
          canForward={canForward}
          history={tab.history}
          historyIndex={tab.index}
          onJumpTo={(index) => useFilesWindowStore.getState().jumpTo(activeTabId, index)}
          onBack={() => useFilesWindowStore.getState().jump(activeTabId, -1)}
          onForward={() => useFilesWindowStore.getState().jump(activeTabId, 1)}
          onUp={actions.goUp}
          onNavigate={(target) => useFilesWindowStore.getState().navigate(activeTabId, target)}
          onRefresh={actions.refreshActive}
          focusRef={addressFocusRef}
        />

        <div className="fb-toolbar" role="toolbar" aria-label={t('a11y.toolbar')} data-fb-region="toolbar">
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
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="fb-toolbar__btn"
                title={t('toolbar.columns')}
                aria-label={t('toolbar.columns')}
              >
                <Columns2 size={14} />
                <span>{t('toolbar.columns')}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>{t('toolbar.columns')}</DropdownMenuLabel>
              {(['size', 'modified', 'type'] as ColumnKey[]).map((key) => (
                <DropdownMenuItem key={key} onSelect={() => toggleColumn(key)}>
                  <span className="fb-menu__check">
                    {visibleColumns.includes(key) && <Check size={13} />}
                  </span>
                  {t(`columns.${key}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="fb-toolbar__btn"
                title={t('toolbar.groupBy')}
                aria-label={t('toolbar.groupBy')}
              >
                <span>{t('toolbar.groupBy')}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>{t('toolbar.groupBy')}</DropdownMenuLabel>
              {(['none', 'type', 'modified'] as const).map((key) => (
                <DropdownMenuItem key={key} onSelect={() => setGroupBy(key)}>
                  <span className="fb-menu__check">{groupBy === key && <Check size={13} />}</span>
                  {t(`toolbar.group_${key}`)}
                </DropdownMenuItem>
              ))}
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
          {rightId && (
            <>
              <button
                type="button"
                className="fb-iconbtn"
                title={t('toolbar.swap')}
                aria-label={t('toolbar.swap')}
                onClick={() => actions.swapPanes()}
              >
                <ArrowLeftRight size={15} />
              </button>
              <button
                type="button"
                className="fb-iconbtn"
                aria-pressed={settings.syncPanes}
                title={t('toolbar.sync')}
                aria-label={t('toolbar.sync')}
                onClick={() => actions.toggleSyncPanes()}
              >
                <RefreshCw size={14} />
              </button>
              <button
                type="button"
                className="fb-iconbtn"
                aria-pressed={settings.comparePanes}
                title={t('toolbar.compare')}
                aria-label={t('toolbar.compare')}
                onClick={() => actions.toggleComparePanes()}
              >
                <GitCompare size={15} />
              </button>
              {compareEnabled && (
                <button
                  type="button"
                  className="fb-toolbar__btn"
                  aria-pressed={diffOnly}
                  title={t('toolbar.compareOnly')}
                  onClick={() => setDiffOnly((value) => !value)}
                >
                  <span>{t('toolbar.compareOnly')}</span>
                </button>
              )}
            </>
          )}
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
          <button
            type="button"
            className="fb-iconbtn"
            aria-pressed={search != null}
            title={t('commands.searchRecursive')}
            aria-label={t('commands.searchRecursive')}
            onClick={focusSearch}
          >
            <Search size={15} />
          </button>
        </div>

        {archiveNav ? (
          <ArchivePanel
            archivePath={archiveNav.archivePath}
            innerPath={archiveNav.innerPath}
            history={archiveNav.history}
            onNavigate={archiveNavigate}
            onBack={archiveBack}
            onUp={archiveUp}
            onExit={archiveExit}
          />
        ) : search ? (
          <SearchPanel
            rootPath={path}
            state={search}
            inputRef={searchInputRef}
            onChange={updateSearch}
            onRun={() => void runSearch()}
            onClose={closeSearch}
            onOpenResult={openSearchResult}
            onOpenLocation={openSearchLocation}
          />
        ) : (
          <>
        <ContextMenuTrigger asChild>
          <div
            className="fb-pane__body"
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes('application/x-ai00x-tab')) {
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                return;
              }
              const drag = getInternalDrag();
              if (!drag || drag.sourceDir === path) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';
            }}
            onDrop={(event) => {
              const tabId = event.dataTransfer.getData('application/x-ai00x-tab');
              if (tabId) {
                event.preventDefault();
                event.stopPropagation();
                useFilesWindowStore.getState().assignTabToPane(tabId, side);
                return;
              }
              const drag = getInternalDrag();
              if (!drag || drag.sourceDir === path) return;
              event.preventDefault();
              setInternalDrag(null);
              void actions.startTransfer(event.ctrlKey ? 'copy' : 'move', drag.paths, path);
            }}
          >
            <div
              className="fb-pane__main"
              data-fb-region="files"
              aria-busy={directory.loading || undefined}
            >
              {directory.error ? (
                <div className="fb-pane__state fb-pane__state--error" role="alert">
                  <AlertTriangle size={28} className="fb-pane__state-icon" aria-hidden="true" />
                  <strong className="fb-pane__state-title">{t('empty.errorTitle')}</strong>
                  <p>{t('toast.loadFailed', { message: directory.error })}</p>
                  <code className="fb-pane__state-path">{path}</code>
                  <div className="fb-pane__state-actions">
                    <button
                      type="button"
                      className="fb-btn fb-btn--small fb-btn--primary"
                      onClick={directory.reload}
                    >
                      {t('empty.retry')}
                    </button>
                    <button
                      type="button"
                      className="fb-btn fb-btn--small"
                      onClick={() => addressFocusRef.current?.()}
                    >
                      {t('empty.editPath')}
                    </button>
                    <button
                      type="button"
                      className="fb-btn fb-btn--small"
                      onClick={() => useFilesWindowStore.getState().navigate(tab.id, '')}
                    >
                      {t('empty.goHome')}
                    </button>
                  </div>
                </div>
              ) : directory.loading && filteredEntries.length === 0 ? (
                <div className="fb-pane__state fb-pane__state--loading" aria-busy="true">
                  <div className="fb-pane__skeleton" aria-hidden="true">
                    {Array.from({ length: 6 }).map((_, index) => (
                      <span key={index} className="fb-pane__skeleton-row" />
                    ))}
                  </div>
                  <p>{t('empty.loading')}</p>
                </div>
              ) : view === 'columns' ? (
                <ColumnsView
                  path={path}
                  entries={filteredEntries}
                  selection={selection}
                  cursorPath={cursorPath}
                  showHidden={settings.showHidden}
                  showExtensions={settings.showExtensions}
                  onNavigate={(target) => useFilesWindowStore.getState().navigate(tab.id, target)}
                  onSelect={handleSelect}
                  onOpen={handleOpen}
                  onContextMenu={handleContextMenu}
                  onDropOn={handleDropOn}
                />
              ) : filteredEntries.length === 0 ? (
                view === 'photos' && directory.entries.length > 0 ? (
                  <div className="fb-pane__state">
                    <ImageOff size={28} className="fb-pane__state-icon" aria-hidden="true" />
                    <strong className="fb-pane__state-title">{t('empty.noPhotos')}</strong>
                    <p>{t('empty.photosHint')}</p>
                    <div className="fb-pane__state-actions">
                      <button
                        type="button"
                        className="fb-btn fb-btn--small"
                        onClick={() => updateView('details')}
                      >
                        {t('empty.viewDetails')}
                      </button>
                    </div>
                  </div>
                ) : filter ? (
                  <div className="fb-pane__state">
                    <SearchX size={28} className="fb-pane__state-icon" aria-hidden="true" />
                    <strong className="fb-pane__state-title">{t('empty.filter')}</strong>
                    <p>{t('empty.filterHint', { filter })}</p>
                    <div className="fb-pane__state-actions">
                      <button type="button" className="fb-btn fb-btn--small" onClick={() => setFilter('')}>
                        {t('empty.clearFilter')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="fb-pane__state">
                    <FolderOpen size={28} className="fb-pane__state-icon" aria-hidden="true" />
                    <strong className="fb-pane__state-title">{t('empty.folder')}</strong>
                    <p>{t('empty.folderHint')}</p>
                    <div className="fb-pane__state-actions">
                      <button
                        type="button"
                        className="fb-btn fb-btn--small fb-btn--primary"
                        onClick={() => actions.beginNewFolder(path)}
                      >
                        {t('toolbar.newFolder')}
                      </button>
                      <button
                        type="button"
                        className="fb-btn fb-btn--small"
                        onClick={() => actions.beginNewFile(path)}
                      >
                        {t('toolbar.newFile')}
                      </button>
                      <button type="button" className="fb-btn fb-btn--small" onClick={directory.reload}>
                        {t('commands.refresh')}
                      </button>
                      {!settings.showHidden && (
                        <button
                          type="button"
                          className="fb-btn fb-btn--small"
                          onClick={() => actions.toggleHidden()}
                        >
                          {t('empty.showHidden')}
                        </button>
                      )}
                    </div>
                  </div>
                )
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
                  columnWidths={columnWidths}
                  visibleColumns={visibleColumns}
                  onColumnResize={handleColumnResize}
                  compareOf={compareOf}
                  compareLabels={{
                    same: t('toolbar.compareSame'),
                    different: t('toolbar.compareDifferent'),
                    only: side === 'left' ? t('toolbar.compareLeftOnly') : t('toolbar.compareRightOnly'),
                  }}
                  groupBy={groupBy}
                  iconSize={iconSize}
                  onIconZoom={handleIconZoom}
                  depthMap={depthMap}
                  inlineExpanded={inlineExpanded}
                  onToggleInline={groupBy === 'none' ? toggleInline : undefined}
                  gitOf={gitOf}
                  onSelect={handleSelect}
                  onClearSelection={handleClearSelection}
                  onOpen={handleOpen}
                  onContextMenu={handleContextMenu}
                  onSort={handleSort}
                  onStartDrag={handleStartDrag}
                  onDropOn={handleDropOn}
                  onCursorMove={handleCursorMove}
                  onMarqueeSelect={handleMarqueeSelect}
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

        <StatusBar
          total={directory.total}
          entries={directory.entries}
          selectedEntries={selectedEntries}
          gitBranch={gitBranch}
        />
          </>
        )}
      </section>
    </ContextMenu>
  );
}

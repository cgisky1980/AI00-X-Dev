import { create } from 'zustand';
import { fbApi, joinPath, normalizePath, pathKey } from './api';
import type {
  ClipboardState,
  DialogState,
  Favorite,
  FolderPrefs,
  OpProgress,
  Settings,
  Side,
  TabState,
  UndoEntry,
  Workspace,
} from './types';

export const STORAGE_KEYS = {
  settings: 'ai00x.filesWindow.settings',
  folderPrefs: 'ai00x.filesWindow.folderPrefs',
  session: 'ai00x.filesWindow.session',
  closedTabs: 'ai00x.filesWindow.closedTabs',
  favorites: 'ai00x.filesWindow.favorites',
  recent: 'ai00x.filesWindow.recent',
  workspaces: 'ai00x.filesWindow.workspaces',
  startupWorkspace: 'ai00x.filesWindow.startupWorkspace',
} as const;

export const DEFAULT_SETTINGS: Settings = {
  showHidden: false,
  showExtensions: true,
  showThumbnails: true,
  confirmDelete: false,
  confirmPermanentDelete: true,
  defaultView: 'details',
  previewVisible: true,
  previewWidth: 300,
  sidebarCollapsed: false,
  sidebarWidth: 224,
  showTree: true,
  syncPanes: false,
  comparePanes: false,
  showGitStatus: true,
  newTabOpensHome: false,
  indexExclude: [],
  customCommands: [],
  homeHidden: [],
  shortcuts: {},
};

interface SessionSnapshot {
  tabs: TabState[];
  leftId: string;
  rightId: string | null;
  rightTabs?: string[];
  activeSide: Side;
}

export interface FilesWindowState {
  tabs: TabState[];
  leftId: string;
  rightId: string | null;
  rightTabs: string[];
  activeSide: Side;
  closedTabs: TabState[];
  settings: Settings;
  folderPrefs: Record<string, FolderPrefs>;
  favorites: Favorite[];
  recent: string[];
  workspaces: Workspace[];
  startupWorkspaceId: string | null;
  clipboard: ClipboardState;
  ops: OpProgress[];
  undoStack: UndoEntry[];
  dialog: DialogState | null;
  refreshTick: number;

  init: (initialPath?: string) => void;
  addTab: (path: string, opts?: { split?: boolean; activate?: boolean }) => string;
  closeTab: (id: string) => void;
  reopenClosedTab: () => void;
  activateTab: (id: string) => void;
  assignTabToPane: (id: string, side: Side) => void;
  navigate: (id: string, path: string) => void;
  jump: (id: string, delta: number) => void;
  jumpTo: (id: string, index: number) => void;
  reorderTabs: (fromId: string, toId: string) => void;
  setTabPinned: (id: string, pinned: boolean) => void;
  setTabTitle: (id: string, title?: string) => void;
  setActiveSide: (side: Side) => void;
  toggleSplit: () => void;
  swapPanes: () => void;
  updateSettings: (patch: Partial<Settings>) => void;
  updateFolderPrefs: (path: string, patch: Partial<FolderPrefs>) => void;
  addFavorite: (favorite: Favorite) => void;
  removeFavorite: (path: string) => void;
  updateFavorite: (path: string, patch: Partial<Favorite>) => void;
  reorderFavorites: (fromPath: string, toPath: string) => void;
  saveWorkspaceFromTabs: (name: string) => string | null;
  openWorkspace: (id: string) => void;
  updateWorkspace: (id: string, patch: Partial<Pick<Workspace, 'name' | 'paths'>>) => void;
  removeWorkspace: (id: string) => void;
  setStartupWorkspace: (id: string | null) => void;
  setClipboard: (paths: string[], cut: boolean) => void;
  clearClipboard: () => void;
  pushOp: (op: OpProgress) => void;
  updateOp: (op: OpProgress) => void;
  setOpPaused: (jobId: string, paused: boolean) => void;
  removeOp: (jobId: string) => void;
  pushUndo: (entry: UndoEntry) => void;
  popUndo: () => UndoEntry | undefined;
  openDialog: (dialog: DialogState) => void;
  closeDialog: () => void;
  bumpRefresh: () => void;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存储不可用时保持内存状态
  }
}

let tabSerial = 0;

function newTabId(): string {
  tabSerial += 1;
  return `tab-${Date.now().toString(36)}-${tabSerial}`;
}

function createTab(path: string, id?: string): TabState {
  const normalized = normalizePath(path);
  return {
    id: id ?? newTabId(),
    path: normalized,
    history: [normalized],
    index: 0,
    pinned: false,
  };
}

function saveSession(
  state: Pick<FilesWindowState, 'tabs' | 'leftId' | 'rightId' | 'rightTabs' | 'activeSide'>
): void {
  const snapshot: SessionSnapshot = {
    tabs: state.tabs,
    leftId: state.leftId,
    rightId: state.rightId,
    rightTabs: state.rightTabs,
    activeSide: state.activeSide,
  };
  writeJson(STORAGE_KEYS.session, snapshot);
}

function pushRecent(recent: string[], path: string): string[] {
  const key = pathKey(path);
  const next = [path, ...recent.filter((item) => pathKey(item) !== key)];
  return next.slice(0, 20);
}

function loadInitialState(): {
  tabs: TabState[];
  leftId: string;
  rightId: string | null;
  rightTabs: string[];
  activeSide: Side;
  closedTabs: TabState[];
  settings: Settings;
  folderPrefs: Record<string, FolderPrefs>;
  favorites: Favorite[];
  recent: string[];
  workspaces: Workspace[];
  startupWorkspaceId: string | null;
} {
  const savedSettings = readJson<Partial<Settings>>(STORAGE_KEYS.settings, {});
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    ...savedSettings,
    shortcuts: { ...(savedSettings.shortcuts ?? {}) },
  };
  const folderPrefs = readJson<Record<string, FolderPrefs>>(STORAGE_KEYS.folderPrefs, {});
  const favorites = readJson<Favorite[]>(STORAGE_KEYS.favorites, []);
  const recent = readJson<string[]>(STORAGE_KEYS.recent, []);
  const closedTabs = readJson<TabState[]>(STORAGE_KEYS.closedTabs, []);
  const workspaces = readJson<Workspace[]>(STORAGE_KEYS.workspaces, []).filter(
    (item) =>
      item &&
      typeof item.id === 'string' &&
      typeof item.name === 'string' &&
      Array.isArray(item.paths)
  );
  const startupWorkspaceId = readJson<string | null>(STORAGE_KEYS.startupWorkspace, null);
  const session = readJson<SessionSnapshot | null>(STORAGE_KEYS.session, null);
  if (session && Array.isArray(session.tabs) && session.tabs.length > 0) {
    const tabs = session.tabs.filter((tab) => tab && typeof tab.path === 'string');
    if (tabs.length > 0) {
      const leftExists = tabs.some((tab) => tab.id === session.leftId);
      const rightExists = session.rightId != null && tabs.some((tab) => tab.id === session.rightId);
      const ids = new Set(tabs.map((tab) => tab.id));
      const savedRight = Array.isArray(session.rightTabs)
        ? session.rightTabs.filter((id) => typeof id === 'string' && ids.has(id))
        : [];
      const rightTabs = Array.from(
        new Set([...(rightExists && session.rightId ? [session.rightId] : []), ...savedRight])
      );
      return {
        tabs,
        leftId: leftExists ? session.leftId : tabs[0].id,
        rightId: rightExists ? session.rightId : null,
        rightTabs: rightExists ? rightTabs : [],
        activeSide: session.activeSide === 'right' && rightExists ? 'right' : 'left',
        closedTabs,
        settings,
        folderPrefs,
        favorites,
        recent,
        workspaces,
        startupWorkspaceId,
      };
    }
  }
  const initial = createTab('');
  return {
    tabs: [],
    leftId: initial.id,
    rightId: null,
    rightTabs: [],
    activeSide: 'left',
    closedTabs,
    settings,
    folderPrefs,
    favorites,
    recent,
    workspaces,
    startupWorkspaceId,
  };
}

const initial = loadInitialState();

let syncingPane = false;

function relativeSubPath(from: string, to: string): string | null {
  if (!from) return null;
  const fromTrimmed = from.replace(/[\\/]+$/, '');
  const toTrimmed = to.replace(/[\\/]+$/, '');
  const lowerFrom = fromTrimmed.toLowerCase();
  const lowerTo = toTrimmed.toLowerCase();
  if (lowerTo.startsWith(`${lowerFrom}\\`) || lowerTo.startsWith(`${lowerFrom}/`)) {
    return toTrimmed.slice(fromTrimmed.length + 1);
  }
  return null;
}

export const useFilesWindowStore = create<FilesWindowState>()((set, get) => ({
  tabs: initial.tabs,
  leftId: initial.leftId,
  rightId: initial.rightId,
  rightTabs: initial.rightTabs,
  activeSide: initial.activeSide,
  closedTabs: initial.closedTabs,
  settings: initial.settings,
  folderPrefs: initial.folderPrefs,
  favorites: initial.favorites,
  recent: initial.recent,
  workspaces: initial.workspaces,
  startupWorkspaceId: initial.startupWorkspaceId,
  clipboard: { paths: [], cut: false },
  ops: [],
  undoStack: [],
  dialog: null,
  refreshTick: 0,

  init: (initialPath) => {
    const state = get();
    if (initialPath) {
      const path = normalizePath(initialPath);
      if (state.tabs.length === 0) {
        const tab = createTab(path);
        set({
          tabs: [tab],
          leftId: tab.id,
          rightId: null,
          rightTabs: [],
          activeSide: 'left',
          recent: pushRecent(state.recent, path),
        });
        writeJson(STORAGE_KEYS.recent, pushRecent(state.recent, path));
        saveSession(get());
      } else {
        get().addTab(path);
      }
      return;
    }
    if (state.tabs.length > 0) {
      return;
    }
    const tab = createTab('');
    set({ tabs: [tab], leftId: tab.id, rightId: null, rightTabs: [], activeSide: 'left' });
  },

  addTab: (rawPath, opts) => {
    const path = normalizePath(rawPath);
    const tab = createTab(path);
    const state = get();
    const recent = pushRecent(state.recent, path);
    writeJson(STORAGE_KEYS.recent, recent);
    if (opts?.split) {
      set({
        tabs: [...state.tabs, tab],
        rightId: tab.id,
        rightTabs: Array.from(new Set([...state.rightTabs, tab.id])),
        activeSide: 'right',
        recent,
      });
    } else {
      set({
        tabs: [...state.tabs, tab],
        leftId: tab.id,
        activeSide: 'left',
        recent,
      });
    }
    saveSession(get());
    return tab.id;
  },

  closeTab: (id) => {
    const state = get();
    const closing = state.tabs.find((tab) => tab.id === id);
    if (!closing || state.tabs.length <= 1) return;
    const rest = state.tabs.filter((tab) => tab.id !== id);
    const restIds = new Set(rest.map((tab) => tab.id));
    const closedTabs = closing.pinned ? state.closedTabs : [closing, ...state.closedTabs].slice(0, 20);
    writeJson(STORAGE_KEYS.closedTabs, closedTabs);
    const wasRight = state.rightTabs.includes(id);
    const rightTabs = state.rightTabs.filter((tabId) => restIds.has(tabId) && tabId !== id);
    let rightId = state.rightId;
    let leftId = state.leftId;
    let activeSide = state.activeSide;
    if (wasRight) {
      if (rightId === id) {
        const fallbackRight = rightTabs[0];
        if (fallbackRight) {
          rightId = fallbackRight;
          activeSide = 'right';
        } else {
          rightId = null;
          activeSide = 'left';
        }
      }
    } else if (leftId === id) {
      const leftCandidates = rest.filter((tab) => !rightTabs.includes(tab.id));
      const fallback = leftCandidates[0] ?? rest.find((tab) => tab.id !== rightId) ?? rest[0];
      leftId = fallback.id;
    }
    if (rightId != null && !restIds.has(rightId)) {
      rightId = null;
      activeSide = 'left';
    }
    if (rightId == null) {
      rightTabs.length = 0;
      activeSide = 'left';
    }
    set({ tabs: rest, leftId, rightId, rightTabs: [...rightTabs], activeSide, closedTabs });
    saveSession(get());
  },

  reopenClosedTab: () => {
    const state = get();
    if (state.closedTabs.length === 0) return;
    const [tab, ...rest] = state.closedTabs;
    const nextTab: TabState = { ...tab, id: newTabId() };
    writeJson(STORAGE_KEYS.closedTabs, rest);
    set({
      tabs: [...state.tabs, nextTab],
      leftId: nextTab.id,
      activeSide: 'left',
      closedTabs: rest,
    });
    saveSession(get());
  },

  activateTab: (id) => {
    const state = get();
    if (!state.tabs.some((tab) => tab.id === id)) return;
    if (state.rightTabs.includes(id) && state.rightId) {
      set({ rightId: id, activeSide: 'right' });
      saveSession(get());
      return;
    }
    set({ leftId: id, activeSide: 'left' });
    saveSession(get());
  },

  assignTabToPane: (id, side) => {
    const state = get();
    if (!state.tabs.some((tab) => tab.id === id)) return;
    if (side === 'left') {
      const rightTabs = state.rightTabs.filter((tabId) => tabId !== id);
      let rightId = state.rightId;
      if (rightId === id) rightId = rightTabs[0] ?? null;
      if (rightId == null) rightTabs.length = 0;
      set({ leftId: id, rightId, rightTabs: [...rightTabs], activeSide: 'left' });
      saveSession(get());
      return;
    }
    {
      if (!state.rightId) return;
      const rightTabs = Array.from(new Set([...state.rightTabs, id]));
      let leftId = state.leftId;
      if (leftId === id) {
        const fallback = state.tabs.find(
          (tab) => tab.id !== id && !rightTabs.includes(tab.id)
        );
        if (fallback) {
          leftId = fallback.id;
        } else {
          // 仅剩两个标签且右侧已占一个时，交换两侧标签
          const oldRight = state.rightId;
          const nextRightTabs = rightTabs.filter((tabId) => tabId !== oldRight);
          set({
            leftId: oldRight,
            rightId: id,
            rightTabs: Array.from(new Set([id, ...nextRightTabs])),
            activeSide: 'right',
          });
          saveSession(get());
          return;
        }
      }
      set({ leftId, rightId: id, rightTabs, activeSide: 'right' });
    }
    saveSession(get());
  },

  navigate: (id, rawPath) => {
    const path = rawPath === '' ? '' : normalizePath(rawPath);
    if (path === '' && rawPath !== '') return;
    const state = get();
    const sourceTab = state.tabs.find((tab) => tab.id === id);
    const previousPath = sourceTab ? sourceTab.history[sourceTab.index] : '';
    let changed = false;
    const tabs = state.tabs.map((tab) => {
      if (tab.id !== id) return tab;
      const current = tab.history[tab.index];
      if (current === path) return tab;
      changed = true;
      const history = [...tab.history.slice(0, tab.index + 1), path];
      return { ...tab, path, history, index: history.length - 1 };
    });
    if (!changed) return;
    const recent = path ? pushRecent(state.recent, path) : state.recent;
    if (path) writeJson(STORAGE_KEYS.recent, recent);
    set({ tabs, recent });
    saveSession(get());
    if (!syncingPane && state.settings.syncPanes && state.rightId && sourceTab && path) {
      const otherId = id === state.leftId ? state.rightId : id === state.rightId ? state.leftId : null;
      if (otherId) {
        const otherTab = get().tabs.find((tab) => tab.id === otherId);
        if (otherTab && otherTab.path) {
          const relative = relativeSubPath(previousPath, path);
          const target = relative ? joinPath(otherTab.path, relative) : path;
          if (target && target !== otherTab.path) {
            syncingPane = true;
            void fbApi
              .pathExists(target)
              .then((exists) => {
                if (exists) get().navigate(otherId, target);
              })
              .finally(() => {
                syncingPane = false;
              });
          }
        }
      }
    }
  },

  jump: (id, delta) => {
    const state = get();
    let changed = false;
    const tabs = state.tabs.map((tab) => {
      if (tab.id !== id) return tab;
      const index = Math.min(Math.max(tab.index + delta, 0), tab.history.length - 1);
      if (index === tab.index) return tab;
      changed = true;
      return { ...tab, index, path: tab.history[index] };
    });
    if (!changed) return;
    set({ tabs });
    saveSession(get());
  },

  jumpTo: (id, index) => {
    const state = get();
    let changed = false;
    const tabs = state.tabs.map((tab) => {
      if (tab.id !== id) return tab;
      const next = Math.min(Math.max(index, 0), tab.history.length - 1);
      if (next === tab.index) return tab;
      changed = true;
      return { ...tab, index: next, path: tab.history[next] };
    });
    if (!changed) return;
    set({ tabs });
    saveSession(get());
  },

  reorderTabs: (fromId, toId) => {
    if (fromId === toId) return;
    const state = get();
    const fromIndex = state.tabs.findIndex((tab) => tab.id === fromId);
    const toIndex = state.tabs.findIndex((tab) => tab.id === toId);
    if (fromIndex < 0 || toIndex < 0) return;
    const tabs = [...state.tabs];
    const [moved] = tabs.splice(fromIndex, 1);
    tabs.splice(toIndex, 0, moved);
    set({ tabs });
    saveSession(get());
  },

  setTabPinned: (id, pinned) => {
    const tabs = get().tabs.map((tab) => (tab.id === id ? { ...tab, pinned } : tab));
    set({ tabs });
    saveSession(get());
  },

  setTabTitle: (id, title) => {
    const tabs = get().tabs.map((tab) => (tab.id === id ? { ...tab, title } : tab));
    set({ tabs });
    saveSession(get());
  },

  setActiveSide: (side) => {
    if (get().activeSide === side) return;
    set({ activeSide: side });
    saveSession(get());
  },

  toggleSplit: () => {
    const state = get();
    if (state.rightId) {
      set({ rightId: null, rightTabs: [], activeSide: 'left' });
      saveSession(get());
      return;
    }
    const leftTab = state.tabs.find((tab) => tab.id === state.leftId);
    if (!leftTab) return;
    const tab = createTab(leftTab.path);
    set({
      tabs: [...state.tabs, tab],
      rightId: tab.id,
      rightTabs: [tab.id],
      activeSide: 'right',
    });
    saveSession(get());
  },

  swapPanes: () => {
    const state = get();
    if (!state.rightId) return;
    const oldLeftTabs = state.tabs
      .filter((tab) => !state.rightTabs.includes(tab.id))
      .map((tab) => tab.id);
    set({
      leftId: state.rightId,
      rightId: state.leftId,
      rightTabs: oldLeftTabs,
      activeSide: state.activeSide === 'left' ? 'right' : 'left',
    });
    saveSession(get());
  },

  updateSettings: (patch) => {
    const settings = { ...get().settings, ...patch };
    writeJson(STORAGE_KEYS.settings, settings);
    set({ settings });
  },

  updateFolderPrefs: (path, patch) => {
    const key = pathKey(path);
    const folderPrefs = {
      ...get().folderPrefs,
      [key]: { ...(get().folderPrefs[key] ?? {}), ...patch },
    };
    writeJson(STORAGE_KEYS.folderPrefs, folderPrefs);
    set({ folderPrefs });
  },

  addFavorite: (favorite) => {
    const state = get();
    if (state.favorites.some((item) => pathKey(item.path) === pathKey(favorite.path))) return;
    const favorites = [...state.favorites, favorite];
    writeJson(STORAGE_KEYS.favorites, favorites);
    set({ favorites });
  },

  removeFavorite: (path) => {
    const key = pathKey(path);
    const favorites = get().favorites.filter((item) => pathKey(item.path) !== key);
    writeJson(STORAGE_KEYS.favorites, favorites);
    set({ favorites });
  },

  updateFavorite: (path, patch) => {
    const key = pathKey(path);
    const favorites = get().favorites.map((item) =>
      pathKey(item.path) === key ? { ...item, ...patch } : item
    );
    writeJson(STORAGE_KEYS.favorites, favorites);
    set({ favorites });
  },

  reorderFavorites: (fromPath, toPath) => {
    if (pathKey(fromPath) === pathKey(toPath)) return;
    const favorites = [...get().favorites];
    const fromIndex = favorites.findIndex((item) => pathKey(item.path) === pathKey(fromPath));
    const toIndex = favorites.findIndex((item) => pathKey(item.path) === pathKey(toPath));
    if (fromIndex < 0 || toIndex < 0) return;
    const [moved] = favorites.splice(fromIndex, 1);
    favorites.splice(toIndex, 0, moved);
    writeJson(STORAGE_KEYS.favorites, favorites);
    set({ favorites });
  },

  setClipboard: (paths, cut) => set({ clipboard: { paths, cut } }),

  clearClipboard: () => set({ clipboard: { paths: [], cut: false } }),

  pushOp: (op) => set((state) => ({ ops: [...state.ops.filter((item) => item.jobId !== op.jobId), op] })),

  updateOp: (op) =>
    set((state) => ({
      ops: state.ops.map((item) =>
        item.jobId === op.jobId ? { ...op, paused: item.paused ?? op.paused } : item
      ),
    })),

  setOpPaused: (jobId, paused) =>
    set((state) => ({
      ops: state.ops.map((item) => (item.jobId === jobId ? { ...item, paused } : item)),
    })),

  removeOp: (jobId) => set((state) => ({ ops: state.ops.filter((item) => item.jobId !== jobId) })),

  pushUndo: (entry) => set((state) => ({ undoStack: [...state.undoStack.slice(-19), entry] })),

  popUndo: () => {
    const state = get();
    const entry = state.undoStack[state.undoStack.length - 1];
    if (!entry) return undefined;
    set({ undoStack: state.undoStack.slice(0, -1) });
    return entry;
  },

  openDialog: (dialog) => set({ dialog }),

  closeDialog: () => set({ dialog: null }),

  saveWorkspaceFromTabs: (name) => {
    const state = get();
    const ordered = [state.leftId, state.rightId, ...state.tabs.map((tab) => tab.id)].filter(
      (id): id is string => Boolean(id)
    );
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const id of ordered) {
      const tab = state.tabs.find((item) => item.id === id);
      if (!tab || !tab.path || seen.has(tab.path)) continue;
      seen.add(tab.path);
      paths.push(tab.path);
    }
    if (paths.length === 0) return null;
    const workspace: Workspace = {
      id: `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: name.trim() || `${state.workspaces.length + 1}`,
      paths,
      createdAt: Date.now(),
    };
    const workspaces = [...state.workspaces, workspace];
    writeJson(STORAGE_KEYS.workspaces, workspaces);
    set({ workspaces });
    return workspace.id;
  },

  openWorkspace: (id) => {
    const state = get();
    const workspace = state.workspaces.find((item) => item.id === id);
    if (!workspace) return;
    const paths = workspace.paths.filter((path) => typeof path === 'string');
    if (paths.length === 0) return;
    const tabs = paths.map((path) => createTab(path));
    const leftId = tabs[0].id;
    const rightId = tabs.length > 1 ? tabs[1].id : null;
    const recent = paths.reduce((acc, path) => pushRecent(acc, path), state.recent);
    writeJson(STORAGE_KEYS.recent, recent);
    set({
      tabs,
      leftId,
      rightId,
      rightTabs: rightId ? [rightId] : [],
      activeSide: 'left',
      recent,
    });
    saveSession(get());
  },

  updateWorkspace: (id, patch) => {
    const state = get();
    const workspaces = state.workspaces.map((item) =>
      item.id === id
        ? {
            ...item,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.paths !== undefined ? { paths: patch.paths } : {}),
          }
        : item
    );
    writeJson(STORAGE_KEYS.workspaces, workspaces);
    set({ workspaces });
  },

  removeWorkspace: (id) => {
    const state = get();
    const workspaces = state.workspaces.filter((item) => item.id !== id);
    writeJson(STORAGE_KEYS.workspaces, workspaces);
    const startupWorkspaceId = state.startupWorkspaceId === id ? null : state.startupWorkspaceId;
    writeJson(STORAGE_KEYS.startupWorkspace, startupWorkspaceId);
    set({ workspaces, startupWorkspaceId });
  },

  setStartupWorkspace: (id) => {
    writeJson(STORAGE_KEYS.startupWorkspace, id);
    set({ startupWorkspaceId: id });
  },

  bumpRefresh: () => set((state) => ({ refreshTick: state.refreshTick + 1 })),
}));

export function getFolderPrefs(path: string): FolderPrefs {
  return useFilesWindowStore.getState().folderPrefs[pathKey(path)] ?? {};
}

export interface FbEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  isSymlink: boolean;
  isHidden: boolean;
  isReadonly: boolean;
  size: number;
  modifiedMs: number;
  createdMs: number;
  extension: string | null;
}

export interface FbListDirResponse {
  path: string;
  entries: FbEntry[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface FbDrive {
  path: string;
  label: string;
  kind: string;
  totalBytes: number;
  freeBytes: number;
  isReady: boolean;
  fileSystem: string | null;
}

export type SortKey = 'name' | 'size' | 'modified' | 'type';
export type SortOrder = 'asc' | 'desc';
export type ViewMode = 'details' | 'list' | 'icons' | 'large' | 'photos' | 'columns';
export type Side = 'left' | 'right';
export type ColumnKey = 'name' | 'size' | 'modified' | 'type';
export type ColumnWidths = Partial<Record<ColumnKey, number>>;

export type GroupBy = 'none' | 'type' | 'modified';

export interface FolderPrefs {
  view?: ViewMode;
  sortBy?: SortKey;
  sortOrder?: SortOrder;
  columnWidths?: ColumnWidths;
  visibleColumns?: ColumnKey[];
  groupBy?: GroupBy;
  iconSize?: number;
}

export type CustomCommandScope = 'selection' | 'folder' | 'always';

export interface CustomCommand {
  id: string;
  name: string;
  program: string;
  args: string[];
  scope: CustomCommandScope;
}

export interface Settings {
  showHidden: boolean;
  showExtensions: boolean;
  showThumbnails: boolean;
  confirmDelete: boolean;
  confirmPermanentDelete: boolean;
  defaultView: ViewMode;
  previewVisible: boolean;
  previewWidth: number;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  showTree: boolean;
  syncPanes: boolean;
  comparePanes: boolean;
  showGitStatus: boolean;
  newTabOpensHome: boolean;
  indexExclude: string[];
  customCommands: CustomCommand[];
  homeHidden: string[];
  shortcuts: Record<string, string[]>;
}

export type GitFileState = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict';

export interface TabState {
  id: string;
  path: string;
  history: string[];
  index: number;
  pinned: boolean;
  title?: string;
}

export interface Favorite {
  path: string;
  name: string;
  group?: string;
  icon?: string;
}

export interface Workspace {
  id: string;
  name: string;
  paths: string[];
  createdAt: number;
}

export interface ClipboardState {
  paths: string[];
  cut: boolean;
}

export interface OpProgress {
  jobId: string;
  op: string;
  totalFiles: number;
  doneFiles: number;
  totalBytes: number;
  doneBytes: number;
  current: string;
  paused?: boolean;
}

export interface FbUndoEntry {
  from: string | null;
  to: string;
}

export interface FbUndo {
  kind: 'delete_created' | 'move_back';
  entries: FbUndoEntry[];
}

export interface OpDone {
  jobId: string;
  op: string;
  ok: boolean;
  cancelled: boolean;
  message: string | null;
  undo: FbUndo | null;
  affected: number;
}

export interface ConflictItem {
  source: string;
  target: string;
  name: string;
  isDirectory: boolean;
}

export type ConflictAction = 'replace' | 'skip' | 'rename';
export type ExtractConflictAction = 'rename' | 'overwrite' | 'skip';

export interface PendingTransfer {
  op: 'copy' | 'move';
  sources: string[];
  targetDir: string;
  conflicts: ConflictItem[];
  /** 冲突对话框确认后回调（也可直接由对话框执行） */
  defaultAction?: ConflictAction;
}

export interface FbProperties {
  path: string;
  name: string;
  isDirectory: boolean;
  isSymlink: boolean;
  size: number;
  createdMs: number;
  modifiedMs: number;
  accessedMs: number;
  isReadonly: boolean;
  isHidden: boolean;
  extension: string | null;
  linkTarget: string | null;
  sha256: string | null;
}

export interface FbFolderSize {
  bytes: number;
  files: number;
  dirs: number;
}

export interface FbRenamedItem {
  from: string;
  to: string;
}

export interface FbOpErrorItem {
  path: string;
  message: string;
}

export interface FbBatchRenameResponse {
  renamed: FbRenamedItem[];
  skipped: string[];
  errors: FbOpErrorItem[];
}

export interface FbSearchResult {
  path: string;
  name: string;
  isDirectory: boolean;
  matchType: 'fileName' | 'content';
  lineNumber: number | null;
  matchedContent: string | null;
  previewBefore: string | null;
  previewInside: string | null;
  previewAfter: string | null;
}

export interface FbSearchState {
  query: string;
  content: boolean;
  caseSensitive: boolean;
  useRegex: boolean;
  wholeWord: boolean;
  searchId: string;
  loading: boolean;
  results: FbSearchResult[];
  error: string | null;
  truncated: boolean;
  limit: number;
  executed: boolean;
}

export interface QuickLookProbe {
  path: string;
  name: string;
  kind: string;
  size: number;
  text?: string | null;
  truncated: boolean;
  width?: number | null;
  height?: number | null;
}

export interface UndoEntry {
  id: string;
  labelKey: string;
  kind: 'transfer' | 'rename' | 'batch_rename' | 'create';
  undo?: FbUndo;
  rename?: { from: string; to: string };
  batchRename?: { from: string; to: string }[];
  create?: { path: string; isDirectory: boolean };
}

export type InputMode = 'newFolder' | 'newFile' | 'rename';

export type FbIndexState = 'idle' | 'scanning' | 'ready';

export interface FbIndexStatus {
  state: FbIndexState;
  indexed: number;
  current: string;
  roots: string[];
  lastBuiltMs: number;
}

export interface FbIndexProgress {
  state: FbIndexState;
  indexed: number;
  current: string;
  error?: string;
}

export interface FbIndexEntry {
  path: string;
  name: string;
  isDirectory: boolean;
  size: number;
  modifiedMs: number;
}

export interface FbIndexSearchResponse {
  results: FbIndexEntry[];
  total: number;
}

export interface FbRecycleItem {
  id: string;
  name: string;
  originalPath: string;
  deletedMs: number;
  size: number;
  isDirectory: boolean;
  exists: boolean;
}

export interface FbRecycleOutcome {
  done: string[];
  failed: { path: string; message: string }[];
}

export type DialogState =
  | { type: 'conflict'; pending: PendingTransfer }
  | {
      type: 'extractConflict';
      archivePath: string;
      destination: string;
      entries: string[];
      conflicts: string[];
    }
  | { type: 'properties'; path: string }
  | { type: 'batchRename'; paths: string[] }
  | { type: 'settings' }
  | { type: 'palette' }
  | { type: 'globalSearch' }
  | { type: 'input'; mode: InputMode; parent: string; path?: string; initial: string };

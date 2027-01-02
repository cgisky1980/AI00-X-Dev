import { invoke } from '@tauri-apps/api/core';
import { writeFile } from '@tauri-apps/plugin-fs';
import { confirmDialog, toast, toastError, toastSuccess, toastWarning } from '@/component-library';
import { i18nService } from '@/infrastructure/i18n';
import { archiveAPI, workspaceAPI } from '@/infrastructure/api';
import { publishWindowMessage, queueWindowIntent } from '@/infrastructure/windows/windowBus';
import { openDesktopFile } from '@ai00-x/shared';
import { archiveStem } from '@/tools/archive';
import { basename, dirname, fbApi, isArchiveName, isSpecialPath, joinPath, RECYCLE_PATH } from './api';
import { getActivePaneApi, getActiveSide, getPaneApi } from './paneRegistry';
import { getFolderPrefs, useFilesWindowStore } from './store';
import type {
  ConflictAction,
  CustomCommand,
  ExtractConflictAction,
  FbEntry,
  InputMode,
  SortKey,
  UndoEntry,
  ViewMode,
} from './types';

export function tr(key: string, params?: Record<string, unknown>): string {
  return i18nService.t(`files-window:${key}`, params);
}

function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface ArchiveBridge {
  compress: (paths: string[], isDirectory: boolean) => void;
  extractWithPolicy: (
    archivePath: string,
    destination: string,
    conflict: 'rename' | 'overwrite' | 'skip',
    entries?: string[]
  ) => void;
  extractEntries: (archivePath: string, entries: string[], destination: string) => void;
}

let archiveBridge: ArchiveBridge | null = null;

export function registerArchiveBridge(bridge: ArchiveBridge | null): void {
  archiveBridge = bridge;
}

/** 撤销操作触发的任务 jobId，避免完成回调重复入撤销栈/重复提示。 */
export const undoJobIds = new Set<string>();

function activeTabId(): string | undefined {
  const state = useFilesWindowStore.getState();
  return state.activeSide === 'right' && state.rightId ? state.rightId : state.leftId;
}

function otherSide(): 'left' | 'right' {
  return getActiveSide() === 'left' ? 'right' : 'left';
}

function paneTargetEntries(): FbEntry[] {
  const pane = getActivePaneApi();
  if (!pane) return [];
  const selected = pane.getSelectedEntries();
  if (selected.length > 0) return selected;
  const cursor = pane.getCursorEntry();
  return cursor ? [cursor] : [];
}

export async function openEntry(
  entry: FbEntry,
  opts?: { newTab?: boolean; otherPane?: boolean }
): Promise<void> {
  const store = useFilesWindowStore.getState();
  if (entry.isDirectory) {
    if (opts?.newTab) {
      store.addTab(entry.path);
      return;
    }
    if (opts?.otherPane) {
      const side = otherSide();
      if (side === 'right' && store.rightId) {
        store.navigate(store.rightId, entry.path);
        store.setActiveSide('right');
      } else if (side === 'left') {
        store.navigate(store.leftId, entry.path);
        store.setActiveSide('left');
      } else {
        store.addTab(entry.path, { split: true });
      }
      return;
    }
    const tabId = activeTabId();
    if (tabId) store.navigate(tabId, entry.path);
    return;
  }
  try {
    await openDesktopFile(entry.path);
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

export async function openWithDefault(path: string): Promise<void> {
  try {
    await fbApi.openPath(path);
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

export async function openWithDialog(path: string): Promise<void> {
  try {
    await fbApi.openWith(path);
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

export function copySelection(cut = false): void {
  const pane = getActivePaneApi();
  if (!pane) return;
  const entries = paneTargetEntries();
  if (entries.length === 0) return;
  useFilesWindowStore.getState().setClipboard(entries.map((entry) => entry.path), cut);
}

export async function paste(targetDir?: string): Promise<void> {
  const store = useFilesWindowStore.getState();
  const pane = getActivePaneApi();
  let sources = store.clipboard.paths;
  let cut = store.clipboard.cut;
  if (sources.length === 0) {
    try {
      const clip = await workspaceAPI.getClipboardFiles();
      if (clip.files.length > 0) {
        sources = clip.files;
        cut = clip.isCut;
      }
    } catch {
      // 系统剪贴板不可读时继续走空剪贴板提示
    }
  }
  if (sources.length === 0) {
    toastWarning(tr('toast.noFiles'));
    return;
  }
  let dir = targetDir;
  if (!dir && pane) {
    const selected = pane.getSelectedEntries();
    dir = selected.length === 1 && selected[0].isDirectory ? selected[0].path : pane.getPath();
  }
  if (!dir) return;
  await startTransfer(cut ? 'move' : 'copy', sources, dir);
}

export async function startTransfer(
  op: 'copy' | 'move',
  sources: string[],
  targetDir: string
): Promise<void> {
  if (sources.length === 0) return;
  try {
    const conflicts = await fbApi.checkConflicts(sources, targetDir);
    if (conflicts.length > 0) {
      useFilesWindowStore.getState().openDialog({
        type: 'conflict',
        pending: { op, sources, targetDir, conflicts },
      });
      return;
    }
    await executeTransfer(op, sources, targetDir, {}, 'rename');
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

export async function executeTransfer(
  op: 'copy' | 'move',
  sources: string[],
  targetDir: string,
  decisions: Record<string, ConflictAction>,
  defaultConflict: ConflictAction
): Promise<void> {
  try {
    const { jobId } = await fbApi.transferStart({
      op,
      sources,
      targetDir,
      decisions,
      defaultConflict,
    });
    useFilesWindowStore.getState().pushOp({
      jobId,
      op,
      totalFiles: 0,
      doneFiles: 0,
      totalBytes: 0,
      doneBytes: 0,
      current: '',
    });
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

export async function deleteSelection(permanent: boolean): Promise<void> {
  const targets = paneTargetEntries();
  if (targets.length === 0) return;
  const settings = useFilesWindowStore.getState().settings;
  if (permanent && settings.confirmPermanentDelete) {
    const ok = await confirmDialog({
      title: tr('commands.deletePermanent'),
      message: tr('confirm.permanentDelete', { count: targets.length }),
      type: 'warning',
      confirmDanger: true,
      confirmText: tr('commands.deletePermanent'),
      cancelText: tr('dialog.cancel'),
    });
    if (!ok) return;
  } else if (!permanent && settings.confirmDelete) {
    const ok = await confirmDialog({
      title: tr('commands.delete'),
      message: tr('confirm.deleteToTrash', { count: targets.length }),
      type: 'warning',
      confirmText: tr('commands.delete'),
      cancelText: tr('dialog.cancel'),
    });
    if (!ok) return;
  }
  try {
    const { jobId } = await fbApi.deleteStart({
      paths: targets.map((entry) => entry.path),
      permanent,
    });
    useFilesWindowStore.getState().pushOp({
      jobId,
      op: permanent ? 'delete_permanent' : 'delete',
      totalFiles: targets.length,
      doneFiles: 0,
      totalBytes: 0,
      doneBytes: 0,
      current: '',
    });
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

export function beginNewFolder(parent?: string): void {
  const dir = parent ?? getActivePaneApi()?.getPath();
  if (!dir) return;
  useFilesWindowStore.getState().openDialog({
    type: 'input',
    mode: 'newFolder',
    parent: dir,
    initial: tr('dialog.newFolder.defaultName'),
  });
}

export function beginNewFile(parent?: string): void {
  const dir = parent ?? getActivePaneApi()?.getPath();
  if (!dir) return;
  useFilesWindowStore.getState().openDialog({
    type: 'input',
    mode: 'newFile',
    parent: dir,
    initial: tr('dialog.newFile.defaultName'),
  });
}

export function beginRename(): void {
  const targets = paneTargetEntries();
  if (targets.length === 0) return;
  const store = useFilesWindowStore.getState();
  if (targets.length === 1) {
    const entry = targets[0];
    store.openDialog({
      type: 'input',
      mode: 'rename',
      parent: dirname(entry.path),
      path: entry.path,
      initial: entry.name,
    });
  } else {
    store.openDialog({ type: 'batchRename', paths: targets.map((entry) => entry.path) });
  }
}

export async function confirmInput(
  mode: InputMode,
  parent: string,
  path: string | undefined,
  rawValue: string
): Promise<boolean> {
  const name = rawValue.trim();
  if (!name) {
    toastWarning(tr('toast.invalidName'));
    return false;
  }
  const store = useFilesWindowStore.getState();
  try {
    if (mode === 'newFolder') {
      const created = await fbApi.createDir(parent, name);
      store.pushUndo({
        id: uid(),
        labelKey: 'toast.created',
        kind: 'create',
        create: { path: created, isDirectory: true },
      });
      toastSuccess(tr('toast.created'));
    } else if (mode === 'newFile') {
      const created = await fbApi.createFile(parent, name);
      store.pushUndo({
        id: uid(),
        labelKey: 'toast.created',
        kind: 'create',
        create: { path: created, isDirectory: false },
      });
      toastSuccess(tr('toast.created'));
    } else if (mode === 'rename' && path) {
      if (name === basename(path)) {
        store.closeDialog();
        return true;
      }
      const renamed = await fbApi.rename(path, name);
      store.pushUndo({
        id: uid(),
        labelKey: 'toast.renamed',
        kind: 'rename',
        rename: { from: path, to: renamed },
      });
      toastSuccess(tr('toast.renamed'));
    }
    store.closeDialog();
    store.bumpRefresh();
    return true;
  } catch (error) {
    const message = errorMessage(error);
    if (message.startsWith('EXISTS|')) {
      if (mode === 'rename' && path) {
        const suggestion = await suggestFreeName(path);
        if (suggestion) {
          const accepted = await confirmDialog({
            title: tr('dialog.rename.title'),
            message: tr('toast.existsSuggestion', { name: suggestion }),
            type: 'warning',
            confirmText: tr('dialog.ok'),
            cancelText: tr('dialog.cancel'),
          });
          if (accepted) {
            try {
              const renamed = await fbApi.rename(path, suggestion);
              store.pushUndo({
                id: uid(),
                labelKey: 'toast.renamed',
                kind: 'rename',
                rename: { from: path, to: renamed },
              });
              toastSuccess(tr('toast.renamed'));
              store.closeDialog();
              store.bumpRefresh();
              return true;
            } catch (retryError) {
              toastError(tr('toast.opFailed', { message: errorMessage(retryError) }));
              return false;
            }
          }
        }
      }
      toastWarning(tr('toast.exists'));
    } else {
      toastError(tr('toast.opFailed', { message }));
    }
    return false;
  }
}

async function suggestFreeName(path: string): Promise<string | null> {
  const name = basename(path);
  const parent = dirname(path);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot + 1) : '';
  for (let index = 1; index <= 50; index += 1) {
    const candidate = extension ? `${stem} (${index}).${extension}` : `${stem} (${index})`;
    const exists = await fbApi.pathExists(joinPath(parent, candidate)).catch(() => true);
    if (!exists) return candidate;
  }
  return null;
}

export async function applyBatchRename(
  items: { from: string; toName: string }[],
  skipConflicts: boolean
): Promise<boolean> {
  if (items.length === 0) return true;
  try {
    const result = await fbApi.batchRename(items, skipConflicts);
    const store = useFilesWindowStore.getState();
    if (result.renamed.length > 0) {
      store.pushUndo({
        id: uid(),
        labelKey: 'toast.renamed',
        kind: 'batch_rename',
        batchRename: result.renamed.map((item) => ({ from: item.from, to: item.to })),
      });
      toastSuccess(tr('toast.renamed'));
    }
    if (result.errors.length > 0) {
      toastError(result.errors[0].message);
    } else if (result.skipped.length > 0) {
      toastWarning(tr('toast.exists'));
    }
    store.bumpRefresh();
    return true;
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
    return false;
  }
}

export async function undoLast(): Promise<void> {
  const store = useFilesWindowStore.getState();
  const entry: UndoEntry | undefined = store.popUndo();
  if (!entry) {
    toast(tr('ops.noUndo'));
    return;
  }
  try {
    if (entry.kind === 'rename' && entry.rename) {
      await fbApi.rename(entry.rename.to, basename(entry.rename.from));
    } else if (entry.kind === 'batch_rename' && entry.batchRename) {
      const items = [...entry.batchRename]
        .reverse()
        .map((item) => ({ from: item.to, toName: basename(item.from) }));
      await fbApi.batchRename(items, false);
    } else if (entry.kind === 'create' && entry.create) {
      const { jobId } = await fbApi.deleteStart({ paths: [entry.create.path], permanent: true });
      undoJobIds.add(jobId);
    } else if (entry.kind === 'transfer' && entry.undo) {
      if (entry.undo.kind === 'delete_created') {
        const { jobId } = await fbApi.deleteStart({
          paths: entry.undo.entries.map((item) => item.to),
          permanent: true,
        });
        undoJobIds.add(jobId);
      } else {
        const groups = new Map<string, string[]>();
        for (const item of entry.undo.entries) {
          if (!item.from) continue;
          const parent = dirname(item.from);
          const list = groups.get(parent) ?? [];
          list.push(item.to);
          groups.set(parent, list);
        }
        for (const [parent, sources] of groups) {
          const { jobId } = await fbApi.transferStart({
            op: 'move',
            sources,
            targetDir: parent,
            defaultConflict: 'rename',
          });
          undoJobIds.add(jobId);
        }
      }
    }
    toastSuccess(tr('ops.undoDone', { label: tr(entry.labelKey) }));
    store.bumpRefresh();
  } catch (error) {
    toastError(tr('ops.undoFailed', { message: errorMessage(error) }));
  }
}

export async function copyPaths(mode: 'plain' | 'quoted' | 'slash'): Promise<void> {
  const pane = getActivePaneApi();
  if (!pane) return;
  const entries = pane.getSelectedEntries();
  const paths = entries.length > 0 ? entries.map((entry) => entry.path) : [pane.getPath()];
  const text = paths
    .filter(Boolean)
    .map((path) => {
      if (mode === 'slash') return path.replace(/\\/g, '/');
      if (mode === 'quoted') return `"${path}"`;
      return path;
    })
    .join('\r\n');
  try {
    await navigator.clipboard.writeText(text);
    toastSuccess(tr('toast.copied'));
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

export function openProperties(path?: string): void {
  const target = path ?? paneTargetEntries()[0]?.path;
  if (!target) return;
  useFilesWindowStore.getState().openDialog({ type: 'properties', path: target });
}

export async function revealInExplorer(path?: string): Promise<void> {
  const target = path ?? paneTargetEntries()[0]?.path;
  if (!target) return;
  try {
    await fbApi.revealInExplorer(target);
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

export async function openSystemMenu(path?: string): Promise<void> {
  const target = path ?? paneTargetEntries()[0]?.path;
  if (!target) return;
  try {
    await fbApi.shellMenu(target);
    useFilesWindowStore.getState().bumpRefresh();
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

export function quickLookSelection(): void {
  const pane = getActivePaneApi();
  const targets = paneTargetEntries();
  const file = targets.find((entry) => !entry.isDirectory);
  if (!file) return;
  const siblings = (pane?.getEntries() ?? [])
    .filter((entry) => !entry.isDirectory)
    .map((entry) => entry.path);
  void fbApi.emitQuickLook(file.path, siblings).catch(() => {});
}

function clipboardStamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/** 把剪贴板文本粘贴为当前文件夹下的新文本文件。 */
export async function pasteClipboardAsText(): Promise<void> {
  const targetDir = getActivePaneApi()?.getPath() ?? '';
  if (!targetDir || isSpecialPath(targetDir)) return;
  try {
    let text = '';
    try {
      // 优先走 Tauri 剪贴板插件（不依赖页面焦点）
      text = await invoke<string>('plugin:clipboard-manager|read_text');
    } catch {
      text = await navigator.clipboard.readText();
    }
    if (!text) {
      toast(tr('toast.clipboardEmpty'));
      return;
    }
    const name = tr('clipboard.textFileName', { stamp: clipboardStamp() });
    const created = await fbApi.createFile(targetDir, name, text);
    toastSuccess(tr('toast.pastedFile', { name: basename(created) }));
    useFilesWindowStore.getState().bumpRefresh();
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

/** 把剪贴板图片粘贴为当前文件夹下的新图片文件。 */
export async function pasteClipboardAsImage(): Promise<void> {
  const targetDir = getActivePaneApi()?.getPath() ?? '';
  if (!targetDir || isSpecialPath(targetDir)) return;
  try {
    const items = await navigator.clipboard.read();
    let blob: Blob | null = null;
    for (const item of items) {
      const imageType = item.types.find((type) => type.startsWith('image/'));
      if (imageType) {
        blob = await item.getType(imageType);
        break;
      }
    }
    if (!blob) {
      toast(tr('toast.clipboardNoImage'));
      return;
    }
    const extension =
      blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/gif' ? 'gif' : blob.type === 'image/webp' ? 'webp' : 'png';
    const name = tr('clipboard.imageFileName', { stamp: clipboardStamp(), ext: extension });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    await writeFile(joinPath(targetDir, name), bytes);
    toastSuccess(tr('toast.pastedFile', { name }));
    useFilesWindowStore.getState().bumpRefresh();
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

export function openDefaultSelection(): void {
  const targets = paneTargetEntries();
  const file = targets.find((entry) => !entry.isDirectory);
  if (!file) return;
  void openWithDefault(file.path);
}

/** AI 原生入口：把选中的文件/文件夹加入工作台对话上下文。 */
export async function addSelectionToChat(): Promise<void> {
  const targets = paneTargetEntries();
  if (targets.length === 0) return;
  const items = targets.map((entry) => ({
    path: entry.path,
    name: entry.name,
    isDirectory: entry.isDirectory,
  }));
  queueWindowIntent('workbench:add-context', { items }, 120_000);
  publishWindowMessage('workbench:add-context', { items });
  try {
    await fbApi.openWorkbenchWindow();
    toastSuccess(tr('toast.addedToChat', { count: items.length }));
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

function quoteArg(value: string): string {
  return /\s/.test(value) ? `"${value}"` : value;
}

/** 运行用户自定义命令：展开 `{file} {dir} {sources} {list}` 占位符后启动外部程序。 */
export async function runCustomCommand(command: CustomCommand): Promise<void> {
  const pane = getActivePaneApi();
  const targets = paneTargetEntries();
  const paths = targets.map((entry) => entry.path);
  const panePath = pane?.getPath() ?? '';
  const first = targets[0];
  const file = first ? first.path : '';
  const dir = first ? (first.isDirectory ? first.path : dirname(first.path)) : panePath;
  const quotedSources = paths.map(quoteArg).join(' ');
  const expand = (template: string): string =>
    template
      .replaceAll('{file}', file)
      .replaceAll('{dir}', dir)
      .replaceAll('{sources}', quotedSources)
      .replaceAll('{list}', quotedSources);
  const args: string[] = [];
  for (const template of command.args) {
    if (template === '{sources}') {
      args.push(...paths);
    } else {
      args.push(expand(template));
    }
  }
  try {
    await fbApi.runCommand(command.program, args, panePath || dir || undefined);
    toastSuccess(tr('toast.customCommandStarted', { name: command.name }));
  } catch (error) {
    toastError(tr('toast.customCommandFailed', { name: command.name, message: errorMessage(error) }));
  }
}

/** AI 原生入口：把选中项加入工作台对话并预填提问。 */
export async function askAi(): Promise<void> {
  const targets = paneTargetEntries();
  if (targets.length === 0) return;
  const items = targets.map((entry) => ({
    path: entry.path,
    name: entry.name,
    isDirectory: entry.isDirectory,
  }));
  const prompt =
    targets.length === 1
      ? tr('ai.askPromptSingle', { name: targets[0].name })
      : tr('ai.askPromptMulti', { count: targets.length });
  queueWindowIntent('workbench:ask-ai', { items, prompt }, 120_000);
  publishWindowMessage('workbench:ask-ai', { items, prompt });
  try {
    await fbApi.openWorkbenchWindow();
    toastSuccess(tr('toast.askedAi'));
  } catch (error) {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  }
}

export function openSelectionInNewTab(): void {
  const target = paneTargetEntries()[0];
  if (!target) return;
  void openEntry(target, { newTab: true });
}

export function openSelectionInOtherPane(): void {
  const target = paneTargetEntries()[0];
  if (!target) return;
  void openEntry(target, { otherPane: true });
}

export function setActiveView(view: ViewMode): void {
  const pane = getActivePaneApi();
  if (!pane) return;
  useFilesWindowStore.getState().updateFolderPrefs(pane.getPath(), { view });
}

export function cycleSort(key: SortKey): void {
  const pane = getActivePaneApi();
  if (!pane) return;
  const store = useFilesWindowStore.getState();
  const path = pane.getPath();
  const current = getFolderPrefs(path);
  const currentKey = current.sortBy ?? 'name';
  const currentOrder = current.sortOrder ?? 'asc';
  const nextOrder = currentKey === key ? (currentOrder === 'asc' ? 'desc' : 'asc') : 'asc';
  store.updateFolderPrefs(path, { sortBy: key, sortOrder: nextOrder });
}

export function toggleHidden(): void {
  const store = useFilesWindowStore.getState();
  store.updateSettings({ showHidden: !store.settings.showHidden });
}

export function togglePreview(): void {
  const store = useFilesWindowStore.getState();
  store.updateSettings({ previewVisible: !store.settings.previewVisible });
}

export function toggleSplit(): void {
  useFilesWindowStore.getState().toggleSplit();
}

export function newTabHere(): void {
  const store = useFilesWindowStore.getState();
  const pane = getActivePaneApi();
  const target = store.settings.newTabOpensHome ? '' : (pane?.getPath() ?? '');
  if (store.rightId && store.activeSide === 'right') {
    store.addTab(target, { split: true });
    return;
  }
  store.addTab(target);
}

export function closeActiveTab(): void {
  const tabId = activeTabId();
  if (tabId) useFilesWindowStore.getState().closeTab(tabId);
}

export function reopenClosedTab(): void {
  useFilesWindowStore.getState().reopenClosedTab();
}

export function navigateActive(path: string): void {
  const tabId = activeTabId();
  if (tabId) useFilesWindowStore.getState().navigate(tabId, path);
}

export function navigateHome(): void {
  navigateActive('');
}

export function swapPanes(): void {
  useFilesWindowStore.getState().swapPanes();
}

export function toggleSyncPanes(): void {
  const store = useFilesWindowStore.getState();
  store.updateSettings({ syncPanes: !store.settings.syncPanes });
}

export function toggleComparePanes(): void {
  const store = useFilesWindowStore.getState();
  store.updateSettings({ comparePanes: !store.settings.comparePanes });
}

export function goUp(): void {
  const pane = getActivePaneApi();
  if (!pane) return;
  const current = pane.getPath();
  const parent = dirname(current);
  if (!parent || parent === current) return;
  navigateActive(parent);
}

export function goBack(): void {
  const tabId = activeTabId();
  if (tabId) useFilesWindowStore.getState().jump(tabId, -1);
}

export function goForward(): void {
  const tabId = activeTabId();
  if (tabId) useFilesWindowStore.getState().jump(tabId, 1);
}

export function refreshActive(): void {
  useFilesWindowStore.getState().bumpRefresh();
}

export function openSettings(): void {
  useFilesWindowStore.getState().openDialog({ type: 'settings' });
}

export function openPalette(): void {
  useFilesWindowStore.getState().openDialog({ type: 'palette' });
}

export function openGlobalSearch(): void {
  useFilesWindowStore.getState().openDialog({ type: 'globalSearch' });
}

export function toggleSidebar(): void {
  const store = useFilesWindowStore.getState();
  store.updateSettings({ sidebarCollapsed: !store.settings.sidebarCollapsed });
}

export function addFavoriteCurrent(): void {
  const pane = getActivePaneApi();
  if (!pane) return;
  const path = pane.getPath();
  if (!path) return;
  useFilesWindowStore.getState().addFavorite({ path, name: basename(path) || path });
  toastSuccess(tr('sidebar.addFavorite'));
}

export function compressSelection(): void {
  const targets = paneTargetEntries();
  if (targets.length === 0 || !archiveBridge) return;
  const isDirectory = targets.length === 1 && targets[0].isDirectory;
  archiveBridge.compress(
    targets.map((entry) => entry.path),
    isDirectory
  );
}

export function extractSelectionToFolder(): void {
  const targets = paneTargetEntries();
  const archive = targets.find((entry) => !entry.isDirectory && isArchiveName(entry.name));
  if (!archive) return;
  extractArchiveToFolder(archive.path);
}

export function extractSelectionHere(): void {
  const targets = paneTargetEntries();
  const archive = targets.find((entry) => !entry.isDirectory && isArchiveName(entry.name));
  if (!archive) return;
  extractArchiveHere(archive.path);
}

async function requestExtract(archivePath: string, destination: string): Promise<void> {
  if (!archiveBridge) return;
  let entries: string[] = [];
  let conflicts: string[] = [];
  try {
    const listing = await archiveAPI.list(archivePath);
    const top = new Set<string>();
    for (const entry of listing.entries) {
      const first = entry.path.split('/').filter(Boolean)[0];
      if (first) top.add(first);
    }
    entries = Array.from(top).sort((a, b) => a.localeCompare(b));
    if (entries.length > 0) {
      const existing = await fbApi.listDir({
        path: destination,
        includeHidden: true,
        sortBy: 'name',
        sortOrder: 'asc',
        limit: 5000,
      });
      const names = new Set(existing.entries.map((entry) => entry.name.toLowerCase()));
      conflicts = entries.filter((name) => names.has(name.toLowerCase()));
    }
  } catch {
    conflicts = [];
  }
  if (conflicts.length > 0) {
    useFilesWindowStore.getState().openDialog({
      type: 'extractConflict',
      archivePath,
      destination,
      entries,
      conflicts,
    });
    return;
  }
  archiveBridge.extractWithPolicy(archivePath, destination, 'rename');
}

export function confirmExtractConflict(
  pending: { archivePath: string; destination: string; entries: string[]; conflicts: string[] },
  decisions: Record<string, ExtractConflictAction>
): void {
  useFilesWindowStore.getState().closeDialog();
  if (!archiveBridge) return;
  const overwrite = new Set<string>();
  const skip = new Set<string>();
  for (const name of pending.conflicts) {
    const action = decisions[name] ?? 'rename';
    if (action === 'overwrite') overwrite.add(name);
    else if (action === 'skip') skip.add(name);
  }
  const remaining = pending.entries.filter((name) => !skip.has(name));
  const renameGroup = remaining.filter((name) => !overwrite.has(name));
  const overwriteGroup = remaining.filter((name) => overwrite.has(name));
  if (renameGroup.length > 0) {
    archiveBridge.extractWithPolicy(pending.archivePath, pending.destination, 'rename', renameGroup);
  }
  if (overwriteGroup.length > 0) {
    archiveBridge.extractWithPolicy(pending.archivePath, pending.destination, 'overwrite', overwriteGroup);
  }
}

export function extractArchiveHere(archivePath: string): void {
  void requestExtract(archivePath, dirname(archivePath));
}

export function extractArchiveToFolder(archivePath: string): void {
  const stem = archiveStem(archivePath) || 'extracted';
  void requestExtract(archivePath, joinPath(dirname(archivePath), stem));
}

export function extractArchiveToOtherPane(archivePath: string): void {
  const target = getPaneApi(otherSide())?.getPath() ?? '';
  if (!target || isSpecialPath(target)) return;
  void requestExtract(archivePath, target);
}

export function extractArchiveEntries(archivePath: string, entries: string[], destination: string): void {
  archiveBridge?.extractEntries(archivePath, entries, destination);
}

/** 以文件夹方式浏览压缩包：通知当前窗格进入压缩包视图。 */
export function openArchiveAsFolder(archivePath: string): void {
  window.dispatchEvent(new CustomEvent('fb-open-archive', { detail: { path: archivePath } }));
}

export function openRecycleBin(): void {
  void fbApi.openRecycleBin().catch((error: unknown) => {
    toastError(tr('toast.opFailed', { message: errorMessage(error) }));
  });
}

/** 在文件窗口内打开回收站页面（浏览/还原/永久删除/清空）。 */
export function openRecycleBinPage(): void {
  navigateActive(RECYCLE_PATH);
}

function focusRegion(region: HTMLElement): void {
  const explicit = region.querySelector<HTMLElement>('[data-fb-region-focus]');
  if (explicit) {
    explicit.focus();
    return;
  }
  const focusable = region.querySelector<HTMLElement>(
    'input:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
  );
  if (focusable) {
    focusable.focus();
    return;
  }
  if (!region.hasAttribute('tabindex')) region.setAttribute('tabindex', '-1');
  region.focus();
}

/** F6 / Shift+F6：在侧栏、路径栏、工具栏、文件列表、预览、状态栏之间循环焦点。 */
export function cycleRegion(delta: number): void {
  const regions = Array.from(document.querySelectorAll<HTMLElement>('[data-fb-region]')).filter(
    (element) => element.getClientRects().length > 0
  );
  if (regions.length === 0) return;
  const active = document.activeElement;
  const current = active instanceof Element ? active.closest('[data-fb-region]') : null;
  const currentIndex = current ? regions.indexOf(current as HTMLElement) : -1;
  const nextIndex = (currentIndex + delta + regions.length) % regions.length;
  focusRegion(regions[nextIndex]);
}

export function selectOtherPanePath(): string | undefined {
  const side = otherSide();
  return getPaneApi(side)?.getPath();
}

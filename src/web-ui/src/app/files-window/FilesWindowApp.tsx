import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { homeDir } from '@tauri-apps/api/path';
import { toast, toastError, toastSuccess } from '@/component-library';
import { archiveAPI } from '@/infrastructure/api';
import { ArchiveCompressDialog, ArchiveTaskDialog, useArchiveJobs } from '@/tools/archive';
import * as actions from './actions';
import { registerArchiveBridge, tr, undoJobIds } from './actions';
import { fbApi, onOpDone, onOpProgress } from './api';
import { isEditableTarget, matchCommand } from './commands';
import { useFilesWindowStore } from './store';
import { Sidebar } from './components/Sidebar';
import { Pane } from './components/Pane';
import {
  BatchRenameDialog,
  CommandPalette,
  ConflictDialog,
  ExtractConflictDialog,
  FileInputDialog,
  OpsBar,
  PropertiesDialog,
  SettingsDialog,
} from './components/dialogs';
import { GlobalSearchDialog } from './components/GlobalSearchDialog';
import './styles/files-window.scss';

const OP_LABEL_KEYS: Record<string, string> = {
  copy: 'ops.copy',
  move: 'ops.move',
  delete: 'ops.delete',
  delete_permanent: 'ops.deletePermanent',
};

export default function FilesWindowApp() {
  const tabs = useFilesWindowStore((state) => state.tabs);
  const leftId = useFilesWindowStore((state) => state.leftId);
  const rightId = useFilesWindowStore((state) => state.rightId);
  const activeSide = useFilesWindowStore((state) => state.activeSide);
  const settings = useFilesWindowStore((state) => state.settings);
  const dialog = useFilesWindowStore((state) => state.dialog);
  const ops = useFilesWindowStore((state) => state.ops);
  const closeDialog = useFilesWindowStore((state) => state.closeDialog);

  const archive = useArchiveJobs({
    onCompleted: () => {
      useFilesWindowStore.getState().bumpRefresh();
    },
  });

  useEffect(() => {
    registerArchiveBridge({
      compress: (paths, isDirectory) => archive.openCompressDialog({ paths, isDirectory }),
      extractWithPolicy: (archivePath, destination, conflict, entries) =>
        archive.extractWithPolicy(archivePath, destination, conflict, entries),
      extractEntries: (archivePath, entries, destination) => {
        void archiveAPI
          .extract({ archivePath, destination, conflict: 'rename', entries })
          .then(() => {
            toastSuccess(tr('archive.startedExtract'));
            useFilesWindowStore.getState().bumpRefresh();
          })
          .catch((error: unknown) => {
            toastError(tr('toast.opFailed', { message: String(error) }));
          });
      },
    });
    return () => registerArchiveBridge(null);
  }, [archive]);

  // 初始化：打开来自其他窗口/桌面请求的文件夹，否则恢复会话或打开个人目录。
  useEffect(() => {
    let disposed = false;
    const store = useFilesWindowStore.getState();
    const boot = async () => {
      try {
        const [home, pending] = await Promise.all([
          homeDir().catch(() => ''),
          fbApi.prefGet('files.openFolder').catch(() => null),
        ]);
        if (disposed) return;
        if (pending) {
          store.init(pending);
          void fbApi.prefRemove('files.openFolder').catch(() => {});
        } else {
          const current = useFilesWindowStore.getState();
          if (
            current.startupWorkspaceId &&
            current.workspaces.some((workspace) => workspace.id === current.startupWorkspaceId)
          ) {
            current.openWorkspace(current.startupWorkspaceId);
          } else if (current.tabs.length === 0 && home) {
            store.init(home);
          }
        }
      } catch {
        if (!disposed && useFilesWindowStore.getState().tabs.length === 0) {
          store.init('');
        }
      }
    };
    void boot();

    const offPromise = listen<{ key: string; value: string | null }>('kv_changed', (event) => {
      if (disposed) return;
      if (event.payload.key === 'files.openFolder' && event.payload.value) {
        useFilesWindowStore.getState().init(event.payload.value);
        void fbApi.prefRemove('files.openFolder').catch(() => {});
      }
    });

    return () => {
      disposed = true;
      void offPromise.then((off) => off()).catch(() => {});
    };
  }, []);

  // 文件操作任务事件
  useEffect(() => {
    const offs: Array<() => void> = [];
    let disposed = false;
    const register = (promise: Promise<() => void>) => {
      promise
        .then((off) => {
          if (disposed) off();
          else offs.push(off);
        })
        .catch(() => {});
    };

    register(
      onOpProgress((progress) => {
        const store = useFilesWindowStore.getState();
        const existing = store.ops.find((item) => item.jobId === progress.jobId);
        if (existing) store.updateOp(progress);
      })
    );

    register(
      onOpDone((event) => {
        const store = useFilesWindowStore.getState();
        store.removeOp(event.jobId);
        const fromUndo = undoJobIds.has(event.jobId);
        if (fromUndo) undoJobIds.delete(event.jobId);
        const labelKey = OP_LABEL_KEYS[event.op] ?? 'ops.copy';
        if (event.ok) {
          if (!fromUndo) {
            if (event.op === 'delete') {
              toastSuccess(tr('ops.recycleHint'));
            } else {
              toastSuccess(tr('ops.done', { op: tr(labelKey), count: event.affected }));
            }
            if (event.undo) {
              store.pushUndo({
                id: event.jobId,
                labelKey,
                kind: 'transfer',
                undo: event.undo,
              });
            }
            if (event.op === 'move' && store.clipboard.cut) {
              store.clearClipboard();
            }
          }
          store.bumpRefresh();
        } else if (event.cancelled) {
          toast(tr('ops.cancelled'));
          store.bumpRefresh();
        } else {
          toastError(tr('ops.failed', { op: tr(labelKey), message: event.message ?? '' }));
          store.bumpRefresh();
        }
      })
    );

    return () => {
      disposed = true;
      offs.forEach((off) => off());
    };
  }, []);

  // 任务栏进度条：跟随文件操作队列汇总进度，队列清空后隐藏
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { getCurrentWindow, ProgressBarStatus } = await import('@tauri-apps/api/window');
        if (cancelled) return;
        const win = getCurrentWindow();
        if (ops.length === 0) {
          await win.setProgressBar({ status: ProgressBarStatus.None });
          return;
        }
        let total = 0;
        let done = 0;
        for (const op of ops) {
          if (op.totalBytes > 0) {
            total += op.totalBytes;
            done += op.doneBytes;
          } else {
            total += op.totalFiles;
            done += op.doneFiles;
          }
        }
        if (total <= 0) {
          await win.setProgressBar({ status: ProgressBarStatus.Indeterminate });
          return;
        }
        const paused = ops.every((op) => op.paused);
        const progress = Math.max(0, Math.min(100, Math.round((done / total) * 100)));
        await win.setProgressBar({
          status: paused ? ProgressBarStatus.Paused : ProgressBarStatus.Normal,
          progress,
        });
      } catch {
        // 权限或非 Tauri 环境下忽略任务栏进度
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ops]);

  // 全局快捷键（命令表驱动）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const state = useFilesWindowStore.getState();
      if (state.dialog) return;
      const command = matchCommand(event);
      // 区域切换（F6 / Shift+F6）在输入框与按钮上也生效
      if (command && (command.id === 'cycleRegionNext' || command.id === 'cycleRegionPrev')) {
        event.preventDefault();
        event.stopPropagation();
        void Promise.resolve(command.run()).catch(() => {});
        return;
      }
      if (isEditableTarget(event.target)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('button, a, [role="menu"], [role="menuitem"], [role="dialog"], [role="alertdialog"]')) {
        return;
      }
      // 预览区视频/音频播放时，空格与 K 交给媒体快捷键处理（避免触发快速查看）
      if (target?.closest('[data-fb-media]') && (event.key === ' ' || event.key.toLowerCase() === 'k')) {
        return;
      }
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      void Promise.resolve(command.run()).catch(() => {});
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  // 系统文件拖入
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const setup = async () => {
      try {
        const { getCurrentWebview } = await import('@tauri-apps/api/webview');
        const webview = getCurrentWebview();
        unlisten = await webview.onDragDropEvent(async (event) => {
          if (disposed) return;
          const payload = event.payload;
          if (payload.type !== 'drop') return;
          const paths = payload.paths ?? [];
          if (paths.length === 0) return;
          try {
            const scale = await webview.window.scaleFactor();
            const x = payload.position.x / scale;
            const y = payload.position.y / scale;
            const element = document.elementFromPoint(x, y);
            const dropTarget = element?.closest('[data-fb-drop-target]')?.getAttribute('data-fb-drop-target');
            const state = useFilesWindowStore.getState();
            const activeTabId = state.activeSide === 'right' && state.rightId ? state.rightId : state.leftId;
            const activeTab = state.tabs.find((tab) => tab.id === activeTabId);
            const targetDir = dropTarget || activeTab?.path;
            if (targetDir) {
              void actions.startTransfer('copy', paths, targetDir);
            }
          } catch {
            // ignore
          }
        });
      } catch {
        // 拖放事件不可用（非 Tauri 环境）
      }
    };
    void setup();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const leftTab = tabs.find((tab) => tab.id === leftId);
  const rightTab = rightId ? tabs.find((tab) => tab.id === rightId) : undefined;

  return (
    <div className="fb">
      <Sidebar />
      <div className="fb-main">
        <div className="fb-panes">
          {leftTab && (
            <Pane
              key={leftTab.id}
              side="left"
              tab={leftTab}
              isActive={activeSide === 'left' || !rightTab}
              showPreview={settings.previewVisible && (!rightTab || activeSide === 'left')}
              previewWidth={settings.previewWidth}
            />
          )}
          {rightTab && (
            <Pane
              key={rightTab.id}
              side="right"
              tab={rightTab}
              isActive={activeSide === 'right'}
              showPreview={settings.previewVisible && activeSide === 'right'}
              previewWidth={settings.previewWidth}
            />
          )}
        </div>
        <OpsBar />
      </div>

      <ArchiveCompressDialog
        isOpen={Boolean(archive.compressRequest)}
        paths={archive.compressRequest?.paths ?? []}
        isDirectory={archive.compressRequest?.isDirectory ?? false}
        onClose={archive.closeCompressDialog}
        onConfirm={archive.confirmCompress}
      />
      <ArchiveTaskDialog
        task={archive.task}
        onCancel={() => void archive.cancelTask()}
        onClose={archive.dismissTask}
      />

      {dialog?.type === 'input' && <FileInputDialog state={dialog} onClose={closeDialog} />}
      {dialog?.type === 'conflict' && <ConflictDialog state={dialog} onClose={closeDialog} />}
      {dialog?.type === 'extractConflict' && (
        <ExtractConflictDialog state={dialog} onClose={closeDialog} />
      )}
      {dialog?.type === 'properties' && <PropertiesDialog state={dialog} onClose={closeDialog} />}
      {dialog?.type === 'batchRename' && <BatchRenameDialog state={dialog} onClose={closeDialog} />}
      {dialog?.type === 'settings' && <SettingsDialog onClose={closeDialog} />}
      {dialog?.type === 'palette' && <CommandPalette onClose={closeDialog} />}
      {dialog?.type === 'globalSearch' && <GlobalSearchDialog onClose={closeDialog} />}
    </div>
  );
}

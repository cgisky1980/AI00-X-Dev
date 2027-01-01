import { emit, listen } from "@tauri-apps/api/event";

/** 与 overlay 端 DesktopQuickLook 约定的事件名与状态。 */
export const QL_OPEN_EVENT = "desktop://quicklook-open";
export const QL_CLOSE_EVENT = "desktop://quicklook-close";
export const QL_STATE_EVENT = "desktop://quicklook-state";

/** 当前桌面选中项（GridDesktop 图标与文件专区共用；Space / F2 / 中键都作用于它）。 */
export const desktopSelection: { path: string | null } = { path: null };

/** 当前 QuickLook 打开的文件路径（与 overlay 状态机镜像，用于空格/中键 toggle）。 */
export const quickLookState: { path: string | null } = { path: null };

export function emitQuickLookOpen(path: string): void {
  quickLookState.path = path;
  void emit(QL_OPEN_EVENT, { path }).catch(() => {});
}

export function emitQuickLookClose(): void {
  quickLookState.path = null;
  void emit(QL_CLOSE_EVENT).catch(() => {});
}

/** 打开/关闭切换：同一文件再次触发即关闭。 */
export function toggleQuickLook(path: string): void {
  if (quickLookState.path === path) {
    emitQuickLookClose();
    return;
  }
  emitQuickLookOpen(path);
}

/** 订阅 overlay 的 QuickLook 状态（点击关闭/ESC 后清掉本地镜像）。 */
export function onQuickLookState(handler: (open: boolean, path?: string) => void): () => void {
  let disposed = false;
  let unlisten: (() => void) | null = null;
  listen<{ open?: boolean; path?: string }>(QL_STATE_EVENT, (event) => {
    const open = event.payload?.open !== false;
    if (!open) quickLookState.path = null;
    handler(open, event.payload?.path);
  })
    .then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    })
    .catch(() => {});
  return () => {
    disposed = true;
    unlisten?.();
  };
}

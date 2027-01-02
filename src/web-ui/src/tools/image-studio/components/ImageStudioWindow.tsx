/**
 * ImageStudioWindow — 内置看图系统「图片」独立窗口页面。
 *
 * P1：目录栏（默认相册/收藏/最近/子文件夹）+ 面包屑 + 缩略图墙（虚拟滚动 +
 * 排序/筛选 + 缩略图缓存）+ 单图查看（ViewerCore）+ 信息面板（元数据/直方图）+
 * 快捷键面板 + 胶片带 + 全屏 + 拖放打开。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  ChevronLeft,
  ChevronRight,
  FileImage,
  FileOutput,
  FlipHorizontal2,
  FlipVertical2,
  FolderOpen,
  GitCompare,
  Image as ImageIcon,
  Info,
  Keyboard,
  LayoutGrid,
  Library,
  Link2,
  Maximize,
  Maximize2,
  Minimize2,
  Pencil,
  RotateCcw,
  RotateCw,
  Star,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Button, IconButton, Modal } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { subscribeWindowMessage, takePendingIntents } from '@/infrastructure/windows/windowBus';
import { createLogger } from '@/shared/utils/logger';
import { IMAGE_STUDIO_OPEN_PATH } from '../services/openInStudio';
import { useViewerStore } from '../store/viewerStore';
import { formatBytes } from '../utils';
import { AssociationModal } from './AssociationModal';
import { Breadcrumb } from './Breadcrumb';
import { ConvertDialog } from './ConvertDialog';
import { CompareView } from './CompareView';
import { EditDialog } from './EditDialog';
import { FolderSidebar } from './FolderSidebar';
import { InfoPanel } from './InfoPanel';
import { LibraryView } from './LibraryView';
import { ThumbnailGrid } from './ThumbnailGrid';
import { ViewerCore } from './ViewerCore';
import './ImageStudioWindow.scss';

const log = createLogger('ImageStudioWindow');

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif'];

const SHORTCUT_ITEMS: Array<{ keys: string; labelKey: string }> = [
  { keys: '← / →', labelKey: 'shortcuts.prevNext' },
  { keys: 'Home / End', labelKey: 'shortcuts.firstLast' },
  { keys: 'Space', labelKey: 'shortcuts.fitToggle' },
  { keys: '+ / -', labelKey: 'shortcuts.zoom' },
  { keys: '0 / 1', labelKey: 'shortcuts.fitActual' },
  { keys: 'R / Shift+R', labelKey: 'shortcuts.rotate' },
  { keys: 'H / V', labelKey: 'shortcuts.flip' },
  { keys: 'G', labelKey: 'shortcuts.viewMode' },
  { keys: 'I', labelKey: 'shortcuts.info' },
  { keys: 'F / F11', labelKey: 'shortcuts.fullscreen' },
  { keys: '?', labelKey: 'shortcuts.help' },
];

export const ImageStudioWindow: React.FC = () => {
  const { t } = useI18n('image-studio');

  const folder = useViewerStore((s) => s.folder);
  const images = useViewerStore((s) => s.images);
  const index = useViewerStore((s) => s.index);
  const loading = useViewerStore((s) => s.loading);
  const error = useViewerStore((s) => s.error);
  const viewMode = useViewerStore((s) => s.viewMode);
  const displayZoom = useViewerStore((s) => s.displayZoom);
  const rotation = useViewerStore((s) => s.rotation);
  const imageSize = useViewerStore((s) => s.imageSize);
  const fullscreen = useViewerStore((s) => s.fullscreen);
  const infoPanelOpen = useViewerStore((s) => s.infoPanelOpen);
  const favorites = useViewerStore((s) => s.favorites);

  const openAlbum = useViewerStore((s) => s.openAlbum);
  const openFolder = useViewerStore((s) => s.openFolder);
  const openPath = useViewerStore((s) => s.openPath);
  const selectIndex = useViewerStore((s) => s.selectIndex);
  const next = useViewerStore((s) => s.next);
  const prev = useViewerStore((s) => s.prev);
  const zoomBy = useViewerStore((s) => s.zoomBy);
  const zoomToActual = useViewerStore((s) => s.zoomToActual);
  const fitToWindow = useViewerStore((s) => s.fitToWindow);
  const rotate = useViewerStore((s) => s.rotate);
  const toggleFlipH = useViewerStore((s) => s.toggleFlipH);
  const toggleFlipV = useViewerStore((s) => s.toggleFlipV);
  const setFullscreen = useViewerStore((s) => s.setFullscreen);
  const toggleFavorite = useViewerStore((s) => s.toggleFavorite);
  const toggleInfoPanel = useViewerStore((s) => s.toggleInfoPanel);

  const [dragActive, setDragActive] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [assocOpen, setAssocOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const filmstripRef = useRef<HTMLDivElement | null>(null);

  const current = images[index] ?? null;
  const currentSrc = current ? convertFileSrc(current.path) : null;
  const hasImages = images.length > 0;
  const isSingle = viewMode === 'single';
  const isCompare = viewMode === 'compare';
  const isLibrary = viewMode === 'library';
  const zoomPercent = Math.round(displayZoom * 100);
  const isFavorite = Boolean(folder) && favorites.some((item) => item.path === folder);

  // 启动：若有「指定路径打开」的待处理意图（从编辑器/预览/QuickLook 跳转而来）则打开它，
  // 否则打开默认相册；窗口已开时通过广播即时响应跳转。
  useEffect(() => {
    const pending = takePendingIntents<string>(IMAGE_STUDIO_OPEN_PATH).find(
      (item): item is string => typeof item === 'string' && item.length > 0
    );
    let live = true;
    let received = false;
    const key = 'image.openFile';
    const receive = (path: string) => {
      if (!live) return;
      received = true;
      void invoke('pref_remove', { key }).catch(console.error);
      void openPath(path);
    };
    const ready = listen<{ key: string; value?: string }>('kv_changed', ({ payload }) => {
      if (payload.key === key && payload.value) receive(payload.value);
    });
    void ready.then(() => invoke<string | null>('pref_get', { key })).catch(() => null).then(path => {
      if (!live || received) return;
      if (path) receive(path);
      else if (pending) void openPath(pending);
      else void openAlbum();
    });
    const off = subscribeWindowMessage((message) => {
      if (message.type !== IMAGE_STUDIO_OPEN_PATH) return;
      takePendingIntents<string>(IMAGE_STUDIO_OPEN_PATH);
      const payload = message.payload;
      if (typeof payload === 'string' && payload) {
        received = true;
        void openPath(payload);
      }
    });
    return () => {
      live = false;
      off();
      void ready.then(unlisten => unlisten()).catch(console.error);
    };
  }, [openAlbum, openPath]);

  const handleOpenFolder = useCallback(async () => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({ directory: true, multiple: false, title: t('toolbar.openFolder') });
      if (typeof selected === 'string') {
        await openFolder(selected);
      }
    } catch (e) {
      log.error('Open folder dialog failed', e);
    }
  }, [openFolder, t]);

  const handleOpenFile = useCallback(async () => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        directory: false,
        multiple: false,
        title: t('toolbar.openFile'),
        filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }],
      });
      if (typeof selected === 'string') {
        await openPath(selected);
      }
    } catch (e) {
      log.error('Open file dialog failed', e);
    }
  }, [openPath, t]);

  const toggleFullscreen = useCallback(async () => {
    const target = !useViewerStore.getState().fullscreen;
    try {
      await getCurrentWindow().setFullscreen(target);
      setFullscreen(target);
    } catch (e) {
      log.error('Toggle fullscreen failed', e);
    }
  }, [setFullscreen]);

  // 全屏时隐藏窗口标题栏与看图界面 chrome（Esc / F 退出）
  useEffect(() => {
    document.body.classList.toggle('ai00-image-fullscreen', fullscreen);
    return () => {
      document.body.classList.remove('ai00-image-fullscreen');
    };
  }, [fullscreen]);

  // 键盘操作
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (shortcutsOpen && event.key !== 'Escape') return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      const state = useViewerStore.getState();
      const single = state.viewMode === 'single';
      switch (event.key) {
        case 'ArrowLeft':
          event.preventDefault();
          state.prev();
          break;
        case 'ArrowRight':
          event.preventDefault();
          state.next();
          break;
        case 'Home':
          event.preventDefault();
          state.selectIndex(0);
          break;
        case 'End':
          event.preventDefault();
          state.selectIndex(Math.max(0, state.images.length - 1));
          break;
        case ' ':
        case 'Spacebar':
          if (single) {
            event.preventDefault();
            state.toggleFitActual();
          }
          break;
        case '+':
        case '=':
          if (single) {
            event.preventDefault();
            state.zoomBy(1.25);
          }
          break;
        case '-':
        case '_':
          if (single) {
            event.preventDefault();
            state.zoomBy(0.8);
          }
          break;
        case '0':
          if (single) {
            event.preventDefault();
            state.fitToWindow();
          }
          break;
        case '1':
          if (single) {
            event.preventDefault();
            state.zoomToActual();
          }
          break;
        case 'r':
        case 'R':
          if (single) {
            event.preventDefault();
            state.rotate(event.shiftKey ? -90 : 90);
          }
          break;
        case 'h':
        case 'H':
          if (single) {
            event.preventDefault();
            state.toggleFlipH();
          }
          break;
        case 'v':
        case 'V':
          if (single) {
            event.preventDefault();
            state.toggleFlipV();
          }
          break;
        case 'g':
        case 'G':
          event.preventDefault();
          state.toggleViewMode();
          break;
        case 'i':
        case 'I':
          event.preventDefault();
          state.toggleInfoPanel();
          break;
        case '?':
          event.preventDefault();
          setShortcutsOpen(true);
          break;
        case 'f':
        case 'F':
        case 'F11':
          event.preventDefault();
          void toggleFullscreen();
          break;
        case 'Escape':
          if (shortcutsOpen) {
            event.preventDefault();
            setShortcutsOpen(false);
          } else if (state.fullscreen) {
            event.preventDefault();
            void toggleFullscreen();
          }
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortcutsOpen, toggleFullscreen]);

  // 拖放文件 / 文件夹到窗口打开
  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI__' in window)) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    const setup = async () => {
      try {
        const { getCurrentWebview } = await import('@tauri-apps/api/webview');
        const webview = getCurrentWebview();
        unlisten = await webview.onDragDropEvent((event) => {
          if (disposed) return;
          const payload = event.payload;
          if (payload.type === 'enter' || payload.type === 'over') {
            setDragActive(true);
            return;
          }
          if (payload.type === 'leave') {
            setDragActive(false);
            return;
          }
          if (payload.type === 'drop') {
            setDragActive(false);
            const dropped = payload.paths?.[0];
            if (dropped) {
              void openPath(dropped);
            }
          }
        });
        if (disposed) {
          unlisten?.();
        }
      } catch (e) {
        log.debug('Drag-drop listener unavailable', e);
      }
    };
    void setup();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [openPath]);

  // 胶片带当前项滚动到可见区域
  useEffect(() => {
    if (!isSingle) return;
    const container = filmstripRef.current;
    if (!container) return;
    const active = container.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [index, images.length, isSingle]);

  return (
    <div className={`ai00-image-studio${fullscreen ? ' is-fullscreen' : ''}`}>
      <header className="ai00-image-studio__toolbar">
        <div className="ai00-image-studio__group">
          <Button variant="secondary" size="small" onClick={() => void handleOpenFolder()}>
            <FolderOpen size={14} />
            {t('toolbar.openFolder')}
          </Button>
          <Button variant="ghost" size="small" onClick={() => void handleOpenFile()}>
            <FileImage size={14} />
            {t('toolbar.openFile')}
          </Button>
        </div>

        <div className="ai00-image-studio__group">
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.previous')}
            disabled={!hasImages}
            onClick={prev}
          >
            <ChevronLeft size={16} />
          </IconButton>
          <span className="ai00-image-studio__counter">
            {hasImages ? `${index + 1} / ${images.length}` : '0 / 0'}
          </span>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.next')}
            disabled={!hasImages}
            onClick={next}
          >
            <ChevronRight size={16} />
          </IconButton>
        </div>

        <div className="ai00-image-studio__group">
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.zoomOut')}
            disabled={!isSingle || !current}
            onClick={() => zoomBy(0.8)}
          >
            <ZoomOut size={16} />
          </IconButton>
          <button
            type="button"
            className="ai00-image-studio__zoom"
            title={t('toolbar.actualSize')}
            disabled={!isSingle || !current}
            onClick={zoomToActual}
          >
            {zoomPercent}%
          </button>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.zoomIn')}
            disabled={!isSingle || !current}
            onClick={() => zoomBy(1.25)}
          >
            <ZoomIn size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.fit')}
            disabled={!isSingle || !current}
            onClick={fitToWindow}
          >
            <Maximize size={16} />
          </IconButton>
        </div>

        <div className="ai00-image-studio__group">
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.rotateLeft')}
            disabled={!isSingle || !current}
            onClick={() => rotate(-90)}
          >
            <RotateCcw size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.rotateRight')}
            disabled={!isSingle || !current}
            onClick={() => rotate(90)}
          >
            <RotateCw size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.flipHorizontal')}
            disabled={!isSingle || !current}
            onClick={toggleFlipH}
          >
            <FlipHorizontal2 size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.flipVertical')}
            disabled={!isSingle || !current}
            onClick={toggleFlipV}
          >
            <FlipVertical2 size={16} />
          </IconButton>
        </div>

        <div className="ai00-image-studio__spacer" />

        <div className="ai00-image-studio__group">
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.viewSingle')}
            className={`ai00-image-studio__toggle${isSingle ? ' is-active' : ''}`}
            aria-pressed={isSingle}
            onClick={() => useViewerStore.getState().setViewMode('single')}
          >
            <ImageIcon size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.viewGrid')}
            className={`ai00-image-studio__toggle${viewMode === 'grid' ? ' is-active' : ''}`}
            aria-pressed={viewMode === 'grid'}
            onClick={() => useViewerStore.getState().setViewMode('grid')}
          >
            <LayoutGrid size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.viewCompare')}
            className={`ai00-image-studio__toggle${isCompare ? ' is-active' : ''}`}
            aria-pressed={isCompare}
            disabled={!hasImages}
            onClick={() => useViewerStore.getState().setViewMode('compare')}
          >
            <GitCompare size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.viewLibrary')}
            className={`ai00-image-studio__toggle${isLibrary ? ' is-active' : ''}`}
            aria-pressed={isLibrary}
            onClick={() => useViewerStore.getState().setViewMode('library')}
          >
            <Library size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={isFavorite ? t('toolbar.favoriteRemove') : t('toolbar.favoriteAdd')}
            className={`ai00-image-studio__toggle${isFavorite ? ' is-active' : ''}`}
            disabled={!folder}
            onClick={toggleFavorite}
          >
            <Star size={16} fill={isFavorite ? 'currentColor' : 'none'} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.info')}
            className={`ai00-image-studio__toggle${infoPanelOpen ? ' is-active' : ''}`}
            aria-pressed={infoPanelOpen}
            onClick={toggleInfoPanel}
          >
            <Info size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.shortcuts')}
            onClick={() => setShortcutsOpen(true)}
          >
            <Keyboard size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.edit')}
            disabled={!isSingle || !current}
            onClick={() => setEditOpen(true)}
          >
            <Pencil size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.convert')}
            disabled={!hasImages}
            onClick={() => setConvertOpen(true)}
          >
            <FileOutput size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.systemAssoc')}
            onClick={() => setAssocOpen(true)}
          >
            <Link2 size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={fullscreen ? t('toolbar.exitFullscreen') : t('toolbar.fullscreen')}
            onClick={() => void toggleFullscreen()}
          >
            {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </IconButton>
        </div>
      </header>

      <Breadcrumb />

      <div className="ai00-image-studio__body">
        <FolderSidebar />

        <div className="ai00-image-studio__main">
          <div className="ai00-image-studio__stage">
            {isLibrary ? (
              <LibraryView />
            ) : loading ? (
              <div className="ai00-image-studio__stage-message">
                <div className="ai00-image-studio__spinner" />
                <span>{t('viewer.loading')}</span>
              </div>
            ) : error ? (
              <div className="ai00-image-studio__stage-message ai00-image-studio__stage-message--error">
                {error}
              </div>
            ) : viewMode === 'grid' ? (
              <ThumbnailGrid />
            ) : isCompare ? (
              <CompareView />
            ) : (
              <ViewerCore
                src={currentSrc}
                alt={current?.name ?? ''}
                empty={
                  <div className="ai00-image-studio__empty">
                    <ImageIcon size={40} />
                    <h2>{t('empty.title')}</h2>
                    <p>{t('empty.description')}</p>
                    <div className="ai00-image-studio__empty-actions">
                      <Button variant="primary" size="medium" onClick={() => void handleOpenFolder()}>
                        {t('empty.openFolder')}
                      </Button>
                      <Button variant="secondary" size="medium" onClick={() => void handleOpenFile()}>
                        {t('empty.openFile')}
                      </Button>
                    </div>
                  </div>
                }
              />
            )}
            {dragActive && <div className="ai00-image-studio__drop">{t('dropHint')}</div>}
          </div>

          {isSingle && hasImages && (
            <div className="ai00-image-studio__filmstrip" ref={filmstripRef}>
              {images.map((item, i) => (
                <button
                  key={item.path}
                  type="button"
                  data-active={i === index ? 'true' : undefined}
                  className={`ai00-image-studio__thumb${i === index ? ' is-active' : ''}`}
                  title={item.name}
                  onClick={() => selectIndex(i)}
                >
                  <img src={convertFileSrc(item.path)} alt="" loading="lazy" draggable={false} />
                </button>
              ))}
            </div>
          )}
        </div>

        {infoPanelOpen && !isLibrary && <InfoPanel />}
      </div>

      <footer className="ai00-image-studio__status">
        {current ? (
          <>
            <span className="ai00-image-studio__status-name" title={current.path}>
              {current.name}
            </span>
            <span className="ai00-image-studio__status-meta">
              {imageSize ? `${imageSize.width} × ${imageSize.height}` : '—'}
            </span>
            <span className="ai00-image-studio__status-meta">{formatBytes(current.size)}</span>
            <span className="ai00-image-studio__status-meta">{current.ext.toUpperCase()}</span>
            {isSingle && rotation !== 0 && (
              <span className="ai00-image-studio__status-meta">{rotation}°</span>
            )}
            <span className="ai00-image-studio__status-spacer" />
            <span className="ai00-image-studio__status-meta">{zoomPercent}%</span>
          </>
        ) : (
          <span className="ai00-image-studio__status-meta">{t('album')}</span>
        )}
      </footer>

      <EditDialog
        isOpen={editOpen}
        onClose={() => setEditOpen(false)}
        path={current?.path ?? null}
        fileName={current?.name ?? ''}
        sourceSize={imageSize}
        onSaved={(destination) => {
          void openPath(destination);
        }}
      />

      <ConvertDialog
        isOpen={convertOpen}
        onClose={() => setConvertOpen(false)}
        currentPath={current?.path ?? null}
        folderDir={folder}
        folderPaths={images.map((item) => item.path)}
      />

      <AssociationModal isOpen={assocOpen} onClose={() => setAssocOpen(false)} />

      <Modal
        isOpen={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        title={t('shortcuts.title')}
        size="small"
      >
        <div className="ai00-image-studio__shortcuts">
          {SHORTCUT_ITEMS.map((item) => (
            <div key={item.keys} className="ai00-image-studio__shortcut-row">
              <kbd className="ai00-image-studio__kbd">{item.keys}</kbd>
              <span>{t(item.labelKey)}</span>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
};

/**
 * ImageStudioWindow — 内置看图系统「图片」独立窗口页面。
 *
 * P0：默认相册（应用自有 `<data>/album`）+ 打开文件夹/图片 + 键盘翻图 +
 * 缩放/平移/旋转/翻转/全屏 + 胶片带 + 状态栏 + 拖放打开。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  ChevronLeft,
  ChevronRight,
  FileImage,
  FlipHorizontal2,
  FlipVertical2,
  FolderOpen,
  Image as ImageIcon,
  Maximize,
  Maximize2,
  Minimize2,
  RotateCcw,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Button, IconButton } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { createLogger } from '@/shared/utils/logger';
import { useViewerStore } from '../store/viewerStore';
import { ViewerCore } from './ViewerCore';
import './ImageStudioWindow.scss';

const log = createLogger('ImageStudioWindow');

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif'];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const ImageStudioWindow: React.FC = () => {
  const { t } = useI18n('image-studio');

  const folder = useViewerStore((s) => s.folder);
  const folderName = useViewerStore((s) => s.folderName);
  const images = useViewerStore((s) => s.images);
  const index = useViewerStore((s) => s.index);
  const loading = useViewerStore((s) => s.loading);
  const error = useViewerStore((s) => s.error);
  const displayZoom = useViewerStore((s) => s.displayZoom);
  const rotation = useViewerStore((s) => s.rotation);
  const imageSize = useViewerStore((s) => s.imageSize);
  const fullscreen = useViewerStore((s) => s.fullscreen);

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

  const [dragActive, setDragActive] = useState(false);
  const filmstripRef = useRef<HTMLDivElement | null>(null);

  const current = images[index] ?? null;
  const currentSrc = current ? convertFileSrc(current.path) : null;
  const hasImages = images.length > 0;
  const zoomPercent = Math.round(displayZoom * 100);

  // 启动时打开默认相册
  useEffect(() => {
    void openAlbum();
  }, [openAlbum]);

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

  // 全屏时隐藏窗口标题栏与看图工具条/胶片带（Esc / F 退出）
  useEffect(() => {
    document.body.classList.toggle('ai00-image-fullscreen', fullscreen);
    return () => {
      document.body.classList.remove('ai00-image-fullscreen');
    };
  }, [fullscreen]);

  // 键盘操作
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      const state = useViewerStore.getState();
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
          event.preventDefault();
          state.toggleFitActual();
          break;
        case '+':
        case '=':
          event.preventDefault();
          state.zoomBy(1.25);
          break;
        case '-':
        case '_':
          event.preventDefault();
          state.zoomBy(0.8);
          break;
        case '0':
          event.preventDefault();
          state.fitToWindow();
          break;
        case '1':
          event.preventDefault();
          state.zoomToActual();
          break;
        case 'r':
        case 'R':
          event.preventDefault();
          state.rotate(event.shiftKey ? -90 : 90);
          break;
        case 'h':
        case 'H':
          event.preventDefault();
          state.toggleFlipH();
          break;
        case 'v':
        case 'V':
          event.preventDefault();
          state.toggleFlipV();
          break;
        case 'f':
        case 'F':
        case 'F11':
          event.preventDefault();
          void toggleFullscreen();
          break;
        case 'Escape':
          if (state.fullscreen) {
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
  }, [toggleFullscreen]);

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
    const container = filmstripRef.current;
    if (!container) return;
    const active = container.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [index, images.length]);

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
            disabled={!current}
            onClick={() => zoomBy(0.8)}
          >
            <ZoomOut size={16} />
          </IconButton>
          <button
            type="button"
            className="ai00-image-studio__zoom"
            title={t('toolbar.actualSize')}
            disabled={!current}
            onClick={zoomToActual}
          >
            {zoomPercent}%
          </button>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.zoomIn')}
            disabled={!current}
            onClick={() => zoomBy(1.25)}
          >
            <ZoomIn size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.fit')}
            disabled={!current}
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
            disabled={!current}
            onClick={() => rotate(-90)}
          >
            <RotateCcw size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.rotateRight')}
            disabled={!current}
            onClick={() => rotate(90)}
          >
            <RotateCw size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.flipHorizontal')}
            disabled={!current}
            onClick={toggleFlipH}
          >
            <FlipHorizontal2 size={16} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="small"
            tooltip={t('toolbar.flipVertical')}
            disabled={!current}
            onClick={toggleFlipV}
          >
            <FlipVertical2 size={16} />
          </IconButton>
        </div>

        <div className="ai00-image-studio__spacer" />

        <div className="ai00-image-studio__folder" title={folder}>
          <ImageIcon size={14} />
          <span>{folderName || t('album')}</span>
        </div>

        <IconButton
          variant="ghost"
          size="small"
          tooltip={fullscreen ? t('toolbar.exitFullscreen') : t('toolbar.fullscreen')}
          onClick={() => void toggleFullscreen()}
        >
          {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </IconButton>
      </header>

      <div className="ai00-image-studio__stage">
        {loading ? (
          <div className="ai00-image-studio__stage-message">
            <div className="ai00-image-studio__spinner" />
            <span>{t('viewer.loading')}</span>
          </div>
        ) : error ? (
          <div className="ai00-image-studio__stage-message ai00-image-studio__stage-message--error">
            {error}
          </div>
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

      {hasImages && (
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
            {rotation !== 0 && (
              <span className="ai00-image-studio__status-meta">{rotation}°</span>
            )}
            <span className="ai00-image-studio__status-spacer" />
            <span className="ai00-image-studio__status-meta">{zoomPercent}%</span>
          </>
        ) : (
          <span className="ai00-image-studio__status-meta">{t('album')}</span>
        )}
      </footer>
    </div>
  );
};

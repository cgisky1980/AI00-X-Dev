/**
 * ViewerCore — 看图内核：缩放（以光标为中心）/ 拖拽平移 / 视图旋转翻转 / 加载与错误态。
 *
 * 可独立嵌入（工作台预览、QuickLook 等）复用；缩放与平移状态由 viewerStore 持有。
 * 图像用 `convertFileSrc` 直读本地文件，不经 base64。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/infrastructure/i18n';
import { createLogger } from '@/shared/utils/logger';
import { useViewerStore } from '../store/viewerStore';
import './ViewerCore.scss';

const log = createLogger('ImageViewerCore');

export interface ViewerCoreProps {
  src: string | null;
  alt: string;
  /** 无图时的占位内容（由调用方决定空态样式） */
  empty?: React.ReactNode;
  className?: string;
}

export const ViewerCore: React.FC<ViewerCoreProps> = ({ src, alt, empty, className = '' }) => {
  const { t } = useI18n('image-studio');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const fitMode = useViewerStore((s) => s.fitMode);
  const zoom = useViewerStore((s) => s.zoom);
  const panX = useViewerStore((s) => s.panX);
  const panY = useViewerStore((s) => s.panY);
  const rotation = useViewerStore((s) => s.rotation);
  const flipH = useViewerStore((s) => s.flipH);
  const flipV = useViewerStore((s) => s.flipV);
  const imageSize = useViewerStore((s) => s.imageSize);
  const setImageSize = useViewerStore((s) => s.setImageSize);
  const setDisplayZoom = useViewerStore((s) => s.setDisplayZoom);
  const zoomAtPoint = useViewerStore((s) => s.zoomAtPoint);

  // 切换图片时重置加载状态
  useEffect(() => {
    setLoaded(false);
    setLoadError(false);
  }, [src]);

  // 容器尺寸测量（fit 计算与 resize 跟随）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setContainerSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const fitScale = useMemo(() => {
    if (!imageSize || !containerSize.width || !containerSize.height) return 1;
    const rotated = rotation % 180 !== 0;
    const width = rotated ? imageSize.height : imageSize.width;
    const height = rotated ? imageSize.width : imageSize.height;
    if (!width || !height) return 1;
    return Math.min(containerSize.width / width, containerSize.height / height);
  }, [imageSize, containerSize, rotation]);

  const effectiveZoom = fitMode ? fitScale : zoom;

  useEffect(() => {
    setDisplayZoom(effectiveZoom);
  }, [effectiveZoom, setDisplayZoom]);

  // 滚轮缩放：以光标为不动点（需要 passive: false 才能 preventDefault）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!src) return;
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      const factor = Math.exp(-delta * 0.0015);
      if (!Number.isFinite(factor) || factor === 1) return;
      const rect = el.getBoundingClientRect();
      const cx = event.clientX - rect.left - rect.width / 2;
      const cy = event.clientY - rect.top - rect.height / 2;
      zoomAtPoint(factor, cx, cy);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [src, zoomAtPoint]);

  // 拖拽平移
  const dragRef = useRef<{ pointerId: number; x: number; y: number; panX: number; panY: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!src || event.button !== 0) return;
      const el = containerRef.current;
      if (!el) return;
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        // 忽略：部分环境不支持 pointer capture
      }
      const state = useViewerStore.getState();
      dragRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        panX: state.panX,
        panY: state.panY,
      };
      setDragging(true);
    },
    [src]
  );

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    useViewerStore.getState().setPan(
      drag.panX + (event.clientX - drag.x),
      drag.panY + (event.clientY - drag.y)
    );
  }, []);

  const endDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    const el = containerRef.current;
    if (el && el.hasPointerCapture(event.pointerId)) {
      el.releasePointerCapture(event.pointerId);
    }
  }, []);

  const onDoubleClick = useCallback(() => {
    if (!src) return;
    useViewerStore.getState().toggleFitActual();
  }, [src]);

  const handleLoad = useCallback(
    (event: React.SyntheticEvent<HTMLImageElement>) => {
      const img = event.currentTarget;
      setImageSize({ width: img.naturalWidth, height: img.naturalHeight });
      setLoaded(true);
      setLoadError(false);
    },
    [setImageSize]
  );

  const handleError = useCallback(() => {
    log.error('Failed to display image', { src });
    setLoaded(false);
    setLoadError(true);
  }, [src]);

  const scaleX = (flipH ? -1 : 1) * effectiveZoom;
  const scaleY = (flipV ? -1 : 1) * effectiveZoom;
  const imageStyle: React.CSSProperties = {
    transform: `translate(-50%, -50%) translate(${panX}px, ${panY}px) rotate(${rotation}deg) scale(${scaleX}, ${scaleY})`,
    visibility: loaded ? 'visible' : 'hidden',
  };

  return (
    <div
      ref={containerRef}
      className={`ai00-image-viewer-core${dragging ? ' is-dragging' : ''}${className ? ` ${className}` : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={onDoubleClick}
    >
      {!src && empty}
      {src && (
        <>
          <img
            key={src}
            className="ai00-image-viewer-core__image"
            src={src}
            alt={alt}
            style={imageStyle}
            draggable={false}
            onLoad={handleLoad}
            onError={handleError}
          />
          {!loaded && !loadError && (
            <div className="ai00-image-viewer-core__overlay">
              <div className="ai00-image-viewer-core__spinner" />
              <span>{t('viewer.loading')}</span>
            </div>
          )}
          {loadError && (
            <div className="ai00-image-viewer-core__overlay ai00-image-viewer-core__overlay--error">
              <span>{t('viewer.loadFailed')}</span>
              <span className="ai00-image-viewer-core__error-name">{alt}</span>
            </div>
          )}
        </>
      )}
    </div>
  );
};

/**
 * CompareView — 多图对比：并排（2/4 图）、分屏叠加（2 图）、像素差异（2 图）。
 *
 * 并排模式支持同步/独立缩放平移（滚轮以光标为中心、拖拽平移、双击适应/100%）。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, Switch } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { useViewerStore } from '../store/viewerStore';
import './CompareView.scss';

interface PaneView {
  relZoom: number;
  panX: number;
  panY: number;
  fit: boolean;
}

const DEFAULT_VIEW: PaneView = { relZoom: 1, panX: 0, panY: 0, fit: true };
const MIN_REL_ZOOM = 0.1;
const MAX_REL_ZOOM = 20;

function clampRelZoom(value: number): number {
  return Math.min(MAX_REL_ZOOM, Math.max(MIN_REL_ZOOM, value));
}

interface ComparePaneProps {
  src: string;
  alt: string;
  view: PaneView;
  onViewChange: (view: PaneView) => void;
}

const ComparePane: React.FC<ComparePaneProps> = ({ src, alt, view, onViewChange }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const dragRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    panX: number;
    panY: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setContainerSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setNatural({ width: 0, height: 0 });
  }, [src]);

  const fitScale = useMemo(() => {
    if (!natural.width || !natural.height || !containerSize.width || !containerSize.height) return 1;
    return Math.min(containerSize.width / natural.width, containerSize.height / natural.height);
  }, [natural, containerSize]);

  const effectiveScale = fitScale * (view.fit ? 1 : view.relZoom);
  const panX = view.fit ? 0 : view.panX;
  const panY = view.fit ? 0 : view.panY;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      const factor = Math.exp(-delta * 0.0015);
      if (!Number.isFinite(factor) || factor === 1) return;
      const rect = el.getBoundingClientRect();
      const cx = event.clientX - rect.left - rect.width / 2;
      const cy = event.clientY - rect.top - rect.height / 2;
      const baseRel = view.fit ? 1 : view.relZoom;
      const nextRel = clampRelZoom(baseRel * factor);
      if (Math.abs(nextRel - baseRel) < 1e-6) return;
      const ratio = nextRel / baseRel;
      const basePanX = view.fit ? 0 : view.panX;
      const basePanY = view.fit ? 0 : view.panY;
      onViewChange({
        fit: false,
        relZoom: nextRel,
        panX: cx - (cx - basePanX) * ratio,
        panY: cy - (cy - basePanY) * ratio,
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [view, onViewChange]);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      const el = containerRef.current;
      if (!el) return;
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        // 忽略：部分环境不支持 pointer capture
      }
      dragRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        panX: view.fit ? 0 : view.panX,
        panY: view.fit ? 0 : view.panY,
      };
      setDragging(true);
    },
    [view]
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      onViewChange({
        fit: false,
        relZoom: view.fit ? 1 : view.relZoom,
        panX: drag.panX + (event.clientX - drag.x),
        panY: drag.panY + (event.clientY - drag.y),
      });
    },
    [onViewChange, view]
  );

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
    if (view.fit || Math.abs(effectiveScale - 1) > 0.01) {
      onViewChange({ fit: false, relZoom: 1 / fitScale, panX: 0, panY: 0 });
    } else {
      onViewChange(DEFAULT_VIEW);
    }
  }, [effectiveScale, fitScale, onViewChange, view.fit]);

  return (
    <div
      ref={containerRef}
      className={`ai00-image-studio__compare-pane${dragging ? ' is-dragging' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={onDoubleClick}
    >
      <img
        key={src}
        className="ai00-image-studio__compare-img"
        src={src}
        alt={alt}
        draggable={false}
        style={{
          transform: `translate(-50%, -50%) translate(${panX}px, ${panY}px) scale(${effectiveScale})`,
        }}
        onLoad={(event) =>
          setNatural({
            width: event.currentTarget.naturalWidth,
            height: event.currentTarget.naturalHeight,
          })
        }
      />
    </div>
  );
};

interface SplitCompareProps {
  srcA: string;
  srcB: string;
  altA: string;
  altB: string;
}

const SplitCompare: React.FC<SplitCompareProps> = ({ srcA, srcB, altA, altB }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [naturalA, setNaturalA] = useState({ width: 0, height: 0 });
  const [naturalB, setNaturalB] = useState({ width: 0, height: 0 });
  const [split, setSplit] = useState(50);
  const draggingRef = useRef(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setNaturalA({ width: 0, height: 0 });
  }, [srcA]);
  useEffect(() => {
    setNaturalB({ width: 0, height: 0 });
  }, [srcB]);

  const scale = useMemo(() => {
    if (!naturalA.width || !naturalA.height || !size.width || !size.height) return 1;
    return Math.min(size.width / naturalA.width, size.height / naturalA.height);
  }, [naturalA, size]);

  const updateSplit = useCallback((clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplit(Math.min(98, Math.max(2, pct)));
  }, []);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      draggingRef.current = true;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // 忽略
      }
      updateSplit(event.clientX);
    },
    [updateSplit]
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (draggingRef.current) updateSplit(event.clientX);
    },
    [updateSplit]
  );

  const onPointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  return (
    <div
      ref={containerRef}
      className="ai00-image-studio__compare-split"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div className="ai00-image-studio__compare-split-layer">
        <img
          className="ai00-image-studio__compare-split-img"
          src={srcA}
          alt={altA}
          draggable={false}
          style={
            naturalA.width > 0
              ? { width: naturalA.width * scale, height: naturalA.height * scale }
              : { visibility: 'hidden' }
          }
          onLoad={(event) =>
            setNaturalA({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
        />
      </div>
      <div
        className="ai00-image-studio__compare-split-layer"
        style={{ clipPath: `inset(0 0 0 ${split}%)` }}
      >
        <img
          className="ai00-image-studio__compare-split-img"
          src={srcB}
          alt={altB}
          draggable={false}
          style={
            naturalB.width > 0
              ? { width: naturalB.width * scale, height: naturalB.height * scale }
              : { visibility: 'hidden' }
          }
          onLoad={(event) =>
            setNaturalB({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
        />
      </div>
      <div className="ai00-image-studio__compare-split-line" style={{ left: `${split}%` }} />
      <span className="ai00-image-studio__compare-tag ai00-image-studio__compare-tag--left">A</span>
      <span className="ai00-image-studio__compare-tag ai00-image-studio__compare-tag--right">B</span>
    </div>
  );
};

interface DiffViewProps {
  srcA: string;
  srcB: string;
}

const DiffView: React.FC<DiffViewProps> = ({ srcA, srcB }) => {
  const { t } = useI18n('image-studio');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [error, setError] = useState(false);
  const [computing, setComputing] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setComputing(true);
    setError(false);
    const load = (src: string) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('load failed'));
        img.src = src;
      });

    Promise.all([load(srcA), load(srcB)])
      .then(([a, b]) => {
        if (cancelled) return;
        const maxSide = 1024;
        const scale = Math.min(1, maxSide / Math.max(a.naturalWidth, a.naturalHeight, 1));
        const w = Math.max(1, Math.round(a.naturalWidth * scale));
        const h = Math.max(1, Math.round(a.naturalHeight * scale));
        const canvasA = document.createElement('canvas');
        canvasA.width = w;
        canvasA.height = h;
        const canvasB = document.createElement('canvas');
        canvasB.width = w;
        canvasB.height = h;
        const ctxA = canvasA.getContext('2d');
        const ctxB = canvasB.getContext('2d');
        if (!ctxA || !ctxB) throw new Error('canvas unavailable');
        ctxA.drawImage(a, 0, 0, w, h);
        ctxB.drawImage(b, 0, 0, w, h);
        const dataA = ctxA.getImageData(0, 0, w, h);
        const dataB = ctxB.getImageData(0, 0, w, h);
        const out = ctxA.createImageData(w, h);
        const pa = dataA.data;
        const pb = dataB.data;
        const po = out.data;
        for (let i = 0; i < pa.length; i += 4) {
          const dr = Math.abs(pa[i] - pb[i]);
          const dg = Math.abs(pa[i + 1] - pb[i + 1]);
          const db = Math.abs(pa[i + 2] - pb[i + 2]);
          const d = Math.min(255, (dr + dg + db) * 2);
          po[i] = d;
          po[i + 1] = d;
          po[i + 2] = d;
          po[i + 3] = 255;
        }
        const target = canvasRef.current;
        if (!target) return;
        target.width = w;
        target.height = h;
        const ctx = target.getContext('2d');
        if (!ctx) throw new Error('canvas unavailable');
        ctx.putImageData(out, 0, 0);
        setComputing(false);
      })
      .catch(() => {
        if (!cancelled) {
          setError(true);
          setComputing(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [srcA, srcB]);

  return (
    <div className="ai00-image-studio__compare-diff">
      {error ? (
        <p className="ai00-image-studio__compare-hint">{t('compare.diffFailed')}</p>
      ) : (
        <>
          <canvas ref={canvasRef} className="ai00-image-studio__compare-canvas" />
          {computing && <p className="ai00-image-studio__compare-hint">{t('compare.computing')}</p>}
        </>
      )}
    </div>
  );
};

export const CompareView: React.FC = () => {
  const { t } = useI18n('image-studio');
  const folder = useViewerStore((s) => s.folder);
  const [slotCount, setSlotCount] = useState<2 | 4>(2);
  const [slots, setSlots] = useState<Array<string | null>>([]);
  const [mode, setMode] = useState<'side' | 'split' | 'diff'>('side');
  const [sync, setSync] = useState(true);
  const [sharedView, setSharedView] = useState<PaneView>(DEFAULT_VIEW);
  const [paneViews, setPaneViews] = useState<PaneView[]>([
    DEFAULT_VIEW,
    DEFAULT_VIEW,
    DEFAULT_VIEW,
    DEFAULT_VIEW,
  ]);

  // 进入对比视图 / 切换目录 / 切换槽位数：按当前选中项初始化槽位
  useEffect(() => {
    const state = useViewerStore.getState();
    const list = state.images;
    const start = state.index;
    const initial: Array<string | null> = [];
    for (let i = 0; i < slotCount; i += 1) {
      initial.push(list.length > 0 ? list[(start + i) % list.length].path : null);
    }
    setSlots(initial);
    setSharedView(DEFAULT_VIEW);
    setPaneViews([DEFAULT_VIEW, DEFAULT_VIEW, DEFAULT_VIEW, DEFAULT_VIEW]);
  }, [folder, slotCount]);

  const changeSlotCount = useCallback((count: 2 | 4) => {
    setSlotCount(count);
    if (count === 4) setMode('side');
  }, []);

  const cycleSlot = useCallback(
    (slotIndex: number, delta: number) => {
      const list = useViewerStore.getState().images;
      if (list.length === 0) return;
      setSlots((prev) => {
        const currentPath = prev[slotIndex];
        const currentIdx = currentPath
          ? list.findIndex((item) => item.path === currentPath)
          : -1;
        const base = currentIdx >= 0 ? currentIdx : 0;
        const nextIdx = (base + delta + list.length) % list.length;
        const next = [...prev];
        next[slotIndex] = list[nextIdx].path;
        return next;
      });
    },
    []
  );

  const nameOf = useCallback((path: string | null): string => {
    if (!path) return t('compare.emptySlot');
    const state = useViewerStore.getState();
    const found = state.images.find((item) => item.path === path);
    if (found) return found.name;
    const parts = path.split(/[\\/]/);
    return parts[parts.length - 1] || path;
  }, [t]);

  const getView = (i: number): PaneView => (sync ? sharedView : paneViews[i] ?? DEFAULT_VIEW);
  const setView = (i: number, next: PaneView) => {
    if (sync) {
      setSharedView(next);
      return;
    }
    setPaneViews((prev) => prev.map((item, idx) => (idx === i ? next : item)));
  };

  const renderSlotControl = (i: number) => (
    <div className="ai00-image-studio__compare-slot" key={i}>
      <span className="ai00-image-studio__compare-index">{String.fromCharCode(65 + i)}</span>
      <button
        type="button"
        className="ai00-image-studio__compare-cycle"
        title={t('compare.slotPrev')}
        onClick={() => cycleSlot(i, -1)}
      >
        <ChevronLeft size={14} />
      </button>
      <span className="ai00-image-studio__compare-slot-name" title={slots[i] ?? ''}>
        {nameOf(slots[i] ?? null)}
      </span>
      <button
        type="button"
        className="ai00-image-studio__compare-cycle"
        title={t('compare.slotNext')}
        onClick={() => cycleSlot(i, 1)}
      >
        <ChevronRight size={14} />
      </button>
    </div>
  );

  const hasTwo = Boolean(slots[0] && slots[1]);
  const layered = mode !== 'side' && hasTwo;

  return (
    <div className="ai00-image-studio__compare">
      <div className="ai00-image-studio__compare-bar">
        <div className="ai00-image-studio__compare-group">
          <Button
            variant={slotCount === 2 ? 'primary' : 'ghost'}
            size="small"
            onClick={() => changeSlotCount(2)}
          >
            {t('compare.two')}
          </Button>
          <Button
            variant={slotCount === 4 ? 'primary' : 'ghost'}
            size="small"
            onClick={() => changeSlotCount(4)}
          >
            {t('compare.four')}
          </Button>
        </div>
        {slotCount === 2 && (
          <div className="ai00-image-studio__compare-group">
            <Button
              variant={mode === 'side' ? 'primary' : 'ghost'}
              size="small"
              onClick={() => setMode('side')}
            >
              {t('compare.side')}
            </Button>
            <Button
              variant={mode === 'split' ? 'primary' : 'ghost'}
              size="small"
              onClick={() => setMode('split')}
            >
              {t('compare.split')}
            </Button>
            <Button
              variant={mode === 'diff' ? 'primary' : 'ghost'}
              size="small"
              onClick={() => setMode('diff')}
            >
              {t('compare.diff')}
            </Button>
          </div>
        )}
        {mode === 'side' && (
          <Switch
            label={t('compare.sync')}
            checked={sync}
            onChange={(event) => setSync(event.target.checked)}
          />
        )}
        <span className="ai00-image-studio__compare-note">
          {mode === 'diff'
            ? t('compare.diffHint')
            : mode === 'split'
              ? t('compare.splitHint')
              : t('compare.hint')}
        </span>
      </div>

      {layered && (
        <div className="ai00-image-studio__compare-slots">
          {renderSlotControl(0)}
          {renderSlotControl(1)}
        </div>
      )}

      <div className="ai00-image-studio__compare-stage">
        {layered && slots[0] && slots[1] ? (
          mode === 'split' ? (
            <SplitCompare
              srcA={convertFileSrc(slots[0])}
              srcB={convertFileSrc(slots[1])}
              altA={nameOf(slots[0])}
              altB={nameOf(slots[1])}
            />
          ) : (
            <DiffView srcA={convertFileSrc(slots[0])} srcB={convertFileSrc(slots[1])} />
          )
        ) : (
          <div className={`ai00-image-studio__compare-grid${slotCount === 4 ? ' is-four' : ''}`}>
            {slots.map((path, i) => (
              <div className="ai00-image-studio__compare-cell" key={i}>
                <div className="ai00-image-studio__compare-head">{renderSlotControl(i)}</div>
                <div className="ai00-image-studio__compare-body">
                  {path ? (
                    <ComparePane
                      src={convertFileSrc(path)}
                      alt={nameOf(path)}
                      view={getView(i)}
                      onViewChange={(next) => setView(i, next)}
                    />
                  ) : (
                    <p className="ai00-image-studio__compare-hint">{t('compare.emptySlot')}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

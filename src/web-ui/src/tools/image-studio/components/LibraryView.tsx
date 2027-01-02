/**
 * LibraryView — 图库检索：根目录管理（默认相册 / 添加目录 / 全盘索引）、
 * 扫描与向量索引进度、关键词 / 语义 / 混合搜索、以图搜图、结果网格。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Cpu,
  FolderPlus,
  HardDrive,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Button, Search, Select, confirmDialog } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { createLogger } from '@/shared/utils/logger';
import { ImageLibraryAPI } from '../services/ImageLibraryAPI';
import { getThumbnail } from '../services/thumbnailCache';
import { useLibraryStore } from '../store/libraryStore';
import { useViewerStore } from '../store/viewerStore';
import type {
  LibraryImageItem,
  LibrarySearchMode,
  ScanProgress,
  VectorProgress,
} from '../types';
import { formatBytes } from '../utils';
import './LibraryView.scss';

const log = createLogger('ImageLibraryView');

const CARD_W = 168;
const CARD_H = 172;
const GAP = 12;
const PAD = 16;
const OVERSCAN_ROWS = 2;

interface LibraryCardProps {
  item: LibraryImageItem;
  scoreInfo?: { score: number; matchedBy: string };
  style: React.CSSProperties;
  onOpen: (path: string) => void;
  onSimilar: (path: string) => void;
  similarLabel: string;
}

const LibraryCard: React.FC<LibraryCardProps> = ({
  item,
  scoreInfo,
  style,
  onOpen,
  onSimilar,
  similarLabel,
}) => {
  const [thumbSrc, setThumbSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setThumbSrc(null);
    getThumbnail(item.path, 256)
      .then((thumbPath) => {
        if (!cancelled) setThumbSrc(convertFileSrc(thumbPath));
      })
      .catch(() => {
        if (!cancelled) setThumbSrc(convertFileSrc(item.path));
      });
    return () => {
      cancelled = true;
    };
  }, [item.path]);

  return (
    <div className="ai00-image-studio__library-card" style={style}>
      <button
        type="button"
        className="ai00-image-studio__library-card-main"
        title={item.path}
        onClick={() => onOpen(item.path)}
      >
        <span className="ai00-image-studio__library-thumb">
          {thumbSrc ? (
            <img src={thumbSrc} alt="" loading="lazy" draggable={false} />
          ) : (
            <span className="ai00-image-studio__library-skeleton" />
          )}
        </span>
        <span className="ai00-image-studio__library-name">{item.name}</span>
        <span className="ai00-image-studio__library-meta">
          {item.ext.toUpperCase()} · {formatBytes(item.size)}
          {scoreInfo ? ` · ${Math.round(scoreInfo.score * 100)}%` : ''}
        </span>
      </button>
      <button
        type="button"
        className="ai00-image-studio__library-similar"
        title={similarLabel}
        onClick={(event) => {
          event.stopPropagation();
          onSimilar(item.path);
        }}
      >
        <Sparkles size={12} />
      </button>
    </div>
  );
};

export const LibraryView: React.FC = () => {
  const { t } = useI18n('image-studio');
  const roots = useLibraryStore((s) => s.roots);
  const rootId = useLibraryStore((s) => s.rootId);
  const queryText = useLibraryStore((s) => s.queryText);
  const searchMode = useLibraryStore((s) => s.searchMode);
  const results = useLibraryStore((s) => s.results);
  const scores = useLibraryStore((s) => s.scores);
  const total = useLibraryStore((s) => s.total);
  const loading = useLibraryStore((s) => s.loading);
  const error = useLibraryStore((s) => s.error);
  const notice = useLibraryStore((s) => s.notice);
  const scanning = useLibraryStore((s) => s.scanning);
  const vectorProgress = useLibraryStore((s) => s.vectorProgress);
  const vectorStatus = useLibraryStore((s) => s.vectorStatus);
  const lastQueryWasSearch = useLibraryStore((s) => s.lastQueryWasSearch);
  const setRootId = useLibraryStore((s) => s.setRootId);
  const setQueryText = useLibraryStore((s) => s.setQueryText);
  const setSearchMode = useLibraryStore((s) => s.setSearchMode);
  const loadList = useLibraryStore((s) => s.loadList);
  const search = useLibraryStore((s) => s.search);
  const findSimilar = useLibraryStore((s) => s.findSimilar);
  const addRoot = useLibraryStore((s) => s.addRoot);
  const removeRoot = useLibraryStore((s) => s.removeRoot);
  const startScan = useLibraryStore((s) => s.startScan);
  const cancelScan = useLibraryStore((s) => s.cancelScan);
  const startIndexVectors = useLibraryStore((s) => s.startIndexVectors);
  const cancelVectors = useLibraryStore((s) => s.cancelVectors);
  const albumDir = useViewerStore((s) => s.albumDir);

  const [manageOpen, setManageOpen] = useState(false);
  const [drives, setDrives] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [scrollTop, setScrollTop] = useState(0);

  useEffect(() => {
    void useLibraryStore.getState().init();
    const unlisteners: Array<() => void> = [];
    let disposed = false;
    const register = (promise: Promise<() => void>) => {
      promise
        .then((unlisten) => {
          if (disposed) unlisten();
          else unlisteners.push(unlisten);
        })
        .catch(() => {});
    };
    register(
      listen<ScanProgress>('image-studio://library-scan', (event) => {
        useLibraryStore.getState().handleScanEvent(event.payload);
      })
    );
    register(
      listen<VectorProgress>('image-studio://library-vectors', (event) => {
        useLibraryStore.getState().handleVectorEvent(event.payload);
      })
    );
    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    setScrollTop(0);
  }, [results]);

  const openResult = useCallback(async (path: string) => {
    await useViewerStore.getState().openPath(path);
    useViewerStore.getState().setViewMode('single');
  }, []);

  const handleSimilar = useCallback(
    (path: string) => {
      void findSimilar(path);
    },
    [findSimilar]
  );

  const handleAddFolder = useCallback(async () => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        directory: true,
        multiple: false,
        title: t('library.addFolder'),
      });
      if (typeof selected !== 'string') return;
      const root = await addRoot(selected);
      if (root) await startScan(root.id);
    } catch (e) {
      log.error('Add library root failed', e);
    }
  }, [addRoot, startScan, t]);

  const handleShowDrives = useCallback(async () => {
    try {
      const list = await ImageLibraryAPI.listDrives();
      setDrives(list);
    } catch (e) {
      log.error('List drives failed', e);
    }
  }, []);

  const handleAddDrive = useCallback(
    async (drive: string) => {
      const confirmed = await confirmDialog({
        title: t('library.addDriveConfirmTitle'),
        message: t('library.addDriveConfirmMessage', { drive }),
        type: 'warning',
        confirmText: t('library.addDriveConfirmOk'),
        cancelText: t('library.cancel'),
      });
      if (!confirmed) return;
      setDrives([]);
      const root = await addRoot(drive);
      if (root) await startScan(root.id);
    },
    [addRoot, startScan, t]
  );

  const rootLabel = useCallback(
    (rootPath: string, name: string): string => {
      if (albumDir && rootPath === albumDir) return t('sidebar.album');
      return name || rootPath;
    },
    [albumDir, t]
  );

  const rootOptions = useMemo(
    () => [
      { label: t('library.allRoots'), value: 'all' },
      ...roots.map((root) => ({
        label: `${rootLabel(root.path, root.name)} (${root.imageCount})`,
        value: String(root.id),
      })),
    ],
    [roots, rootLabel, t]
  );

  const modeOptions = useMemo(
    () => [
      { label: t('library.modeKeyword'), value: 'keyword' },
      { label: t('library.modeSemantic'), value: 'semantic' },
      { label: t('library.modeHybrid'), value: 'hybrid' },
    ],
    [t]
  );

  // 虚拟滚动窗口
  const cols = Math.max(1, Math.floor((viewport.width - PAD * 2 + GAP) / (CARD_W + GAP)));
  const rowH = CARD_H + GAP;
  const rows = Math.ceil(results.length / cols);
  const totalHeight = Math.max(0, rows * rowH - GAP + PAD * 2);
  const startRow = Math.max(0, Math.floor((scrollTop - PAD) / rowH) - OVERSCAN_ROWS);
  const endRow = Math.min(
    rows,
    Math.ceil((scrollTop + viewport.height - PAD) / rowH) + OVERSCAN_ROWS
  );
  const start = startRow * cols;
  const end = Math.min(results.length, endRow * cols);
  const visibleItems: Array<{
    item: LibraryImageItem;
    style: React.CSSProperties;
  }> = [];
  for (let idx = start; idx < end; idx += 1) {
    const item = results[idx];
    if (!item) continue;
    const row = Math.floor(idx / cols);
    const col = idx % cols;
    visibleItems.push({
      item,
      style: { left: PAD + col * (CARD_W + GAP), top: PAD + row * rowH },
    });
  }

  const scanningBusy = scanning?.phase === 'scanning';
  const vectorBusy = vectorProgress?.phase === 'indexing';

  return (
    <div className="ai00-image-studio__library">
      <div className="ai00-image-studio__library-bar">
        <div className="ai00-image-studio__library-search">
          <Search
            value={queryText}
            onChange={setQueryText}
            onSearch={() => void search()}
            placeholder={t('library.searchPlaceholder')}
          />
        </div>
        <Select
          value={searchMode}
          options={modeOptions}
          onChange={(value) => {
            if (typeof value === 'string') setSearchMode(value as LibrarySearchMode);
          }}
          size="small"
        />
        <Button variant="primary" size="small" onClick={() => void search()}>
          {t('library.search')}
        </Button>
        <Button variant="ghost" size="small" onClick={() => void loadList()}>
          {t('library.browseAll')}
        </Button>
        <Select
          value={rootId === null ? 'all' : String(rootId)}
          options={rootOptions}
          onChange={(value) => {
            if (typeof value !== 'string') return;
            setRootId(value === 'all' ? null : Number(value));
          }}
          size="small"
        />
        <Button variant="ghost" size="small" onClick={() => setManageOpen((value) => !value)}>
          {manageOpen ? t('library.manageClose') : t('library.manage')}
        </Button>
        <span className="ai00-image-studio__library-count">
          {t('library.count', { shown: results.length, total })}
        </span>
      </div>

      {manageOpen && (
        <div className="ai00-image-studio__library-manage">
          <div className="ai00-image-studio__library-manage-head">
            <strong>{t('library.rootsTitle')}</strong>
            <div className="ai00-image-studio__library-manage-actions">
              <Button variant="secondary" size="small" onClick={() => void handleAddFolder()}>
                <FolderPlus size={14} />
                {t('library.addFolder')}
              </Button>
              <Button variant="ghost" size="small" onClick={() => void handleShowDrives()}>
                <HardDrive size={14} />
                {t('library.addDrive')}
              </Button>
              <Button
                variant="ghost"
                size="small"
                disabled={scanningBusy}
                onClick={() => void startScan(null)}
              >
                <RefreshCw size={14} />
                {t('library.scanAll')}
              </Button>
            </div>
          </div>

          {drives.length > 0 && (
            <div className="ai00-image-studio__library-drives">
              {drives.map((drive) => (
                <Button
                  key={drive}
                  variant="secondary"
                  size="small"
                  onClick={() => void handleAddDrive(drive)}
                >
                  {drive}
                </Button>
              ))}
            </div>
          )}

          <ul className="ai00-image-studio__library-roots">
            {roots.map((root) => (
              <li key={root.id} className="ai00-image-studio__library-root">
                <span className="ai00-image-studio__library-root-name" title={root.path}>
                  {rootLabel(root.path, root.name)}
                </span>
                <span className="ai00-image-studio__library-root-path" title={root.path}>
                  {root.path}
                </span>
                <span className="ai00-image-studio__library-root-count">{root.imageCount}</span>
                <Button
                  variant="ghost"
                  size="small"
                  disabled={scanningBusy}
                  onClick={() => void startScan(root.id)}
                >
                  {t('library.scan')}
                </Button>
                {root.path !== albumDir && (
                  <Button
                    variant="ghost"
                    size="small"
                    title={t('library.removeRoot')}
                    onClick={() => void removeRoot(root.id)}
                  >
                    <Trash2 size={12} />
                  </Button>
                )}
              </li>
            ))}
          </ul>

          {scanning && (
            <div className="ai00-image-studio__library-progress">
              <span>
                {t('library.scanProgress', {
                  scanned: scanning.scanned,
                  added: scanning.added,
                  updated: scanning.updated,
                  removed: scanning.removed,
                })}
              </span>
              {scanning.currentDir && (
                <span className="ai00-image-studio__library-progress-path" title={scanning.currentDir}>
                  {scanning.currentDir}
                </span>
              )}
              {scanningBusy && (
                <Button variant="ghost" size="small" onClick={() => void cancelScan()}>
                  {t('library.cancel')}
                </Button>
              )}
            </div>
          )}

          <div className="ai00-image-studio__library-vector">
            <Cpu size={14} />
            <span>
              {vectorStatus
                ? t('library.vectorStatus', {
                    indexed: vectorStatus.indexed,
                    total: vectorStatus.total,
                    pending: vectorStatus.pending,
                  })
                : '—'}
            </span>
            {vectorStatus && !vectorStatus.modelReady && (
              <span className="ai00-image-studio__library-warn">{t('library.modelMissing')}</span>
            )}
            <Button
              variant="secondary"
              size="small"
              disabled={!vectorStatus?.modelReady || vectorBusy || (vectorStatus?.pending ?? 0) === 0}
              onClick={() => void startIndexVectors(rootId)}
            >
              {t('library.indexVectors')}
            </Button>
            {vectorBusy && vectorProgress && (
              <>
                <span className="ai00-image-studio__library-progress-text">
                  {vectorProgress.processed} / {vectorProgress.total}
                </span>
                <Button variant="ghost" size="small" onClick={() => void cancelVectors()}>
                  {t('library.cancel')}
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {(error || notice) && (
        <div
          className={`ai00-image-studio__library-notice${
            error ? ' ai00-image-studio__library-notice--error' : ''
          }`}
        >
          {error ?? notice}
        </div>
      )}

      <div
        className="ai00-image-studio__library-scroll"
        ref={scrollRef}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      >
        {loading ? (
          <div className="ai00-image-studio__library-empty">{t('viewer.loading')}</div>
        ) : results.length === 0 ? (
          <div className="ai00-image-studio__library-empty">
            <p>{lastQueryWasSearch ? t('library.noResults') : t('library.emptyHint')}</p>
            {!lastQueryWasSearch && (
              <Button variant="secondary" size="small" onClick={() => setManageOpen(true)}>
                {t('library.manage')}
              </Button>
            )}
          </div>
        ) : (
          <div className="ai00-image-studio__library-canvas" style={{ height: totalHeight }}>
            {visibleItems.map(({ item, style }) => (
              <LibraryCard
                key={item.path}
                item={item}
                scoreInfo={scores[item.path]}
                style={style}
                onOpen={(path) => void openResult(path)}
                onSimilar={handleSimilar}
                similarLabel={t('library.findSimilar')}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

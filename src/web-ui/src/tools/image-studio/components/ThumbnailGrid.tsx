/**
 * ThumbnailGrid — 缩略图墙（窗口化虚拟滚动 + 懒加载缩略图缓存 + 排序/筛选）。
 *
 * 仅渲染视口内（含少量 overscan）的卡片，5000 张目录也只保留几十个 DOM 节点。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { IconButton, Search, Select } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { getThumbnail } from '../services/thumbnailCache';
import { useViewerStore } from '../store/viewerStore';
import type { ImageFileEntry, SortKey } from '../types';
import { formatBytes } from '../utils';
import './ThumbnailGrid.scss';

const CARD_W = 168;
const CARD_H = 172;
const GAP = 12;
const PAD = 16;
const OVERSCAN_ROWS = 2;

interface ThumbCardProps {
  item: ImageFileEntry;
  index: number;
  active: boolean;
  style: React.CSSProperties;
  onOpen: (index: number) => void;
}

const ThumbCard: React.FC<ThumbCardProps> = ({ item, index, active, style, onOpen }) => {
  const [thumbSrc, setThumbSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setThumbSrc(null);
    getThumbnail(item.path, 256)
      .then((thumbPath) => {
        if (!cancelled) setThumbSrc(convertFileSrc(thumbPath));
      })
      .catch(() => {
        // 缩略图生成失败（格式不支持/过大）→ 退回原图直显
        if (!cancelled) setThumbSrc(convertFileSrc(item.path));
      });
    return () => {
      cancelled = true;
    };
  }, [item.path]);

  return (
    <button
      type="button"
      className={`ai00-image-studio__grid-card${active ? ' is-active' : ''}`}
      style={style}
      title={item.path}
      onClick={() => onOpen(index)}
    >
      <span className="ai00-image-studio__grid-thumb">
        {thumbSrc ? (
          <img src={thumbSrc} alt="" loading="lazy" draggable={false} />
        ) : (
          <span className="ai00-image-studio__grid-skeleton" />
        )}
      </span>
      <span className="ai00-image-studio__grid-name">{item.name}</span>
      <span className="ai00-image-studio__grid-meta">
        {item.ext.toUpperCase()} · {formatBytes(item.size)}
      </span>
    </button>
  );
};

export const ThumbnailGrid: React.FC = () => {
  const { t } = useI18n('image-studio');
  const folder = useViewerStore((s) => s.folder);
  const images = useViewerStore((s) => s.images);
  const allImages = useViewerStore((s) => s.allImages);
  const index = useViewerStore((s) => s.index);
  const sortKey = useViewerStore((s) => s.sortKey);
  const sortDir = useViewerStore((s) => s.sortDir);
  const filterText = useViewerStore((s) => s.filterText);
  const filterExt = useViewerStore((s) => s.filterExt);
  const setSortKey = useViewerStore((s) => s.setSortKey);
  const toggleSortDir = useViewerStore((s) => s.toggleSortDir);
  const setFilterText = useViewerStore((s) => s.setFilterText);
  const setFilterExt = useViewerStore((s) => s.setFilterExt);
  const openImageAt = useViewerStore((s) => s.openImageAt);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [scrollTop, setScrollTop] = useState(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 切换目录时回到顶部
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    setScrollTop(0);
  }, [folder]);

  const cols = Math.max(1, Math.floor((viewport.width - PAD * 2 + GAP) / (CARD_W + GAP)));
  const rowH = CARD_H + GAP;
  const rows = Math.ceil(images.length / cols);
  const totalHeight = Math.max(0, rows * rowH - GAP + PAD * 2);
  const startRow = Math.max(0, Math.floor((scrollTop - PAD) / rowH) - OVERSCAN_ROWS);
  const endRow = Math.min(rows, Math.ceil((scrollTop + viewport.height - PAD) / rowH) + OVERSCAN_ROWS);
  const start = startRow * cols;
  const end = Math.min(images.length, endRow * cols);

  const extOptions = useMemo(() => {
    const exts = Array.from(new Set(allImages.map((item) => item.ext))).sort();
    return [
      { label: t('grid.allTypes'), value: 'all' },
      ...exts.map((ext) => ({ label: ext.toUpperCase(), value: ext })),
    ];
  }, [allImages, t]);

  const sortOptions = useMemo(
    () => [
      { label: t('grid.sortName'), value: 'name' },
      { label: t('grid.sortModified'), value: 'modified' },
      { label: t('grid.sortSize'), value: 'size' },
      { label: t('grid.sortType'), value: 'type' },
    ],
    [t]
  );

  const visibleItems: Array<{ item: ImageFileEntry; idx: number; style: React.CSSProperties }> = [];
  for (let idx = start; idx < end; idx += 1) {
    const item = images[idx];
    if (!item) continue;
    const row = Math.floor(idx / cols);
    const col = idx % cols;
    visibleItems.push({
      item,
      idx,
      style: { left: PAD + col * (CARD_W + GAP), top: PAD + row * rowH },
    });
  }

  return (
    <div className="ai00-image-studio__grid-wrap">
      <div className="ai00-image-studio__grid-bar">
        <div className="ai00-image-studio__grid-search">
          <Search
            value={filterText}
            onChange={setFilterText}
            placeholder={t('grid.filterPlaceholder')}
          />
        </div>
        <Select
          value={filterExt}
          options={extOptions}
          onChange={(value) => setFilterExt(typeof value === 'string' ? value : 'all')}
          size="small"
        />
        <Select
          value={sortKey}
          options={sortOptions}
          onChange={(value) => {
            if (typeof value === 'string') setSortKey(value as SortKey);
          }}
          size="small"
        />
        <IconButton
          variant="ghost"
          size="small"
          tooltip={sortDir === 'asc' ? t('grid.sortAsc') : t('grid.sortDesc')}
          onClick={toggleSortDir}
        >
          {sortDir === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
        </IconButton>
        <span className="ai00-image-studio__grid-count">
          {t('grid.count', { shown: images.length, total: allImages.length })}
        </span>
      </div>

      <div
        className="ai00-image-studio__grid-scroll"
        ref={scrollRef}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      >
        {images.length === 0 ? (
          <div className="ai00-image-studio__grid-empty">{t('grid.noMatch')}</div>
        ) : (
          <div className="ai00-image-studio__grid-canvas" style={{ height: totalHeight }}>
            {visibleItems.map(({ item, idx, style }) => (
              <ThumbCard
                key={item.path}
                item={item}
                index={idx}
                active={idx === index}
                style={style}
                onOpen={openImageAt}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

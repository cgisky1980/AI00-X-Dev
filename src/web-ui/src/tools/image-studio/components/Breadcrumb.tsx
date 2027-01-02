/**
 * Breadcrumb — 当前目录路径面包屑（点击祖先目录跳转，支持上一级）。
 */
import React, { useMemo } from 'react';
import { ArrowUp, ChevronRight } from 'lucide-react';
import { IconButton } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { useViewerStore } from '../store/viewerStore';
import './Breadcrumb.scss';

interface Segment {
  name: string;
  path: string;
}

function splitPath(full: string): Segment[] {
  if (!full) return [];
  const windows = /^[A-Za-z]:/.test(full);
  const sep = full.includes('\\') ? '\\' : '/';
  const parts = full.split(/[\\/]+/).filter(Boolean);
  const segments: Segment[] = [];
  let acc = '';
  parts.forEach((part, i) => {
    if (i === 0) {
      acc = windows ? part : `/${part}`;
      if (windows && part.endsWith(':')) acc = `${part}${sep}`;
    } else {
      acc = acc.endsWith(sep) ? `${acc}${part}` : `${acc}${sep}${part}`;
    }
    segments.push({ name: part, path: acc });
  });
  return segments;
}

export const Breadcrumb: React.FC = () => {
  const { t } = useI18n('image-studio');
  const folder = useViewerStore((s) => s.folder);
  const parent = useViewerStore((s) => s.parent);
  const openFolder = useViewerStore((s) => s.openFolder);
  const segments = useMemo(() => splitPath(folder), [folder]);

  return (
    <nav className="ai00-image-studio__breadcrumb" aria-label={t('breadcrumb.label')}>
      <IconButton
        variant="ghost"
        size="xs"
        tooltip={t('breadcrumb.up')}
        disabled={!parent}
        onClick={() => {
          if (parent) void openFolder(parent);
        }}
      >
        <ArrowUp size={14} />
      </IconButton>
      <div className="ai00-image-studio__breadcrumb-trail">
        {segments.length === 0 ? (
          <span className="ai00-image-studio__breadcrumb-item is-current">{t('album')}</span>
        ) : (
          segments.map((seg, i) => (
            <React.Fragment key={seg.path}>
              {i > 0 && <ChevronRight size={12} className="ai00-image-studio__breadcrumb-sep" />}
              <button
                type="button"
                className={`ai00-image-studio__breadcrumb-item${
                  i === segments.length - 1 ? ' is-current' : ''
                }`}
                title={seg.path}
                onClick={() => {
                  if (i < segments.length - 1) void openFolder(seg.path);
                }}
              >
                {seg.name}
              </button>
            </React.Fragment>
          ))
        )}
      </div>
    </nav>
  );
};

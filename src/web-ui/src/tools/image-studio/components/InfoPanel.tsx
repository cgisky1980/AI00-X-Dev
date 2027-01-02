/**
 * InfoPanel — 右侧信息面板：基础元数据 + 亮度直方图 + 平均色。
 *
 * 元数据由 Rust `image_studio_metadata` 基于缩略图缓存计算（不重复解码大图）。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/infrastructure/i18n';
import { ImageStudioAPI } from '../services/ImageStudioAPI';
import { useViewerStore } from '../store/viewerStore';
import type { ImageMetadata } from '../types';
import { formatBytes, formatDateTime } from '../utils';
import './InfoPanel.scss';

const HIST_W = 128;
const HIST_H = 48;

function histogramPath(values: number[]): string {
  if (values.length === 0) return '';
  const max = Math.max(1, ...values);
  const step = HIST_W / values.length;
  let d = `M 0 ${HIST_H}`;
  values.forEach((value, i) => {
    const x = i * step;
    const h = (value / max) * HIST_H;
    d += ` L ${x.toFixed(2)} ${(HIST_H - h).toFixed(2)} L ${(x + step).toFixed(2)} ${(HIST_H - h).toFixed(2)}`;
  });
  d += ` L ${HIST_W} ${HIST_H} Z`;
  return d;
}

export const InfoPanel: React.FC = () => {
  const { t } = useI18n('image-studio');
  const current = useViewerStore((s) => s.images[s.index] ?? null);
  const imageSize = useViewerStore((s) => s.imageSize);
  const currentPath = current?.path ?? null;
  const [meta, setMeta] = useState<ImageMetadata | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!currentPath) {
      setMeta(null);
      setFailed(false);
      return;
    }
    let cancelled = false;
    setMeta(null);
    setFailed(false);
    ImageStudioAPI.metadata(currentPath)
      .then((value) => {
        if (!cancelled) setMeta(value);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [currentPath]);

  const width = meta?.width ?? imageSize?.width ?? null;
  const height = meta?.height ?? imageSize?.height ?? null;
  const average = meta?.averageColor ?? null;
  const averageHex = average
    ? `#${average.map((c) => c.toString(16).padStart(2, '0')).join('')}`
    : null;
  const histPath = useMemo(
    () => (meta?.histogram ? histogramPath(meta.histogram.luma) : ''),
    [meta]
  );

  return (
    <aside className="ai00-image-studio__info">
      <h3 className="ai00-image-studio__info-title">{t('info.title')}</h3>

      {!current ? (
        <p className="ai00-image-studio__info-empty">{t('info.empty')}</p>
      ) : (
        <dl className="ai00-image-studio__info-list">
          <div className="ai00-image-studio__info-row">
            <dt>{t('info.name')}</dt>
            <dd title={current.path}>{current.name}</dd>
          </div>
          <div className="ai00-image-studio__info-row">
            <dt>{t('info.dimensions')}</dt>
            <dd className="ds-data">{width && height ? `${width} × ${height}` : '—'}</dd>
          </div>
          <div className="ai00-image-studio__info-row">
            <dt>{t('info.size')}</dt>
            <dd className="ds-data">{formatBytes(current.size)}</dd>
          </div>
          <div className="ai00-image-studio__info-row">
            <dt>{t('info.format')}</dt>
            <dd>{current.ext.toUpperCase()}</dd>
          </div>
          <div className="ai00-image-studio__info-row">
            <dt>{t('info.modified')}</dt>
            <dd className="ds-data">{formatDateTime(current.modifiedMs)}</dd>
          </div>
          {meta && meta.hasAlpha !== null && (
            <div className="ai00-image-studio__info-row">
              <dt>{t('info.alpha')}</dt>
              <dd>{meta.hasAlpha ? t('info.alphaYes') : t('info.alphaNo')}</dd>
            </div>
          )}
          {average && averageHex && (
            <div className="ai00-image-studio__info-row">
              <dt>{t('info.averageColor')}</dt>
              <dd className="ds-data">
                <span
                  className="ai00-image-studio__info-swatch"
                  style={{ backgroundColor: `rgb(${average[0]}, ${average[1]}, ${average[2]})` }}
                />
                {averageHex.toUpperCase()}
              </dd>
            </div>
          )}
        </dl>
      )}

      <div className="ai00-image-studio__info-hist">
        <h4 className="ai00-image-studio__info-subtitle">{t('info.histogram')}</h4>
        {histPath ? (
          <svg
            viewBox={`0 0 ${HIST_W} ${HIST_H}`}
            preserveAspectRatio="none"
            className="ai00-image-studio__info-chart"
            role="img"
            aria-label={t('info.histogram')}
          >
            <path d={histPath} />
          </svg>
        ) : (
          <p className="ai00-image-studio__info-empty">
            {failed || (meta && !meta.histogram) ? t('info.noHistogram') : '—'}
          </p>
        )}
      </div>
    </aside>
  );
};

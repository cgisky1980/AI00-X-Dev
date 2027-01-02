/**
 * ConvertDialog — 格式转换 / 压缩（单张另存 + 批量当前文件夹）。
 *
 * 支持 JPEG / PNG / WebP（无损）/ BMP / GIF / ICO；质量、最长边限制、覆盖开关。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Button, Input, Modal, Select, Switch } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { ImageStudioAPI } from '../services/ImageStudioAPI';
import type { ConvertFormat, ConvertProgress, ConvertResult } from '../types';
import { formatBytes } from '../utils';
import './ConvertDialog.scss';

export interface ConvertDialogProps {
  isOpen: boolean;
  onClose: () => void;
  currentPath: string | null;
  folderDir: string;
  folderPaths: string[];
}

const FORMATS: ConvertFormat[] = ['jpeg', 'png', 'webp', 'bmp', 'gif', 'ico'];

function extOf(format: ConvertFormat): string {
  return format === 'jpeg' ? 'jpg' : format;
}

function joinPath(dir: string, name: string): string {
  const sep = dir.includes('\\') ? '\\' : '/';
  return `${dir.replace(/[\\/]+$/, '')}${sep}${name}`;
}

export const ConvertDialog: React.FC<ConvertDialogProps> = ({
  isOpen,
  onClose,
  currentPath,
  folderDir,
  folderPaths,
}) => {
  const { t } = useI18n('image-studio');
  const [scope, setScope] = useState<'single' | 'batch'>('single');
  const [format, setFormat] = useState<ConvertFormat>('jpeg');
  const [quality, setQuality] = useState('85');
  const [maxEdge, setMaxEdge] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [outputDir, setOutputDir] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ConvertProgress | null>(null);
  const [result, setResult] = useState<ConvertResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const formatOptions = useMemo(
    () => [
      { label: 'JPEG (JPG)', value: 'jpeg' },
      { label: 'PNG', value: 'png' },
      { label: t('convert.formatWebp'), value: 'webp' },
      { label: 'BMP', value: 'bmp' },
      { label: 'GIF', value: 'gif' },
      { label: 'ICO', value: 'ico' },
    ],
    [t]
  );

  // 打开时重置状态并给批量输出目录一个默认值
  useEffect(() => {
    if (!isOpen) return;
    setScope(currentPath ? 'single' : 'batch');
    setResult(null);
    setError(null);
    setProgress(null);
    setBusy(false);
    setOutputDir(folderDir ? joinPath(folderDir, `converted_${extOf(format)}`) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, currentPath, folderDir]);

  // 批量进度事件
  useEffect(() => {
    if (!isOpen) return;
    let disposed = false;
    const unlisten = listen<ConvertProgress>('image-studio://convert-progress', (event) => {
      if (disposed) return;
      const payload = event.payload;
      setProgress(payload);
      if (payload.phase !== 'running') {
        setBusy(false);
        if (payload.phase === 'error' && payload.error) setError(payload.error);
      }
    });
    return () => {
      disposed = true;
      void unlisten.then((off) => off()).catch(() => {});
    };
  }, [isOpen]);

  const parsedQuality = Math.min(100, Math.max(1, Number.parseInt(quality, 10) || 85));
  const parsedMaxEdge = maxEdge.trim() ? Number.parseInt(maxEdge, 10) : null;
  const effectiveMaxEdge =
    parsedMaxEdge !== null && Number.isFinite(parsedMaxEdge) && parsedMaxEdge >= 16
      ? parsedMaxEdge
      : null;

  const handleFormatChange = useCallback(
    (next: ConvertFormat) => {
      setFormat(next);
      setOutputDir((prev) => {
        if (!folderDir) return prev;
        return joinPath(folderDir, `converted_${extOf(next)}`);
      });
    },
    [folderDir]
  );

  const handlePickOutputDir = useCallback(async () => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        directory: true,
        multiple: false,
        title: t('convert.pickOutputDir'),
      });
      if (typeof selected === 'string') setOutputDir(selected);
    } catch (e) {
      setError(String(e));
    }
  }, [t]);

  const handleSingleConvert = useCallback(async () => {
    if (!currentPath) return;
    setError(null);
    setResult(null);
    try {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const ext = extOf(format);
      const baseName = currentPath.replace(/\.[^./\\]+$/, '');
      const destination = await save({
        defaultPath: `${baseName}_converted.${ext}`,
        filters: [{ name: format.toUpperCase(), extensions: [ext] }],
      });
      if (typeof destination !== 'string' || !destination) return;
      setBusy(true);
      const converted = await ImageStudioAPI.convert({
        path: currentPath,
        destination,
        format,
        quality: parsedQuality,
        maxEdge: effectiveMaxEdge,
        overwrite: true,
      });
      setResult(converted);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [currentPath, effectiveMaxEdge, format, parsedQuality]);

  const handleBatchConvert = useCallback(async () => {
    if (folderPaths.length === 0 || !outputDir.trim()) return;
    setError(null);
    setResult(null);
    setProgress(null);
    setBusy(true);
    try {
      await ImageStudioAPI.batchConvert({
        paths: folderPaths,
        outputDir: outputDir.trim(),
        format,
        quality: parsedQuality,
        maxEdge: effectiveMaxEdge,
        nameSuffix: '_converted',
        overwrite,
      });
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }, [effectiveMaxEdge, folderPaths, format, outputDir, overwrite, parsedQuality]);

  const handleCancel = useCallback(() => {
    if (busy && scope === 'batch') {
      void ImageStudioAPI.cancelConvert().catch(() => {});
      return;
    }
    onClose();
  }, [busy, onClose, scope]);

  const canBatch = folderPaths.length > 0 && Boolean(folderDir);
  const activeScope = canBatch ? scope : 'single';
  const showSingle = activeScope === 'single' && Boolean(currentPath);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('convert.title')} size="medium">
      <div className="ai00-image-studio__convert">
        {canBatch && (
          <div className="ai00-image-studio__convert-scope">
            <Button
              variant={scope === 'single' ? 'primary' : 'ghost'}
              size="small"
              disabled={!currentPath || busy}
              onClick={() => setScope('single')}
            >
              {t('convert.scopeSingle')}
            </Button>
            <Button
              variant={scope === 'batch' ? 'primary' : 'ghost'}
              size="small"
              disabled={busy}
              onClick={() => setScope('batch')}
            >
              {t('convert.scopeBatch', { count: folderPaths.length })}
            </Button>
          </div>
        )}

        <div className="ai00-image-studio__convert-grid">
          <label className="ai00-image-studio__convert-field">
            <span>{t('convert.format')}</span>
            <Select
              value={format}
              options={formatOptions}
              onChange={(value) => {
                if (typeof value === 'string' && FORMATS.includes(value as ConvertFormat)) {
                  handleFormatChange(value as ConvertFormat);
                }
              }}
              size="small"
              disabled={busy}
            />
          </label>
          <label className="ai00-image-studio__convert-field">
            <span>{t('convert.quality')}</span>
            <Input
              type="number"
              min={1}
              max={100}
              value={quality}
              disabled={busy || format === 'webp'}
              onChange={(event) => setQuality(event.target.value)}
            />
          </label>
          <label className="ai00-image-studio__convert-field">
            <span>{t('convert.maxEdge')}</span>
            <Input
              type="number"
              min={16}
              placeholder={t('convert.maxEdgePlaceholder')}
              value={maxEdge}
              disabled={busy}
              onChange={(event) => setMaxEdge(event.target.value)}
            />
          </label>
        </div>

        <p className="ai00-image-studio__convert-hint">
          {format === 'webp'
            ? t('convert.webpHint')
            : format === 'png'
              ? t('convert.pngHint')
              : t('convert.qualityHint')}
        </p>

        {activeScope === 'batch' && (
          <div className="ai00-image-studio__convert-batch">
            <label className="ai00-image-studio__convert-field">
              <span>{t('convert.outputDir')}</span>
              <div className="ai00-image-studio__convert-dir">
                <Input value={outputDir} disabled={busy} onChange={(event) => setOutputDir(event.target.value)} />
                <Button variant="secondary" size="small" disabled={busy} onClick={() => void handlePickOutputDir()}>
                  {t('convert.pickOutputDir')}
                </Button>
              </div>
            </label>
            <Switch
              label={t('convert.overwrite')}
              checked={overwrite}
              disabled={busy}
              onChange={(event) => setOverwrite(event.target.checked)}
            />
          </div>
        )}

        {progress && (
          <div className="ai00-image-studio__convert-progress">
            <span>
              {t('convert.progress', {
                processed: progress.processed,
                total: progress.total,
                succeeded: progress.succeeded,
                failed: progress.failed,
              })}
            </span>
            {progress.current && (
              <span className="ai00-image-studio__convert-current" title={progress.current}>
                {progress.current}
              </span>
            )}
          </div>
        )}

        {result && (
          <div className="ai00-image-studio__convert-result">
            <span>
              {t('convert.done', {
                width: result.width,
                height: result.height,
                before: formatBytes(result.sourceBytes),
                after: formatBytes(result.outputBytes),
              })}
            </span>
            <span className="ai00-image-studio__convert-current" title={result.destination}>
              {result.destination}
            </span>
          </div>
        )}

        {error && <p className="ai00-image-studio__convert-error">{error}</p>}

        <div className="ai00-image-studio__convert-actions">
          <Button variant="ghost" size="small" onClick={handleCancel}>
            {busy && activeScope === 'batch' ? t('convert.cancelTask') : t('convert.close')}
          </Button>
          {showSingle ? (
            <Button
              variant="primary"
              size="small"
              disabled={busy}
              onClick={() => void handleSingleConvert()}
            >
              {t('convert.startSingle')}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="small"
              disabled={busy || !canBatch || !outputDir.trim()}
              onClick={() => void handleBatchConvert()}
            >
              {t('convert.startBatch', { count: folderPaths.length })}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
};

/**
 * EditDialog — 基础编辑：裁剪 / 旋转 / 翻转 / 缩放 / 调色 / 锐化。
 *
 * 前端做即时预览（CSS filter / transform / clip-path 近似），最终由 Rust
 * `image_studio_edit_apply` 按固定顺序渲染并另存：裁剪 → 旋转 → 翻转 → 缩放 → 调色/锐化。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import {
  FlipHorizontal2,
  FlipVertical2,
  Redo2,
  RotateCcw,
  RotateCw,
  Undo2,
} from 'lucide-react';
import { Button, Input, Modal, Switch } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { ImageStudioAPI } from '../services/ImageStudioAPI';
import type { AdjustSpec } from '../types';
import './EditDialog.scss';

export interface EditDialogProps {
  isOpen: boolean;
  onClose: () => void;
  path: string | null;
  fileName: string;
  sourceSize?: { width: number; height: number } | null;
  onSaved: (destination: string) => void;
}

interface EditSettings {
  rotate: number;
  flipH: boolean;
  flipV: boolean;
  crop: { enabled: boolean; x: string; y: string; width: string; height: string };
  resize: { enabled: boolean; width: string; height: string; keepAspect: boolean };
  adjust: AdjustSpec;
}

const DEFAULT_ADJUST: AdjustSpec = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  hue: 0,
  gamma: 1,
  sharpen: 0,
};

const DEFAULT_SETTINGS: EditSettings = {
  rotate: 0,
  flipH: false,
  flipV: false,
  crop: { enabled: false, x: '0', y: '0', width: '', height: '' },
  resize: { enabled: false, width: '', height: '', keepAspect: true },
  adjust: DEFAULT_ADJUST,
};

const OUTPUT_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'ico'];

function intOr(value: string, fallback: number): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display?: string;
  onChange: (value: number) => void;
}

const SliderRow: React.FC<SliderRowProps> = ({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}) => (
  <label className="ai00-image-studio__edit-slider">
    <span className="ai00-image-studio__edit-slider-label">{label}</span>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    />
    <span className="ai00-image-studio__edit-slider-value">{display ?? value}</span>
  </label>
);

export const EditDialog: React.FC<EditDialogProps> = ({
  isOpen,
  onClose,
  path,
  fileName,
  sourceSize,
  onSaved,
}) => {
  const { t } = useI18n('image-studio');
  const [settings, setSettings] = useState<EditSettings>(DEFAULT_SETTINGS);
  const [history, setHistory] = useState<EditSettings[]>([]);
  const [future, setFuture] = useState<EditSettings[]>([]);
  const [dims, setDims] = useState<{ width: number; height: number } | null>(sourceSize ?? null);
  const [showOriginal, setShowOriginal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSettings(DEFAULT_SETTINGS);
    setHistory([]);
    setFuture([]);
    setError(null);
    setShowOriginal(false);
    setBusy(false);
    setDims(sourceSize ?? null);
    if (path) {
      let cancelled = false;
      ImageStudioAPI.metadata(path)
        .then((meta) => {
          if (cancelled) return;
          if (meta.width && meta.height) setDims({ width: meta.width, height: meta.height });
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [isOpen, path, sourceSize]);

  const mutate = useCallback(
    (updater: (prev: EditSettings) => EditSettings) => {
      setSettings((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        setHistory((stack) => [...stack.slice(-39), prev]);
        setFuture([]);
        return next;
      });
    },
    []
  );

  const undo = useCallback(() => {
    setHistory((stack) => {
      if (stack.length === 0) return stack;
      const prev = stack[stack.length - 1];
      setFuture((f) => [settings, ...f].slice(0, 40));
      setSettings(prev);
      return stack.slice(0, -1);
    });
  }, [settings]);

  const redo = useCallback(() => {
    setFuture((stack) => {
      if (stack.length === 0) return stack;
      const next = stack[0];
      setHistory((h) => [...h.slice(-39), settings]);
      setSettings(next);
      return stack.slice(1);
    });
  }, [settings]);

  const resetAll = useCallback(() => {
    mutate(() => DEFAULT_SETTINGS);
  }, [mutate]);

  const setCropRatio = useCallback(
    (rw: number, rh: number) => {
      if (!dims) return;
      let width = dims.width;
      let height = Math.round((width * rh) / rw);
      if (height > dims.height) {
        height = dims.height;
        width = Math.round((height * rw) / rh);
      }
      const x = Math.round((dims.width - width) / 2);
      const y = Math.round((dims.height - height) / 2);
      mutate((prev) => ({
        ...prev,
        crop: {
          enabled: true,
          x: String(x),
          y: String(y),
          width: String(width),
          height: String(height),
        },
      }));
    },
    [dims, mutate]
  );

  const toggleCrop = useCallback(
    (enabled: boolean) => {
      mutate((prev) => ({
        ...prev,
        crop: {
          ...prev.crop,
          enabled,
          x: enabled && !prev.crop.width ? '0' : prev.crop.x,
          y: enabled && !prev.crop.width ? '0' : prev.crop.y,
          width: enabled && !prev.crop.width && dims ? String(dims.width) : prev.crop.width,
          height: enabled && !prev.crop.width && dims ? String(dims.height) : prev.crop.height,
        },
      }));
    },
    [dims, mutate]
  );

  const toggleResize = useCallback(
    (enabled: boolean) => {
      mutate((prev) => ({
        ...prev,
        resize: {
          ...prev.resize,
          enabled,
          width: enabled && !prev.resize.width && dims ? String(dims.width) : prev.resize.width,
          height: enabled && !prev.resize.height && dims ? String(dims.height) : prev.resize.height,
        },
      }));
    },
    [dims, mutate]
  );

  const setAdjust = useCallback(
    (key: keyof AdjustSpec, value: number) => {
      mutate((prev) => ({ ...prev, adjust: { ...prev.adjust, [key]: value } }));
    },
    [mutate]
  );

  // 输出尺寸估算
  const outputSize = useMemo(() => {
    if (!dims) return null;
    let width = dims.width;
    let height = dims.height;
    if (settings.crop.enabled) {
      width = clampInt(intOr(settings.crop.width, width), 1, dims.width);
      height = clampInt(intOr(settings.crop.height, height), 1, dims.height);
    }
    if (settings.rotate === 90 || settings.rotate === 270) {
      [width, height] = [height, width];
    }
    if (settings.resize.enabled) {
      width = clampInt(intOr(settings.resize.width, width), 1, 20000);
      height = clampInt(intOr(settings.resize.height, height), 1, 20000);
    }
    return { width, height };
  }, [dims, settings]);

  const previewStyle = useMemo<React.CSSProperties>(() => {
    const style: React.CSSProperties = {};
    if (showOriginal) return style;
    const { adjust, rotate, flipH, flipV, crop } = settings;
    const filters: string[] = [];
    if (adjust.brightness !== 0) filters.push(`brightness(${1 + adjust.brightness / 100})`);
    if (adjust.contrast !== 0) filters.push(`contrast(${1 + adjust.contrast / 100})`);
    if (adjust.saturation !== 0) filters.push(`saturate(${Math.max(0, 1 + adjust.saturation / 100)})`);
    if (adjust.hue !== 0) filters.push(`hue-rotate(${adjust.hue}deg)`);
    if (filters.length > 0) style.filter = filters.join(' ');
    if (rotate !== 0 || flipH || flipV) {
      style.transform = `rotate(${rotate}deg) scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})`;
    }
    if (crop.enabled && dims) {
      const x = clampInt(intOr(crop.x, 0), 0, dims.width - 1);
      const y = clampInt(intOr(crop.y, 0), 0, dims.height - 1);
      const w = clampInt(intOr(crop.width, dims.width), 1, dims.width - x);
      const h = clampInt(intOr(crop.height, dims.height), 1, dims.height - y);
      const top = (y / dims.height) * 100;
      const left = (x / dims.width) * 100;
      const right = 100 - ((x + w) / dims.width) * 100;
      const bottom = 100 - ((y + h) / dims.height) * 100;
      style.clipPath = `inset(${top}% ${right}% ${bottom}% ${left}%)`;
    }
    return style;
  }, [dims, settings, showOriginal]);

  const handleSaveAs = useCallback(async () => {
    if (!path) return;
    setError(null);
    try {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const srcExt = (/\.([a-zA-Z0-9]+)$/.exec(path)?.[1] ?? 'png').toLowerCase();
      const ext = OUTPUT_EXTS.includes(srcExt) ? srcExt : 'png';
      const baseName = fileName.replace(/\.[^.]+$/, '') || 'image';
      const destination = await save({
        defaultPath: `${path.replace(/[\\/][^\\/]*$/, '')}${path.includes('\\') ? '\\' : '/'}${baseName}_edited.${ext}`,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      });
      if (typeof destination !== 'string' || !destination) return;
      setBusy(true);
      const { crop, resize, adjust, rotate, flipH, flipV } = settings;
      const result = await ImageStudioAPI.editApply({
        path,
        destination,
        overwrite: true,
        format: ext === 'jpg' ? 'jpeg' : (ext as 'png' | 'webp' | 'bmp' | 'gif' | 'ico' | 'jpeg'),
        quality: 92,
        crop: crop.enabled
          ? {
              x: Math.max(0, intOr(crop.x, 0)),
              y: Math.max(0, intOr(crop.y, 0)),
              width: Math.max(1, intOr(crop.width, dims?.width ?? 1)),
              height: Math.max(1, intOr(crop.height, dims?.height ?? 1)),
            }
          : null,
        rotate,
        flipHorizontal: flipH,
        flipVertical: flipV,
        resize: resize.enabled
          ? {
              width: Math.max(1, intOr(resize.width, dims?.width ?? 1)),
              height: Math.max(1, intOr(resize.height, dims?.height ?? 1)),
            }
          : null,
        adjust,
      });
      onSaved(result.destination);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [dims, fileName, onClose, onSaved, path, settings]);

  const { crop, resize, adjust } = settings;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('edit.title')} size="large">
      <div className="ai00-image-studio__edit">
        <div className="ai00-image-studio__edit-stage">
          {path ? (
            <img
              className="ai00-image-studio__edit-img"
              src={convertFileSrc(path)}
              alt={fileName}
              draggable={false}
              style={previewStyle}
            />
          ) : (
            <span>{t('edit.empty')}</span>
          )}
          {showOriginal && (
            <span className="ai00-image-studio__edit-badge">{t('edit.original')}</span>
          )}
          {outputSize && (
            <span className="ai00-image-studio__edit-size">
              {t('edit.outputSize', { width: outputSize.width, height: outputSize.height })}
            </span>
          )}
        </div>

        <div className="ai00-image-studio__edit-panel">
          <section className="ai00-image-studio__edit-section">
            <h4>{t('edit.geometry')}</h4>
            <div className="ai00-image-studio__edit-row">
              <Button
                variant="secondary"
                size="small"
                onClick={() =>
                  mutate((prev) => ({ ...prev, rotate: (prev.rotate + 270) % 360 }))
                }
              >
                <RotateCcw size={14} />
                {t('edit.rotateLeft')}
              </Button>
              <Button
                variant="secondary"
                size="small"
                onClick={() => mutate((prev) => ({ ...prev, rotate: (prev.rotate + 90) % 360 }))}
              >
                <RotateCw size={14} />
                {t('edit.rotateRight')}
              </Button>
              <Button
                variant={settings.flipH ? 'primary' : 'secondary'}
                size="small"
                onClick={() => mutate((prev) => ({ ...prev, flipH: !prev.flipH }))}
              >
                <FlipHorizontal2 size={14} />
                {t('edit.flipH')}
              </Button>
              <Button
                variant={settings.flipV ? 'primary' : 'secondary'}
                size="small"
                onClick={() => mutate((prev) => ({ ...prev, flipV: !prev.flipV }))}
              >
                <FlipVertical2 size={14} />
                {t('edit.flipV')}
              </Button>
            </div>
          </section>

          <section className="ai00-image-studio__edit-section">
            <div className="ai00-image-studio__edit-section-head">
              <h4>{t('edit.crop')}</h4>
              <Switch checked={crop.enabled} onChange={(e) => toggleCrop(e.target.checked)} />
            </div>
            {crop.enabled && (
              <>
                <div className="ai00-image-studio__edit-grid4">
                  <label>
                    <span>X</span>
                    <Input
                      type="number"
                      value={crop.x}
                      onChange={(e) => mutate((p) => ({ ...p, crop: { ...p.crop, x: e.target.value } }))}
                    />
                  </label>
                  <label>
                    <span>Y</span>
                    <Input
                      type="number"
                      value={crop.y}
                      onChange={(e) => mutate((p) => ({ ...p, crop: { ...p.crop, y: e.target.value } }))}
                    />
                  </label>
                  <label>
                    <span>{t('edit.width')}</span>
                    <Input
                      type="number"
                      value={crop.width}
                      onChange={(e) => mutate((p) => ({ ...p, crop: { ...p.crop, width: e.target.value } }))}
                    />
                  </label>
                  <label>
                    <span>{t('edit.height')}</span>
                    <Input
                      type="number"
                      value={crop.height}
                      onChange={(e) => mutate((p) => ({ ...p, crop: { ...p.crop, height: e.target.value } }))}
                    />
                  </label>
                </div>
                <div className="ai00-image-studio__edit-row">
                  <Button variant="ghost" size="small" onClick={() => setCropRatio(1, 1)}>1:1</Button>
                  <Button variant="ghost" size="small" onClick={() => setCropRatio(4, 3)}>4:3</Button>
                  <Button variant="ghost" size="small" onClick={() => setCropRatio(16, 9)}>16:9</Button>
                </div>
              </>
            )}
          </section>

          <section className="ai00-image-studio__edit-section">
            <div className="ai00-image-studio__edit-section-head">
              <h4>{t('edit.resize')}</h4>
              <Switch checked={resize.enabled} onChange={(e) => toggleResize(e.target.checked)} />
            </div>
            {resize.enabled && (
              <>
                <div className="ai00-image-studio__edit-grid4">
                  <label>
                    <span>{t('edit.width')}</span>
                    <Input
                      type="number"
                      value={resize.width}
                      onChange={(e) => {
                        const value = e.target.value;
                        mutate((p) => {
                          const next = { ...p, resize: { ...p.resize, width: value } };
                          if (p.resize.keepAspect && dims && p.rotate % 180 === 0) {
                            const w = intOr(value, 0);
                            if (w > 0) next.resize.height = String(Math.max(1, Math.round((w * dims.height) / dims.width)));
                          }
                          return next;
                        });
                      }}
                    />
                  </label>
                  <label>
                    <span>{t('edit.height')}</span>
                    <Input
                      type="number"
                      value={resize.height}
                      onChange={(e) => {
                        const value = e.target.value;
                        mutate((p) => {
                          const next = { ...p, resize: { ...p.resize, height: value } };
                          if (p.resize.keepAspect && dims && p.rotate % 180 === 0) {
                            const h = intOr(value, 0);
                            if (h > 0) next.resize.width = String(Math.max(1, Math.round((h * dims.width) / dims.height)));
                          }
                          return next;
                        });
                      }}
                    />
                  </label>
                </div>
                <Switch
                  label={t('edit.keepAspect')}
                  checked={resize.keepAspect}
                  onChange={(e) =>
                    mutate((p) => ({ ...p, resize: { ...p.resize, keepAspect: e.target.checked } }))
                  }
                />
              </>
            )}
          </section>

          <section className="ai00-image-studio__edit-section">
            <h4>{t('edit.adjust')}</h4>
            <SliderRow label={t('edit.brightness')} value={adjust.brightness} min={-100} max={100} step={1} onChange={(v) => setAdjust('brightness', v)} />
            <SliderRow label={t('edit.contrast')} value={adjust.contrast} min={-100} max={100} step={1} onChange={(v) => setAdjust('contrast', v)} />
            <SliderRow label={t('edit.saturation')} value={adjust.saturation} min={-100} max={100} step={1} onChange={(v) => setAdjust('saturation', v)} />
            <SliderRow label={t('edit.hue')} value={adjust.hue} min={-180} max={180} step={1} onChange={(v) => setAdjust('hue', v)} />
            <SliderRow label={t('edit.gamma')} value={adjust.gamma} min={0.1} max={3} step={0.05} display={adjust.gamma.toFixed(2)} onChange={(v) => setAdjust('gamma', v)} />
            <SliderRow label={t('edit.sharpen')} value={adjust.sharpen} min={0} max={100} step={1} onChange={(v) => setAdjust('sharpen', v)} />
            <p className="ai00-image-studio__edit-hint">{t('edit.previewHint')}</p>
          </section>

          {error && <p className="ai00-image-studio__edit-error">{error}</p>}

          <div className="ai00-image-studio__edit-actions">
            <Button variant="ghost" size="small" disabled={history.length === 0 || busy} onClick={undo}>
              <Undo2 size={14} />
              {t('edit.undo')}
            </Button>
            <Button variant="ghost" size="small" disabled={future.length === 0 || busy} onClick={redo}>
              <Redo2 size={14} />
              {t('edit.redo')}
            </Button>
            <Button variant="ghost" size="small" disabled={busy} onClick={resetAll}>
              {t('edit.reset')}
            </Button>
            <Button
              variant="secondary"
              size="small"
              disabled={busy || !path}
              onPointerDown={() => setShowOriginal(true)}
              onPointerUp={() => setShowOriginal(false)}
              onPointerLeave={() => setShowOriginal(false)}
            >
              {t('edit.holdOriginal')}
            </Button>
            <span className="ai00-image-studio__edit-spacer" />
            <Button variant="ghost" size="small" disabled={busy} onClick={onClose}>
              {t('edit.cancel')}
            </Button>
            <Button variant="primary" size="small" disabled={busy || !path} onClick={() => void handleSaveAs()}>
              {busy ? t('edit.saving') : t('edit.saveAs')}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

import { OutfitPicker } from './Outfits';
import { decodeLook } from './svg';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button, Popover, PopoverContent, PopoverTrigger, label } from '@ai00-x/design-system';
import { validateAvatarSelection } from 'aa-avatar-contracts';
import type { AvatarSelection, ClipDirection } from 'aa-avatar-contracts';
import { AVATAR_EDITOR_DIRECTIONS, avatarEditorColorPalette, createSaveModel, directionForPreviewKey, getAvatarSaveReadiness } from './logic';
import type { AvatarEditorCatalog, AvatarEditorColorField } from './types';
import { AnimatedBase } from './AnimatedBase';
import { HairPicker } from './HairPicker';
import { motions, type Motion } from './motion';
import { baseLookDefault, defaultDyes, sleeves } from './wardrobe';
import { neutral, portraitLabels, portraitOptions, type Portrait } from './portrait';
import './editor.css';

export interface AvatarEditorProps {
  /** Unknown by design: legacy or malformed persisted records are surfaced, never migrated implicitly. */
  value: unknown;
  catalog: AvatarEditorCatalog;
  onSave: (selection: AvatarSelection) => void;
  compact?: boolean;
  previewHeader?: ReactNode;
}

const DIRECTION_LABELS: Readonly<Record<ClipDirection, string>> = {
  F: '前',
  B: '后',
  L: '左',
  R: '右',
};

interface HsvColor {
  h: number;
  s: number;
  v: number;
}

function hexToHsv(hex: string): HsvColor {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return { h: 0, s: 0, v: 1 };
  const value = Number.parseInt(match[1], 16);
  const r = ((value >> 16) & 0xff) / 255;
  const g = ((value >> 8) & 0xff) / 255;
  const b = (value & 0xff) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta !== 0) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : delta / max, v: max };
}

function hsvToHex({ h, s, v }: HsvColor): string {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0]
    : h < 120 ? [x, c, 0]
      : h < 180 ? [0, c, x]
        : h < 240 ? [0, x, c]
          : h < 300 ? [x, 0, c]
            : [c, 0, x];
  const channel = (value: number) => Math.round((value + m) * 255).toString(16).padStart(2, '0').toUpperCase();
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

function ColorField({ field, value, dualColor, palette, disabled, bare = false, allowCustom = false, slotLabel, onSelect, onReset }: {
  field: AvatarEditorColorField;
  value?: string;
  dualColor: boolean;
  palette: readonly string[];
  disabled: boolean;
  bare?: boolean;
  /** Non-skin channels additionally accept an arbitrary colour from a popover picker. */
  allowCustom?: boolean;
  /** Authored Chinese slot name shown when several channels share one row. */
  slotLabel?: string;
  onSelect: (color: string) => void;
  onReset: () => void;
}) {
  const colorKey = field.key;
  // Previously stored custom colors remain visible and selectable, but new
  // colors can only be chosen from the authored button palette.
  const colors = value && !palette.includes(value) ? [value, ...palette] : palette;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [customColor, setCustomColor] = useState((value ?? palette[0] ?? '#FFFFFF').toUpperCase());
  const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(customColor));
  const svRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pickerOpen) return;
    const next = (value ?? palette[0] ?? '#FFFFFF').toUpperCase();
    setCustomColor(next);
    setHsv(hexToHsv(next));
  }, [pickerOpen, value, palette]);
  const applyHsv = (next: HsvColor) => {
    const hex = hsvToHex(next);
    setHsv(next);
    setCustomColor(hex);
    onSelect(hex);
  };
  const updateSv = (clientX: number, clientY: number) => {
    const rect = svRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const s = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
    const v = 1 - Math.min(Math.max((clientY - rect.top) / rect.height, 0), 1);
    applyHsv({ ...hsv, s, v });
  };
  const updateHue = (clientX: number) => {
    const rect = hueRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const h = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1) * 360;
    applyHsv({ ...hsv, h });
  };
  const baseLabel = colorKey === 'Arm' ? label('avatarEditor.skinColor', '肤色') : slotLabel ?? colorKey;
  const channelLabel = field.channel === 'secondary'
    ? label('avatarEditor.secondaryColor', '第二色')
    : dualColor ? label('avatarEditor.primaryColor', '第一色') : undefined;
  const displayLabel = channelLabel ?? baseLabel;
  return (
    <fieldset className="aa-avatar-editor__field" disabled={disabled} aria-label={displayLabel}>
      {!bare && <legend className="aa-avatar-editor__field-label" title={colorKey === 'Arm' ? '肤色 · Arm' : colorKey}>{displayLabel}</legend>}
      <div className="aa-avatar-editor__swatches" role="group" aria-label={`${displayLabel} · ${label('avatarEditor.presetColors', '预设颜色')}`}>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="aa-avatar-editor__swatch aa-avatar-editor__swatch--default"
          aria-label={`${displayLabel} · ${label('avatarEditor.defaultColor', '默认颜色')}`}
          title={label('avatarEditor.defaultColor', '默认颜色')}
          aria-pressed={value === undefined}
          onClick={onReset}
        >
          <svg className="aa-avatar-editor__swatch-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 3-6.7" />
            <path d="M3 4v5h5" />
          </svg>
        </Button>
        {colors.map((color, index) => (
          <Button
            key={color}
            type="button"
            size="icon"
            variant="ghost"
            className="aa-avatar-editor__swatch"
            aria-label={`${displayLabel} · ${label('avatarEditor.presetColors', '预设颜色')} ${index + 1}`}
            aria-pressed={value === color}
            title={displayLabel}
            onClick={() => onSelect(color)}
          >
            <span className="aa-avatar-editor__swatch-color" style={{ backgroundColor: color }} aria-hidden="true" />
          </Button>
        ))}
        {allowCustom && (
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="aa-avatar-editor__swatch aa-avatar-editor__swatch--custom"
                aria-label={`${displayLabel} · ${label('avatarEditor.customColor', '自定义颜色')}`}
                title={label('avatarEditor.customColor', '自定义颜色')}
                aria-pressed={!!value && !palette.includes(value)}
                disabled={disabled}
              >
                <span className="aa-avatar-editor__swatch-color aa-avatar-editor__swatch-color--custom" aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="aa-avatar-editor__color-popover" side="bottom" align="start">
              <p className="aa-avatar-editor__custom-color-title">{label('avatarEditor.customColor', '自定义颜色')}</p>
              <div
                ref={svRef}
                className="aa-avatar-editor__sv"
                aria-label={`${displayLabel} · ${label('avatarEditor.customColor', '自定义颜色')}`}
                style={{
                  background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))`,
                }}
                onPointerDown={event => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  updateSv(event.clientX, event.clientY);
                }}
                onPointerMove={event => {
                  if (event.buttons === 0) return;
                  updateSv(event.clientX, event.clientY);
                }}
              >
                <span
                  className="aa-avatar-editor__sv-thumb"
                  style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }}
                  aria-hidden="true"
                />
              </div>
              <div
                ref={hueRef}
                className="aa-avatar-editor__hue"
                aria-label={label('avatarEditor.hue', '色相')}
                onPointerDown={event => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  updateHue(event.clientX);
                }}
                onPointerMove={event => {
                  if (event.buttons === 0) return;
                  updateHue(event.clientX);
                }}
              >
                <span
                  className="aa-avatar-editor__hue-thumb"
                  style={{ left: `${(hsv.h / 360) * 100}%`, backgroundColor: `hsl(${hsv.h} 100% 50%)` }}
                  aria-hidden="true"
                />
              </div>
              <div className="aa-avatar-editor__hex-row">
                <span className="aa-avatar-editor__hex-preview" style={{ backgroundColor: customColor }} aria-hidden="true" />
                <input
                  type="text"
                  className="aa-avatar-editor__hex-input"
                  aria-label={`${displayLabel} · ${label('avatarEditor.hexValue', 'HEX')}`}
                  value={customColor}
                  maxLength={7}
                  spellCheck={false}
                  disabled={disabled}
                  onChange={event => {
                    const next = event.target.value.toUpperCase();
                    setCustomColor(next);
                    if (/^#[0-9A-F]{6}$/.test(next)) {
                      setHsv(hexToHsv(next));
                      onSelect(next);
                    }
                  }}
                  onBlur={() => setCustomColor(hsvToHex(hsv))}
                />
              </div>
            </PopoverContent>
          </Popover>
        )}
      </div>
    </fieldset>
  );
}

export function AvatarEditor({value,catalog,onSave,previewHeader,compact=false}: AvatarEditorProps) {
  const model = useMemo(() => createSaveModel(catalog), [catalog]);
  const contract = validateAvatarSelection(value);
  const readiness = getAvatarSaveReadiness(value, model);
  const ready = contract.ok && readiness.ready;
  const [direction, setDirection] = useState<ClipDirection>('F');
  const [baseLook, setBaseLook] = useState(() =>
    decodeLook(contract.ok ? contract.value.svgLook : undefined) ??
    {...baseLookDefault, hair:true, top:true, skirt:true});
  const [motion, setMotion] = useState<Motion>('idle');
  const directionRefs = useRef(new Map<ClipDirection, HTMLButtonElement>());
  const editorId = useId();

  const handleDirectionKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = directionForPreviewKey(direction, event.key);
    if (!next) return;
    event.preventDefault();
    setDirection(next);
    directionRefs.current.get(next)?.focus();
  };

  const save = () => {
    if (ready && contract.ok) onSave({...contract.value, svgLook: JSON.stringify(baseLook)});
  };

  return (
    <section className={`aa-avatar-editor${compact ? ' aa-avatar-editor--compact' : ''}`} aria-labelledby={`${editorId}-title`}>
      <header className="aa-avatar-editor__header">
        <h2 id={`${editorId}-title`}>{label('avatarEditor.title', '形象编辑')}</h2>
        <span className="aa-avatar-editor__status" role="status" data-ready={ready}>
          {ready ? label('avatarEditor.ready', '可保存') : label('avatarEditor.blocked', '需要处理')}
        </span>
      </header>

      <div className="aa-avatar-editor__layout">
        <div className="aa-avatar-editor__preview">
          {previewHeader && <div className="aa-avatar-editor__preview-header">{previewHeader}</div>}
          <div className="aa-avatar-editor__stage">
            <div className="aa-avatar-editor__viewport" role="region" aria-label={label('avatarEditor.preview', '形象预览')}>
              <AnimatedBase direction={direction} look={baseLook} action={motion}/>
            </div>
          </div>
          <div className="aa-avatar-editor__directions" role="group" aria-label={label('avatarEditor.directions', '预览方向')}>
            {AVATAR_EDITOR_DIRECTIONS.map((item) => (
              <Button
                key={item}
                ref={(node) => {
                  if (node) directionRefs.current.set(item, node);
                  else directionRefs.current.delete(item);
                }}
                size="sm"
                variant={direction === item ? 'primary' : 'default'}
                aria-pressed={direction === item}
                aria-label={`${DIRECTION_LABELS[item]} · ${item}`}
                title={`${DIRECTION_LABELS[item]}（${item}）`}
                onKeyDown={handleDirectionKey}
                onClick={() => {
                  if (motion === 'wave' && item !== 'F') setMotion('idle');
                  setDirection(item);
                }}
              >
                {item}
              </Button>
            ))}
          </div>
        </div>

          <div className="aa-avatar-editor__panel">
            <div className="aa-avatar-editor__studio">
            {label('avatarEditor.svgSetup', '设置新版形象，保存后在聊天和桌宠中使用。')}
            <div className="aa-avatar-editor__parts">
              {(Object.keys(motions) as Motion[]).map(id => (
                <Button key={id} type="button" size="sm" aria-pressed={motion === id}
                  variant={motion === id ? 'primary' : 'default'}
                  onClick={() => {
                    if (id === 'wave') setDirection('F');
                    setMotion(current => current === id ? 'still' : id);
                  }}>{motions[id].name}</Button>
              ))}
            </div>
            {(Object.keys(sleeves) as Array<keyof typeof sleeves>).map(sleeve =>
              <Button key={sleeve} type="button" aria-pressed={baseLook.top && (baseLook.sleeve ?? 'none') === sleeve}
                onClick={() => setBaseLook(current => ({ ...current, top: true, sleeve }))}>{sleeves[sleeve]}</Button>)}
            <OutfitPicker look={baseLook} onChange={setBaseLook}/>
            <HairPicker look={baseLook} direction={direction} onChange={setBaseLook}/>
            {([
              ['top', '上装'],
              ['skirt', '下装'],
            ] as const).map(([key, title]) => (
              <Button key={key} type="button" aria-pressed={baseLook[key]}
                variant={baseLook[key] ? 'primary' : 'default'}
                onClick={() => setBaseLook(current => ({ ...current, [key]: !current[key] }))}>
                {title}
              </Button>
            ))}
            {(Object.keys(portraitOptions) as Array<keyof Portrait>).map(key => (
              <div key={key} className="aa-avatar-editor__parts">
                <span>{portraitLabels[key]}</span>
                {portraitOptions[key].map(([title], index) => (
                  <Button key={title} type="button" size="sm" aria-label={portraitLabels[key] + ' · ' + title}
                    aria-pressed={(baseLook.portrait ?? neutral)[key] === index}
                    variant={(baseLook.portrait ?? neutral)[key] === index ? 'primary' : 'default'}
                    onClick={() => setBaseLook(current => ({
                      ...current, portrait: { ...(current.portrait ?? neutral), [key]: index },
                    }))}>{title}</Button>
                ))}
              </div>
            ))}
            {([['skin', '肤色'], ['eyes', '瞳色'], ['hair', '发色'], ['top', '上衣'], ['skirt', '下装']] as const)
              .map(([key, title]) => (
                <ColorField key={key} field={{ key, channel: 'primary' }} slotLabel={title}
                  disabled={key !== 'skin' && key !== 'eyes' && !baseLook[key]}
                  value={baseLook.dyes[key]} dualColor={false} allowCustom
                  palette={avatarEditorColorPalette(key === 'skin' ? 'Arm' : 'Hair', model.dyePalette)}
                  onSelect={color => setBaseLook(current => ({ ...current, dyes: { ...current.dyes, [key]: color } }))}
                  onReset={() => setBaseLook(current => ({ ...current, dyes: { ...current.dyes, [key]: defaultDyes[key] } }))} />
              ))}
            </div>
          </div>
      </div>

      {!ready && readiness.errors.length > 0 && (
        <details className="aa-avatar-editor__diagnostics">
          <summary>{label('avatarEditor.validationErrors', '查看校验错误')}</summary>
          <ul>{readiness.errors.map((error) => <li key={error}>{error}</li>)}</ul>
        </details>
      )}
      {model.errors.length > 0 && (
        <details className="aa-avatar-editor__diagnostics">
          <summary>{label('avatarEditor.catalogErrors', '目录包含无效条目')}</summary>
          <ul>{model.errors.map((error) => <li key={error}>{error}</li>)}</ul>
        </details>
      )}

      <footer className="aa-avatar-editor__footer">
        <Button variant="primary" disabled={!ready} onClick={save}>{label('avatarEditor.save', '保存形象')}</Button>
      </footer>
    </section>
  );
}

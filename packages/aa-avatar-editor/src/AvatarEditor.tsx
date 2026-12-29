import { BaseAvatar } from './BaseAvatar';
import { options, type Equipment } from './equipment';
import { decodeLook } from './svg';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button, Popover, PopoverContent, PopoverTrigger, label } from '@ai00-x/design-system';
import { validateAvatarSelection } from 'aa-avatar-contracts';
import type { AvatarSelection, ClipDirection } from 'aa-avatar-contracts';
import { AVATAR_EDITOR_DIRECTIONS, avatarEditorColorPalette, createSaveModel, directionForPreviewKey, getAvatarSaveReadiness } from './logic';
import type { AvatarEditorCatalog, AvatarEditorColorField } from './types';
import { AnimatedBase } from './AnimatedBase';
import { hairStyle, hairStyles } from './hair';
import { motions, type Motion } from './motion';
import { baseLookDefault, defaultDyes, sleeves, tops, bottoms, outfits, tuckedHem, type AvatarGender, type BaseLook } from './wardrobe';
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

function CategoryIcon({ id }: { id: string }) {
  const shape = (() => {
    switch (id) {
      case 'appearance':
        return (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M8.5 14.5s1.3 2 3.5 2 3.5-2 3.5-2" />
            <path d="M9 9.5h.01M15 9.5h.01" />
          </>
        );
      case 'outfit':
        return (
          <path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z" />
        );
      case 'shoes':
        return (
          <>
            <path d="M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z" />
            <path d="M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z" />
            <path d="M16 17h4" />
            <path d="M4 13h4" />
          </>
        );
      case 'accessory':
        return (
          <>
            <circle cx="6" cy="15" r="4" />
            <circle cx="18" cy="15" r="4" />
            <path d="M14 15a2 2 0 0 0-4 0" />
            <path d="M2.5 13 5 7c.7-1.3 1.4-2 3-2" />
            <path d="M21.5 13 19 7c-.7-1.3-1.5-2-3-2" />
          </>
        );
      case 'eye':
        return <><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/></>;
      case 'hair':
        return <path d="M4 19V11a8 8 0 0 1 16 0v8M4 13q7-2 9-8 1 6 7 8M8 16q4 8 8 0"/>;
      default:
        return (
          <>
            <path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z" />
            <rect x="3" y="14" width="7" height="7" rx="1" />
            <circle cx="17.5" cy="17.5" r="3.5" />
          </>
        );
    }
  })();
  return (
    <svg
      className="aa-avatar-editor__category-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shape}
    </svg>
  );
}

const categories = {
  appearance: { title: '面容', parts: ['face', 'brows', 'smile', 'mood', 'beard'] },
  eye: { title: '眼睛', parts: ['eyes', 'pupil', 'lashes', 'glint'] },
  hair: { title: '发型', parts: ['hair'] },
  outfit: { title: '服装', parts: ['set', 'top', 'skirt'] },
  shoes: { title: '鞋袜', parts: ['shoes', 'socks'] },
  accessory: { title: '配饰', parts: ['hat', 'glasses', 'ear'] },
} as const;

type Category = keyof typeof categories;
type Part = typeof categories[Category]['parts'][number];
const names: Record<Part, string> = {
  ...portraitLabels, hair: '发型', set: '套装', top: '上装', skirt: '下装',
  mood: '表情', beard: '胡须', shoes: '鞋子', socks: '袜子', hat: '帽子', glasses: '眼镜', ear: '耳饰',
};

// Untagged items are shared. Use the same tags for the set and its separates.
const wardrobeTags: Record<string, AvatarGender> = {
  晨跑: 'male', 远足: 'male', 场边: 'male', 电光: 'male', 山野: 'male', 剑客: 'male', 航线: 'male',
  星光: 'female', 书院: 'female', 青梅: 'female', 春桃: 'female', 橘园: 'female', 初信: 'female',
  唱片: 'female', 暖茶: 'female', 铃兰: 'female', 晚宴: 'female', 田园: 'female', 雪兔: 'female',
  事务所: 'female', 咖啡馆: 'female', 竹影: 'female', 丹霞: 'female', 月白: 'female',
  方脸: 'male', 冷月眼: 'male', 半睁眼: 'male', 包子脸: 'female', 无辜眼: 'female',
  剑眉: 'male', 浓眉: 'male', 柳叶眉: 'female', 梨涡: 'female', 瓜子脸: 'female',
  爱心眼: 'female', 水滴眼: 'female', 桃心: 'female', 扇形: 'female', 下睫毛: 'female',
  玛丽珍: 'female', 芭蕾鞋: 'female', 花边袜: 'female', 过膝袜: 'female',
  飞行镜: 'male', 爱心镜: 'female', 猫眼镜: 'female', 狸猫帽: 'female', 流苏: 'female',
};

function initialLook(gender: AvatarGender): BaseLook {
  if (gender === 'female') return {...baseLookDefault, gender, hair: true, top: true, skirt: true};
  return {
    gender, hair: true, hairId: 'rookie', top: true, topId: 'track', sleeve: 'long',
    skirt: true, bottomId: 'pants', dyes: {...defaultDyes, top: '#599b95', skirt: '#374760'},
    portrait: {...neutral, face: 3, brows: 1, eyes: 2, lashes: 1, glint: 2},
  };
}

function Preview({ look, direction }: { look: BaseLook; direction: ClipDirection }) {
  const [action, setAction] = useState<Motion>('idle');
  const previous = useRef<Motion>('idle');
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let timer: number;
    function rest() {
      window.clearTimeout(timer);
      if (document.hidden || reduced.matches || document.documentElement.dataset.motion === 'reduced') {
        setAction('still');
        return;
      }
      setAction('idle');
      timer = window.setTimeout(play, 3500 + Math.random() * 3500);
    }
    function play() {
      const choices: Motion[] = ['bow', 'cheer', 'present', 'jump', 'walk', 'run', 'sit'];
      if (direction === 'F') choices.push('wave');
      const pool = choices.filter(id => id !== previous.current);
      const next = pool[Math.floor(Math.random() * pool.length)];
      previous.current = next;
      setAction(next);
      const clip = motions[next];
      timer = window.setTimeout(rest, clip.ms * (clip.loop ? 3 : 1) + (next === 'sit' ? 1200 : 0));
    }
    rest();
    document.addEventListener('visibilitychange', rest);
    reduced.addEventListener('change', rest);
    const observer = new MutationObserver(rest);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', rest);
      reduced.removeEventListener('change', rest);
      observer.disconnect();
    };
  }, [direction, look]);
  return <AnimatedBase direction={direction} look={look} action={action}/>;
}

function WardrobePanel({ look, change }: {
  look: BaseLook;
  change: (look: BaseLook) => void;
}) {
  const [category, setCategory] = useState<Category>('outfit');
  const [part, setPart] = useState<Part>('set');
  const [all, setAll] = useState(false);
  const visible = (name: string) => all || !wardrobeTags[name] || wardrobeTags[name] === look.gender;
  const parts = categories[category].parts.filter(key =>
    key !== 'beard' || look.gender === 'male');
  const portrait = look.portrait ?? neutral;
  const gear = { ...look.gear };
  const style = hairStyle(look.hairId);
  const card = (name: string, next: BaseLook, selected: boolean) => {
    const preview = { ...next, gear: { ...next.gear } };
    if (category === 'hair') delete preview.gear.hat;
    if (category === 'shoes') { preview.skirt = true; preview.bottomId = 'shorts'; }
    if (part === 'socks') delete preview.gear.shoes;
    if (part in portraitOptions) delete preview.gear.mood;
    return <button type="button" key={name} className="aa-avatar-editor__style-card"
      aria-pressed={selected} onClick={() => change(next)}>
      <span className="aa-avatar-editor__style-thumb">
        <BaseAvatar direction="F" look={preview}
          viewBox={category === 'shoes' ? '-62 268 124 124' : part === 'top' ? '-110 175 220 220'
            : part === 'skirt' ? '-100 214 200 200' : category === 'eye' ? '-95 33 190 190'
            : category === 'appearance' || category === 'accessory' || category === 'hair' ? '-148 -46 296 272' : undefined}/>
      </span>
      <span className="aa-avatar-editor__style-name">{name}</span>
    </button>;
  };
  function choices() {
    if (part === 'hair') return <>
      {card('无发', {...look, hair: false}, !look.hair)}
      {hairStyles.filter(item => all || item.group === (look.gender === 'male' ? '男款' : '女款') || item.id === style.id).map(item =>
        card(item.name, {...look, hair: true, hairId: item.id}, look.hair && style.id === item.id))}
    </>;
    if (part === 'set' || part === 'top' || part === 'skirt') return <>
      {part !== 'set' && card('取下', {...look, [part]: false}, !look[part])}
      {outfits.map(([name, topId, sleeve, bottomId, top, skirt]) => {
        const upper = look.top && (look.topId ?? 'star') === topId;
        const lower = look.skirt && (look.bottomId ?? 'pleats') === bottomId;
        if (!visible(name) && !(part === 'top' ? upper : part === 'skirt' ? lower : upper && lower)) return null;
        if (part === 'top') return card(tops[topId], {...look, top: true, topId, sleeve}, upper);
        if (part === 'skirt') return card(bottoms[bottomId], {...look, skirt: true, bottomId}, lower);
        return card(name, {...look, top: true, skirt: true, topId, sleeve, bottomId,
          dyes: {...look.dyes, top, skirt}}, upper && lower);
      })}
    </>;
    if (part in portraitOptions) {
      const key = part as keyof Portrait;
      return portraitOptions[key].map(([title], index) =>
        (visible(title) || portrait[key] === index) && card(title, {...look, portrait: {...portrait, [key]: index}}, portrait[key] === index));
    }
    const slot = part as keyof Equipment;
    const cleared = {...gear};
    delete cleared[slot];
    return <>
      {card(slot === 'mood' ? '自然' : '取下', {...look, gear: cleared}, gear[slot] === undefined)}
      {options[slot].map((name, i) => (visible(name) || gear[slot] === i) && card(name, {...look, gear: {...gear, [slot]: i}}, gear[slot] === i))}
    </>;
  }
  const dye = category === 'hair' ? 'hair' : category === 'eye' ? 'eyes' : part === 'face' ? 'skin'
    : part === 'beard' && gear.beard !== undefined ? 'beard'
    : (part === 'top' || part === 'skirt') && look[part] ? part : undefined;
  const setDye = (color?: string) => {
    if (!dye) return;
    if (dye === 'beard') change({...look, beardColor: color});
    else change({...look, dyes: {...look.dyes, [dye]: color ?? defaultDyes[dye]}});
  };
  return <div className="aa-avatar-editor__panel">
    <nav className="aa-avatar-editor__categories" aria-label="分类">
      {(Object.keys(categories) as Category[]).map(id =>
        <button key={id} type="button" className="aa-avatar-editor__category" aria-pressed={category === id}
          onClick={() => {
            setCategory(id);
            setPart(categories[id].parts[0]);
          }}>
          <CategoryIcon id={id}/><span className="aa-avatar-editor__category-label">{categories[id].title}</span>
        </button>)}
    </nav>
    <div className="aa-avatar-editor__body">
      <div className="aa-avatar-editor__filters">
        {parts.map(key =>
          <button type="button" key={key} aria-pressed={part === key} onClick={() => setPart(key)}>{names[key]}</button>)}
        <button type="button" className="aa-avatar-editor__all" aria-pressed={all}
          onClick={() => setAll(!all)}>全部款式</button>
      </div>
      {part === 'top' && look.top && <div className="aa-avatar-editor__filters">
        {(Object.keys(sleeves) as Array<keyof typeof sleeves>).map(sleeve =>
          <button key={sleeve} type="button" aria-pressed={(look.sleeve ?? 'none') === sleeve}
            onClick={() => change({...look, sleeve})}>{sleeves[sleeve]}</button>)}
        <button type="button" aria-pressed={tuckedHem(look)} onClick={() => change({...look, tucked: !tuckedHem(look)})}>扎衣摆</button>
      </div>}
      {dye && <ColorField key={'color-' + dye} field={{key: dye, channel: 'primary'}} disabled={false}
        slotLabel={{skin:'肤色', eyes:'瞳色', hair:'发色', top:'上衣颜色', skirt:'下装颜色', beard:'胡须颜色'}[dye]}
        value={dye === 'beard' ? look.beardColor : look.dyes[dye]} dualColor={false} allowCustom
        palette={avatarEditorColorPalette(dye === 'skin' ? 'Arm' : dye === 'eyes' ? 'Eyes' :
          dye === 'beard' || dye === 'hair' ? 'Hair' : 'Cloth')}
        onSelect={setDye} onReset={() => setDye()}/>}
      <div key={part} className="aa-avatar-editor__styles" role="group" aria-label={names[part]}>{choices()}</div>
    </div>
  </div>;
}

export function AvatarEditor({value,catalog,onSave,previewHeader,compact=false}: AvatarEditorProps) {
  const model = useMemo(() => createSaveModel(catalog), [catalog]);
  const contract = validateAvatarSelection(value);
  const readiness = getAvatarSaveReadiness(value, model);
  const ready = contract.ok && readiness.ready;
  const [direction, setDirection] = useState<ClipDirection>('F');
  const [baseLook, setBaseLook] = useState<BaseLook>(() => {
    const saved = decodeLook(contract.ok ? contract.value.svgLook : undefined);
    if (!saved) return initialLook('female');
    return {...saved, gender: saved.gender ?? (saved.gear?.beard !== undefined || hairStyle(saved.hairId).group === '男款' ? 'male' : 'female')};
  });
  const drafts = useRef<Partial<Record<AvatarGender, BaseLook>>>({});
  const switchGender = (gender: AvatarGender) => {
    if (baseLook.gender === gender) return;
    if (baseLook.gender) drafts.current[baseLook.gender] = baseLook;
    setBaseLook(drafts.current[gender] ?? initialLook(gender));
  };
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
          <div className="aa-avatar-editor__preview-header">
            {previewHeader}
            <div className="aa-avatar-editor__gender" role="group" aria-label="头像性别">
              {(['male', 'female'] as const).map(gender =>
                <button key={gender} type="button" aria-pressed={baseLook.gender === gender}
                  onClick={() => switchGender(gender)}>{gender === 'male' ? '男' : '女'}</button>)}
            </div>
          </div>
          <div className="aa-avatar-editor__stage">
            <div className="aa-avatar-editor__viewport" role="region" aria-label={label('avatarEditor.preview', '形象预览')}>
              <Preview direction={direction} look={baseLook}/>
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
                onClick={() => setDirection(item)}
              >
                {DIRECTION_LABELS[item]}
              </Button>
            ))}
          </div>
        </div>

        <WardrobePanel key={baseLook.gender} look={baseLook} change={setBaseLook}/>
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

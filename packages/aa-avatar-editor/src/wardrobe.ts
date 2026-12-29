import { readPortrait, type Portrait } from './portrait';
import { hairStyle } from './hair';

export const defaultDyes = {
  skin: '#ffdfcc', hair: '#502c31', eyes: '#934e39', top: '#ffaf75', skirt: '#426780',
};
export type Dyes = typeof defaultDyes;
export const sleeves = { none: '无袖', short: '短袖', long: '长袖' } as const;
export type Sleeve = keyof typeof sleeves;
export interface BaseLook {
  hair: boolean;
  hairId?: string;
  top: boolean;
  sleeve?: Sleeve;
  skirt: boolean;
  dyes: Dyes;
  portrait?: Portrait;
}

export const baseLookDefault: BaseLook = { hair: false, top: false, skirt: false, dyes: defaultDyes };

export function readLook(value: unknown): BaseLook | undefined {
  if (!value || typeof value !== 'object') return;
  const { hair, top, skirt, dyes } = value as Partial<BaseLook>;
  if (typeof hair !== 'boolean' || typeof top !== 'boolean' || typeof skirt !== 'boolean' || !dyes) return;
  const clean = { ...defaultDyes };
  for (const key of Object.keys(clean) as Array<keyof Dyes>) {
    if (typeof dyes[key] !== 'string' || !/^#[a-f0-9]{6}$/i.test(dyes[key])) return;
    clean[key] = dyes[key];
  }
  const portrait = readPortrait((value as Partial<BaseLook>).portrait);
  if (!portrait) return;
  const { sleeve, hairId } = value as Partial<BaseLook>;
  if (sleeve !== undefined && (typeof sleeve !== 'string' || !Object.hasOwn(sleeves, sleeve))) return;
  if (hairId !== undefined && (typeof hairId !== 'string' || hairStyle(hairId).id !== hairId)) return;
  return { hair, top, skirt, dyes: clean, ...(sleeve ? {sleeve} : {}), ...('portrait' in value ? { portrait } : {}), ...(hairId ? {hairId} : {}) };
}

function shade(hex: string, fraction: number) {
  return '#' + [1, 3, 5].map(index => {
    const channel = parseInt(hex.slice(index, index + 2), 16);
    const target = fraction < 0 ? 0 : 255;
    return Math.round(channel + (target - channel) * Math.abs(fraction)).toString(16).padStart(2, '0');
  }).join('');
}

export function palette(dyes: Dyes) {
  return {
    ...dyes,
    hairOutline: shade(dyes.hair, -0.74),
    hairMid: shade(dyes.hair, -0.13), hairShade: shade(dyes.hair, -0.35), hairLight: shade(dyes.hair, 0.24),
    hairGlint: shade(dyes.hair, 0.75), eyeLight: shade(dyes.eyes, 0.42),
    skinShade: shade(dyes.skin, -0.18), skinLight: shade(dyes.skin, 0.4),
    skirtShade: shade(dyes.skirt, -0.38), skirtTrim: shade(dyes.skirt, 0.64),
  };
}
export type Palette = ReturnType<typeof palette>;

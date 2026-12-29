import { readEquipment, type Equipment } from './equipment';
import { collection, cut, sets } from './collection';
import { readPortrait, type Portrait } from './portrait';
import { hairStyle } from './hair';

export const ink = 'black';
export const defaultDyes = {
  skin: '#ffdfcc', hair: '#502c31', eyes: '#934e39', top: '#ffaf75', skirt: '#426780',
};
export type Dyes = typeof defaultDyes;
export const sleeves = { none: '无袖', short: '短袖', long: '长袖' } as const;
export type Sleeve = keyof typeof sleeves;
export const tops: Record<string,string> = { ...Object.fromEntries(collection.map(row => [row[0], row[1]])), star: '星星背心', sailor: '水手衫', track: '运动夹克', blossom: '交领衫', prep: '领带马甲', field: '工装外套', knit: '菱格毛衣', plum: '盘扣短衫' } as const;
export const bottoms: Record<string,string> = { ...Object.fromEntries(collection.map(row => [row[0], row[3]])), pleats: '百褶裙', shorts: '运动短裤', pants: '束脚裤', flare: '花边裙', check: '格纹裙', cargo: '工装短裤', denim: '牛仔长裤', petal: '花瓣裙' } as const;
export const outfits = [
  ['星光', 'star', 'none', 'pleats', '#ffaf75', '#426780'],
  ['海风', 'sailor', 'short', 'shorts', '#fff5dc', '#385274'],
  ['晨跑', 'track', 'long', 'pants', '#599b95', '#374760'],
  ['书院', 'prep', 'short', 'check', '#404f70', '#954455'],
  ['远足', 'field', 'long', 'cargo', '#d99744', '#54684d'],
  ['暖冬', 'knit', 'long', 'denim', '#ad5041', '#456b90'],
  ['青梅', 'plum', 'short', 'petal', '#8fcfbb', '#286962'],
  ['春桃', 'blossom', 'long', 'flare', '#f6c7be', '#ae5365'],
  ...sets,
] as const;
export type AvatarGender = 'male' | 'female';

export interface BaseLook {
  gender?: AvatarGender;
  topId?: keyof typeof tops;
  bottomId?: keyof typeof bottoms;
  beardColor?: string;
  gear?: Equipment;
  hair: boolean;
  hairId?: string;
  top: boolean;
  sleeve?: Sleeve;
  tucked?: boolean;
  skirt: boolean;
  dyes: Dyes;
  portrait?: Portrait;
}

export function tuckedHem(look: BaseLook) {
  const item = cut(look.bottomId);
  return look.tucked ?? (item ? item[7] === 'skirt' : !['pants', 'shorts', 'cargo', 'denim'].includes(look.bottomId ?? ''));
}

export const baseLookDefault: BaseLook = { hair: false, top: false, skirt: false, dyes: defaultDyes };

export function readLook(value: unknown): BaseLook | undefined {
  if (!value || typeof value !== 'object') return;
  const { hair, top, skirt, dyes, gender } = value as Partial<BaseLook>;
  if (gender !== undefined && gender !== 'male' && gender !== 'female') return;
  if (typeof hair !== 'boolean' || typeof top !== 'boolean' || typeof skirt !== 'boolean' || !dyes) return;
  const clean = { ...defaultDyes };
  for (const key of Object.keys(clean) as Array<keyof Dyes>) {
    if (typeof dyes[key] !== 'string' || !/^#[a-f0-9]{6}$/i.test(dyes[key])) return;
    clean[key] = dyes[key];
  }
  const portrait = readPortrait((value as Partial<BaseLook>).portrait);
  if (!portrait) return;
  const { tucked, sleeve, hairId, topId, bottomId } = value as Partial<BaseLook>;
  if (tucked !== undefined && typeof tucked !== 'boolean') return;
  if (topId !== undefined && (typeof topId !== 'string' || !Object.hasOwn(tops, topId))) return;
  if (bottomId !== undefined && (typeof bottomId !== 'string' || !Object.hasOwn(bottoms, bottomId))) return;
  if (sleeve !== undefined && (typeof sleeve !== 'string' || !Object.hasOwn(sleeves, sleeve))) return;
  if (hairId !== undefined && (typeof hairId !== 'string' || hairStyle(hairId).id !== hairId)) return;
  const beardColor = gender === 'female' ? undefined : (value as Partial<BaseLook>).beardColor;
  if (beardColor !== undefined && (typeof beardColor !== 'string' || !/^#[a-f0-9]{6}$/i.test(beardColor))) return;
  const gear = readEquipment((value as Partial<BaseLook>).gear);
  if ('gear' in value && !gear) return;
  if (gender === 'female' && gear) delete gear.beard;
  return { hair, top, skirt, ...(gender ? {gender} : {}), ...(beardColor ? {beardColor} : {}), ...(gear ? {gear} : {}), dyes: clean, ...(tucked !== undefined ? { tucked } : {}), ...(topId ? {topId} : {}), ...(bottomId ? {bottomId} : {}), ...(sleeve ? {sleeve} : {}), ...('portrait' in value ? { portrait } : {}), ...(hairId ? {hairId} : {}) };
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
    hairOutline: ink,
    hairMid: shade(dyes.hair, -0.13), hairShade: shade(dyes.hair, -0.35), hairLight: shade(dyes.hair, 0.24),
    hairGlint: shade(dyes.hair, 0.75), eyeLight: shade(dyes.eyes, 0.42),
    skinShade: shade(dyes.skin, -0.18), skinLight: shade(dyes.skin, 0.4),
    skirtShade: shade(dyes.skirt, -0.38), skirtTrim: shade(dyes.skirt, 0.64),
  };
}
export type Palette = ReturnType<typeof palette>;

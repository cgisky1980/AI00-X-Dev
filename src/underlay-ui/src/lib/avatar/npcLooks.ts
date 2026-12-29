import type { AvatarSelection } from 'aa-avatar-contracts';
import { baseLookDefault, hairStyles, outfits, type BaseLook } from 'aa-avatar-editor/svg';

/** NPC 只使用作者预设组合；不提供取色器，也不生成随机 HSL。 */
export const NPC_LOOK_PRESETS = [
  { id: 'npc-01', colors: { Arm: '#EEC3A3', Hair: '#2B2B33', Top: '#4F8FD6', Bottom: '#2C3E50' } },
  { id: 'npc-02', colors: { Arm: '#DCAA83', Hair: '#8A5230', Top: '#F3C94E', Bottom: '#4A4F5C' } },
  { id: 'npc-03', colors: { Arm: '#C68D63', Hair: '#2B2B33', Top: '#6FBF73', Bottom: '#3D3D3D' } },
  { id: 'npc-04', colors: { Arm: '#A86D47', Hair: '#5A3A2A', Top: '#E8534F', Bottom: '#1E3A5F' } },
  { id: 'npc-05', colors: { Arm: '#82503A', Hair: '#2B2B33', Top: '#3FA9A0', Bottom: '#4A4F5C' } },
  { id: 'npc-06', colors: { Arm: '#5D3729', Hair: '#2B2B33', Top: '#F28B3C', Bottom: '#2C3E50' } },
  { id: 'npc-07', colors: { Arm: '#F6D9C0', Hair: '#C58B45', Top: '#B76AC4', Bottom: '#4A4F5C' } },
  { id: 'npc-08', colors: { Arm: '#EEC3A3', Hair: '#7B4D8F', Top: '#E86FA9', Bottom: '#3D3D3D' } },
  { id: 'npc-09', colors: { Arm: '#DCAA83', Hair: '#3F7FA6', Top: '#6C63C5', Bottom: '#2C3E50' } },
  { id: 'npc-10', colors: { Arm: '#C68D63', Hair: '#E5E5EA', Top: '#F4F4F6', Bottom: '#4A4F5C' } },
  { id: 'npc-11', colors: { Arm: '#A86D47', Hair: '#2B2B33', Top: '#6FAE7D', Bottom: '#3D3D3D' } },
  { id: 'npc-12', colors: { Arm: '#82503A', Hair: '#5A3A2A', Top: '#4F8FD6', Bottom: '#1E3A5F' } },
] as const;

export function npcPresetId(memberId: number): string {
  const index = Math.abs(Math.trunc(memberId) - 1001) % NPC_LOOK_PRESETS.length;
  return NPC_LOOK_PRESETS[index].id;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}


export function buildNpcSelection(base: AvatarSelection, options: { memberId: number; presetId?: string }): AvatarSelection {
  const random = mulberry32(options.memberId);
  const preset = NPC_LOOK_PRESETS.find(item=>item.id===(options.presetId ?? npcPresetId(options.memberId))) ?? NPC_LOOK_PRESETS[0];
  const hair = hairStyles[Math.floor(random()*hairStyles.length)];
  const [,topId,sleeve,bottomId] = outfits[Math.floor(random()*outfits.length)];
  const {Arm,Hair,Top,Bottom} = preset.colors;
  const look:BaseLook = {
    hair:true, hairId:hair.id, top:true, topId, sleeve, skirt:true, bottomId,
    dyes:{...baseLookDefault.dyes,skin:Arm,hair:Hair,top:Top,skirt:Bottom},
    gear:{ shoes:Math.floor(random()*12), ...(random()<.2 ? {beard:Math.floor(random()*6)} : {}) },
  };
  return {...base,svgLook:JSON.stringify(look)};
}

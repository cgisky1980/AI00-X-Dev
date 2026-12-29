import { BaseAvatar, type BaseDirection } from './BaseAvatar';
import { samplePose, type Motion } from './motion';
import { readLook, type BaseLook } from './wardrobe';
export { AnimatedBase } from './AnimatedBase';
export { motions, type Motion } from './motion';
export type { BaseLook } from './wardrobe';

export function decodeLook(data?:string) {
  if(!data)return;
  try {
    const look = readLook(JSON.parse(data));
    return look?.gender ? look : undefined;
  } catch { return; }
}

// Only serialize our own validated component tree, never user-supplied SVG.
export async function drawLook(look: BaseLook, size:number, direction:BaseDirection='F', action:Motion='still', elapsed=0, portrait=false) {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const markup = renderToStaticMarkup(<BaseAvatar look={look} direction={direction} portraitOnly={portrait} pose={samplePose(action,elapsed)}/>)
    .replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
    .replace('width="100%" height="100%"', `width="${size}" height="${size}"`);
  const url=URL.createObjectURL(new Blob([markup],{type:'image/svg+xml'}));
  try {
    const image = new Image();
    image.src=url;
    await image.decode();
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=size;
    const context=canvas.getContext('2d');
    if(!context)throw new Error('Avatar canvas unavailable');
    context.drawImage(image,0,0,size,size);
    return canvas;
  } finally { URL.revokeObjectURL(url); }
}

export function hasSvgAvatar(data: string | null) {
  if (!data) return false;
  try { return !!decodeLook(JSON.parse(data).svgLook); } catch { return false; }
}

export { hairStyles } from './hair';
export { outfits, baseLookDefault } from './wardrobe';
export { wardrobeTags } from './wardrobeTags';
export { options as equipmentOptions } from './equipment';

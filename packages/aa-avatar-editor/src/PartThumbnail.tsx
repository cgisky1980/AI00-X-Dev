import { Clothing, Expression, Head } from './BaseAvatar';
import { Headwear } from './Accessories';
import { Beard } from './Beard';
import { Footwear } from './Footwear';
import { Eye } from './Eye';
import { Hair } from './HairLayer';
import { cuts, hairStyle } from './hair';
import { samplePose } from './motion';
import { brows, faces, neutral, smiles } from './portrait';
import { ink, palette, type BaseLook } from './wardrobe';
import type { ReactNode } from 'react';

const pose = samplePose('still', 0);

function frame(viewBox: string, content: ReactNode) {
  return <svg viewBox={viewBox} width="100%" height="100%" fill="none" aria-hidden="true"
    strokeLinecap="round" strokeLinejoin="round">{content}</svg>;
}

export function PartThumbnail({ part, look, empty }: {
  part: string; look: BaseLook; empty: boolean;
}) {
  if (empty && part !== 'hair') return frame('-24 -24 48 48', <g stroke="currentColor" strokeWidth="1.6">
    <circle r="13"/><path d="M-9 -9L9 9"/>
  </g>);
  const colors = palette(look.dyes);
  const portrait = look.portrait ?? neutral;
  const pair = [-1, 1];
  switch (part) {
    case 'face':
      return frame('-100 0 200 210', <path d={`M0 15C-59 15 -85 59 -77 123${faces[portrait.face][1]}C85 59 59 15 0 15Z`}
        fill={colors.skin} stroke={ink} strokeWidth="3"/>);
    case 'brows': {
      const [, path, width] = brows[portrait.brows];
      return frame('-49 -51 98 48', pair.map(i => <path key={i} transform={`translate(${i*22} 0) scale(${-i} 1)`}
        d={path} stroke="currentColor" strokeWidth={width}/>));
    }
    case 'smile':
      return frame('-20 131 40 40', <path d={smiles[portrait.smile][1]} stroke="currentColor" strokeWidth="1.9"/>);
    case 'eyes': case 'glint': case 'lashes': case 'pupil':
      return frame('-35 -34 70 68', <Eye index={portrait.eyes} detail={portrait} colors={colors}/>);
    case 'hair': {
      const style = hairStyle(look.hairId);
      const roomy = cuts[style.cut] >= 245 || ['twins', 'low', 'braid', 'high'].includes(style.cut);
      return frame(roomy ? '-176 -36 352 352' : '-147 -44 294 304', <>
        {look.hair && <Hair layer="behind" colors={colors} style={style}/>}
        <Head portrait={portrait} colors={colors} rear={false}/>
        <Expression portrait={portrait} colors={colors} blink={false} subtle={look.gender === 'male'}/>
        <Beard look={look}/>
        {look.hair && <Hair layer="front" colors={colors} style={style}/>}
      </>);
    }
    case 'beard': {
      const box = ['-63 96 126 126', '-34 110 68 68', '-46 97 92 92', '-32 146 64 64',
        '-76 90 152 152', '-76 99 152 152', '-31 114 62 62', '-46 132 92 92'];
      return frame(box[look.gear?.beard ?? 0], <Beard look={look}/>);
    }
    case 'shoes':
      return frame('-48 -55 76 76', <Footwear side gear={{shoes:look.gear?.shoes}}/>);
    case 'hat':
      return frame('-134 -98 268 248', <Headwear gear={{hat:look.gear?.hat}}/>);
    case 'glasses':
      return frame('-86 48 172 146', <Headwear gear={{glasses:look.gear?.glasses}}/>);
    case 'ear':
      return frame('56 123 44 50', <Headwear gear={{ear:look.gear?.ear}}/>);
    default: {
      const top = part !== 'skirt';
      const long = look.sleeve === 'long';
      return frame(part === 'skirt' ? '-83 211 166 166' : part === 'top' ? '-96 133 192 192' : '-96 162 192 192', <>
        {top && (long || look.sleeve === 'short') && pair.map(i =>
          <g key={i} transform={`scale(${i} 1)`} stroke={ink} strokeWidth="2.6" fill={colors.top}>
            <path d={long ? 'M24 186Q42 179 51 197L68 220L82 247L58 258L42 226L27 211Z'
              : 'M24 186Q43 180 52 198L62 210L42 227L25 209Z'}/>
            <path d={long ? 'M57 251L78 241' : 'M40 221L57 206'} opacity=".45"/>
          </g>)}
        <Clothing look={{...look, top, skirt:part !== 'top'}} colors={colors} pose={pose} direction="F"/>
      </>);
    }
  }
}

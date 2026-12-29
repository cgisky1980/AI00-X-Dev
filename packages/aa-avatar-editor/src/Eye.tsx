import { ink } from './wardrobe';
import { neutral, type Portrait } from './portrait';
import { useId } from 'react';
import type { Palette } from './wardrobe';

// Local coordinates place the outer corner on the left.
const designs = [
  { opening: 'M-21 4Q-7 -31 20 -5Q21 18 1 17Q-15 17 -21 4', lid: 'M-20 7Q-26 -4 -28 -13L-21 -9L-23 -17L-16 -13Q4 -27 21 -4Q-5 -26 -20 7', radius: 14, height: 17 },
  { opening: 'M-19 7C-21 -25 14 -26 18 -6Q22 17 2 19Q-16 19 -19 7', lid: 'M-16 11C-30 -18 8 -34 19 -6C3 -25 -20 -11 -16 11', radius: 11, height: 17 },
  { opening: 'M-23 -4Q-4 -14 21 -6Q9 15 -9 11Z', lid: 'M-17 3L-30 -8L-21 -7Q-9 -14 22 -7L-20 -2Z', radius: 12, height: 13 },
  { opening: 'M-23 10Q-15 -15 5 -14Q21 -14 21 2Q8 23 -23 10', lid: 'M-18 12L-26 10Q-20 -16 4 -17Q16 -17 21 -6C6 -21 -17 -7 -18 12', radius: 15, height: 15 },
  { opening: 'M-23 -9Q-6 -19 20 -1Q12 16 -3 13Q-16 10 -23 -9', lid: 'M-18 2L-31 -15L-20 -13L-24 -19L-13 -14Q-1 -18 22 0Q-14 -17 -18 2', radius: 12, height: 15 },
  { opening: 'M-8 0a8 11 0 1 0 16 0a8 11 0 1 0 -16 0', lid: '', radius: 8, height: 11 },
  { opening: 'M-20 2C-19 -23 18 -25 20 -2Q22 20 0 20Q-19 19 -20 2', lid: 'M-20 6L-25 -10L-30 -15L-20 -13L-23 -21L-14 -16L-14 -23L-7 -18Q14 -23 21 -3C4 -22 -17 -13 -20 6', radius: 18, height: 20 },
  { opening: 'M-24 -8Q-6 -10 21 1Q0 16 -17 1Z', lid: 'M-14 2L-31 -15Q-20 -10 -11 -11L-17 -16Q-8 -11 0 -9L22 1Q-7 -7 -21 -6Z', radius: 10, height: 12 },
  { opening: 'M-20 0Q-12 -21 12 -11L21 -1Q17 15 0 16Q-18 15 -20 0', lid: 'M-21 5Q-22 -12 -29 -14L-19 -12L-18 -19L-12 -15Q5 -23 21 -1Q-3 -23 -21 5', radius: 14, height: 16 },
  { opening: 'M-19 -6L19 -8L17 9Q13 17 -10 15Q-19 14 -19 -6', lid: 'M-21 -2L-24 -12Q-9 -9 20 -12L20 -6L-17 -4L-19 5Z', radius: 11, height: 16 },
  { opening: 'M-21 -7H19L16 7Q-1 14 -17 7Z', lid: 'M-22 -9H18L20 -6H-19Z', radius: 10, height: 11 },
  { opening: 'M-24 -13L20 -1Q-5 19 -24 -13Z', lid: 'M-26 -16L21 -2L20 0L-20 -10Z', radius: 9, height: 12 },
  { opening: 'M-20 -1Q-4 -22 19 -5C18 20 -17 16 -20 -1Z', lid: 'M-22 1Q-6 -26 20 -6L19 -4Q-4 -20 -22 1', radius: 11, height: 14 },
  { opening: 'M-20 1Q0 -7 19 -2Q4 18 -16 7Z', lid: 'M-21 -1Q0 -9 20 -3L19 -1Q0 -5 -19 3Z', radius: 10, height: 10 },
  { opening: 'M-24 1L-11 -7L21 -4Q-3 10 -24 1Z', lid: 'M-24 -1L-11 -9L21 -5V-3L-11 -5L-24 2Z', radius: 8, height: 10 },
  { opening: 'M-16 -11H16V7Q16 14 8 14H-8Q-16 14 -16 7Z', lid: 'M-17 -13H16V-10H-17Z', radius: 12, height: 14 },
  { opening: 'M-22 7Q-14 -13 19 -10Q15 16 -22 7Z', lid: 'M-24 8Q-15 -15 19 -12V-9Q-14 -10 -24 8', radius: 10, height: 13 },
  { opening: 'M-24 -12Q-7 -10 20 3Q-10 18 -24 -12Z', lid: 'M-26 -15Q-4 -10 21 3Q-7 -7 -21 -10Z', radius: 11, height: 12 },
  { opening: 'M-23 -6L-14 -12L19 -2L5 10H-11Z', lid: 'M-25 -6L-14 -15L20 -2L-14 -10L-23 -4Z', radius: 9, height: 11 },
  { opening: 'M-19 0C-16 -21 15 -18 19 -4Q19 14 0 15Q-18 14 -19 0', lid: 'M-24 -8L-17 -5C-12 -22 15 -20 20 -3C11 -16 -14 -17 -19 2Z', radius: 14, height: 16 },
  { opening: 'M-25 -10Q-2 -16 20 2Q-3 24 -25 -10Z', lid: 'M-29 -16L-22 -12Q-1 -17 20 2Q-4 -13 -24 -8Z', radius: 13, height: 14 },
  { opening: 'M-16 -2Q0 -33 16 -2Q16 20 0 20Q-16 20 -16 -2', lid: 'M-21 -10L-16 -7Q1 -32 17 -1Q0 -28 -17 2Z', radius: 15, height: 19 },
  { opening: 'M-22 5Q0 -21 22 5Q0 15 -22 5Z', lid: 'M-26 3L-19 -1Q0 -22 22 5Q0 -17 -23 7Z', radius: 12, height: 11 },
  { opening: 'M-23 -15L-4 -11Q12 -10 20 -1Q0 23 -23 -15Z', lid: 'M-30 -22L-20 -16L-22 -21L-12 -14Q9 -14 21 0Q8 -10 -4 -9L-22 -13Z', radius: 11, height: 14 },
  { opening: 'M-19 4Q-16 -19 11 -14L19 1C20 25 -16 24 -19 4', lid: 'M-23 -7L-18 -4Q-10 -21 12 -15L20 2L10 -12Q-15 -17 -19 5Z', radius: 14, height: 18 },
  { opening: 'M-24 -4Q-8 -14 22 1Q-8 15 -24 -4Z', lid: 'M-29 -10L-23 -6Q-8 -17 23 1Q-10 -11 -24 -2Z', radius: 10, height: 12 },
];

const white = '#fffdf9';
const plainLids = [
  'M-21 4Q-7 -31 20 -5', 'M-19 7C-21 -25 14 -26 18 -6',
  'M-23 -4Q-4 -14 21 -6', 'M-23 10Q-15 -15 5 -14Q21 -14 21 2',
  'M-23 -9Q-6 -19 20 -1', 'M-8 0Q0 -18 8 0',
  'M-20 2C-19 -23 18 -25 20 -2', 'M-24 -8Q-6 -10 21 1',
  'M-20 0Q-12 -21 12 -11L21 -1', 'M-19 -6L19 -8',
  'M-21 -7H19', 'M-24 -13L20 -1', 'M-20 -1Q-4 -22 19 -5', 'M-20 1Q0 -7 19 -2', 'M-24 1L-11 -7L21 -4', 'M-16 -11H16', 'M-22 7Q-14 -13 19 -10', 'M-24 -12Q-7 -10 20 3', 'M-23 -6L-14 -12L19 -2', 'M-19 0C-16 -21 15 -18 19 -4', 'M-25 -10Q-2 -16 20 2', 'M-16 -2Q0 -33 16 -2', 'M-22 5Q0 -21 22 5', 'M-23 -15L-4 -11Q12 -10 20 -1', 'M-19 4Q-16 -19 11 -14L19 1', 'M-24 -4Q-8 -14 22 1',
];
type Detail = Pick<Portrait, 'pupil' | 'glint' | 'lashes'>;

function Pupil({ kind }: { kind: number }) {
  switch (kind) {
    case 2: return <path d="M0 -11Q7 0 0 11Q-7 0 0 -11" fill={ink}/>;
    case 3: return <path d="M0 -11L3 -3L11 0L3 3L0 11L-3 3L-11 0L-3 -3Z" fill={white}/>;
    case 4: return <path d="M0 8C-17 -2 -6 -10 0 -4C6 -10 17 -2 0 8" fill={white}/>;
    case 5: return <path d="M0 -10L7 0L0 10L-7 0Z" fill={ink} stroke={white} strokeWidth="1.3"/>;
    case 6: return <path d="M4 -9C-1 -5 -2 5 8 6A10 10 0 1 1 4 -9Z" fill={white}/>;
    default: return <circle r="6.6" fill={ink}/>;
  }
}

function Glint({ kind }: { kind: number }) {
  if (kind === 1) return null;
  return <g fill={white}>
    <circle cx="-6" cy="-6" r={kind === 5 ? 4 : 2.6}/>
    {kind === 2 && <circle cx="6" cy="5" r="1.6"/>}
    {kind === 3 && <>
      <path d="M7 -8L8 -5L11 -4L8 -3L7 0L6 -3L3 -4L6 -5Z"/>
      <circle cx="-7" cy="4" r="1.6"/><circle cx="-4" cy="7" r="1"/>
      <circle cx="5" cy="7" r="1.4"/>
    </>}
    {kind === 4 && <path d="M-7 6Q0 12 7 6" fill="none" stroke={white} strokeWidth="2"/>}
    {kind === 5 && <ellipse cy="8" rx="8" ry="3.6" opacity=".72"/>}
  </g>;
}

// Anchor each optional lash at the outer corner of its own lid.
const corners = [[-19,-8],[-17,-4],[-18,-5],[-19,0],[-19,-10],[-7,-4],[-18,-10],[-18,-8],[-18,-10],[-18,-8],[-21,-7],[-24,-13],[-20,-1],[-20,1],[-24,1],[-16,-11],[-22,7],[-24,-12],[-23,-6],[-19,0],[-25,-10],[-16,-2],[-22,5],[-23,-15],[-19,4],[-24,-4]];
function Lashes({ kind, index }: { kind: number; index: number }) {
  const [x, y] = corners[index] ?? corners[0];
  if (kind === 4) return <path d="M-10 8L-13 11M-6 10L-8 14M-2 11L-3 14"
    transform={`scale(${designs[index].radius / 13} ${designs[index].height / 12})`} stroke={ink} strokeWidth="1.3"/>;
  if (kind < 2) return null;
  return <path transform={`translate(${x} ${y})`} fill={ink}
    d={kind === 2 ? 'M4 -2Q-7 0 -14 -8Q-11 2 1 4Z' : 'M1 5Q-8 4 -12 -3L-5 0L-10 -10L-1 -3L-2 -14L5 -2Z'}/>;
}

export function Eye({ index, colors, blink = false, detail = neutral }: { detail?: Detail; index: number; colors: Palette; blink?: boolean }) {
  const id = useId().replace(/:/g, '_');
  const { opening, lid, radius, height } = designs[index] ?? designs[0];
  if (blink) return <path d="M-18 3Q0 -10 17 3" fill="none" stroke={ink} strokeWidth="3.6"/>;
  const { pupil, glint, lashes } = detail;
  const narrow = index === 2 || index === 7 || index === 9 || [10,11,13,14,16,17,18,22,23,25].includes(index);
  if (index === 5 && !pupil && !glint && !lashes) return <g>
    <path d={opening} fill={colors.eyes} stroke={ink} strokeWidth="2"/>
    <ellipse cy="-2" rx="7" ry="8" fill={ink}/>
    <circle cx="-2" cy="-5" r="2.4" fill={white}/>
  </g>;
  return <g strokeLinecap="round" strokeLinejoin="round">
    <defs>
      <clipPath id={id}><path d={opening}/></clipPath>
      <linearGradient id={id + '-iris'} x2="0" y2="1">
        <stop stopColor={ink}/><stop offset=".5" stopColor={colors.eyes}/>
        <stop offset=".86" stopColor={colors.eyeLight}/><stop offset="1" stopColor={white}/>
      </linearGradient>
    </defs>
    <g clipPath={`url(#${id})`}>
      <path d={opening} fill={white}/>
      <ellipse cx="1" rx={radius} ry={height} fill={`url(#${id}-iris)`} stroke={ink} strokeWidth="1.4"/>
      <path d={lashes ? plainLids[index] : lid} fill={lashes ? 'none' : ink} stroke={ink} strokeWidth="3" opacity=".15" transform="translate(0 4)"/>
      {pupil ? <g transform={`translate(1 0) scale(${Math.min(radius / 12, 1)} ${narrow ? .55 : Math.min(height / 14, 1)})`}><Pupil kind={pupil}/></g> :
      index === 8 ? <path d="M1 8C-16 -2 -4 -10 1 -4C6 -10 18 -2 1 8" fill={white}/>
        : index === 4 ? <path d="M1 -11Q7 -1 1 10Q-5 -1 1 -11" fill={ink}/>
        : index === 6 ? <path d="M1 -11L4 -3L13 0L4 3L1 12L-2 3L-11 0L-2 -3Z" fill={white}/>
        : <ellipse cx="1" cy="-2" rx={index === 1 ? 4 : radius * .46} ry={height * .56} fill={ink}/>}
      {glint ? <g transform={`scale(${Math.min(radius / 12, 1)} ${narrow ? .62 : Math.min(height / 14, 1)})`}><Glint kind={glint}/></g> : <>
      {index === 8 ? <circle cx="-8" cy="-8" r="2" fill={white}/> :
        <ellipse cx="-5" cy={index === 7 ? -2 : index === 9 ? -4 : -7} rx="4" ry="3.1" fill={white}/>}
      <circle cx="7" cy="7" r="1.5" fill={white}/>
      {index === 6 && <path d="M-12 7L-9 10M-7 11L-5 14M10 10L12 7M6 14L8 11" stroke={white} strokeWidth="1.4"/>}
      {index === 3 && <ellipse cx="1" cy="11" rx="8" ry="3" fill={white} opacity=".7"/>}
      {index === 1 && <path d="M-4 9Q0 13 6 9" fill="none" stroke={white} strokeWidth="1.8"/>}
      </>}
    </g>
    <Lashes kind={lashes} index={index}/>
    <path d={lashes ? plainLids[index] : lid} fill={lashes ? 'none' : ink} stroke={ink} strokeWidth={lashes ? 3.3 : 1}/>
    {!lashes && index === 4 && <path d="M-16 5Q-3 20 13 10M-14 8L-17 11" stroke={ink} strokeWidth="1.3" fill="none"/>}
    {!lashes && index === 8 && <g fill={colors.eyeLight}><circle cx="-19" cy="-13" r="2.3"/><circle cx="-13" cy="-16" r="1.5"/></g>}
    {!lashes && index === 2 && <path d="M-14 9Q0 15 10 9" stroke={ink} fill="none" strokeWidth="1.4"/>}
  </g>;
}

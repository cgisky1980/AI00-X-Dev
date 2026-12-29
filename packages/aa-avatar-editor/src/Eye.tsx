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
];

const ink = '#34202b';
const white = '#fffdf9';
export function Eye({ index, colors, blink = false }: { index: number; colors: Palette; blink?: boolean }) {
  const id = useId().replace(/:/g, '_');
  const { opening, lid, radius, height } = designs[index] ?? designs[0];
  if (blink) return <path d="M-18 3Q0 -10 17 3" fill="none" stroke={ink} strokeWidth="3.6"/>;
  if (index === 5) return <g>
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
      <path d={lid} fill={ink} opacity=".15" transform="translate(0 5)"/>
      {index === 8 ? <path d="M1 8C-16 -2 -4 -10 1 -4C6 -10 18 -2 1 8" fill={white}/>
        : index === 4 ? <path d="M1 -11Q7 -1 1 10Q-5 -1 1 -11" fill={ink}/>
        : index === 6 ? <path d="M1 -11L4 -3L13 0L4 3L1 12L-2 3L-11 0L-2 -3Z" fill={white}/>
        : <ellipse cx="1" cy="-2" rx={index === 1 ? 4 : radius * .46} ry={height * .56} fill={ink}/>}
      {index === 8 ? <circle cx="-8" cy="-8" r="2" fill={white}/> :
        <ellipse cx="-5" cy={index === 7 ? -2 : index === 9 ? -4 : -7} rx="4" ry="3.1" fill={white}/>}
      <circle cx="7" cy="7" r="1.5" fill={white}/>
      {index === 6 && <path d="M-12 7L-9 10M-7 11L-5 14M10 10L12 7M6 14L8 11" stroke={white} strokeWidth="1.4"/>}
      {index === 3 && <ellipse cx="1" cy="11" rx="8" ry="3" fill={white} opacity=".7"/>}
      {index === 1 && <path d="M-4 9Q0 13 6 9" fill="none" stroke={white} strokeWidth="1.8"/>}
    </g>
    <path d={lid} fill={ink} stroke={ink} strokeWidth="1"/>
    {index === 4 && <path d="M-16 5Q-3 20 13 10M-14 8L-17 11" stroke={ink} strokeWidth="1.3" fill="none"/>}
    {index === 8 && <g fill={colors.eyeLight}><circle cx="-19" cy="-13" r="2.3"/><circle cx="-13" cy="-16" r="1.5"/></g>}
    {index === 2 && <path d="M-14 9Q0 15 10 9" stroke={ink} fill="none" strokeWidth="1.4"/>}
  </g>;
}

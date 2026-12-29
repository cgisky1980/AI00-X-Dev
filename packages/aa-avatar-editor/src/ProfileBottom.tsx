import { cut, hemPattern, longLeg } from './collection';
import { bottomViews } from './Outfits';
import type { BaseDirection } from './BaseAvatar';
import type { BaseLook, Palette } from './wardrobe';

// The waistband stays at the hip while the front hem travels with the knees.
// Both profiles use the same local coordinates before mirroring.
export function ProfileBottom({ direction, look, colors: c, sit: t }: {
  direction: BaseDirection; look: BaseLook; colors: Palette; sit: number;
}) {
  const detail = bottomViews[look.bottomId ?? 'pleats']?.[direction];
  const item = cut(look.bottomId);
  const flare = (item && item[8]>60) || look.bottomId === 'flare' || detail === 'petals';
  const pants = longLeg(look.bottomId);
  if (pants) return <g data-part="bottom">
    <path d="M-34 260H29" stroke={c.skirtTrim} strokeWidth="2"/>
    {detail === 'rivet' && <circle cx="-22" cy="268" r="2.5" fill={c.skirtTrim} stroke="none"/>}
    {detail === 'pocket' && <path d="M-30 264Q-20 275 -13 264" fill="none" stroke={c.skirtTrim} strokeWidth="2"/>}
  </g>;
  const shorts = item?.[7] === 'short' || look.bottomId === 'shorts' || detail === 'gusset';
  const skirt = !shorts;
  const front = flare ? -61 - 8*t : skirt ? -49 - 8*t : -40 - 9*t;
  const back = (flare ? 61 : skirt ? 46 : 37) * (1-t) + 27*t;
  const hem = (item ? item[9]-7 : flare ? 305 : skirt ? 291 : 286) * (1-t) + (skirt ? 288 : 284)*t;
  const top = 252;
  const lip = 260 + (skirt ? 4 : 5)*t;
  const arc = flare ? 10 - 7*t : 8 - 6*t;
  const edge = (offset: number) => `M${front + offset*.35 + (detail === 'plaid' ? 4 : 0)} ${hem-offset}
    Q${(front+back)/2} ${hem+arc-offset} ${back-offset*.35 - (detail === 'plaid' ? 4 : 0)} ${hem-offset}`;
  return <g data-part={skirt ? 'skirt' : 'bottom'}>
    <path fill={c.skirt} d={`M-35 ${top}H30
      Q${(30+back)/2+7*t} ${(top+hem)/2+10*t} ${back} ${hem}
      Q${(front+back)/2} ${hem+arc} ${front} ${hem}
      Q${front+2*(1-t)} ${lip+17*(1-t)} ${-37-(skirt ? 19 : 9)*t} ${lip}
      Q-35 ${lip-2} -35 ${top}Z`}/>
    <path d="M-34 260H29" stroke={c.skirtTrim} strokeWidth="2"/>
    {item ? <path d={hemPattern(item[0],direction)} transform={`translate(${-10*t} ${hem-10}) scale(${item[8]>60 ? .78 : .67} .8)`} fill="none" stroke={c.skirtTrim} strokeWidth="3"/> : skirt ? <>
      {detail === 'plaid' && <path d={edge(18)} stroke={c.skirtTrim} strokeWidth="5" fill="none"/>}
      {detail === 'petals' ? [-1,0,1].map(i=><path key={i} d={`M${i*21-10-10*t} 263Q${i*(34-11*t)-19-10*t} ${hem-4} ${i*(33-10*t)-10*t} ${hem-4}Q${i*(34-11*t)+19-10*t} ${hem-4} ${i*21+10-10*t} 263`} fill="none" stroke={c.skirtTrim} strokeWidth="2"/>) : [-1,0,1].map(i => <path key={i} stroke={c.skirtShade} strokeWidth="2" fill="none"
        d={`M${i*20-4} 263Q${i*24-14*t} 265 ${(front+back)/2+i*(back-front)*.29} ${hem-6}`}/>)}
      <path d={edge(5)} stroke={c.skirtTrim} fill="none" strokeWidth={flare ? 4 : 2}/>
      {detail === 'edge' && <path d="M-35 257Q-44 252 -42 264L-36 262L-39 274L-33 270Z" fill="#ffdbad" strokeWidth="1.6"/>}
    </> : <>
      {detail === 'gusset' && <g strokeWidth="1.6"><path d="M-13 265H13V278L0 282L-13 278Z" fill={c.skirtShade}/><path d="M-13 265H13V271L0 275L-13 271Z" fill={c.skirtTrim}/></g>}
      {detail === 'pocket' && <path d="M-33 275Q-16 273 -17 264" fill="none" stroke={c.skirtTrim} strokeWidth="2"/>}
      {shorts && detail !== 'gusset' && <path d={edge(6)} stroke={c.skirtTrim} strokeWidth="3" fill="none"/>}
    </>}
  </g>;
}

import type { BaseLook, Palette } from './wardrobe';

// The waistband stays at the hip while the front hem travels with the knees.
// Both profiles use the same local coordinates before mirroring.
export function ProfileBottom({ look, colors: c, sit: t }: {
  look: BaseLook; colors: Palette; sit: number;
}) {
  const flare = look.bottomId === 'flare';
  const pants = look.bottomId === 'pants';
  const shorts = look.bottomId === 'shorts';
  const skirt = !pants && !shorts;
  const front = flare ? -61 - 8*t : skirt ? -49 - 8*t : -40 - (pants ? 2 : 9)*t;
  const back = (flare ? 61 : skirt ? 46 : 37) * (1-t) + 27*t;
  const hem = (flare ? 305 : skirt ? 291 : 286) * (1-t) + (skirt ? 288 : 284)*t;
  const top = 252;
  const lip = 260 + (skirt ? 4 : 5)*t;
  const arc = flare ? 10 - 7*t : 8 - 6*t;
  const edge = (offset: number) => `M${front + offset*.35} ${hem-offset}
    Q${(front+back)/2} ${hem+arc-offset} ${back-offset*.35} ${hem-offset}`;
  return <g data-part={skirt ? 'skirt' : 'bottom'}>
    <path fill={c.skirt} d={`M-35 ${top}H30
      Q${(30+back)/2+7*t} ${(top+hem)/2+10*t} ${back} ${hem}
      Q${(front+back)/2} ${hem+arc} ${front} ${hem}
      Q${front+2*(1-t)} ${lip+17*(1-t)} ${-37-(skirt ? 19 : pants ? 4 : 9)*t} ${lip}
      Q-35 ${lip-2} -35 ${top}Z`}/>
    <path d="M-34 260H29" stroke={c.skirtTrim} strokeWidth="2"/>
    {skirt ? <>
      {[-1,0,1].map(i => <path key={i} stroke={c.skirtShade} strokeWidth="2" fill="none"
        d={`M${i*20-4} 263Q${i*24-14*t} 265 ${(front+back)/2+i*(back-front)*.29} ${hem-6}`}/>)}
      <path d={edge(5)} stroke={c.skirtTrim} fill="none" strokeWidth={flare ? 4 : 2}/>
      {flare && <path transform="translate(0 9)" d="M-27 251L-39 246L-36 258L-28 255L-26 273L-20 267L-23 255L-12 260L-12 246Z" fill="#ffdbad" strokeWidth="1.6"/>}
    </> : <>
      <path d="M-33 275Q-16 273 -17 264M26 278Q14 275 13 265" fill="none" stroke={c.skirtTrim} strokeWidth="2"/>
      {shorts && <path d={edge(6)} stroke={c.skirtTrim} strokeWidth="3" fill="none"/>}
      {pants && <path d={`M0 262Q-1 267 ${-34*t} ${hem+1}`} stroke={c.skirtTrim} strokeWidth="3" fill="none"/>}
    </>}
  </g>;
}

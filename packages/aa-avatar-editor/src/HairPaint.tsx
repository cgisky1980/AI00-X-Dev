import { useId } from 'react';
import type { Palette } from './wardrobe';

export function HairPaint({ colors: c, path, children }: {
  colors: Palette; path: string; children: React.ReactNode;
}) {
  const id = useId();
  return <>
    <defs>
      <clipPath id={id}><path d={path}/></clipPath>
      <radialGradient id={id+'base'} cx=".43" cy=".32" r=".69">
        <stop stopColor={c.hairLight}/><stop offset=".42" stopColor={c.hair}/>
        <stop offset=".83" stopColor={c.hairMid}/><stop offset="1" stopColor={c.hairShade}/>
      </radialGradient>
    </defs>
    <path d={path} fill={`url(#${id}base)`} stroke="#351e27" strokeWidth="2.6"/>
    <g clipPath={`url(#${id})`}>{children}</g>
  </>;
}

// Each pair describes the outer strands of a sweep. Interpolate within it
// so the filaments turn and converge with the hair, including in profile.
type Curve = [number, number, number, number, number, number, number, number];
function Silk({ colors: c, from, to, shine = 45 }: {
  colors: Palette; from: Curve; to: Curve; shine?: number;
}) {
  const lines = Array.from({ length: 32 }, (_, i) => {
    const t = (i + .28 * Math.sin(i * 7)) / 31;
    const p = from.map((v, j) => (v + (to[j] - v) * t).toFixed(1));
    return 'M' + p.slice(0,2).join(' ') + 'C' + p.slice(2).join(' ');
  });
  const surface = lines[0] + 'L' + to.slice(6).join(' ') + 'C' +
    [...to.slice(4,6), ...to.slice(2,4), ...to.slice(0,2)].join(' ') + 'Z';
  const id = useId();
  return <g fill="none" strokeLinecap="round">
    <defs>
      <linearGradient id={id} x1="0" y1="0" x2=".25" y2="1">
        <stop stopColor={c.hairMid}/><stop offset=".43" stopColor={c.hairLight}/>
        <stop offset=".73" stopColor={c.hair}/><stop offset="1" stopColor={c.hairShade}/>
      </linearGradient>
    </defs>
    <path d={surface} fill={`url(#${id})`}/>
    {lines.map((d, i) => <path key={i} d={d}
      stroke={i % 5 < 2 ? c.hairShade : i % 3 ? c.hairLight : c.hairGlint}
      strokeWidth={[1.55,.6,.42,.36,.85,.48,.32][i % 7]}
      opacity={[.32,.53,.41,.18,.33][i % 5]}/>)}
    {lines.slice(6,26).map((d,i) => <path key={i} d={d} pathLength="100"
      stroke={c.hairGlint} strokeWidth={i % 3 ? 1.6 : .75}
      strokeDasharray={`${2 + (i*7)%6} 100`} strokeDashoffset={-(shine + 4*Math.sin(i*.29) + 1.4*Math.cos(i*4))}
      opacity={[.24,.74,.54,.33,.05,.52,.61][i%7]}/>)}
  </g>;
}

function Knot({ colors: c }: { colors: Palette }) {
  return <>
    <path d="M-46 24C-68 -14 -11 -46 28 -31C56 -22 38 5 26 4C53 -18 -28 -29 -22 21Z"
      fill={c.hairMid} stroke="#351e27" strokeWidth="2"/>
    <Silk colors={c} from={[-46,24,-68,-14,-11,-46,28,-31]} to={[-22,21,-28,-20,5,-20,32,-15]} shine={31}/>
    <path d="M-9 -28Q33 -43 42 -18Q33 -32 -9 -28M2 -27Q37 -37 43 -13Q34 -30 2 -27" fill={c.hairLight} opacity=".8"/>
    <HairPaint colors={c} path="M-44 24C-49 -11 49 -40 50 0Q52 23 16 39Z">
      <Silk colors={c} from={[-47,23,-42,-12,45,-37,51,-1]} to={[-29,31,8,-2,62,5,39,21]} shine={52}/>
      <Silk colors={c} from={[-44,27,-17,-3,35,18,51,-5]} to={[-35,41,10,42,49,35,52,3]} shine={63}/>
    </HairPaint>
    <path d="M-50 14C-66 -20 2 -50 34 -29M-37 10Q-10 -15 27 -16" fill="none" stroke={c.hairShade} strokeWidth=".7"/>
  </>;
}

function Blossom({ transform }: { transform: string }) {
  return <g transform={transform} stroke="#754339" strokeWidth="1">
    {[0,72,144,216,288].map(angle => <g key={angle} transform={`rotate(${angle})`}>
      <path d="M0 0C-11 -9 -4 -15 0 -12C4 -16 10 -8 0 0Z" fill="#efb8ad"/>
      <path d="M0 -1L-1 -8L1 -5" fill="none" stroke="#fff0dc"/>
    </g>)}
    <circle r="3.4" fill="#f9d38b"/>
  </g>;
}

export function Updo({ colors, side, back }: { colors: Palette; side: boolean; back: boolean }) {
  const x = side ? 36 : 0;
  return <>
    <g transform={`translate(${x} 9)`}>
      <Knot colors={colors}/>
    </g>
    <HairPaint colors={colors} path={side
      ? 'M-88 95C-109 38 -51 -5 -4 6C55 -2 101 38 90 105Q88 152 34 165L7 134L-7 110Q-24 124 -25 141Q-39 96 -48 76Q-64 92 -88 95Z'
      : back ? 'M-87 108C-108 -36 105 -35 87 108C80 183 -77 183 -87 108Z'
      : 'M-81 121C-95 94 -96 57 -77 41Q-51 -2 -9 10C36 -9 111 26 81 121Q75 91 55 85C28 79 23 49 1 58Q-14 54 -36 74Q-49 84 -64 82Q-78 94 -81 121Z'}>
      {side ? <>
        <Silk colors={colors} from={[19,165,126,152,106,13,14,1]} to={[-18,122,26,80,46,32,5,0]} shine={51}/>
        <Silk colors={colors} from={[-25,148,-43,81,80,58,10,1]} to={[-74,78,-95,40,-15,30,-16,-4]} shine={42}/>
        <Silk colors={colors} from={[-12,4,-67,-5,-110,53,-89,97]} to={[-8,8,-5,62,-77,106,-96,93]} shine={54}/>
      </> : back ? <>
        {[-1,1].map(sign => <g key={sign} transform={`scale(${sign} 1)`}>
          <Silk colors={colors} from={[0,7,-120,6,-107,145,-26,163]} to={[4,3,-10,42,-3,102,12,179]} shine={43}/>
        </g>)}
        <Silk colors={colors} from={[-91,98,-68,166,65,122,88,89]} to={[-80,133,-33,198,53,170,79,126]} shine={36}/>
      </> : <>
        <Silk colors={colors} from={[-86,119,-102,36,-51,-6,0,8]} to={[-64,83,-42,78,-20,26,5,4]} shine={32}/>
        <Silk colors={colors} from={[83,126,110,34,54,-7,-10,7]} to={[60,93,27,73,21,20,-13,4]} shine={38}/>
        <Silk colors={colors} from={[-9,7,-36,16,-84,16,-93,81]} to={[3,60,-22,54,-33,106,-89,71]} shine={47}/>
        <Silk colors={colors} from={[-9,7,25,-9,74,35,92,67]} to={[2,60,33,46,28,103,87,83]} shine={53}/>
        <path d="M-8 10Q-12 36 2 58Q-8 36 -8 10M2 58Q19 35 43 56Q19 38 2 58M0 55Q-15 41 -38 58Q-14 44 0 55" fill={colors.hairShade} opacity=".6"/>
      </>}
    </HairPaint>
    {!back && !side && [-1,1].map(sign => <path key={sign} transform={`scale(${sign} 1)`}
      d="M63 82Q81 103 72 124Q66 137 75 143Q68 136 76 124Q85 104 63 82" fill={colors.hairShade}/>)}
    <g transform={side ? 'translate(28 26)' : back ? 'translate(50 27)' : 'translate(-50 27)'}>
      <path d="M-13 0Q-28 -1 -32 11Q-20 11 -13 0M-5 -6Q-18 -26 -24 -22Q-21 -10 -5 -6" fill="#a6a579" stroke="#543d32"/>
      <Blossom transform="translate(-13 5) scale(.72)"/>
      <Blossom transform="rotate(23)"/>
      <Blossom transform="translate(14 -5) scale(.54)"/>
    </g>
  </>;
}

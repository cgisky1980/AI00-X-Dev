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

// Soft pools of reflected light, with just a few tapered strokes at the turns.
function Wash({ colors, side, back, id }: { colors: Palette; side: boolean; back: boolean; id: string }) {
  const light = `url(#${id})`;
  return <>
    <defs>
      <pattern id={id+'paper'} width="63" height="59" patternUnits="userSpaceOnUse">
        <filter id={id+'grain'} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency=".38" numOctaves="3" stitchTiles="stitch"/>
          <feColorMatrix type="saturate" values="0"/>
        </filter>
        <rect width="63" height="59" filter={`url(#${id}grain)`}/>
      </pattern>
      <radialGradient id={id}>
        <stop stopColor={colors.hairGlint} stopOpacity=".39"/>
        <stop offset=".48" stopColor={colors.hairLight} stopOpacity=".5"/>
        <stop offset="1" stopColor={colors.hairLight} stopOpacity="0"/>
      </radialGradient>
    </defs>
    <g fill={light}>
      {side ? <>
        <ellipse rx="49" ry="21" transform="translate(-60 52) rotate(-43)"/>
        <ellipse rx="57" ry="25" transform="translate(40 85) rotate(-56)"/>
      </> : back ? <>
        <ellipse rx="78" ry="33" transform="translate(-9 64) rotate(9)"/>
        <ellipse rx="35" ry="20" transform="translate(45 125) rotate(-30)"/>
      </> : <>
        <ellipse rx="39" ry="25" transform="translate(-49 52) rotate(-32)"/>
        <ellipse rx="46" ry="21" transform="translate(47 47) rotate(37)"/>
        <ellipse rx="13" ry="23" transform="translate(79 84) rotate(17)"/>
      </>}
    </g>
    <g fill={colors.hairShade}>
      {side ? <>
        <path opacity=".46" d="M-95 93C-42 69 -30 29 1 9Q-31 56 -42 81L-89 112ZM-31 137C-25 57 38 76 22 5C50 74 -10 92 -31 137M11 154Q99 117 79 47Q114 131 23 171Z"/>
        <path d="M-79 85Q-41 66 -32 39Q-43 68 -79 85M-31 113C-23 81 21 74 20 40C24 73 -24 86 -31 113M9 124Q71 73 48 36Q75 73 9 124M-86 64Q-76 33 -39 21Q-71 33 -86 64"/>
      </> : back ? <>
        <path opacity=".56" d="M-91 95C-36 163 78 113 89 75Q48 151 -57 138L-89 125ZM-53 27Q-14 36 28 5Q-10 51 -53 27"/>
        <path d="M-51 130Q17 146 72 98Q24 148 -51 130M-82 85Q-63 127 -22 130Q-66 124 -82 85M3 12Q-42 61 -21 114Q-45 64 3 12M21 19Q75 52 51 104Q71 54 21 19M-66 95Q-70 46 -36 30Q-68 49 -66 95"/>
      </> : <>
        <path opacity=".48" d="M-96 65Q-59 93 -9 54Q-56 97 -82 88L-90 109ZM-7 8Q-26 41 2 59Q-7 25 10 10ZM18 51C49 66 54 92 97 68L90 123Q79 94 47 85Z"/>
        <path d="M-9 10Q-20 33 2 58Q-17 31 -9 10M-3 52C-31 39 -43 92 -87 71C-40 89 -36 40 -3 52M-72 65Q-39 65 -29 42Q-43 64 -72 65M-13 27Q-41 10 -67 43Q-42 13 -13 27M1 58C15 18 55 79 81 68C49 73 18 23 1 58M-2 41Q15 8 50 33Q16 6 -2 41M53 75Q68 83 86 76Q68 85 53 75M66 38Q83 53 86 69Q81 49 66 38"/>
      </>}
    </g>
    <path fill={colors.hairShade} opacity=".64" d={side
      ? 'M-77 79Q-48 67 -26 33Q-46 68 -77 79M-33 103Q-25 80 -8 70Q-27 85 -33 103M21 142Q74 112 74 70Q79 111 21 142M54 58Q47 28 32 22Q51 27 54 58'
      : back ? 'M-10 13Q-86 47 -62 114Q-82 50 -10 13M7 17Q48 32 45 89Q52 37 7 17M21 27Q66 35 68 88Q64 39 21 27M-13 109Q-27 76 -12 49Q-30 74 -13 109M-43 145Q-8 164 34 140Q-10 162 -43 145M-78 89Q-77 113 -48 126Q-76 116 -78 89'
      : 'M-3 55Q-21 30 -39 55Q-18 28 -3 55M-75 72Q-51 74 -31 54Q-50 76 -75 72M-21 15Q-9 18 -8 44Q-11 20 -21 15M3 48Q10 22 41 34Q10 19 3 48M33 54Q60 82 87 68Q65 84 33 54M68 88Q77 92 79 104Q80 95 68 88'}/>
    <rect x="-100" width="200" height="180" fill={`url(#${id}paper)`} opacity=".115"/>
    <path fill={colors.hairGlint} opacity=".27" d={side
      ? 'M-76 57Q-66 48 -55 33Q-60 45 -76 57M29 98Q49 80 55 63Q50 84 29 98'
      : back ? 'M-54 47Q-59 64 -52 83Q-63 61 -54 47M35 136Q54 129 67 112Q57 130 35 136'
      : 'M-60 57Q-46 51 -38 42Q-47 55 -60 57M-50 58L-41 52L-44 56ZM34 37Q56 45 62 56Q47 41 34 37M52 43L58 47L61 51Z'}/>
  </>;
}

function Knot({ colors: c, id }: { colors: Palette; id: string }) {
  return <>
    <HairPaint colors={c} path="M-45 22C-69 0 -38 -32 -7 -30C21 -38 48 -20 39 -4Q56 9 41 26Z">
      <path d="M-48 20Q-49 -16 -2 -23Q-31 -15 -33 5Q-5 -23 42 -8Q9 -9 -28 24ZM7 -30Q27 -25 30 -12Q29 -29 7 -30" fill={c.hairShade} opacity=".65"/>
      <path d="M-43 7Q-41 -13 -15 -21Q-39 -11 -43 7M-30 13Q0 -16 36 -6Q3 -19 -30 13M-4 -28Q17 -28 23 -16Q18 -30 -4 -28" fill={c.hairShade}/>
      <path d="M-37 -11Q-26 -23 -13 -22Q-25 -19 -37 -11M-8 5Q4 -4 24 -2Q9 -1 -8 5" fill={c.hairGlint} opacity=".36"/>
      <rect x="-60" y="-40" width="120" height="70" fill={`url(#${id}paper)`} opacity=".115"/>
    </HairPaint>
    <path d="M-52 11Q-57 -15 -26 -27M-7 -29Q24 -42 39 -19" fill="none" stroke={c.hairShade} strokeWidth=".75"/>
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

export function Updo({ colors, side, back, mirrored }: { mirrored?: boolean; colors: Palette; side: boolean; back: boolean }) {
  const id = useId();
  const x = side ? 36 : 0;
  return <>
    <g transform={`translate(${x} 9)`}>
      <Knot id={id} colors={colors}/>
    </g>
    <HairPaint colors={colors} path={side
      ? 'M-88 95C-109 38 -51 -5 -4 6C55 -2 101 38 90 105Q88 152 34 165L7 134L-7 110Q-24 124 -25 141Q-39 96 -48 76Q-64 92 -88 95Z'
      : back ? 'M-87 108C-108 -36 105 -35 87 108C80 183 -77 183 -87 108Z'
      : 'M-81 121C-95 94 -96 57 -77 41Q-51 -2 -9 10C36 -9 111 26 81 121Q75 91 55 85C28 79 23 49 1 58Q-14 54 -36 74Q-49 84 -64 82Q-78 94 -81 121Z'}>
      <Wash id={id} colors={colors} side={side} back={back}/>
    </HairPaint>
    {!back && !side && <path fill={colors.hairShade} d="M-63 78C-95 96 -59 131 -79 160C-64 131 -99 96 -63 78M53 79C89 90 59 138 79 148C64 134 93 90 53 79M-43 75Q-60 92 -69 84Q-59 90 -43 75M17 57Q36 84 56 83Q37 85 17 57"/>}
    {side && <path fill={colors.hairShade} d="M-37 69C-50 103 -15 128 -36 169C-18 127 -53 106 -37 69"/>}
    {/* The pin sits at the right base of the knot, hidden in the far profile. */}
    {(!side || mirrored) && <g data-part="flower-pin" transform={side
      ? 'translate(30 12) rotate(13) scale(.88)'
      : back ? 'translate(33 13) scale(-.78 .84) rotate(-15)' : 'translate(-33 13) rotate(-15) scale(.84)'}>
      <path d="M-13 0Q-28 -1 -32 11Q-20 11 -13 0M-5 -6Q-18 -26 -24 -22Q-21 -10 -5 -6" fill="#a6a579" stroke="#543d32"/>
      <Blossom transform="translate(-13 5) scale(.72)"/>
      <Blossom transform="rotate(23)"/>
      <Blossom transform="translate(14 -5) scale(.54)"/>
    </g>}
  </>;
}

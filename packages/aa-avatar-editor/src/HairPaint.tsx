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

// Local coordinates follow a swept lock from its part to its tapered tip.
function Roll({ colors: c, transform }: { colors: Palette; transform: string }) {
  const id = useId();
  return <g transform={transform}>
    <defs>
      <radialGradient id={id} cx=".46" cy=".37" r=".6">
        <stop stopColor={c.hairLight}/><stop offset=".54" stopColor={c.hair}/>
        <stop offset=".86" stopColor={c.hairMid}/><stop offset="1" stopColor={c.hairShade}/>
      </radialGradient>
    </defs>
    <path d="M0 1C-5 -37 -64 -42 -84 5C-66 34 -18 29 0 1Z" fill={`url(#${id})`} stroke={c.hairShade} strokeWidth="1.6"/>
    <path d="M-1 1C-29 20 -61 21 -84 5Q-58 40 -1 1M-4 -4Q-37 -48 -76 -4Q-37 -40 -4 -4" fill={c.hairShade} opacity=".72"/>
    <path d="M-3 1Q-43 -14 -76 5M-7 -5Q-39 -27 -71 -5M-4 3Q-45 22 -75 7M-18 -20Q-42 -31 -64 -12M-4 1L-24 4" fill="none" stroke={c.hairShade} strokeWidth=".85" opacity=".8"/>
    <path d="M-12 -6Q-43 -28 -69 -5Q-39 -24 -12 -6M-9 5Q-42 23 -70 8Q-42 20 -9 5" fill={c.hairLight}/>
    <path d="M-56 -5L-52 -10L-52 -8L-46 -13L-48 -10L-42 -12L-37 -10L-39 -7L-35 -6L-44 -6L-49 -3L-48 -6ZM-33 -10L-28 -8L-29 -6L-33 -7ZM-55 8L-45 9L-49 10Z" fill={c.hairGlint} opacity=".72"/>
  </g>;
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
      <Roll colors={colors} transform="translate(41 -9) rotate(5)"/>
      <Roll colors={colors} transform="translate(-43 1) scale(-1 1) rotate(11)"/>
      <Roll colors={colors} transform="translate(42 10) rotate(-9)"/>
    </g>
    <HairPaint colors={colors} path={side
      ? 'M-89 90C-101 22 -13 -19 49 18C112 52 98 166 31 165L7 134L-7 110Q-24 124 -25 141Q-39 96 -47 77Q-69 94 -89 90Z'
      : back ? 'M-87 108C-108 -36 105 -35 87 108C80 183 -77 183 -87 108Z'
      : 'M-81 121C-121 -37 119 -37 81 121Q77 94 60 85Q21 83 1 62Q-31 83 -57 82Q-76 91 -81 121Z'}>
      {side ? <>
        <Roll colors={colors} transform="translate(78 52) rotate(-52) scale(1.35 1.4)"/>
        <Roll colors={colors} transform="translate(36 26) rotate(-59) scale(1.32 1.2)"/>
        <Roll colors={colors} transform="translate(12 21) rotate(-33) scale(1.55 1.3)"/>
      </> : [-1,1].map(sign => <g key={sign} transform={`scale(${sign} 1)`}>
        {back && <Roll colors={colors} transform="translate(7 152) rotate(39) scale(1.4 1.6)"/>}
        <Roll colors={colors} transform="translate(3 78) rotate(-16) scale(1.23 1.1)"/>
        <Roll colors={colors} transform="translate(2 53) rotate(-17) scale(1.16 1.1)"/>
        <Roll colors={colors} transform={sign === 1 ? 'translate(3 55) rotate(10) scale(1.09 1.14)' : 'translate(-2 56) rotate(-5) scale(.99 1.16)'}/>
      </g>)}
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

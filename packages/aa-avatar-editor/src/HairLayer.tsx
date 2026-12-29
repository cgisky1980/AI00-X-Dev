import { BackHair, Behind, Fringe, SideHair } from './ChestnutBob';
import { cuts, fringes, type HairStyle } from './hair';
import type { Palette } from './wardrobe';

type Layer = 'behind' | 'front' | 'back' | 'side' | 'profileBack';
interface Props {
  style: HairStyle;
  colors: Palette;
  layer: Layer;
  swing?: number;
}

const outline = '#351e27';
const crown = {
  close: 'Q-91 41 -46 21Q-10 2 37 15Q92 31 87 107',
  texture: 'L-98 78L-85 79L-91 48L-77 52Q-53 6 -10 15L13 2L11 11Q61 9 80 52L93 43L88 72L98 78L87 107',
  spike: 'L-105 70L-84 72L-99 35L-65 49L-74 11L-30 31L-28 -5L2 15L32 -7L35 17L78 4L68 34L100 29L85 63L104 68L87 107',
  puff: 'Q-114 90 -98 65Q-110 36 -75 30Q-70 2 -38 8Q-10 -11 12 5Q40 -6 57 14Q91 8 91 44Q115 51 98 80Q106 98 87 107',
  smooth: 'C-99 40 -54 7 1 8C54 6 98 42 87 107',
};

const frontCrown = {
  close: 'Q92 31 37 15Q-10 2 -46 21Q-91 41 -87 107',
  texture: 'L98 78L88 72L93 43L80 52Q61 9 11 11L13 2L-10 15Q-53 6 -77 52L-91 48L-85 79L-98 78L-87 107',
  spike: 'L104 68L85 63L100 29L68 34L78 4L35 17L32 -7L2 15L-28 -5L-30 31L-74 11L-65 49L-99 35L-84 72L-105 70L-87 107',
  puff: 'Q106 98 98 80Q115 51 91 44Q91 8 57 14Q40 -6 12 5Q-10 -11 -38 8Q-70 2 -75 30Q-110 36 -98 65Q-114 90 -87 107',
  smooth: 'C98 42 54 6 1 8C-54 7 -99 40 -87 107',
};

function Cap({ style, colors, layer }: Props) {
  const { cut, fringe } = style;
  const h = cuts[cut];
  const kind = cut === 'close' || cut === 'texture' || cut === 'spike' || cut === 'puff' ? cut : 'smooth';
  const top = crown[kind];
  let ends = `Q92 ${h} 35 ${h}L42 ${h-8}Q0 ${h+8} -45 ${h-4}Q-89 ${h-3} -87 107`;
  if (cut === 'texture' || cut === 'spike') ends = 'L94 146L74 135L68 165L51 150Q0 171 -51 150L-70 165L-73 132L-92 146L-87 107';
  if (cut === 'flip') ends = 'Q80 167 112 175Q104 195 64 189Q21 205 -56 191Q-96 200 -112 175Q-82 165 -87 107';
  if (cut === 'bell') ends = 'C93 166 121 214 50 201Q0 215 -50 201C-121 214 -93 166 -87 107';
  if (cut === 'long' || cut === 'shoulder') ends = `L95 ${h-7}L79 ${h-20}L75 ${h-3}Q0 ${h+9} -70 ${h-2}L-74 ${h-24}L-95 ${h-5}Z`;
  if (cut === 'lob') ends = 'Q98 199 73 244L68 222Q43 249 0 236Q-59 253 -85 226L-84 242Q-102 205 -87 107';
  if (cut === 'wave' || cut === 'cascade' || cut === 'curls') {
    const wide = cut === 'cascade' ? 143 : 118;
    ends = `C76 159 ${wide} 164 99 ${h-40}Q86 ${h-12} 117 ${h-25}Q106 ${h+8} 67 ${h-5}Q51 ${h+14} 0 ${h-1}Q-46 ${h+11} -64 ${h-6}Q-108 ${h+9} -117 ${h-26}Q-82 ${h-10} -98 ${h-40}C-${wide} 161 -73 167 -87 107`;
  }
  const front = layer === 'front';
  const side = layer === 'side';
  const bang = {
    crop: 'L-57 68L-65 73L-87 65', blunt: 'L-53 81L-56 67L-60 83L-91 83',
    spikes: 'L-51 60L-57 84L-67 68L-99 93L-84 54', jagged: 'L-57 51L-61 80L-78 67L-93 76',
    curtain: 'Q-62 70 -54 45Q-82 69 -88 96', arch: 'Q-76 37 -89 104',
    heart: 'Q-47 55 -68 65Q-86 71 -89 95', airy: 'L-51 58L-58 89L-64 60L-72 83L-80 65L-90 91',
    curl: 'Q-60 86 -57 66C-88 67 -65 87 -59 76Q-68 99 -91 77',
    crescent: 'Q-62 92 -94 83L-75 79L-97 58',
    cloud: 'Q-55 90 -65 75Q-78 93 -92 77', split: 'L-53 88L-63 72L-79 90L-92 70',
    hook: 'C-74 96 -78 65 -64 63Q-71 82 -48 64Q-80 57 -93 83',
    scallop: 'Q-48 86 -60 77Q-81 93 -92 73', v: 'L-52 68L-72 94L-95 61',
    sweep: 'Q-59 95 -95 94Q-82 86 -79 80L-92 82',
  }[fringe];
  const path = front ? `M-76 122${fringes[fringe]}L87 107${frontCrown[kind]}Z`
    : side ? `M-84 70${top}Q87 141 59 154Q41 157 26 153L5 127L0 110Q-15 111 -31 142Q-40 119 -38 78${bang}Q-90 68 -84 70Z`
    : `M-87 107${top}${ends}Z`;
  return <g>
    <path d={path} fill={layer === 'behind' ? colors.hairShade : colors.hair} stroke={outline} strokeWidth="3.4"/>
    {layer !== 'behind' && <>
      <path d="M-70 57Q-48 21 -4 19Q-49 30 -70 57M17 20Q56 21 74 68Q50 32 17 20" fill={colors.hairLight}/>
      <path d="M-65 51L-54 41M-48 37L-45 35M40 32L54 43" stroke={colors.hairGlint} fill="none" strokeWidth="2.6"/>
      <path d={side ? 'M55 35Q79 58 78 93' : 'M-75 69Q-74 58 -65 48M55 35Q79 58 78 93'} stroke={colors.hairShade} fill="none" strokeWidth="1.7"/>
      {side && <path d="M-35 90Q-27 96 -30 126M31 54Q54 110 33 141" stroke={colors.hairShade} fill="none" strokeWidth="1.7"/>}
      {layer === 'back' && [-1,1].map(sign => <g key={sign} transform={`scale(${sign} 1)`}>
        <path d={`M18 67Q13 ${h-28} 36 ${h-10}M52 84Q78 ${h-25} 48 ${h-13}M72 85Q90 ${h-42} 72 ${h-26}`} stroke={colors.hairShade} strokeWidth="2" fill="none"/>
        <path d={`M34 ${h-11}Q69 ${h-33} 62 ${h-65}Q74 ${h-20} 34 ${h-11}`} fill={colors.hairLight}/>
      </g>)}
    </>}
  </g>;
}

function Locks({ style, colors, layer, swing = 0 }: Props) {
  const { cut } = style;
  const side = layer === 'side' || layer === 'profileBack';
  const rear = layer === 'back';
  const length = cuts[cut];
  const bun = ['bun','buns','knots'].includes(cut);
  const braid = ['braid','plaits','loop'].includes(cut);
  const tied = ['high','low','twins','bunches','ribbons','fountain'].includes(cut);
  const single = ['bun','high','low','fountain','braid'].includes(cut);
  const low = ['low','ribbons','plaits','loop','knots'].includes(cut);
  const y = low ? 138 : bun ? 19 : cut === 'fountain' ? 44 : 72;
  const x = side ? (single ? 76 : 50) : single ? (bun ? 22 : rear ? 0 : cut === 'braid' ? 61 : 37) : 81;
  const extent = cut === 'bunches' ? 92 : low ? 123 : 178;
  const pair = side || single ? [1] : [-1,1];
  if (!bun && !braid && !tied) {
    if (layer === 'profileBack' && length < 180) return null;
    if (layer === 'profileBack') return <g transform={`rotate(${swing} 54 120)`}>
      <path d={cut === 'curls' || cut === 'wave' || cut === 'cascade' ? `M11 101L83 76C77 150 137 159 99 ${length-54}Q76 ${length-16} 119 ${length-25}Q89 ${length+10} 17 ${length-5}L0 160Z` : `M10 101L83 76Q96 ${length-32} ${cut === 'flip' ? 121 : 98} ${length-13}Q59 ${length+7} -15 ${length-3}Q5 ${length-26} 10 101Z`} fill={colors.hair} stroke={outline} strokeWidth="3"/>
      <path d={`M59 118Q83 ${length-24} 34 ${length-13}Q65 ${length-30} 59 118`} fill={colors.hairShade}/>
    </g>;
    if (layer !== 'front' || length < 188) return null;
    const tip = length - 8;
    return <>{[-1,1].map(sign => <g key={sign} transform={`scale(${sign} 1)`}>
      <path d={cut === 'curls' || cut === 'wave'
        ? 'M66 84C101 94 70 145 88 163C116 191 56 207 85 221Q59 231 58 205C59 179 95 191 71 157Q54 121 66 84Z'
        : `M66 82Q97 92 83 136Q76 ${tip-18} ${cut === 'flip' ? 109 : 61} ${tip}Q67 157 65 132Z`}
        fill={colors.hair} stroke={outline} strokeWidth="2.6"/>
      <path d="M79 103Q83 120 74 141Q77 117 79 103" fill={colors.hairLight}/>
    </g>)}</>;
  }
  if (layer === 'front') return null;
  return <>{pair.map(sign => (
    <g key={sign} transform={`scale(${sign} 1) translate(${x} ${y}) rotate(${swing * sign + (side ? -6 : cut === 'braid' && !rear ? -12 : 0)})`}
      stroke={outline} strokeWidth="3" fill={colors.hair}>
      {bun ? <>
        <circle cx={single ? -22 : 0} cy={single ? 7 : 0} r={single ? 38 : 29}/>
        <path d="M-18 15Q-32 -13 -2 -21Q19 -19 15 1Q9 16 -5 7" fill="none" stroke={colors.hairShade}/>
        <path d="M-14 -14Q-8 -20 2 -19" fill="none" stroke={colors.hairGlint}/>
      </> : braid ? <>
        {Array.from({ length: cut === 'braid' ? 8 : 5 }, (_, i) =>
          <g key={i} transform={`translate(${cut === 'loop' ? 25*Math.sin(i*1.15) : 6*Math.sin(i*.65)} ${i*19}) scale(${i%2 ? -1 : 1} 1)`}>
            <path d="M-11 -6Q19 -10 14 10L-2 27Q-26 4 -11 -6Z"/>
            <path d="M-10 0L3 13" stroke={colors.hairLight}/>
          </g>)}
        <g transform={`translate(${cut === 'loop' ? -24 : -3} ${cut === 'braid' ? 152 : 96})`}>
          <path d="M-7 0L-14 28L0 23L9 28L7 0Z"/>
          <rect x="-10" width="20" height="8" rx="4" fill={colors.hairGlint}/>
        </g>
      </> : <g transform={`scale(${single ? 1.06 : 1} ${extent / 166})`}>
        <path d={cut === 'fountain' ? 'M-8 1Q35 -66 67 9L48 1Q78 66 35 127L29 108Q-8 145 5 161Q-20 143 3 70Q17 12 -8 1Z'
          : 'M-6 0C57 -26 45 59 47 112Q51 150 69 135Q61 165 30 153L36 166Q-6 149 1 92Q8 29 -6 0Z'}/>
        <path d="M9 15Q37 33 21 102Q17 52 9 15" fill={colors.hairLight} stroke="none"/>
        <path d="M35 50Q24 117 39 134" fill="none" stroke={colors.hairShade}/>
        <ellipse rx="10" ry="12" fill={colors.hairGlint}/>
      </g>}
    </g>
  ))}</>;
}

export function Hair(props: Props) {
  const { colors, layer, style } = props;
  if (style.id === 'chestnut') {
    if (layer === 'front') return <Fringe colors={colors}/>;
    if (layer === 'back') return <BackHair colors={colors}/>;
    if (layer === 'side') return <SideHair colors={colors}/>;
    return layer === 'behind' ? <Behind colors={colors}/> : null;
  }
  if (layer === 'profileBack') return <Locks {...props}/>;
  if (layer === 'behind') return <><Locks {...props}/><Cap {...props}/></>;
  return <><Cap {...props}/>{layer !== 'side' && <Locks {...props}/>}</>;
}

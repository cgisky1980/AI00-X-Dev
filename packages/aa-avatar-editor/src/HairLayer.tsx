import { HairPaint, Updo } from './HairPaint';
import { longHair } from './longHair';
import { shortHair, shortCrown } from './shortHair';
import { BackHair, Behind, Fringe, SideHair } from './ChestnutBob';
import { cuts, fringes, type Cut, type HairStyle } from './hair';
import type { Palette } from './wardrobe';

type Layer = 'behind' | 'front' | 'back' | 'side' | 'profileBack';
interface Props {
  style: HairStyle;
  colors: Palette;
  layer: Layer;
  swing?: number;
  mirrored?: boolean;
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

// Continue directly from the crown (87,107) to the root of the ear.
// Long locks leave the near shoulder clear and bend only below the nape.
function profileNape(cut: Cut, swing: number) {
  const tip = cuts[cut];
  const drift = swing * 1.6;
  switch (cut) {
    case 'close': return 'C86 135 62 156 29 159Q19 147 6 135';
    case 'texture':
    case 'spike': return 'Q89 131 96 140L79 135L78 154L66 148L55 166L50 157Q38 165 26 166Q23 149 6 135';
    case 'puff': return 'Q98 134 76 142Q71 163 50 158Q22 176 6 135';
    case 'bob': return 'C87 156 74 186 22 188Q32 182 34 174Q16 188 -9 182Q10 166 6 135';
    case 'bell': return 'C87 146 110 197 54 204Q68 196 67 186Q46 212 11 197Q23 189 18 166Q11 177 -4 177Q12 154 6 135';
    case 'flip': return 'C86 153 91 175 119 171Q103 197 69 190L77 199Q33 198 17 169Q13 180 -6 182Q12 162 6 135';
    case 'lob':
    case 'shoulder':
    case 'long':
      return `C87 155 ${91+drift} ${tip-38} ${106+drift} ${tip-16}
        Q${94+drift} ${tip-11} ${82+drift} ${tip-24}
        Q${84+drift} ${tip-11} ${90+drift} ${tip-5}
        Q${60+drift} ${tip+4} 33 ${tip-4}
        Q44 ${tip-26} 25 168Q17 177 5 180Q16 159 6 135`;
    case 'wave':
    case 'cascade':
    case 'curls':
      return `C85 153 130 168 ${99+drift} ${tip-61}
        C${83+drift} ${tip-36} ${91+drift} ${tip-14} ${120+drift} ${tip-27}
        Q${101+drift} ${tip+4} 68 ${tip-10}Q53 ${tip+4} 29 ${tip-6}
        C65 ${tip-46} 14 209 22 166Q16 181 1 179Q16 160 6 135`;
    default: return 'C87 140 62 161 26 163Q24 149 6 135';
  }
}

// Connect the crown and fringe along one continuous edge, without a seam at the temple.
function temple(cut: Cut, sign: number, swing: number) {
  const length = cuts[cut];
  if (length < 180) return sign < 0 ? 'L-76 122' : 'L87 107';
  const tip = length - (cut === 'bob' ? 19 : 12);
  const x = sign * (cut === 'flip' ? 112 : cut === 'bob' ? 52 : 72) + swing;
  if (cut === 'wave' || cut === 'curls' || cut === 'cascade') {
    return sign < 0
      ? `C-82 158 -114 153 -91 193Q-70 218 ${x-17} ${tip}C-35 ${tip-15} -92 181 -76 154Q-70 140 -76 122`
      : `Q70 140 76 154C92 181 35 ${tip-15} ${x+17} ${tip}Q70 218 91 193C114 153 82 158 87 107`;
  }
  if (cut === 'flip') return sign < 0
    ? `Q-87 166 ${x} 177Q-76 179 -76 122`
    : `Q76 179 ${x} 177Q87 166 87 107`;
  return sign < 0
    ? `C-84 146 ${x-31} ${tip-24} ${x} ${tip}Q-80 ${tip-40} -76 122`
    : `Q80 ${tip-40} ${x} ${tip}C${x+31} ${tip-24} 84 146 87 107`;
}

// The paths below use absolute x/y pairs. Keep roots fixed and bend the tips.
function bend(path: string, start: number, length: number, amount: number) {
  if (!amount) return path;
  return path.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_, x, y) => {
    const weight = Math.min(1, Math.max(0, (+y - start) / length));
    return `${+x + amount * weight ** 2} ${y}`;
  });
}

function Cap({ style, colors, layer, swing = 0 }: Props) {
  const { cut, fringe } = style;
  const h = cuts[cut];
  const drift = swing * Math.max(0, h - 155) / 80;
  const kind = cut === 'close' || cut === 'texture' || cut === 'spike' || cut === 'puff' ? cut : 'smooth';
  const custom = shortCrown(style.id, false);
  const top = custom ?? crown[kind];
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
    crop: 'L-57 68L-65 73L-87 65', blunt: 'Q-47 81 -54 80L-56 70L-60 81Q-74 84 -88 80',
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
  const profileTop = {
    smooth: 'M-86 67C-76 25 -41 7 0 8C58 8 94 46 87 107',
    close: 'M-87 65C-73 24 -45 12 0 12C52 10 92 45 87 107',
    spike: 'M-82 62L-97 36L-63 48L-69 14L-33 30L-24 -4L4 16L32 -7L35 17L78 4L68 34L100 29L85 63L104 68L87 107',
    texture: 'M-86 65L-91 48L-77 52Q-53 6 -10 15L13 2L11 11Q61 9 80 52L93 43L88 72L98 78L87 107',
    puff: 'M-95 69Q-110 36 -75 30Q-70 2 -38 8Q-10 -11 12 5Q40 -6 57 14Q91 8 91 44Q115 51 98 80Q106 98 87 107',
  }[kind];
  const short = shortHair[style.id];
  const edge = bend(short?.[0] ?? fringes[fringe], 50, 50, swing * .38);
  const rear = h >= 180 ? bend(ends, 135, h - 135, drift) : ends;
  const profile = style.id === 'pompadour' ? 'M-97 61C-131 3 -41 -13 17 6Q94 17 87 107'
    : style.id === 'slick' ? 'M-85 54C-105 -19 96 -24 87 107'
    : style.id === 'hawk' ? 'M-81 45L-95 12L-54 22L-39 -8L-9 10L25 -9L29 15L66 6L60 35Q93 46 87 107'
    : profileTop;
  const long = longHair[style.id];
  if (long) {
    const shape = side ? long.profile : 'M-87 107' + (front ? long.face + long.frontTop : long.crown + long.nape) + 'Z';
    const flow = side ? long.sideFlow : front ? long.part : long.flow;
    return <>
      <HairPaint path={bend(shape, 125, h - 125, swing * 1.6)} colors={colors}>
        <path d={bend(flow, 125, h - 125, swing * 1.6)} fill={colors.hairShade}/>
        <path d="M-73 58Q-37 18 11 18Q-36 23 -73 58M28 22Q77 45 78 87Q70 42 28 22" fill={colors.hairLight}/>
        <path d="M-58 43L-44 33L-46 37L-35 32L-42 39L-50 41L-54 46ZM43 34L54 41L56 48L48 41L50 44Z" fill={colors.hairGlint} opacity=".7"/>
      </HairPaint>
      {style.id === 'ronin' && !front && <g transform={`translate(${side ? 52 : 0} 9)`}>
        <HairPaint path="M-28 7C-45 -42 44 -34 30 4Q19 29 -28 7Z" colors={colors}>
          <path d="M-23 -15Q-24 12 20 11M-12 -21Q-20 2 26 5M-2 -21Q-5 -1 31 -1" fill="none" stroke={colors.hairShade}/>
        </HairPaint>
      </g>}
    </>;
  }
  const path = front ? `M-87 107${temple(cut, -1, drift)}${edge}${temple(cut, 1, drift)}${shortCrown(style.id, true) ?? frontCrown[kind]}Z`
    : side ? `${profile}${profileNape(cut, swing)}Q-6 134 -10 114Q-23 123 -30 143Q-42 128 -38 78${bend(short?.[1] ?? bang, 54, 46, swing * .3)}Z`
    : `M-87 107${top}${rear}Z`;
  return <g>
    <HairPaint path={path} colors={colors}>
    {layer === 'behind' && h >= 180 && [-1, 1].map(sign => (
      <g key={sign} transform={`scale(${sign} 1)`}>
        <path d={`M0 95H80Q87 154 65 ${h-16}L68 ${h-44}Q60 ${h-18} 35 ${h-9}L0 ${h-11}Z`}
          fill={colors.hairShade} opacity=".46"/>
        <path d={`M70 140Q84 ${h-34} 74 ${h-13}`} stroke={colors.hairShade} fill="none" strokeWidth="1.3"/>
      </g>
    ))}
    {front && <>
      <path d={short?.[2] ?? 'M-58 62Q-46 35 -18 29M-41 57Q-29 39 -21 38M17 24Q47 32 60 62'} fill="none" stroke={colors.hairShade} opacity=".65" strokeWidth="1.3"/>
      {h >= 188 && [-1,1].map(sign => <path key={sign} transform={`scale(${sign} 1)`}
        d="M68 65Q86 99 80 133Q82 94 68 65" fill={colors.hairShade}/>)}
    </>}
    {layer !== 'behind' && <>
      <path d="M-66 57Q-44 27 -4 23Q-49 32 -66 57M17 20Q56 21 74 68Q50 32 17 20" fill={colors.hairLight}/>
      <path d="M-65 51L-54 41M-48 37L-45 35M40 32L54 43" stroke={colors.hairGlint} fill="none" strokeWidth="2.6"/>
      <path d={side ? 'M55 35Q79 58 78 93' : 'M-75 69Q-74 58 -65 48M55 35Q79 58 78 93'} stroke={colors.hairShade} fill="none" strokeWidth="1.7"/>
      {side && <>
        <path d="M-34 89Q-26 99 -31 125M-14 90Q-5 96 -8 106" stroke={colors.hairShade} fill="none" strokeWidth="1.5"/>
        <path d={h >= 180 ? 'M6 137Q10 151 6 165Q25 155 26 112Q19 134 6 137' : 'M10 137Q20 145 26 158Q46 148 49 113Q33 141 10 137'} fill={colors.hairShade}/>
        <path d={h >= 180 ? 'M24 44C60 93 49 152 29 166M52 58Q83 111 61 151' : 'M20 46Q48 89 34 127M44 66Q67 103 56 133'} stroke={colors.hairShade} fill="none" strokeWidth="1.8"/>
        {h >= 210 && <path d={`M62 122Q96 172 ${58+swing} ${h-16}Q78 185 62 122`} fill={colors.hairShade}/>}
      </>}
      {layer === 'back' && [-1,1].map(sign => <g key={sign} transform={`scale(${sign} 1)`}>
        <path d={bend(`M18 67Q13 ${h-28} 36 ${h-10}M52 84Q78 ${h-25} 48 ${h-13}M72 85Q90 ${h-42} 72 ${h-26}`, 135, h - 135, sign * drift)} stroke={colors.hairShade} strokeWidth="2" fill="none"/>
        <path d={`M34 ${h-11}Q69 ${h-33} 62 ${h-65}Q74 ${h-20} 34 ${h-11}`} fill={colors.hairLight}/>
      </g>)}
    </>}
    </HairPaint>
  </g>;
}

function Locks({ style, colors, layer, swing = 0 }: Props) {
  const { cut } = style;
  const side = layer === 'side' || layer === 'profileBack';
  const rear = layer === 'back';
  const bun = ['bun','buns','knots'].includes(cut);
  const braid = ['braid','plaits','loop'].includes(cut);
  const tied = ['high','low','twins','bunches','ribbons','fountain'].includes(cut);
  const single = ['bun','high','low','fountain','braid'].includes(cut);
  const low = ['low','ribbons','plaits','loop','knots'].includes(cut);
  // Profile pairs straddle the head. Single ties stay behind the face.
  if (layer === 'side' && single) return null;
  const far = layer === 'profileBack' && !single;
  const y = low ? (side ? 130 : 138) : bun ? 19 : cut === 'fountain' ? 44 : 72;
  const x = side ? (single ? (low ? 50 : 76) : far ? (low ? 71 : 76) : (low ? 34 : 32))
    : single ? (bun ? 22 : rear ? 0 : cut === 'braid' ? 61 : 37) : low ? 68 : 81;
  const extent = cut === 'bunches' ? 92 : low ? 123 : 178;
  const angle = far ? (braid ? -19 : -13) : side ? (single ? -6 : 1) : cut === 'braid' && !rear ? -12 : 0;
  const motion = swing * (bun ? .2 : far ? .72 : 1);
  const pair = side || single ? [1] : [-1,1];
  if ((!bun && !braid && !tied) || layer === 'front') return null;
  return <>{pair.map(sign => (
    <g key={sign} data-part={side ? layer === 'side' ? 'near-lock' : 'far-lock' : 'lock'}
      transform={`scale(${sign} 1) translate(${x} ${far ? y - 6 : y}) rotate(${angle + motion * sign}) scale(${far ? .92 : 1})`}
      stroke={outline} strokeWidth="3" fill={far ? colors.hairMid : colors.hair}>
      {bun ? <>
        <circle cx={single ? -22 : 0} cy={single ? 7 : 0} r={single ? 38 : 29}/>
        <path d="M-18 15Q-32 -13 -2 -21Q19 -19 15 1Q9 16 -5 7" fill="none" stroke={colors.hairShade}/>
        <path d="M-14 -14Q-8 -20 2 -19" fill="none" stroke={colors.hairGlint}/>
      </> : braid ? <>
        {Array.from({ length: cut === 'braid' ? 8 : 5 }, (_, i) =>
          <g key={i} transform={`translate(${cut === 'loop' ? 25*Math.sin(i*1.15) : 2*Math.sin(i*.65)} ${i*19}) scale(${i%2 ? -1 : 1} 1)`}>
            <path d="M-11 -10Q-4 -6 7 -2Q20 4 12 25Q2 19 -9 16Q-20 10 -11 -10Z"/>
            <path d="M-9 -2Q-6 5 5 9" stroke={colors.hairShade} strokeWidth="1.4" fill="none"/>
          </g>)}
        <g transform={`translate(${cut === 'loop' ? -24 : -3} ${cut === 'braid' ? 152 : 96})`}>
          <path d="M-7 0Q-7 20 -16 29L-5 25L-4 32Q14 24 7 0Z"/>
          <rect x="-10" width="20" height="8" rx="4" fill={colors.hairGlint}/>
        </g>
      </> : <g transform={`scale(${single ? 1.06 : 1} ${extent / 166})`}>
        <path d={bend(cut === 'fountain' ? 'M-8 1Q35 -66 67 9L48 1Q78 66 35 127L29 108Q-8 145 5 161Q-20 143 3 70Q17 12 -8 1Z'
          : 'M-6 0C57 -26 45 59 47 112Q51 150 69 135Q61 165 30 153L36 166Q-6 149 1 92Q8 29 -6 0Z', 60, 106, -sign * swing * .8)}/>
        <path d="M9 15Q37 33 21 102Q17 52 9 15" fill={colors.hairLight} stroke="none"/>
        <path d="M35 50Q24 117 39 134" fill="none" stroke={colors.hairShade}/>
        <ellipse rx="10" ry="12" fill={colors.hairGlint}/>
      </g>}
    </g>
  ))}</>;
}

export function Hair(props: Props) {
  const { colors, layer, style } = props;
  if (style.id === 'ballet') {
    if (layer === 'behind' || layer === 'profileBack') return null;
    return <Updo mirrored={props.mirrored} colors={colors} side={layer === 'side'} back={layer === 'back'}/>;
  }
  if (style.id === 'chestnut') {
    const swing = props.swing ?? 0;
    const transform = `translate(0 65) skewX(${swing * .22}) translate(0 -65)`;
    if (layer === 'front') return <g transform={transform}><Fringe colors={colors}/></g>;
    if (layer === 'back') return <g transform={transform}><BackHair colors={colors}/></g>;
    if (layer === 'side') return <g transform={transform}><SideHair colors={colors}/></g>;
    return layer === 'behind' ? <g transform={transform}><Behind colors={colors}/></g> : null;
  }
  if (layer === 'profileBack') return <Locks {...props}/>;
  if (layer === 'behind') return <><Locks {...props}/><Cap {...props}/></>;
  return <><Cap {...props}/><Locks {...props}/></>;
}

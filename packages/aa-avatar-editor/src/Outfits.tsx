import { BeardPicker } from './Beard';
import { options, type Equipment } from './equipment';
import { cut, hemPattern, longLeg } from './collection';
import type { BaseDirection } from './BaseAvatar';
import { bottoms, outfits, tops, tuckedHem, type BaseLook, type Palette } from './wardrobe';
import type { Pose } from './motion';

export function OutfitPicker({ look, onChange }: { look: BaseLook; onChange: (next: BaseLook) => void }) {
  const tucked = tuckedHem(look);
  return <div className="aa-hair">
    <div aria-label="套装" role="group">{outfits.map(([title, topId, sleeve, bottomId, top, skirt]) =>
      <button type="button" key={title} onClick={() => onChange({...look, top: true, skirt: true,
        topId, sleeve, bottomId, dyes: {...look.dyes, top, skirt}})}>{title}</button>)}</div>
    <details><summary>上装 · {look.top ? tops[look.topId ?? 'star'] : '无'}</summary><div className="aa-hair"><div aria-label="上装" role="group">{outfits.map(([,topId,sleeve]) =>
      <button type="button" key={topId} aria-pressed={look.top && (look.topId ?? 'star') === topId}
        onClick={() => onChange({...look, top: true, topId, sleeve})}>{tops[topId]}</button>)}</div>
    </div></details>
    <details><summary>下装 · {look.skirt ? bottoms[look.bottomId ?? 'pleats'] : '无'}</summary><div className="aa-hair"><div aria-label="下装" role="group">{outfits.map(([, , ,bottomId]) =>
      <button type="button" key={bottomId} aria-pressed={look.skirt && (look.bottomId ?? 'pleats') === bottomId}
        onClick={() => onChange({...look, skirt: true, bottomId})}>{bottoms[bottomId]}</button>)}</div>
    </div></details>
    <button type="button" aria-pressed={tucked} onClick={() => onChange({...look, tucked: !tucked})}>衣摆 · {tucked ? '已塞入' : '外放'}</button>
    {(Object.keys(options) as (keyof Equipment)[]).map(slot=>slot==='beard' ?
      <details key={slot}><summary>胡须 · {look.gear?.beard===undefined?'无':options.beard[look.gear.beard]}</summary>
        <BeardPicker look={look} onChange={onChange}/>
      </details> : <details key={slot}>
      <summary>{({ mood:'表情', hat:'帽子', glasses:'眼镜', ear:'耳饰', shoes: '鞋子', socks: '袜子' })[slot]} · {look.gear?.[slot] === undefined ? '无' : options[slot][look.gear[slot]]}</summary>
      <div className="aa-hair"><div>{options[slot].map((name,i)=><button type="button" key={name} aria-pressed={look.gear?.[slot] === i}
        onClick={()=>{
          const gear = {...look.gear};
          if (gear[slot] === i) delete gear[slot];
          else gear[slot] = i;
          onChange({...look,gear});
        }}>{name}</button>)}</div></div>
    </details>)}
  </div>;
}

// Profile geometry faces left locally. BaseAvatar mirrors it for R.
type Views = Record<BaseDirection, string | null>;
const topViews: Record<string, Views> = {
  prep: { F: 'tie', L: 'lapel', R: 'lapel', B: 'yoke' },
  field: { F: 'field', L: 'sideBelt', R: 'sideBelt', B: 'storm' },
  knit: { F: 'argyle', L: 'rib', R: 'rib', B: 'argyle' },
  plum: { F: 'frog', L: 'neckSide', R: 'neckSide', B: 'neck' },
  star: { F: 'star', L: null, B: null, R: null },
  sailor: { F: 'sailor', L: 'collar', B: 'flap', R: 'collar' },
  track: { F: 'zip', L: 'stripe', B: 'chevron', R: 'stripe' },
  blossom: { F: 'wrap', L: 'nearTrim', B: 'neck', R: 'farTrim' },
} as const satisfies Record<NonNullable<BaseLook['topId']>, Views>;

export const bottomViews: Record<string, Views> = {
  check: { F: 'plaid', L: 'plaid', R: 'plaid', B: 'plaid' },
  cargo: { F: 'flaps', L: 'gusset', R: 'gusset', B: 'welt' },
  denim: { F: 'fly', L: 'rivet', R: 'rivet', B: 'patches' },
  petal: { F: 'petals', L: 'petals', R: 'petals', B: 'petals' },
  pleats: { F: 'pleats', L: 'pleats', B: 'pleats', R: 'pleats' },
  shorts: { F: 'pockets', L: 'pocket', B: null, R: 'pocket' },
  pants: { F: 'pockets', L: 'pocket', B: null, R: 'pocket' },
  flare: { F: 'bow', L: 'edge', B: null, R: 'edge' },
} as const satisfies Record<NonNullable<BaseLook['bottomId']>, Views>;

function sideBand(direction: BaseDirection) {
  return direction === 'F' || direction === 'B'
    ? 'M-36 205H36M-37 217H37M-38 229H38M-39 241H39'
    : 'M-28 205H22M-29 217H23M-30 229H24M-31 241H25';
}

export function TopDetail({ look, direction }: { look: BaseLook; direction: BaseDirection }) {
  const trim = '#fff6dc';
  const detail = topViews[look.topId ?? 'star']?.[direction];
  const rear = direction === 'B';
  const [r,g,b] = [1,3,5].map(i => parseInt(look.dyes.top.slice(i, i+2),16));
  const emblem = .299*r + .587*g + .114*b > 218 ? '#936132' : trim;
  const item = cut(look.topId);
  const coat = ['邮局','冬夜','诊室','事务所','厨房'].includes(look.topId ?? '');
  const hood = look.topId==='雪兔'||look.topId==='夜游';
  const front = direction==='F';
  if (item) return <g stroke={emblem} fill="none" strokeWidth="2">
    {['巡航','夜班','雪线','格调','书斋','弦月'].includes(item[0]) && front &&
      <path d="M0 194V255M-24 187L-12 204L0 194L12 204L24 187" strokeWidth="3"/>}
    {['雪线','海岸','格调'].includes(item[0]) &&
      <path d={sideBand(direction)} strokeWidth={item[0] === '海岸' ? 6 : 2} opacity={item[0] === '格调' ? .55 : .95}/>}
    {item[0] === '格调' && <path d={front || rear ? 'M-26 195V248M-12 201V249M12 201V249M26 195V248' : 'M-22 203V248M-5 204V248M12 204V248'} opacity=".55"/>}
    {item[0] === '疾风' && <path d={front ? 'M-20 187L3 215L20 189L28 209L15 208L-19 253M14 222L32 216' :
      rear ? 'M-36 201L0 216L36 201M-23 218L-30 245M23 218L30 245' : 'M-31 209L20 203M-20 230L-7 243'} strokeWidth="3"/>}
    {['蓝调','网球','白露','流萤','书斋'].includes(item[0]) &&
      <path d={front ? item[0] === '蓝调' || item[0] === '书斋' ? 'M-22 187L0 236L22 187M0 236V251' :
        'M-33 190Q-25 217 0 200Q25 217 33 190' : rear ? 'M-32 190Q0 220 32 190' : 'M-22 193Q0 207 25 193'} strokeWidth="5"/>}
    {item[0] === '球场' && rear && <path d={item[6]} fill={emblem} transform="translate(0 222) scale(1.2)"/>}
    {['巡航','锋线','攀岩','逐鹿'].includes(item[0]) && !front &&
      <path d={rear ? 'M-37 208L0 218L37 208M-39 242H39' : 'M-29 211H24M-31 242H26'} strokeWidth="4"/>}
    {hood && <path d={front?'M-29 187L-10 202V222M29 187L10 202V222':rear?'M-35 188Q-36 228 0 237Q36 228 35 188Q0 202 -35 188Z':'M14 187Q53 193 30 228L12 213Z'} fill={look.dyes.top} strokeWidth="3"/>}
    {coat && front && <path d="M-27 188L-19 202L-26 204L0 233L26 204L19 202L27 188M0 233V257" strokeWidth="3"/>}
    {['竹影','月白','剑客'].includes(item[0]) && front && <path d="M18 189L-37 250M-19 189L0 210" strokeWidth="5"/>}
    {front && <path d={item[6]} transform={coat?'translate(21 227) scale(.56)':hood?'translate(0 235) scale(.76)': 'translate(0 225)'} fill={emblem} fillRule="evenodd" stroke={look.dyes.top} strokeWidth="1.2"/>}
    {rear && !hood && <path d="M-15 191Q0 201 15 191"/>}
    <path d={direction === 'F' || rear ? 'M-40 247Q0 254 40 247' : 'M-32 248H27'}/>
  </g>;
  switch (detail) {
    case 'tie': return <g strokeWidth="1.5">
      <path d="M-20 186L0 229L20 186L0 200Z" fill={trim}/>
      <path d="M-6 199H6L3 205L6 217L0 224L-6 217L-3 205Z" fill="#b74842"/>
      <path d="M-27 186L-13 205L0 199L-15 185ZM27 186L13 205L0 199L15 185Z" fill={trim}/>
      <path d="M-24 190L0 236L24 190M18 225H34" stroke="#ebb861" fill="none" strokeWidth="3"/>
    </g>;
    case 'lapel': return <path d="M-18 185L-26 195L-19 201L14 188L13 185Z" fill={trim} strokeWidth="1.5"/>;
    case 'yoke': return <path d="M-23 186Q0 191 23 186L19 197H-19Z" fill={trim} strokeWidth="1.5"/>;
    case 'field': return <g strokeWidth="1.6">
      <path d="M0 200V257M-26 188L-16 208L0 199L16 208L26 188" fill="none"/>
      {[-1,1].map(i=><g key={i} transform={`scale(${i} 1)`}>
        <path d="M12 216H35V236L24 241L12 236Z" fill={look.dyes.top}/>
        <path d="M12 216H35V222L24 226L12 222Z" fill="#765136"/>
        <circle cx="24" cy="221" r="2" fill={trim} stroke="none"/>
      </g>)}
      <path d="M-41 248Q0 255 41 248" stroke="#765136" fill="none" strokeWidth="5"/>
    </g>;
    case 'storm': return <path d="M-38 207L0 216L38 207M-41 248Q0 255 41 248" stroke="#765136" fill="none" strokeWidth="5"/>;
    case 'sideBelt': return <path d="M-33 249H28" stroke="#765136" strokeWidth="5"/>;
    case 'rib': return <path d="M-30 218H25M-32 236H26M-33 250H27" stroke={emblem} strokeWidth="3"/>;
    case 'argyle': return <g stroke="none">
      {[-1,0,1].map(i=><g key={i} transform={`translate(${i*25} 225)`}>
        <path d="M0 -17L13 0L0 17L-13 0Z" fill={i ? emblem : '#e5a653'}/>
        <path d="M-13 -17L13 17M13 -17L-13 17" stroke="#512f36" strokeWidth="1.3" strokeDasharray="2 3"/>
      </g>)}
      <path d="M-41 247Q0 253 41 247" stroke={emblem} fill="none" strokeWidth="3"/>
    </g>;
    case 'neckSide': return <path d="M-19 187L14 186" stroke={trim} strokeWidth="4"/>;
    case 'frog': return <g fill="none" stroke="#24534e">
      <path d="M-16 186Q0 211 16 186M0 199V206Q1 216 25 219L40 240"/>
      {[0,1,2].map(i=><path key={i} transform={`translate(${i*13} ${205+i*9}) rotate(${-i*22})`} d="M0 0Q-10 -7 -9 0Q-10 7 0 0Q10 7 9 0Q10 -7 0 0" fill="#f9d38b" strokeWidth="1.7"/>)}
    </g>;
    case null: return null;
    case 'collar': return <>
      <path d="M-19 184H15Q25 193 26 218H13L-24 190Z" fill="#385274" stroke="none"/>
      <path d="M-19 188L15 214H23" stroke={trim} strokeWidth="2" fill="none"/>
    </>;
    case 'stripe': return <path d="M-31 218H26M-34 246H28" stroke={trim} strokeWidth="4"/>;
    case 'neck': return <path d="M-16 187Q0 196 16 187" stroke={trim} strokeWidth="4" fill="none"/>;
    case 'nearTrim': return <path d="M-18 187L-25 196M-33 233L-22 249" stroke={trim} strokeWidth="5"/>;
    case 'farTrim': return <path d="M-18 187L-25 196" stroke={trim} strokeWidth="5"/>;
    case 'flap':
    case 'sailor': return <>
      <path d={rear ? 'M-29 186H29V218H-29Z' : 'M-29 186H-15L0 205L15 186H29L0 221Z'} fill="#385274" stroke="none"/>
      <path d={rear ? 'M-25 190V214H25V190' : 'M-24 189L0 216L24 189'} fill="none" stroke={trim} strokeWidth="2"/>
      {!rear && <path d="M0 216L-15 211V225L-3 221L-7 235L3 231L2 220L15 225V211Z" fill="#dc5861" strokeWidth="1.5"/>}
    </>;
    case 'chevron':
    case 'zip': return <>
      <path d="M-40 218L0 231L40 218" stroke={trim} strokeWidth="6" fill="none"/>
      {!rear && <><path d="M0 200V253" strokeWidth="3"/><rect x="-3" y="204" width="6" height="9" rx="2" fill={trim} strokeWidth="1.2"/></>}
      <path d="M-41 246Q0 253 41 246" stroke={trim} fill="none"/>
    </>;
    case 'wrap': return <>
      <path d="M-17 187L8 216M18 187L-39 251" stroke={trim} strokeWidth="8"/>
      <path d="M22 187L-34 251" stroke="#ac5062" strokeWidth="2"/>
      {[0,1,2].map(i => <path key={i} d="M-4 0Q0 -6 4 0Q0 6 -4 0" transform={`translate(${-3-i*9} ${214+i*10})`} fill="#ac5062" stroke="none"/>)}
    </>;
    case 'star': return <path fill={emblem} stroke="none" d="M0 208L5 217L16 219L7 226L9 236L0 231L-9 236L-7 226L-16 219L-5 217Z"/>;
  }
}

// Project each skirt's actual hem depth onto the lap, keeping the waist fixed.
export function bottomScale(id: BaseLook['bottomId'], sit: number) {
  const item = cut(id);
  const depth = item?.[7] === 'skirt' ? item[9] + 6.5 - 251
    : id === 'petal' ? 62.5 : id === 'flare' ? 65 : id === 'check' ? 50.5 : 0;
  const seated = depth ? Math.min(.79, 37 / depth) : longLeg(id) ? 1 : .79;
  return 1 + (seated - 1) * sit;
}

export function Bottom({ look, direction, pose, colors: c }: { look: BaseLook; direction: BaseDirection; pose: Pose; colors: Palette }) {
  const detail = bottomViews[look.bottomId ?? 'pleats']?.[direction];
  const flare = look.bottomId === 'flare';
  const item = cut(look.bottomId);
  if (item && item[7] !== 'long') {
    const [, , , , , , , shape,width,h] = item;
    const trim = hemPattern(item[0],direction);
    const skirt = shape === 'skirt';
    const wide = width>60;
    const fold = skirt ? pose.sit : 0;
    const w = width - Math.max(0,width-56)*fold*.8;
    return <g data-part="bottom">
      <path fill={c.skirt} d={skirt
        ? `M-44 251Q0 259 44 251Q${(44+w)/2+8*fold} ${(251+h)/2} ${w} ${h}Q0 ${h+13} ${-w} ${h}Q${-(44+w)/2-8*fold} ${(251+h)/2} -44 251Z`
        : `M-44 251Q0 259 44 251L${w} ${h}l-43 3L0 284L${43-w} ${h+3}L${-w} ${h}Z`}/>
      {wide && [-1,1].map(i=><path key={i} transform={`scale(${i} 1)`} d={`M25 267L${w-9} ${h-2}L${w-19} ${h-5}Z`} fill={c.skirtShade} opacity=".45" stroke="none"/>)}
      <path d="M-42 260Q0 267 42 260" fill="none" stroke={c.skirtShade} strokeWidth="5"/>
      {trim && (skirt ? [0] : [-1,1]).map(i=><path key={i} transform={`translate(${i*27} ${h-11})`} d={trim} fill="none" stroke={c.skirtTrim} strokeWidth="3"/>)}
    </g>;
  }
  const denim = look.bottomId !== 'pants';
  const pants = longLeg(look.bottomId);
  if (detail === 'plaid' || detail === 'petals') return <g data-part="skirt">
    {detail === 'plaid' ? <>
      <path d="M-44 251Q0 259 44 251L59 296Q0 307 -59 296Z" fill={c.skirt}/>
      <path d="M-49 273Q0 281 49 273M-54 289Q0 298 54 289" fill="none" stroke={c.skirtTrim} strokeWidth="5"/>
      {[-2,-1,0,1,2].map(i=><path key={i} d={`M${i*18} 261L${i*23} ${300-i*i}`} stroke={c.skirtShade} strokeWidth="4" opacity=".75"/>)}
    </> : <>
      <path d="M-44 251H44L66 304Q0 323 -66 304Z" fill={c.skirt}/>
      {[-2,-1,0,1,2].map(i=><path key={i} transform={`translate(${i*18} 262) rotate(${-i*10})`} d="M-8 0L-13 30Q0 54 13 30L8 0" fill={c.skirt} stroke={c.skirtTrim} strokeWidth="2"/>)}
    </>}
    <path d="M-43 258Q0 267 43 258" fill="none" stroke={c.skirtShade} strokeWidth="6"/>
  </g>;
  const leg = (sign: number) => {
    const {x,knee,ankle} = frontLeg(pose, sign);
    const cuff = Math.max(ankle, knee + 2) + 3;
    const width = item?.[8] ?? 15;
    const half = width + (11-width)*pose.sit;
    const outer = sign * (47 + pose.crouch * 10 - 3 * pose.sit);
    return sign < 0
      ? `Q-48 273 ${outer} ${knee}L${x-half} ${cuff}H${x+half}L-6 287`
      : `L${x-half} ${cuff}H${x+half}L${outer} ${knee}Q48 273 44 251`;
  };
  return <g data-part="bottom">
    {pants && <path fill={c.skirt} d={`M-44 251${leg(-1)}Q0 282 6 287${leg(1)}Z`}/>}
    {pants && [-1,1].map(sign => {
      const { x, knee, ankle } = frontLeg(pose, sign);
      const a = sign*x;
      const cuff = Math.max(ankle, knee + 2);
      return <g key={sign} opacity={1-pose.sit} transform={`scale(${sign} 1)`}>
        {item ? <path d={hemPattern(item[0],direction)} transform={`translate(${a} ${cuff-9})`} fill="none" stroke={c.skirtTrim} strokeWidth="3"/> : denim ? <path d={`M${a-13} ${cuff-3}h26`} stroke={c.skirtTrim} strokeWidth="6"/> : <path d={`M38 271L${40+pose.crouch*10} ${knee}L${a+9} ${cuff-4}`} stroke={c.skirtTrim} fill="none" strokeWidth="3"/>}
        <path d={`M${a-14} ${cuff-2}h28`} stroke={c.skirtShade}/>
      </g>;
    })}
    <g>
      {!pants && <path fill={c.skirt} d={flare ? 'M-44 251Q0 257 44 251Q54 281 77 305Q61 321 42 314Q25 324 0 317Q-24 325 -42 314Q-62 322 -77 305Q-54 281 -44 251Z'
        : 'M-44 251Q0 258 44 251L52 297L5 301L0 285L-5 301L-52 297Z'}/>}
      <path d="M-43 259Q0 266 43 259" stroke={c.skirtTrim} fill="none" strokeWidth="3"/>
      {flare ? <>
        <path d="M-68 301Q0 321 68 301" stroke={c.skirtTrim} fill="none" strokeWidth="4"/>
        {[-1,1].map(sign => <path key={sign} transform={`scale(${sign} 1)`} d="M19 263L31 312L23 308ZM38 260L58 303L48 299Z" fill={c.skirtShade} opacity=".5" stroke="none"/>)}
        {detail === 'bow' && <path data-part="waist-bow" transform="translate(0 9)" d="M0 251L-19 244L-16 260L-3 255L-12 277L0 271L4 255L18 261L20 245Z" fill="#ffdbad" strokeWidth="1.6"/>}
      </> : <>
        {detail === 'welt' && <path d="M-38 271H-17M17 271H38" stroke={c.skirtTrim} strokeWidth="3"/>}
        {detail === 'fly' && <path d="M0 264V282Q7 281 7 265M-42 277L-24 265M42 277L24 265" stroke={c.skirtTrim} strokeWidth="2" fill="none"/>}
        {(detail === 'flaps' || detail === 'patches') && [-1,1].map(i=><g key={i} transform={`scale(${i} 1) translate(${pants ? 16 : 25} 267)`} strokeWidth="1.6">
          <path d="M0 0H21V16L10 21L0 16Z" fill={c.skirtShade} stroke={c.skirtTrim}/>
          {!pants && <path d="M0 0H21V6L10 9L0 6Z" fill={c.skirtTrim}/>}
        </g>)}
        {detail === 'pockets' && <path data-part="front-pockets" d="M-44 277Q-29 275 -25 265M43 277Q29 275 25 265" fill="none" stroke={c.skirtTrim}/>}
        {!pants && look.bottomId !== 'cargo' && <path d="M-49 290L-7 294M7 294L49 290" stroke={c.skirtTrim} strokeWidth="4"/>}
      </>}
    </g>
  </g>;
}

export function frontLeg(pose: Pose, sign: number) {
  const raise = 10 * pose.flight + Math.max(0, pose.swing * sign) * 13;
  const foot = 346 - 21 * pose.crouch - 55 * pose.sit - raise - Math.max(0, pose.y) * pose.run + (1 - pose.run) * 3 * pose.step ** 2;
  const x = sign * (29 + pose.sit * 8);
  const knee = 308 - 9 * pose.crouch - pose.sit * 32 - raise * 0.5;
  return { foot, x, knee, ankle: foot - 20 + 11 * pose.sit };
}

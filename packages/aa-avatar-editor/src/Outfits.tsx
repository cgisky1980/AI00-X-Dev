import { bottoms, outfits, tops, type BaseLook, type Palette } from './wardrobe';
import type { Pose } from './motion';

export function OutfitPicker({ look, onChange }: { look: BaseLook; onChange: (next: BaseLook) => void }) {
  return <div className="aa-hair">
    <div aria-label="套装" role="group">{outfits.map(([title, topId, sleeve, bottomId, top, skirt]) =>
      <button type="button" key={title} onClick={() => onChange({...look, top: true, skirt: true,
        topId, sleeve, bottomId, dyes: {...look.dyes, top, skirt}})}>{title}</button>)}</div>
    <div aria-label="上装" role="group">{outfits.map(([,topId,sleeve]) =>
      <button type="button" key={topId} aria-pressed={look.top && (look.topId ?? 'star') === topId}
        onClick={() => onChange({...look, top: true, topId, sleeve})}>{tops[topId]}</button>)}</div>
    <div aria-label="下装" role="group">{outfits.map(([, , ,bottomId]) =>
      <button type="button" key={bottomId} aria-pressed={look.skirt && (look.bottomId ?? 'pleats') === bottomId}
        onClick={() => onChange({...look, skirt: true, bottomId})}>{bottoms[bottomId]}</button>)}</div>
  </div>;
}

export function TopDetail({ look, side, rear }: { look: BaseLook; side: boolean; rear: boolean }) {
  const trim = '#fff6dc';
  if (side) return <path d="M-34 243H28" stroke={trim} strokeWidth="4"/>;
  const [r,g,b] = [1,3,5].map(i => parseInt(look.dyes.top.slice(i, i+2),16));
  const emblem = .299*r + .587*g + .114*b > 218 ? '#936132' : trim;
  switch (look.topId) {
    case 'sailor': return <>
      <path d={rear ? 'M-29 186H29V218H-29Z' : 'M-29 186H-15L0 205L15 186H29L0 221Z'} fill="#385274" stroke="none"/>
      <path d={rear ? 'M-25 190V214H25V190' : 'M-24 189L0 216L24 189'} fill="none" stroke={trim} strokeWidth="2"/>
      {!rear && <path d="M0 216L-15 211V225L-3 221L-7 235L3 231L2 220L15 225V211Z" fill="#dc5861" strokeWidth="1.5"/>}
    </>;
    case 'track': return <>
      <path d="M-40 218L0 231L40 218" stroke={trim} strokeWidth="6" fill="none"/>
      {!rear && <><path d="M0 200V253" strokeWidth="3"/><rect x="-3" y="204" width="6" height="9" rx="2" fill={trim} strokeWidth="1.2"/></>}
      <path d="M-41 246Q0 253 41 246" stroke={trim} fill="none"/>
    </>;
    case 'blossom': return rear ? null : <>
      <path d="M-17 187L8 216M18 187L-39 251" stroke={trim} strokeWidth="8"/>
      <path d="M22 187L-34 251" stroke="#ac5062" strokeWidth="2"/>
      {[0,1,2].map(i => <path key={i} d="M-4 0Q0 -6 4 0Q0 6 -4 0" transform={`translate(${-3-i*9} ${214+i*10})`} fill="#ac5062" stroke="none"/>)}
    </>;
    default: return rear ? null : <path fill={emblem} stroke="none" d="M0 208L5 217L16 219L7 226L9 236L0 231L-9 236L-16 219L-5 217Z"/>;
  }
}

export function Bottom({ look, side, pose, colors: c }: { look: BaseLook; side: boolean; pose: Pose; colors: Palette }) {
  const flare = look.bottomId === 'flare';
  const pants = look.bottomId === 'pants';
  return <g data-part="bottom">
    {pants && !side && [-1,1].map(sign => {
      const { x, knee, ankle } = frontLeg(pose, sign);
      const a = sign*x;
      const cuff = Math.max(ankle, knee + 2);
      return <g key={sign} transform={`scale(${sign} 1)`}>
        <path d={`M4 267L5 286L${a-15} ${cuff+3}H${a+15}L${47+pose.crouch*10-3*pose.sit} ${knee}L44 266Z`} fill={c.skirt}/>
        <path d={`M38 271L${40+pose.crouch*10} ${knee}L${a+9} ${cuff-4}`} stroke={c.skirtTrim} fill="none" strokeWidth="3"/>
        <path d={`M${a-14} ${cuff-2}h28`} stroke={c.skirtShade}/>
      </g>;
    })}
    <g transform={side ? 'scale(.79 1)' : undefined}>
      <path fill={c.skirt} d={flare ? 'M-44 251Q0 257 44 251Q54 281 77 305Q61 321 42 314Q25 324 0 317Q-24 325 -42 314Q-62 322 -77 305Q-54 281 -44 251Z'
        : side ? 'M-44 251H41L47 286Q0 295 -51 286Z'
        : pants ? 'M-44 251H44L46 279H8L0 286L-8 279H-46Z'
        : 'M-44 251Q0 258 44 251L52 297L5 301L0 285L-5 301L-52 297Z'}/>
      <path d="M-43 259Q0 266 43 259" stroke={c.skirtTrim} fill="none" strokeWidth="3"/>
      {flare ? <>
        <path d="M-68 301Q0 321 68 301" stroke={c.skirtTrim} fill="none" strokeWidth="4"/>
        {[-1,1].map(sign => <path key={sign} transform={`scale(${sign} 1)`} d="M19 263L31 312L23 308ZM38 260L58 303L48 299Z" fill={c.skirtShade} opacity=".5" stroke="none"/>)}
        <path transform="translate(0 9)" d="M0 251L-19 244L-16 260L-3 255L-12 277L0 271L4 255L18 261L20 245Z" fill="#ffdbad" strokeWidth="1.6"/>
      </> : <>
        <path d="M-44 277Q-29 275 -25 265M43 277Q29 275 25 265" fill="none" stroke={c.skirtTrim}/>
        {!pants && <path d={side ? 'M-48 280H44' : 'M-49 290L-7 294M7 294L49 290'} stroke={c.skirtTrim} strokeWidth="4"/>}
      </>}
    </g>
  </g>;
}

export function frontLeg(pose: Pose, sign: number) {
  const raise = 10 * pose.flight + Math.max(0, pose.swing * sign) * 13;
  const foot = 346 - 21 * pose.crouch - 55 * pose.sit - raise - Math.max(0, pose.y) * pose.run + (1 - pose.run) * 2 * pose.step ** 2;
  const x = sign * (29 + pose.sit * 8 + pose.step * 3);
  const knee = 308 - 9 * pose.crouch - pose.sit * 32 - raise * 0.5;
  return { foot, x, knee, ankle: foot - 20 + 11 * pose.sit };
}

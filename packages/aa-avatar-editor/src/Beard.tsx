import { ink, type BaseLook } from './wardrobe';
import { options } from './equipment';

export function BeardPicker({look,onChange}:{look:BaseLook;onChange:(look:BaseLook)=>void}) {
  const id=look.gear?.beard;
  return <div className="aa-hair">
    <div role="group" aria-label="胡须">
      <button type="button" aria-pressed={id===undefined} onClick={()=>{
        const gear={...look.gear};
        delete gear.beard;
        onChange({...look,gear});
      }}>无胡须</button>
      {options.beard.map((name,i)=><button type="button" key={name} aria-pressed={id===i}
        onClick={()=>onChange({...look,gear:{...look.gear,beard:i}})}>{name}</button>)}
    </div>
    {id!==undefined && <div>
      <label>胡须颜色 <input type="color" value={look.beardColor??look.dyes.hair}
        onChange={event=>onChange({...look,beardColor:event.target.value})}/></label>
      <button type="button" aria-pressed={!look.beardColor} onClick={()=>onChange({...look,beardColor:undefined})}>跟随发色</button>
    </div>}
  </div>;
}

export function Beard({look,side=false}:{look:BaseLook;side?:boolean}) {
  const id=look.gear?.beard;
  if(look.gender==='female' || id===undefined)return null;
  const color=look.beardColor??look.dyes.hair;
  const chin=[183,180,190,183,188,178,186,186,193,171,190,187,175][look.portrait?.face??0];
  if (id===6) return <path data-part="beard" fill={color} stroke={ink} strokeWidth="1.5"
    d={side?'M-75 144Q-65 138 -54 146L-57 150L-73 147Z':'M-23 147Q-9 137 0 142Q9 137 23 147L4 146L0 144L-4 146Z'}/>;
  if (id===7) return <path data-part="beard" fill={color} stroke={ink} strokeWidth="1.5"
    transform={`translate(0 160) scale(1 ${(chin-160)/23}) translate(0 -160)`}
    d={side?'M-71 164Q-59 170 -36 162L-46 181L-56 192L-61 185L-69 187Z':'M-36 161Q0 178 36 161L25 180L11 191L0 183L-11 191L-25 180Z'}/>;
  const long=id===5;
  const curl=id===2;
  if(id===0)return <g data-part="beard" stroke={color} strokeWidth="2" opacity=".83"
    transform={side?'translate(-46 1) scale(.59 1)':undefined}>
    {[-1,1].map(i=><path key={i} transform={`scale(${i} 1)`} d="M4 165l1 4M10 158l1 3M14 168l2 3M22 161l2 4M30 155l2 3M34 162l1 2M40 154l2 3M50 149l2 3"/>)}
  </g>;
  return <g data-part="beard" stroke={ink} fill={color} strokeWidth="1.8">
    {id>=3 && <g transform={`translate(0 160) scale(1 ${(chin-160)/23}) translate(0 -160)`}>
      {id===3 ? <path d={side?'M-69 162Q-62 166 -48 165Q-51 182 -67 193L-65 184L-72 187Z':'M-16 164Q0 170 16 164Q17 181 0 196L-3 189L-9 192Q-17 177 -16 164Z'}/> :
        <path d={side
          ? `M-73 161Q-54 172 -30 152L-10 128Q-6 158 -28 175Q-43 187 -58 ${long?207:188}L-60 ${long?198:185}L-69 ${long?201:187}Q-74 176 -73 161Z`
          : `M-64 140Q-48 153 -19 158Q0 166 19 158Q48 153 64 140Q61 167 39 177L40 181Q27 181 9 ${long?204:188}L5 ${long?199:185}L-3 ${long?211:191}Q-26 183 -40 181L-39 177Q-61 167 -64 140Z`}/>}
      <path d={side?'M-64 171l1 7M-58 169l-2 12M-52 173l-2 5':'M-9 170l3 7M-2 173l1 10M7 169l-2 10'} opacity=".32" fill="none"/>
    </g>}
    {id!==3 && <g transform={side?'translate(-75 144) scale(.76 .86)':'translate(0 141) scale(1 .85)'}>
      {(side?[1]:[-1,1]).map(i=><path key={i} transform={`scale(${i} 1)`} d={curl
        ? 'M0 2C10 -8 20 11 31 1Q36 -6 28 -5Q39 -10 36 2Q31 14 15 7Z'
        : 'M0 1Q7 -6 16 0L25 6Q13 7 0 1Z'}/>)}
    </g>}
  </g>;
}

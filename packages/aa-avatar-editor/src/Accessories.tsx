import { ink } from './wardrobe';
import type { Equipment } from './equipment';
const cream='#fff1cf', gold='#ffc35d';
const hats=[
 'M-89 58Q-86 -7 0 -7T89 58Q0 45 -89 58Z',
 'M-83 54Q-122 22 -53 7Q15 -18 82 7Q113 22 77 56Z',
 'M-91 60L-67 10Q0 -10 67 10L91 60Z',
 'M-82 59Q-89 1 0 -11Q89 1 82 59Z',
 'M-76 54L-87 -4L-35 23L0 -10L35 23L87 -4L76 54Z',
 'M-84 51L-60 -3L-31 15Q0 4 31 15L60 -3L84 51Z',
 'M-80 49L-60 0L-34 16Q0 1 34 16L60 0L80 49Z',
 'M-85 56Q-73 -8 -19 5L0 11L19 5Q73 -8 85 56Z',
];
const frames=[
 'M-22 0a22 20 0 1 0 44 0a22 20 0 1 0 -44 0',
 'M-25 -16H24V6Q24 17 12 17H-12Q-25 17 -25 6Z',
 'M-26 -18L26 -11Q20 23 0 18Q-22 17 -26 -18Z',
 'M-24 -13Q0 -21 24 -13L22 1Q0 35 -22 1Z',
 'M0 20C-53 -12 -15 -29 0 -11C15 -29 53 -12 0 20Z',
 'M-26 -10H26L20 11H-20Z',
];
const jewels=[
 'M-5 0a5 5 0 1 0 10 0a5 5 0 1 0 -10 0',
 'M0 0a8 10 0 1 0 1 0Z M0 4a4 6 0 1 0 1 0Z',
 'M0 0L7 11L0 21L-7 11Z',
 'M0 0L3 6L10 6L5 11L6 18L0 14L-6 18L-5 11L-10 6L-3 6Z',
 'M0 0V8M0 8Q16 25 0 26Q-16 25 0 8',
 'M0 0V6L7 23H-7L0 6',
];
export function Headwear({gear,side=false,rear=false}:{gear?:Equipment;side?:boolean;rear?:boolean}){
  if(!gear)return null;
  const {hat,glasses,ear}=gear;
  return <g stroke={ink} strokeWidth="3" strokeLinejoin="round">
    {hat!==undefined && <g fill={['#466697','#b84b46','#e1b16c','#568178',gold,'#383842','#db8060','#665342'][hat]}>
      <path d={hats[hat]}/>
      {hat===3 && <circle cy="-10" r="12" fill={cream}/>}
      {hat===0 && !rear && <path d={side?'M-86 44L-120 62Q-99 70 -46 49Z':'M-73 53Q0 27 73 53Q0 79 -73 53Z'}/>}
      {(hat===2||hat===7) && <path d="M-78 42Q0 31 78 42L111 63Q0 74 -111 63Z"/>}
      {hat===3 && <rect x="-87" y="37" width="174" height="23" rx="10"/>}
      {hat===4 && <path d="M0 18L10 32L0 45L-10 32Z" fill="#bc4757"/>}
      {hat===6 && [-1,1].map(i=><path key={i} transform={`scale(${i} 1)`} d="M36 26L57 11L65 32Z" fill={cream} stroke="none"/>)}
      {hat===1 && <path d="M-7 1L0 -12L9 -9L4 1" />}
    </g>}
    {glasses!==undefined&&!rear&&<g fill={glasses===3||glasses===5?'#283747':'none'} strokeWidth="4">
      <path d={side?'M-44 115L3 119':'M-13 118Q0 112 13 118M-58 115L-76 117M58 115L76 117'} fill="none"/>
      {(side?[1]:[-1,1]).map(i=><path key={i} transform={side?'translate(-64 121) scale(.72 1)':`translate(${34*i} 121) scale(${-i} 1)`} d={frames[glasses]}/>)}
    </g>}
    {ear!==undefined&&(side?[1]:[-1,1]).map(i=><path key={i} d={jewels[ear]} transform={`translate(${side?2:78*i} 138)`} fillRule="evenodd" strokeWidth="1.7" fill={ear===0?cream:gold}/>)}
  </g>;
}
export function Bag({gear,side=false,rear=false}:{gear?:Equipment;side?:boolean;rear?:boolean}){
  const id=gear?.bag;
  if(id===undefined)return null;
  const w=[34,40,28,39,34,37,29,36,32,42][id];
  const h=[58,48,61,52,53,50,54,56,49,46][id];
  const color=['#ab583c','#416191','#eab444','#49604a','#ba5b6b','#52878a','#765948','#504764','#d28a40','#455364'][id];
  if(!rear&&!side)return <path d={id>=6?'M-31 191L38 251':'M-31 190L-35 238M31 190L35 238'} stroke={color} strokeWidth="8" fill="none"/>;
  return <g transform={side?'translate(38 199) scale(.44 1)':'translate(0 199)'} stroke={ink} strokeWidth="2.5" fill={color}>
    <rect x={-w} width={w*2} height={h} rx={[15,4,24,9,22,6,15,4,18,5][id]}/>
    <path d={`M${-w+3} 14Q0 ${22+id*2} ${w-3} 14`} fill="none"/>
    {!side&&<path fill={cream} strokeWidth="2" d={['M-21 30H21V48H-21Z','M-24 9H24V24H-24Z','M0 15L12 30L0 45L-12 30Z','M-25 22H-4V42H-25ZM4 22H25V42H4Z','M0 43Q-31 19 0 24Q31 19 0 43','M-26 31H26V38H-26Z','M-4 3H4V44H-4Z','M-25 38L25 14V20L-25 44Z','M-13 26a13 13 0 1 0 26 0a13 13 0 1 0 -26 0','M-24 5H-16V40H-24ZM16 5H24V40H16Z'][id]}/>}
  </g>;
}

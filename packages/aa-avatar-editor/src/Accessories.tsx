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
// Profiles face left in local coordinates. The outer head transform mirrors R.
const profileHats=[
 'M-85 48Q-74 -10 3 -7Q82 -5 91 65Q17 46 -85 48Z',
 'M-81 46Q-100 24 -62 12Q30 -26 88 14Q114 34 77 63Z',
 'M-87 49L-59 7Q12 -9 71 17L88 61Z',
 'M-81 53Q-81 -4 26 -11Q94 -1 88 67Z',
 'M-78 47L-89 -9L-45 20L-12 -3L32 23L81 7L80 62Z',
 'M-84 45Q-68 3 -18 7L18 -8L45 12Q77 17 88 62Z',
 'M-83 46Q-63 6 -17 8L20 -7L43 14Q76 15 87 62Z',
 'M-80 47Q-70 -9 -26 5L-3 9Q71 -2 82 60Z',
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
      <path d={(side ? profileHats : hats)[hat]}/>
      {hat===3 && <circle cx={side?26:0} cy="-10" r="12" fill={cream}/>}
      {hat===0 && !rear && <path d={side?'M-83 40Q-110 45 -125 58Q-106 64 -54 47Z':'M-73 53Q0 27 73 53Q0 79 -73 53Z'}/>}
      {(hat===2||hat===7) && <path d={side
        ? hat===2?'M-78 36Q0 31 82 48L106 76Q12 59 -115 61Z':'M-76 35Q0 32 77 45Q98 53 118 67Q3 55 -126 58Z'
        :'M-78 42Q0 31 78 42L111 63Q0 74 -111 63Z'}/>}
      {hat===3 && <rect x="-87" y="37" width="174" height="23" rx="10" transform={side?'translate(4 4) rotate(6 0 48)':undefined}/>}
      {hat===4 && !rear && <path d={side?'M-80 15L-71 29L-75 41L-82 28Z':'M0 18L10 32L0 45L-10 32Z'} fill="#bc4757"/>}
      {hat===6 && !rear && (side?<path d="M-9 15L19 3L29 29Z" fill={cream} stroke="none"/>:
        [-1,1].map(i=><path key={i} transform={`scale(${i} 1)`} d="M36 26L57 11L65 32Z" fill={cream} stroke="none"/>))}
      {hat===1 && <path d="M-7 1L0 -12L9 -9L4 1" transform={side?'translate(25 0)':undefined}/>}
    </g>}
    {glasses!==undefined&&!rear&&<g fill={glasses===3||glasses===5?'#283747':'none'} strokeWidth="4">
      <path d={side?'M-44 115L3 119':'M-13 118Q0 112 13 118M-58 115L-76 117M58 115L76 117'} fill="none"/>
      {(side?[1]:[-1,1]).map(i=><path key={i} transform={side?'translate(-64 121) scale(.72 1)':`translate(${34*i} 121) scale(${-i} 1)`} d={frames[glasses]}/>)}
    </g>}
    {ear!==undefined&&(side?[1]:[-1,1]).map(i=><path key={i} d={jewels[ear]} transform={`translate(${side?2:78*i} 138)`} fillRule="evenodd" strokeWidth="1.7" fill={ear===0?cream:gold}/>)}
  </g>;
}

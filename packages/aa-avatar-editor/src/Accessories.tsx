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
 'M-78 51L-61 -12Q0 -1 61 -12L78 51Z',
 'M-83 49Q-115 17 -55 6Q20 -22 88 14L82 51Z',
 'M-83 50L-89 8L0 -11L89 8L83 50Z',
 'M-80 52Q-120 8 -76 6L0 -10L76 6Q120 8 80 52Z',
 'M-85 52L-60 -4L-12 6L0 14L12 6L60 -4L85 52Z',
 'M-86 56Q-84 -11 0 -14Q84 -11 86 56Z',
 'M-85 53Q-75 -7 0 -4Q75 -7 85 53Z',
 'M-78 50Q-87 2 0 -5Q87 2 78 50Z',
 'M-77 48L-96 4Q0 -18 96 4L77 48Z',
 'M-86 55Q-76 -4 0 -6Q76 -4 86 55Z',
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
 'M-79 45L-56 -15L57 -6L81 61Z',
 'M-84 45Q-93 3 8 -6Q100 0 84 63Z',
 'M-84 43L-82 -9L84 19L81 60Z',
 'M-81 47Q-111 3 -67 -5L70 12Q105 22 82 61Z',
 'M-79 44L-50 -10L-6 7L52 0L83 59Z',
 'M-82 50Q-78 -10 9 -13Q86 -9 89 64Z',
 'M-84 47Q-63 -10 3 -3Q84 0 87 59Z',
 'M-78 42Q-72 -14 9 -3Q85 3 83 61Z',
 'M-77 40L-91 -6L70 11L78 60Z',
 'M-85 46Q-71 -10 4 -5Q77 -4 86 63Z',
];
const frames=[
 'M-22 0a22 20 0 1 0 44 0a22 20 0 1 0 -44 0',
 'M-25 -16H24V6Q24 17 12 17H-12Q-25 17 -25 6Z',
 'M-26 -18L26 -11Q20 23 0 18Q-22 17 -26 -18Z',
 'M-24 -13Q0 -21 24 -13L22 1Q0 35 -22 1Z',
 'M0 20C-53 -12 -15 -29 0 -11C15 -29 53 -12 0 20Z',
 'M-26 -10H26L20 11H-20Z',
 'M-23 -8L-7 -19L18 -14L24 3L8 18L-15 14Z',
 'M-25 -12H24Q21 17 0 17Q-21 17 -25 -12ZM-25 -16H24',
 'M-27 -13H23V5L11 13H-20Z',
 'M-26 -6L23 -9L17 8H-19Z',
 'M-24 -11Q0 -19 24 -11V5M-24 -11V5',
 'M-24 0a24 14 0 1 0 48 0a24 14 0 1 0 -48 0',
 'M-26 -19Q-4 -18 22 -5Q21 16 5 16Q-21 21 -26 -19Z',
];
const jewels=[
 'M-5 0a5 5 0 1 0 10 0a5 5 0 1 0 -10 0',
 'M0 0a8 10 0 1 0 1 0Z M0 4a4 6 0 1 0 1 0Z',
 'M0 0L7 11L0 21L-7 11Z',
 'M0 0L3 6L10 6L5 11L6 18L0 14L-6 18L-5 11L-10 6L-3 6Z',
 'M0 0V8M0 8Q16 25 0 26Q-16 25 0 8',
 'M0 0V6L7 23H-7L0 6',
 'M-6 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0',
 'M-6 -6H6V6H-6Z','M-7 -4H7V3H-7Z','M-3 -4H3V4H-3ZM-2 4H2V15H-2Z',
 'M0 0V5Q-6 17 8 17Q-10 26 -8 12Q-7 6 0 5',
 'M0 0Q-11 -8 -7 4Q-18 10 -6 13Q0 23 6 13Q18 10 7 4Q11 -8 0 0',
 'M-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0M-6 13a6 6 0 1 0 12 0a6 6 0 1 0 -12 0',
 'M-2 0H2V7H8V11H2V22H-2V11H-8V7H-2Z',
 'M-6 -4H6V0H-6ZM-6 4H6V8H-6Z',
];
export function Headwear({gear,side=false,rear=false}:{gear?:Equipment;side?:boolean;rear?:boolean}){
  if(!gear)return null;
  const {hat,glasses,ear}=gear;
  return <g stroke={ink} strokeWidth="3" strokeLinejoin="round">
    {hat!==undefined && <g fill={['#466697','#b84b46','#e1b16c','#568178',gold,'#383842','#db8060','#665342','#484451','#987650','#4c5a41',cream,'#97603c','#364e68','#e8b477','#aa535e',cream,'#ac7584'][hat]}>
      <path d={(side ? profileHats : hats)[hat]}/>
      {hat>=8 && <g transform={side?'rotate(6 0 48)':undefined}>
        <path d="M-77 37Q0 30 77 37L78 50Q0 43 -78 50Z" fill={hat===16?cream:hat===13?'#6985a1':'#503f43'}/>
        {[8,12,14,17].includes(hat) && <path d={hat===12?'M-112 27Q-79 52 -40 47H40Q79 52 112 27Q106 69 0 60Q-106 69 -112 27Z':hat===14?'M-87 43L-108 60q9 9 18 0q9 9 18 0H72q9 9 18 0q9 9 18 0L87 43Z':'M-81 45Q-135 60 -61 59H61Q135 60 81 45Z'}/>}
        {[9,10,11].includes(hat) && !rear && <path d={side?'M-79 46L-116 64Q-82 64 -44 46Z':'M-72 46Q0 86 72 46Z'} fill="#463b39"/>}
        {hat===13 && <path d="M-64 30L-49 8M-34 29L-24 2M0 28V-4M34 29L24 2M64 30L49 8" fill="none" stroke="#6985a1"/>}
        {!rear && [10,11,16].includes(hat) && <path transform={side?'translate(-71 0) scale(.46 1)':undefined} d={hat===16?'M-5 5H5V14H14V23H5V32H-5V23H-14V14H-5Z':'M0 5L13 12L9 24L0 30L-9 24L-13 12Z'} fill={hat===16?'#bc4757':gold}/>}
        {hat===15 && (rear || side) && <path d="M-28 21L0 33L28 21V49L0 37L-28 49Z" transform={side?'translate(71 0) scale(.6 1)':undefined} fill={cream}/>}
      </g>}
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
    {glasses!==undefined&&!rear&&<g fill={[3,5,8,9].includes(glasses)?'#283747':'none'} strokeWidth="4">
      <path d={side?'M-44 115L3 119':'M-13 118Q0 112 13 118M-58 115L-76 117M58 115L76 117'} fill="none"/>
      {(side?[1]:[-1,1]).map(i=><path key={i} transform={side?'translate(-64 121) scale(.72 1)':`translate(${34*i} 121) scale(${-i} 1)`} d={frames[glasses]}/>)}
    </g>}
    {ear!==undefined&&(side?[1]:[-1,1]).map(i=><path key={i} d={jewels[ear]} transform={`translate(${side?2:78*i} 138)`} fillRule="evenodd" strokeWidth="1.7" fill={ear===6?ink:ear===0||ear>=10?cream:gold}/>)}
  </g>;
}

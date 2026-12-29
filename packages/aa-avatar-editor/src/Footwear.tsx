import { ink } from './wardrobe';
import type { Equipment } from './equipment';

const shoes = [
  ['#ae473b',17,'M-9 -12H9M-8 -7H8'],
  ['#387772',15,'M-15 -6L0 -10L12 -5'],
  ['#455c79',19,'M-13 -5L-4 -11L3 -5L13 -12'],
  ['#673e34',15,'M-13 -10H12M-3 -10H4'],
  ['#a43b45',14,'M-14 -6Q0 -14 14 -6'],
  ['#d17e89',12,'M0 -7L-8 -12V-4L8 -12V-4Z'],
  ['#33536a',25,'M-8 -17L8 -10L-8 -4M8 -17L-8 -10L8 -4'],
  ['#593928',32,'M-10 -23H10M-10 -16H10M-10 -9H10'],
  ['#e7aa34',37,'M-12 -31H12M-12 -26H12'],
  ['#9e7151',29,'M-12 -22H12'],
  ['#3b8b86',12,'M-14 -4L0 -11L14 -4'],
  ['#986440',10,'M-14 -9L0 -3L14 -9'],
  ['#4e352e',16,'M-12 -7Q0 -13 12 -7M-5 -12L5 -9M5 -12L-5 -9'],
  ['#382e31',28,'M-9 -23L-7 -12M9 -23L7 -12'],
  ['#95713d',20,'M-12 -7L-5 -15L2 -8L9 -15M-10 -4H12'],
  ['#b13938',26,'M-10 -21H10M-10 -16L10 -8M10 -16L-10 -8'],
  ['#58382a',17,'M-14 -7Q0 -4 14 -7M-7 -13H7M-6 -10H6'],
  ['#905534',30,'M-12 -25H12M-8 -20L8 -15L-8 -10L8 -6M8 -20L-8 -15L8 -10L-8 -6'],
  ['#635346',27,'M-11 -21H11V-16H-11ZM-11 -12H11V-7H-11Z'],
  ['#303344',17,'M-13 -6L-6 -11L3 -8L13 -12'],
  ['#557082',14,'M-14 -8Q0 -14 14 -8M-14 -5H14'],
  ['#7b4a54',37,'M-9 -30L9 -19L-9 -8M9 -30L-9 -19L9 -8'],
  ['#ab5471',16,'M0 -8Q-14 -20 -10 -6L0 -8Q14 -20 10 -6Z'],
  ['#693450',13,'M-12 -11L0 -5L12 -11'],
  ['#a03f43',16,'M-9 -6Q6 -6 6 -14M1 -9Q-9 -15 -4 -9M4 -10Q12 -12 10 -6Z'],
  ['#a9747a',14,'M-10 -10H10M-3 -10a3 3 0 1 0 6 0a3 3 0 1 0 -6 0'],
  ['#725541',19,'M-12 -13H12M-3 -16H4V-10H-3Z'],
  ['#986478',20,'M-14 -6H14M-9 -14H9M-9 -10H9'],
] as const;
const cream = '#fff3dc';

// Origin is the floor under the ankle. Profile shoes share the rotating foot frame.
export function Footwear({ gear, side=false, rear=false, sole=false, covered=false }: {
  gear?: Equipment; side?: boolean; rear?: boolean; sole?: boolean; covered?: boolean;
}) {
  if (!gear) return null;
  const { shoes: id } = gear;
  const shoe = id === undefined ? undefined : shoes[id];
  if (!shoe) return null;
  const [color,h,detail] = shoe;
  if (sole) return <g data-part="outsole" stroke={ink} strokeWidth="2.5">
    <path d="M-15 -10C-15 -20 -21 -27 -16 -37C-11 -48 11 -48 16 -37C21 -27 15 -20 15 -10Q15 2 0 2Q-15 2 -15 -10Z" fill="#292929"/>
    <g fill="none" stroke="#858585" strokeWidth="2.7">
      <path d="M-9 -37Q0 -42 9 -37M-12 -31L0 -27L12 -31M-11 -24L0 -20L11 -24"/>
      <path d="M-9 -11L0 -14L9 -11M-8 -6Q0 -3 8 -6"/>
    </g>
  </g>;
  const top = covered ? 18 : Math.max(16,h);
  return <g data-part="footwear" stroke={ink} strokeWidth="2.4" strokeLinejoin="round">
    <path d={side ? `M-13 -${top}H13L15 -2Q14 3 9 3H-31Q-39 -5 -30 -12L-13 -17Z`
      : `M-13 -${top}H13L15 -16Q27 -6 20 2Q5 6 -15 2Q-21 -6 -13 -16Z`} fill={color}/>
      <path d={side ? 'M-33 -2H13' : 'M-15 -2Q1 1 20 -2'} stroke={cream} fill="none" strokeWidth="3"/>
      <path d={rear ? 'M-5 -14V-5H5V-14' : detail} transform={covered && h>18 ? `scale(1 ${18/h})` : side && h<=20 ? 'translate(-8 0)' : undefined} stroke={cream} fill="none" strokeWidth={id===9?6:2.1}/>
  </g>;
}

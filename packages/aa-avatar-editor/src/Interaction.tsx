import { ink } from './wardrobe';
import type { Portrait } from './portrait';
import type { Pose } from './motion';
import type { Equipment } from './equipment';
import { armPose } from './ActionLimbs';

const moods = [[0,0,4],[1,3,5],[3,5,3],[9,1,1],[8,7,2],[6,7,4],[2,2,3],[5,6,2]];
export function expression(face: Portrait, gear: Equipment|undefined, pose: Pose) {
  const id = pose.cheer>.4 ? 5 : gear?.mood;
  if(id===undefined)return face;
  const [eyes,brows,smile]=moods[id];
  return {...face,eyes,brows,smile};
}
export function Held({gear,pose,side=false,rear=false}:{gear?:Equipment;pose:Pose;side?:boolean;rear?:boolean}){
  const id=gear?.prop;
  if(id===undefined)return null;
  const sign=side||rear?1:-1;
  const {handX,handY}=armPose(pose,sign,side,rear);
  const x=side?handX-9:sign*(handX+9);
  return <g transform={`translate(${x} ${handY}) rotate(${pose.step*9-10})`} stroke={ink} strokeWidth="2.3" strokeLinejoin="round" fill="#fff0cf">
    {id===0&&<><path d="M0 8V-44M0 -15Q-17 -13 -14 -28Q-3 -27 0 -15" fill="#669550"/><path d="M0 -34Q-19 -34 -14 -54L-5 -47L0 -57L6 -47L14 -54Q18 -34 0 -34Z" fill="#e56e73"/></>}
    {id===1&&<><path d="M0 10V-52"/><path d="M0 -78L8 -62L26 -60L13 -47L16 -29L0 -37L-16 -29L-13 -47L-26 -60L-8 -62Z" fill="#ffce58"/></>}
    {id===2&&<><path d="M-13 -24H13L10 6H-10Z" fill="#b57959"/><path d="M-16 -28H16V-22H-16ZM0 -29L4 -42H12"/></>}
    {id===3&&<><rect x="-13" y="-29" width="26" height="40" rx="5" fill="#354155"/><path d="M-10 -24H10V3H-10Z" fill="#99d2d3"/></>}
    {id===4&&<><path d="M0 8V-38"/><circle cy="-48" r="16" fill="#f18b8d"/><path d="M0 -47q7 0 5 -6q-8 -9 -14 3q-3 11 13 13" fill="none" stroke="#fff0cf"/></>}
    {id===5&&<><path d="M-10 -10Q0 -35 10 -10" fill="none"/><path d="M-16 -10H16L20 23H-20Z" fill="#ba8147"/><path d="M-10 -3Q0 11 10 -3" fill="none"/></>}
  </g>;
}

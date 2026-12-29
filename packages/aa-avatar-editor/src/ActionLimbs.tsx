import type { Pose } from './motion';
import type { Palette, Sleeve } from './wardrobe';

export function active(p: Pose) {
  return !!(p.run || p.crouch || p.reach || p.flight);
}

// Clothing samples the same joint positions as skin, including during transitions.
function armPose(p: Pose, sign: number, side: boolean) {
  const { run, crouch, reach } = p;
  const stride = sign * p.step / 1.5;
  const wave = sign > 0 ? p.lift : 0;
  const angle = (23 - 154 * wave + p.sway * 22) * Math.PI / 180;
  const shoulder = side ? 0 : 23;
  const elbowX = side ? 7 * run + 24 * stride + 24 * crouch - 35 * reach - 13 * p.sit
    : 52 + 10 * run + 13 * crouch + 21 * reach + 21 * wave;
  const elbowY = 226 - 4 * run - 9 * stride * run - 9 * crouch - 40 * reach - 17 * wave - 5 * p.sit;
  const handX = side ? elbowX - 5 - 25 * run + 18 * crouch - 23 * reach + 18 * stride * (1-run) - 15 * p.sit
    : elbowX + 40 * Math.sin(angle) - 28 * run - 7 * (run - stride * run) + 13 * crouch - reach;
  const handY = elbowY + (side ? 32 : 35 * Math.cos(angle)) - (side ? 39 : 29) * run
    + (side ? 23 : 21) * stride * run - 14 * crouch - 60 * reach - 5 * p.sit;
  return { shoulder, elbowX, elbowY, handX, handY, wave };
}

export function ActionArm({ pose, colors, sign, side, rear = false, part = 'whole', sleeve = 'none' }: {
  pose: Pose; colors: Palette; sign: number; side: boolean; rear?: boolean;
  part?: 'whole' | 'upper' | 'forearm'; sleeve?: Sleeve;
}) {
  const { shoulder, elbowX, elbowY, handX, handY, wave } = armPose(pose, sign, side);
  const upper = `M${shoulder} 198L${elbowX} ${elbowY}`;
  const d = upper + `L${handX} ${handY}`;
  const skin = side && sign < 0 ? colors.skinShade : colors.skin;
  const ink = '#432834';
  const angle = Math.atan2(handY - elbowY, handX - elbowX) * 180 / Math.PI;
  const length = Math.hypot(handX - elbowX, handY - elbowY);
  const long = sleeve === 'long';
  const short = sleeve === 'short';
  const cuff = long ? Math.max(5, length - 9) : Math.hypot(elbowX - shoulder, elbowY - 198) * .69;
  const fold = !rear && (!side || sign > 0) && pose.run > 0;
  const overlay = part === 'forearm';
  if (overlay && !fold) return null;
  const hand = <g transform={`translate(${handX} ${handY}) rotate(${angle - 90})`}>
    {wave > .5 ? <path d="M-9 0L-14 4Q-17 10 -10 8L-8 6L-7 17Q-3 21 -2 13L0 18Q5 21 5 13Q11 19 10 11L9 0" fill={skin} stroke={ink} strokeWidth="2.4"/>
      : <path d="M-9 0Q-5 6 -3 0M2 9V6M6 7V5" stroke={ink} strokeWidth="1.2"/>}
  </g>;
  return <g data-part={part === 'upper' ? 'upper-arm' : part} transform={side ? undefined : `scale(${sign} 1)`} fill="none">
    {!overlay && <>
      <path d={d} stroke={ink} strokeWidth={long ? 28 : 24}/>
      <circle cx={handX} cy={handY} r="12.5" fill={ink}/>
      <path d={d} stroke={long ? colors.top : skin} strokeWidth={long ? 23 : 19}/>
      <circle cx={handX} cy={handY} r="10" fill={skin}/>
      {short && <g transform={`translate(${shoulder} 198) rotate(${Math.atan2(elbowY-198, elbowX-shoulder)*180/Math.PI})`}>
        <path d={`M0 -13Q-13 -12 -12 0Q-13 12 0 13L${cuff} 14V-14Z`} fill={colors.top} stroke={ink} strokeWidth="2.5"/>
        <path d={`M${cuff-4} -12v24`} stroke={ink} opacity=".32" strokeWidth="1.5"/>
      </g>}
      {!fold && hand}
    </>}
    <g transform={`translate(${elbowX} ${elbowY}) rotate(${angle})`}>
      {fold && <path d={`M4 -10.6L${length} -9.5A10.2 10.2 0 1 1 ${length} 9.5L4 10.6`}
        fill={skin} stroke={ink} strokeWidth="2.5" opacity={pose.run}/>}
      {long && <>
        <path d={`M0 -12.6L${cuff} -12V12L0 12.6`} fill={colors.top} stroke={ink} strokeWidth="2.5"/>
        <path d={`M${cuff-4} -11v22`} stroke={ink} opacity=".36" strokeWidth="1.5"/>
      </>}
    </g>
    {fold && hand}
  </g>;
}

export function ProfileLeg({ pose: p, colors, sign }: { pose: Pose; colors: Palette; sign: number }) {
  const swing = sign * p.swing / 1.5;
  const step = sign * p.step / 1.5;
  const lift = Math.max(0, swing) * p.run;
  const ankle = -step * 34 + lift * 15 + p.flight * 13;
  const sole = 346 - Math.max(0, p.y) * p.run - 21 * p.crouch - 13 * p.flight - 31 * lift + 2 * p.run;
  const knee = ankle / 2 - 28 * p.crouch - 17 * p.flight - lift * 25 - p.run * 6;
  const y = 302 - 10 * p.crouch - 18 * lift - 6 * p.flight;
  const d = `M0 267L${knee} ${y}L${ankle} ${sole-14}L${ankle-17} ${sole-12}`;
  return <g data-part="side-leg" fill="none">
    <path d={d} stroke="#432834" strokeWidth="24"/>
    <path d={d} stroke={sign < 0 ? colors.skinShade : colors.skin} strokeWidth="19"/>
  </g>;
}

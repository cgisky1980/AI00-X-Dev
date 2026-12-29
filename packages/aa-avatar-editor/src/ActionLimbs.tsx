import type { Pose } from './motion';
import type { Palette, Sleeve } from './wardrobe';

export function active(p: Pose) {
  return !!(p.run || p.crouch || p.reach || p.flight);
}

// Clothing samples the same joint positions as skin, including during transitions.
export function armPose(p: Pose, sign: number, side: boolean) {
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
  const t = p.fitting;
  return { shoulder, wave,
    elbowX: elbowX + ((side ? 0 : 66) - elbowX) * t,
    elbowY: elbowY + (198 - elbowY) * t,
    handX: handX + ((side ? 0 : 100) - handX) * t,
    handY: handY + ((side ? 201 : 198) - handY) * t,
  };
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
    {wave > .5 ? <path d="M-9 -4Q-19 1 -15 6Q-13 8 -9 5L-8 17Q-5 21 -3 16L-3 10L-2 20Q1 23 3 19L3 10L4 16Q7 20 8 15L8 9Q13 15 12 8L9 -4" fill={skin} stroke={ink} strokeWidth="2"/>
      : fold ? <>
        <path d="M-9 -4Q-13 1 -8 5Q-4 6 -2 1Q-1 -2 -6 -2" fill={skin} stroke={ink} strokeWidth="1.6"/>
        <path d="M-3 9L-3 6M2 9L2 5M7 7L6 4" stroke={ink} strokeWidth="1.15"/>
      </> : <>
        <path d="M-9 -5Q-16 1 -12 5Q-10 7 -8 4L-7 11Q-5 15 -3 12Q0 17 3 12Q7 14 8 9Q12 9 10 2L9 -4" fill={skin} stroke={ink} strokeWidth="2"/>
        <path d="M-3 12L-3 5M3 12V6M8 9L7 4" stroke={ink} strokeWidth="1.15"/>
      </>}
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

export function ProfileLeg({ pose: p, colors, sign, pants }: { pose: Pose; colors: Palette; sign: number; pants: boolean }) {
  const swing = sign * p.swing / 1.5;
  const step = sign * p.step / 1.5;
  const lift = Math.max(0, swing) * (14 + 17 * p.run);
  const ankle = -step * 34 + lift * .48 + p.flight * 13 - p.sit * 81;
  const sole = 346 - Math.max(0, p.y) - 13 * p.flight - lift;
  const knee = ankle / 2 - 24 * p.crouch - 16 * p.flight - lift * .8 - p.run * 6 - 3 * p.sit;
  const y = 302 - 10 * p.crouch - .58 * lift - 6 * p.flight - 29 * p.sit;
  const d = `M0 266Q${knee*.45} ${281-7*p.sit} ${knee} ${y}L${ankle} ${sole-15}`;
  const footAngle = 86 * p.sit;
  const pivot = `translate(${ankle} ${sole-15}) rotate(${footAngle})`;
  const skin = sign < 0 ? colors.skinShade : colors.skin;
  return <g data-part="side-leg" fill="none">
    <path d={d} stroke="#432834" strokeWidth="29"/>
    <path transform={pivot} d="M-11 -4q-2 5 -13 6c-9 1 -9 12 0 13h28q12 0 7 -19Z" stroke="#432834" fill={skin} strokeWidth="2.7"/>
    <path d={d} stroke={skin} strokeWidth="24"/>
    {pants && <g>
      <path d={d} stroke="#432834" strokeWidth="36" strokeLinecap="butt"/>
      <path d={d} stroke={sign < 0 ? colors.skirtShade : colors.skirt} strokeWidth="31" strokeLinecap="butt"/>
      <path d={`M0 266L${knee} ${y}L${ankle} ${sole-20}`} stroke={colors.skirtTrim} strokeWidth="3"/>
      <path d="M-16 0H16" transform={`translate(${ankle} ${sole-15}) rotate(${Math.atan2(knee-ankle, sole-15-y)*180/Math.PI})`} stroke="#432834" strokeWidth="3"/>
    </g>}
    <path transform={pivot} d="M-29 9q4 -4 8 -1m-4 5q0 -3 3 -4m2 4l2 -3" stroke="#432834" opacity=".72" strokeWidth="1.1"/>
  </g>;
}

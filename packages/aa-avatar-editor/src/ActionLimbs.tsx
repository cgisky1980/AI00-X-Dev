import { Footwear } from './Footwear';
import type { Equipment } from './equipment';
import type { Pose } from './motion';
import type { Palette, Sleeve } from './wardrobe';

export function active(p: Pose) {
  return !!(p.run || p.crouch || p.reach || p.flight);
}

// Clothing samples the same joint positions as skin, including during transitions.
export function armPose(p: Pose, sign: number, side: boolean, rear = false) {
  const { run, crouch, reach } = p;
  const stride = sign * p.step / 1.5;
  // The arm advances with the opposite foot. Project the swing into the image plane.
  const swing = side ? 0 : -sign * p.step * (1 - run);
  const forward = Math.max(0, swing);
  const nearSwing = rear ? Math.max(0, -swing) : forward;
  const wave = sign > 0 ? p.lift : 0;
  const angle = (23 + 136 * wave + (sign > 0 ? p.sway * 16 : 0)) * Math.PI / 180;
  const shoulder = side ? 0 : 36;
  const elbowX = side ? 7 * run + 24 * stride + 24 * crouch - 35 * reach - 13 * p.sit
    : 59 - 5 * swing ** 2 + 6 * run + 10 * crouch + 18 * reach + 19 * wave;
  const elbowY = 226 - 4 * swing ** 2 - 4 * run - 9 * stride * run - 9 * crouch - 40 * reach - 35 * wave - 5 * p.sit;
  const handX = side ? elbowX - 5 - 25 * run + 18 * crouch - 23 * reach + 18 * stride * (1-run) - 15 * p.sit
    : elbowX + 32 * Math.sin(angle) - 9 * swing ** 2 - 17 * nearSwing - 28 * run - 7 * (run - stride * run) + 13 * crouch - reach;
  const handY = elbowY + (side ? 32 : 35 * Math.cos(angle)) - (side ? 39 : 29) * run
    + (side ? 23 : 21) * stride * run - 12 * forward + 5 * nearSwing - 14 * crouch - 60 * reach - 5 * p.sit;
  const show = (side ? sign>0 : sign<0) ? p.present : 0;
  const t = p.fitting;
  return { shoulder, wave,
    elbowX: elbowX + ((side ? 0 : 75) - elbowX) * t,
    elbowY: elbowY + (198 - elbowY) * t,
    handX: handX + show*(side?-26:16) + ((side ? 0 : 109) - handX) * t,
    handY: handY - 46*show + ((side ? 201 : 198) - handY) * t,
  };
}

export function ActionArm({ pose, colors, sign, side, rear = false, part = 'whole', sleeve = 'none' }: {
  pose: Pose; colors: Palette; sign: number; side: boolean; rear?: boolean;
  part?: 'whole' | 'upper' | 'forearm'; sleeve?: Sleeve;
}) {
  const { shoulder, elbowX, elbowY, handX, handY, wave } = armPose(pose, sign, side, rear);
  const upper = `M${shoulder} 198L${elbowX} ${elbowY}`;
  const d = wave && !rear ? upper : upper + `L${handX} ${handY}`;
  const skin = side && sign < 0 ? colors.skinShade : colors.skin;
  const ink = '#432834';
  const angle = Math.atan2(handY - elbowY, handX - elbowX) * 180 / Math.PI;
  const length = Math.hypot(handX - elbowX, handY - elbowY);
  const long = sleeve === 'long';
  const short = sleeve === 'short';
  const cuff = long ? Math.max(5, length - 9) : Math.hypot(elbowX - shoulder, elbowY - 198) * .69;
  const fold = !rear && (!side || sign > 0) && pose.run > 0;
  const overlay = part === 'forearm';
  if (overlay && wave > 0) {
    // Rising on the viewer's right, palm forward and thumb toward the face.
    const wrist = Math.max(5, length - 8);
    return <g data-part="wave-hand" transform={`translate(${elbowX} ${elbowY}) rotate(${angle + 90})`}>
      <path d={`M-10 0L-9 -${wrist}H9L10 0`} fill={skin} stroke={ink} strokeWidth="2.3"/>
      {long && <>
        <path d={`M-12.6 0L-12 -${wrist}H12L12.6 0`} fill={colors.top} stroke={ink} strokeWidth="2.5"/>
        <path d={`M-11 ${4-wrist}h22`} stroke={ink} opacity=".36" strokeWidth="1.5"/>
      </>}
      <g transform={`translate(0 ${-wrist}) rotate(${wave * 15 - pose.sway * 11})`}>
        <path d="M-8 0Q-10 -5 -16 -10C-21 -16 -16 -19 -10 -14L-13 -25Q-13 -31 -9 -29L-5 -18L-6 -31Q-5 -36 -1 -33L1 -19L3 -30Q6 -34 8 -29L7 -17L11 -24Q15 -26 15 -21L12 -9Q11 -4 8 0" fill={skin} stroke={ink} strokeWidth="2.1"/>
        <path d="M-10 -14Q-3 -12 -4 -6M0 -15Q4 -17 8 -15" stroke={ink} strokeWidth="1.2" opacity=".68"/>
      </g>
    </g>;
  }
  const near = !side && !pose.run && sign * pose.step * (rear ? 1 : -1) > 0;
  if (overlay && !fold && !near) return null;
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
      {(!wave || rear) && <circle cx={handX} cy={handY} r="12.5" fill={ink}/>}
      <path d={d} stroke={long ? colors.top : skin} strokeWidth={long ? 23 : 19}/>
      {(!wave || rear) && <circle cx={handX} cy={handY} r="10" fill={skin}/>}
      {short && <g transform={`translate(${shoulder} 198) rotate(${Math.atan2(elbowY-198, elbowX-shoulder)*180/Math.PI})`}>
        <path d={`M0 -13Q-13 -12 -12 0Q-13 12 0 13L${cuff} 14V-14Z`} fill={colors.top} stroke={ink} strokeWidth="2.5"/>
        <path d={`M${cuff-4} -12v24`} stroke={ink} opacity=".32" strokeWidth="1.5"/>
      </g>}
      {!fold && (!wave || rear) && hand}
    </>}
    <g transform={`translate(${elbowX} ${elbowY}) rotate(${angle})`}>
      {overlay && near && !long && <path d={`M0 -9.5H${length}a9.5 9.5 0 0 1 0 19H0`} fill={skin} stroke={ink} strokeWidth="2.5"/>}
      {fold && <path d={`M4 -10.6L${length} -9.5A10.2 10.2 0 1 1 ${length} 9.5L4 10.6`}
        fill={skin} stroke={ink} strokeWidth="2.5" opacity={pose.run}/>}
      {long && (!wave || rear) && <>
        <path d={`M0 -12.6L${cuff} -12V12L0 12.6`} fill={colors.top} stroke={ink} strokeWidth="2.5"/>
        <path d={`M${cuff-4} -11v22`} stroke={ink} opacity=".36" strokeWidth="1.5"/>
      </>}
    </g>
    {(fold || (overlay && near)) && hand}
  </g>;
}

export function ProfileLeg({ pose: p, colors, sign, pants, denim, gear }: { gear?: Equipment; pose: Pose; colors: Palette; sign: number; pants: boolean; denim: boolean }) {
  const swing = sign * p.swing / 1.5;
  const step = sign * p.step / 1.5;
  const lift = Math.max(0, swing) * (18 + 6 * p.run);
  const ankle = -step * (39 - 5 * p.run) + lift * (.25 + .9 * p.run) + p.flight * 13 - p.sit * 81;
  const sole = 346 - Math.max(0, p.y) + (1-p.run) * 3 * p.step ** 2 - 13 * p.flight - lift;
  const knee = ankle / 2 - 24 * p.crouch - 16 * p.flight - lift * (.57 + .23 * p.run) - p.run * 6 - 3 * p.sit;
  const y = 302 - 10 * p.crouch - .58 * lift - 6 * p.flight - 29 * p.sit;
  const d = `M0 266Q${knee*.45} ${281-7*p.sit} ${knee} ${y}L${ankle} ${sole-15}`;
  const footAngle = 86 * p.sit - 1.8 * lift * p.run;
  const pivot = `translate(${ankle} ${sole-15}) rotate(${footAngle})`;
  const skin = sign < 0 ? colors.skinShade : colors.skin;
  const angle = Math.atan2(knee - ankle, sole - 15 - y);
  const dx = 16.5 * Math.cos(angle);
  const dy = 16.5 * Math.sin(angle);
  const end = sole - 15;
  const front = knee - dx;
  const back = knee + dx;
  const hip = p.run * (.65 + .35 * Math.max(0, swing));
  const trouser = `M-35 252H30
    C${31+6*hip} ${274 + 19*p.sit} ${back - .22*knee+hip*(33-back)} ${y+dy-7+hip*(294-y-dy)} ${back} ${y+dy}
    L${ankle+dx} ${end+dy}L${ankle-dx} ${end-dy}
    Q${front} ${y-dy+3} ${front} ${y-dy}
    Q${-34-12*p.sit} ${270-13*p.sit} -35 252Z`;
  return <g data-part="side-leg" fill="none">
    {!pants && <path d={d} stroke="#432834" strokeWidth="29"/>}
    <path transform={pivot} d="M-11 -4q-2 5 -13 6c-9 1 -9 12 0 13h28q12 0 7 -19Z" stroke="#432834" fill={skin} strokeWidth="2.7"/>
    {!pants && <path d={d} stroke={skin} strokeWidth="24"/>}
    <g transform={pivot}><g transform="translate(0 15)"><Footwear side gear={gear} covered={pants}/></g></g>
    {pants && gear?.shoes === undefined && gear?.socks === undefined && <circle cx={ankle} cy={end} r="11" fill={skin}/>}
    {pants && <g>
      {sign < 0 && p.sit < .01 ? <>
        <path d={d} stroke="#432834" strokeWidth="36" strokeLinecap="butt"/>
        <path d={d} stroke={colors.skirtShade} strokeWidth="31" strokeLinecap="butt"/>
      </> : <path d={trouser} fill={colors.skirt} stroke="#432834" strokeWidth="2.7"/>}
      {denim ? <path d="M-13 -5H13" transform={`translate(${ankle} ${end}) rotate(${angle*180/Math.PI})`} stroke={colors.skirtTrim} strokeWidth="6"/> : <path d={`M0 262Q${knee} ${y-5} ${knee} ${y}L${ankle+4*Math.sin(angle)} ${end-4*Math.cos(angle)}`} stroke={colors.skirtTrim} strokeWidth="3"/>}
      <path d="M-16 0H16" transform={`translate(${ankle} ${sole-15}) rotate(${angle*180/Math.PI})`} stroke="#432834" strokeWidth="3"/>
    </g>}
    {gear?.shoes === undefined && gear?.socks === undefined && <path transform={pivot} d="M-29 9q4 -4 8 -1m-4 5q0 -3 3 -4m2 4l2 -3" stroke="#432834" opacity=".72" strokeWidth="1.1"/>}
  </g>;
}

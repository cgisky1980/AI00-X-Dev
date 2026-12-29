import type { Pose } from './motion';
import type { Palette } from './wardrobe';

export function active(p: Pose) {
  return !!(p.run || p.crouch || p.reach || p.flight);
}

// Draw the arm in two passes to keep the shoulder and elbow seamless.
export function ActionArm({ pose: p, colors, sign, side, rear = false }: {
  pose: Pose; colors: Palette; sign: number; side: boolean; rear?: boolean;
}) {
  const { run, crouch, reach } = p;
  const stride = sign * p.step / 1.5 * run;
  const forward = (run - stride) / 2;
  const shoulder = side ? 0 : 35;
  const elbowX = side ? 7 * run + 24 * stride + 24 * crouch - 35 * reach
    : 52 + 10 * run + 13 * crouch + 21 * reach;
  const elbowY = 226 - 4 * run - 9 * stride - 9 * crouch - 40 * reach;
  const handX = side ? elbowX - 5 - 25 * run + 18 * crouch - 23 * reach
    : elbowX + 16 - 23 * run - 20 * forward + 13 * crouch - 1 * reach;
  const handY = elbowY + 32 - 39 * run + 23 * stride - 14 * crouch - 60 * reach;
  const d = `M${shoulder} 200Q${(shoulder + elbowX)/2} 205 ${elbowX} ${elbowY}L${handX} ${handY}`;
  const skin = (side && sign < 0) || (rear && forward > .5) ? colors.skinShade : colors.skin;
  return <g transform={side ? undefined : `scale(${sign} 1)`} fill="none">
    <path d={d} stroke="#432834" strokeWidth="24"/>
    <circle cx={handX} cy={handY} r="12.5" fill="#432834"/>
    <path d={d} stroke={skin} strokeWidth="19"/>
    <circle cx={handX} cy={handY} r="10" fill={skin}/>
    <path transform={`translate(${handX} ${handY}) rotate(${side ? 80 * run : 18 * run})`}
      d="M-8 1Q-4 6 -3 0M2 9V6M6 7V5" stroke="#432834" strokeWidth="1.2"/>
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

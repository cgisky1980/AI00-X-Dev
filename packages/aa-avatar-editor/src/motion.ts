export const motions = {
  bow: { name:'鞠躬', ms:1600, loop:false },
  cheer: { name:'欢呼', ms:1400, loop:false },
  present: { name:'展示', ms:2200, loop:false },
  fitting: { name: 'T 型试衣', ms: 280, loop: false },
  still: { name: '站立', ms: 1, loop: false },
  idle: { name: '呼吸', ms: 3300, loop: true },
  wave: { name: '挥手', ms: 2350, loop: false },
  walk: { name: '行走', ms: 960, loop: true },
  run: { name: '跑步', ms: 570, loop: true },
  jump: { name: '跳跃', ms: 1120, loop: false },
  sit: { name: '坐下', ms: 1100, loop: false },
};
export type Motion = keyof typeof motions;

export function samplePose(action: Motion, elapsed: number) {
  const clip = motions[action];
  const cycles = Math.max(0, elapsed) / clip.ms;
  const t = clip.loop ? cycles % 1 : Math.min(1, cycles);
  const phase = t * 2 * Math.PI;
  const stride = action === 'walk' ? 1 : action === 'run' ? 1.5 : 0;
  const step = Math.sin(phase) * stride;
  const swing = Math.cos(phase) * stride;
  const pulse = t===1 ? 0 : Math.sin(Math.PI*t)**2;
  const bow = action==='bow' ? pulse : 0;
  const cheer = action==='cheer' ? pulse : 0;
  const present = action==='present' ? pulse : 0;
  const lift = action === 'wave' && t < 1 ? Math.sin(Math.PI / 2 * Math.min(1, t * 5, (1 - t) * 4)) ** 2 : 0;
  const sway = Math.sin((t - 0.2) * Math.PI * 8) * lift;
  const sit = action === 'sit' ? t * t * (3 - 2 * t) : 0;
  const breath = action === 'idle' ? 1 - Math.cos(phase) : 0;
  const run = action === 'run' ? 1 : 0;
  const jump = action === 'jump' ? t : 0;
  const ramp = (start: number, end: number) => {
    const u = Math.min(1, Math.max(0, (jump - start) / (end - start)));
    return u * u * (3 - 2 * u);
  };
  const load = ramp(0, .23) - ramp(.23, .35);
  const land = ramp(.74, .825) - ramp(.825, 1);
  const crouch = load + .74 * land;
  const air = Math.max(0, Math.min(1, (jump - .35) / .39));
  const flight = 4 * air * (1 - air);
  const reach = ramp(.245, .44) - ramp(.61, .82);
  const runBob = run * (2 + 6 * Math.cos(2 * phase));
  // Delay the tips relative to the stride. Single-shot clips settle at both ends.
  const hairSwing = stride ? stride * (4 * Math.cos(phase - .65) + 2 * Math.sin(2 * phase - .9))
    : action === 'jump' ? -6 * load + 8 * Math.sin(air * 2 * Math.PI) + 6 * land
    : action === 'sit' ? 4 * Math.sin(phase) * Math.sin(Math.PI * t)
    : lift * 3 * Math.sin((t - .24) * Math.PI * 8) + breath * .48;
  return {
    cheer, present,
    tailSwing: stride ? stride * (4 * Math.cos(phase - 1.28) + 2 * Math.sin(2 * phase - 1.9)) : hairSwing,
    fitting: action === 'fitting' ? t * t * (3 - 2 * t) : 0,
    run, crouch, reach:reach+cheer, flight, hairSwing, lift, sway, step, swing, sit,
    y: 55 * sit + 21 * crouch - 47 * flight + runBob - (1 - run) * 3 * step ** 2,
    nod: 14*bow -5 * lift + sway + 2 * step + 3 * sit,
    rise: 15*bow - 5*cheer + 4 * crouch - 3 * lift + sway - breath,
    blink: (action === 'wave' || action === 'idle') && Math.abs(t - 0.46) < 0.026 ? 1 : 0,
  };
}
export type Pose = ReturnType<typeof samplePose>;

export function mixPose(from: Pose, to: Pose, weight: number): Pose {
  const pose = { ...from };
  for (const key of Object.keys(pose) as Array<keyof Pose>) {
    pose[key] = from[key] + (to[key] - from[key]) * Math.min(1, Math.max(0, weight));
  }
  return pose;
}

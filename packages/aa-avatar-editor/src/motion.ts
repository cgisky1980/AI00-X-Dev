export const motions = {
  still: { name: '站立', ms: 1, loop: false },
  idle: { name: '呼吸', ms: 3300, loop: true },
  wave: { name: '挥手', ms: 2350, loop: false },
  walk: { name: '行走', ms: 960, loop: true },
  run: { name: '跑步', ms: 570, loop: true },
  jump: { name: '跳跃', ms: 940, loop: false },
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
  const lift = action === 'wave' && t < 1 ? Math.sin(Math.PI / 2 * Math.min(1, t * 5, (1 - t) * 4)) ** 2 : 0;
  const sway = Math.sin((t - 0.2) * Math.PI * 8) * lift;
  const sit = action === 'sit' ? t * t * (3 - 2 * t) : 0;
  const breath = action === 'idle' ? 1 - Math.cos(phase) : 0;
  const air = action === 'jump' ? Math.min(1, Math.max(0, (t - 0.2) / 0.6)) : 0;
  const crouch = action === 'jump' ? Math.sin(Math.PI * Math.min(1, 5 * Math.min(t, 1 - t))) ** 2 : 0;
  // Delay the tips relative to the stride. Single-shot clips settle at both ends.
  const hairSwing = stride ? stride * (4 * Math.cos(phase - .65) + 2 * Math.sin(2 * phase - .9))
    : action === 'jump' ? 10 * Math.sin(phase * 2 - .35) * Math.sin(Math.PI * t)
    : action === 'sit' ? 4 * Math.sin(phase) * Math.sin(Math.PI * t)
    : lift * 3 * Math.sin((t - .24) * Math.PI * 8) + breath * .48;
  return {
    hairSwing, lift, sway, step, swing, sit,
    y: 33 * sit + 8 * crouch - 102 * air * (1 - air) - 3 * step ** 2,
    nod: -5 * lift + sway + 2 * step + 3 * sit,
    rise: -3 * lift + sway - breath,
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

import { useEffect, useRef, useState } from 'react';
import { BaseAvatar, type BaseDirection } from './BaseAvatar';
import { motions, mixPose, samplePose, type Motion } from './motion';
import type { BaseLook } from './wardrobe';

export function AnimatedBase({ direction, look, action }: { direction: BaseDirection; look: BaseLook; action: Motion }) {
  const [pose, setPose] = useState(() => samplePose('still', 0));
  const current = useRef(pose);
  useEffect(() => {
    const start = performance.now();
    const initial = current.current;
    const clip = motions[action];
    let frame = requestAnimationFrame(tick);
    function tick(now: number) {
      const elapsed = Math.max(0, now - start);
      current.current = mixPose(initial, samplePose(action, elapsed), elapsed / 160);
      setPose(current.current);
      if (clip.loop || elapsed < Math.max(160, clip.ms)) frame = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(frame);
  }, [action]);
  return <BaseAvatar direction={direction} look={look} pose={pose} />;
}

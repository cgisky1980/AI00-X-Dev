import type { Portrait } from './portrait';
import type { Pose } from './motion';

// Transient expression overrides never change the authored portrait.
export function expression(face: Portrait, pose: Pose): Portrait {
  if (pose.cheer > .3) return { ...face, smile: 10, glint: 3 };
  if (pose.lift > .35) return { ...face, smile: 4 };
  if (pose.bow > .35) return { ...face, smile: 1 };
  if (pose.present > .35) return { ...face, smile: 6 };
  if (pose.flight > .3) return { ...face, smile: 15, glint: 2 };
  if (pose.crouch > .42 || pose.run > .5) return { ...face, brows: 9, smile: 3 };
  if (pose.sit > .7) return { ...face, smile: 1 };
  return face;
}

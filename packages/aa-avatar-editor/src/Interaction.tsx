import type { Portrait } from './portrait';
import type { Pose } from './motion';
import type { Equipment } from './equipment';

const moods = [[0,0,4],[1,3,5],[3,5,3],[9,1,1],[8,7,2],[6,7,4],[2,2,3],[5,6,2]];
export function expression(face: Portrait, gear: Equipment|undefined, pose: Pose) {
  const id = pose.cheer>.4 ? 5 : gear?.mood;
  if(id===undefined)return face;
  const [eyes,brows,smile]=moods[id];
  return {...face,eyes,brows,smile};
}

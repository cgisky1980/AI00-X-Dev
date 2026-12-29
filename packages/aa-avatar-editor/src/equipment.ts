export const options = {
  beard: ['胡茬','八字胡','卷翘胡','山羊胡','短络腮','长络腮'],
  mood: ['大笑','甜笑','委屈','困倦','喜欢','惊喜','严肃','呆萌'],
  hat: ['鸭舌帽','贝雷帽','渔夫帽','绒球帽','王冠','尖耳帽','狸猫帽','宽檐帽'],
  glasses: ['圆框','方框','猫眼镜','飞行镜','爱心镜','运动镜'],
  ear: ['珍珠耳钉','圆环','菱形坠','星星坠','水滴坠','流苏'],
  shoes: ['帆布鞋','板鞋','跑鞋','乐福鞋','玛丽珍','芭蕾鞋','高帮鞋','马丁靴','雨靴','雪地靴','凉鞋','木屐'],
  socks: ['船袜','短袜','中筒袜','双杠袜','过膝袜','菱格袜','花边袜','圆点袜'],
} as const;
export type Equipment = Partial<Record<keyof typeof options, number>>;
export function readEquipment(value: unknown): Equipment | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const result: Equipment = {};
  for (const [key, id] of Object.entries(value)) {
    // Retire old wardrobe props without discarding unrelated selections.
    if (key === 'prop' || key === 'bag') continue;
    if (!Object.hasOwn(options,key) || !Number.isInteger(id) || id < 0 || id >= options[key as keyof Equipment].length) return;
    result[key as keyof Equipment] = id;
  }
  return result;
}

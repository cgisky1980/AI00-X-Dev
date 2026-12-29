export const options = {
  shoes: ['帆布鞋','板鞋','跑鞋','乐福鞋','玛丽珍','芭蕾鞋','高帮鞋','马丁靴','雨靴','雪地靴','凉鞋','木屐'],
  socks: ['船袜','短袜','中筒袜','双杠袜','过膝袜','菱格袜','花边袜','圆点袜'],
} as const;
export type Equipment = Partial<Record<keyof typeof options, number>>;
export function readEquipment(value: unknown): Equipment | undefined {
  if (!value || typeof value !== 'object') return;
  const result: Equipment = {};
  for (const [key, id] of Object.entries(value)) {
    if (!Object.hasOwn(options,key) || !Number.isInteger(id) || id < 0 || id >= options[key as keyof Equipment].length) return;
    result[key as keyof Equipment] = id;
  }
  return result;
}

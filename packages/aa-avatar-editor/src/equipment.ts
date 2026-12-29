export const options = {
  beard: ['胡茬','八字胡','卷翘胡','山羊胡','短络腮','长络腮','细须','燕尾胡'],
  mood: ['大笑','甜笑','委屈','困倦','喜欢','惊喜','严肃','呆萌'],
  hat: ['鸭舌帽','贝雷帽','渔夫帽','绒球帽','王冠','尖耳帽','狸猫帽','宽檐帽','礼帽','报童帽','军帽','船长帽','牛仔帽','针织帽','花边帽','蝴蝶结帽','护士帽','小圆帽'],
  glasses: ['圆框','方框','猫眼镜','飞行镜','爱心镜','运动镜','六角镜','眉框镜','护目镜','窄框镜','半框镜','椭圆镜','蝶形镜'],
  ear: ['珍珠耳钉','圆环','菱形坠','星星坠','水滴坠','流苏','黑耳钉','方钉','耳扣','短链','银月','樱花','双珠','十字坠','双环扣'],
  shoes: ['帆布鞋','板鞋','跑鞋','乐福鞋','玛丽珍','芭蕾鞋','高帮鞋','马丁靴','雨靴','雪地靴','凉鞋','木屐','德比鞋','切尔西靴','越野鞋','篮球鞋','牛津鞋','登山靴','工装靴','滑板鞋','布面鞋','绑带靴','蝴蝶鞋','尖头鞋','绣花鞋','珍珠鞋','搭扣鞋','松糕鞋'],
  socks: ['船袜','短袜','中筒袜','双杠袜','过膝袜','菱格袜','花边袜','圆点袜','护踝袜','足球袜','山纹袜','条纹袜','护腿袜','蕾丝袜','缎带袜','星星袜','竖纹袜','菱花袜'],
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

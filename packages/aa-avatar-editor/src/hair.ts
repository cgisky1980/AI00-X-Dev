// Stable IDs are persisted independently of the translated titles and display order.
export const groups = ['男款', '女款'] as const;
export const fringes = {
  crop: 'L-65 63L-37 70L-35 62L-4 69L6 60L38 65L41 59L67 68L76 122',
  blunt: 'L-65 81L-26 85L-20 68L-18 86L28 86L37 66L36 84L65 81L76 122',
  curtain: 'Q-70 83 -32 72Q-5 63 0 39Q11 72 48 78Q70 82 76 122',
  sweep: 'Q-65 93 -29 87L-42 95Q12 89 34 44Q34 70 64 84L76 122',
  spikes: 'L-65 80L-73 88L-31 58L-43 91L-4 63L-9 98L34 60L29 82L54 71L76 122',
  heart: 'Q-71 57 -25 62Q-1 64 0 89Q6 55 40 65Q68 69 76 122',
  airy: 'L-61 87Q-35 82 -32 54L-30 88Q-13 84 -9 57L-5 94Q12 75 14 53Q19 85 44 87L39 65L65 86L76 122',
  curl: 'Q-68 68 -38 71C-12 78 -35 100 -47 83C-29 115 2 81 -10 55Q17 91 41 77Q66 66 76 122',
  arch: 'Q-68 55 -35 54Q0 35 42 58Q70 64 76 122',
  crescent: 'Q-64 71 -42 56Q-29 95 38 92L25 81L58 86L76 122',
  jagged: 'L-61 62L-48 83L-27 52L-17 77L1 44L25 74L33 54L60 82L76 122',
  cloud: 'Q-80 72 -54 79Q-39 91 -25 75Q-6 98 13 78Q39 93 47 76Q74 85 76 122',
  split: 'L-56 81L-36 91L-44 74L-8 90L0 54L10 90L51 82L65 70L76 122',
  hook: 'Q-70 83 -56 71C-24 46 19 44 4 75Q-2 86 -14 79C21 114 45 68 29 45Q61 54 76 122',
  scallop: 'L-66 77Q-46 89 -28 76Q-1 99 25 76Q47 90 66 77L76 122',
  v: 'L-59 72L-36 66L0 96L37 66L59 72L76 122',
};
export type FringeId = keyof typeof fringes;
export const cuts = {
  close: 145, texture: 160, spike: 158, puff: 164, bob: 188, flip: 196, bell: 205,
  shoulder: 222, lob: 239, wave: 248, long: 282, cascade: 292, curls: 267,
  high: 152, low: 169, fountain: 155, twins: 150, ribbons: 169, bunches: 158,
  bun: 151, buns: 156, knots: 169, braid: 155, plaits: 164, loop: 165,
};
export type Cut = keyof typeof cuts;
type Style = readonly [id: string, name: string, cut: Cut, fringe: FringeId];
const catalog: readonly (readonly Style[])[] = [
  [
    ['crew','板寸','close','crop'], ['part','三七分','close','sweep'], ['ivy','学院中分','close','curtain'],
    ['wolf','小狼尾','texture','spikes'], ['wind','风吹碎发','texture','jagged'], ['quiff','复古卷','texture','hook'],
    ['flame','火焰刺','spike','spikes'], ['thorn','刺猬头','spike','crop'], ['wool','羊毛卷','puff','cloud'], ['soda','汽水卷','puff','curl'],
  ], [
    ['chestnut','层次短发','bob','airy'], ['page','齐刘海','bob','blunt'], ['peach','桃心短发','bob','heart'],
    ['mod','斜分波波','bob','sweep'], ['fin','燕尾短发','flip','split'], ['petal','花瓣外翘','flip','scallop'],
    ['jay','飞羽短发','flip','jagged'], ['bell','铃兰内扣','bell','curtain'], ['berry','莓果卷','bell','curl'], ['kite','风筝短发','bell','v'],
  ], [
    ['mist','轻薄披肩','shoulder','airy'], ['hime','锁骨姬发','shoulder','blunt'], ['dusk','暮色侧分','shoulder','crescent'],
    ['linen','自然中分','lob','curtain'], ['leaf','碎叶中发','lob','spikes'], ['book','书卷中发','lob','sweep'],
    ['sea','海盐波纹','wave','hook'], ['rose','玫瑰中卷','wave','curl'], ['milk','奶油卷','wave','cloud'], ['frost','霜花卷','wave','split'],
  ], [
    ['silk','丝绸直发','long','arch'], ['ink','墨色姬发','long','blunt'], ['rain','雨丝长发','long','airy'], ['moon','月牙直发','long','crescent'],
    ['fall','瀑布长发','cascade','curtain'], ['tide','潮汐长卷','cascade','heart'], ['birch','白桦长发','cascade','split'],
    ['lace','蕾丝卷','curls','scallop'], ['jelly','水母卷','curls','v'], ['mermaid','人鱼长卷','curls','sweep'],
  ], [
    ['runner','运动高马尾','high','arch'], ['comet','彗星高马尾','high','spikes'], ['arrow','箭羽马尾','high','v'], ['pearl','珍珠马尾','high','blunt'],
    ['tea','低束马尾','low','curtain'], ['reed','芦苇低束','low','airy'], ['tulip','郁金香低束','low','sweep'],
    ['spray','喷泉马尾','fountain','hook'], ['sparrow','雀尾','fountain','jagged'], ['lily','百合花束','fountain','heart'],
  ], [
    ['bunny','兔尾双束','twins','blunt'], ['idol','偶像双束','twins','airy'], ['mint','薄荷双束','twins','arch'],
    ['ribbon','低双马尾','ribbons','curtain'], ['daisy','雏菊双束','ribbons','scallop'], ['candy','糖果低束','ribbons','curl'],
    ['cherry','樱桃短束','bunches','split'], ['bubble','泡泡短束','bunches','cloud'], ['firefly','萤火短束','bunches','jagged'], ['sprout','嫩芽短束','bunches','heart'],
  ], [
    ['ballet','花簪高髻','bun','arch'], ['jade','玉簪盘发','bun','sweep'], ['plum','梅子丸头','bun','blunt'],
    ['panda','双丸子','buns','curtain'], ['orbit','星轨双丸','buns','v'], ['cookie','曲奇双丸','buns','scallop'], ['dango','团子头','buns','airy'],
    ['knot','低双髻','knots','crescent'], ['lotus','莲花髻','knots','heart'], ['iris','鸢尾双髻','knots','cloud'],
  ], [
    ['rye','麦穗辫','braid','sweep'], ['rope','高编辫','braid','arch'], ['breeze','清风长辫','braid','airy'],
    ['fields','田园双辫','plaits','blunt'], ['anne','雀斑双辫','plaits','curtain'], ['cocoa','可可双辫','plaits','curl'], ['snow','雪绒双辫','plaits','split'],
    ['ring','花环辫','loop','scallop'], ['shell','贝壳环辫','loop','v'], ['orchid','兰花环辫','loop','crescent'],
  ], [
    ['buzz','青茬寸头','close','crop'], ['caesar','法式短碎','close','jagged'],
    ['fade','渐层侧剃','close','arch'], ['bowl','蘑菇短盖','close','blunt'],
    ['burr','圆寸短卷','puff','cloud'], ['taper','短侧分','close','sweep'],
    ['french','微卷短盖','texture','curl'], ['rookie','少年碎发','texture','spikes'],
  ], [
    ['slick','露额背头','close','arch'], ['pompadour','蓬松油头','texture','hook'],
    ['comma','逗号刘海','close','curl'], ['kpop','韩式中分','texture','curtain'],
    ['shag','凌乱层次','texture','jagged'], ['hawk','短莫西干','spike','spikes'],
    ['perm','自然卷烫','puff','curl'], ['surfer','风吹侧梳','texture','sweep'],
  ], [
    ['ranger','层次长狼尾','shoulder','spikes'], ['ronin','浪人半束','lob','arch'], ['poet','偏分长直发','long','sweep'],
  ],
];
// Keep the full catalog for saved looks. Only the starter styles appear in the picker.
const starter = {
  男款: ['fade', 'rookie', 'ranger', 'poet', 'ronin', 'jade', 'crew', 'kpop', 'hawk', 'perm'],
  女款: ['chestnut', 'fin', 'rain', 'fall', 'idol', 'ballet', 'runner', 'rye', 'panda', 'rose'],
};
const shared = ['ivy', 'wind', 'linen', 'tea'];
const allStyles = catalog.flatMap((items, index) =>
  items.map(([id, name, cut, fringe]) => ({
    id, name, cut, fringe,
    group: index === 0 || index >= 8 || starter.男款.includes(id) ? groups[0] : groups[1],
  })));
export type HairStyle = typeof allStyles[number];
const byId = new Map(allStyles.map(style => [style.id, style]));
export const hairStyles = [...groups.flatMap(group => starter[group]), ...shared].map(id => byId.get(id)!);
export const sharedHair = new Set(shared);
export function hairStyle(id?: string) {
  return byId.get(id ?? 'chestnut') ?? hairStyles[0];
}

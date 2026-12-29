export const faces = [
  ['鹅蛋脸', 'Q-74 158 -42 173Q0 194 42 173Q74 158 77 123', 'Q-64 205 -80 143'],
  ['圆脸', 'C-80 161 -49 180 0 180C49 180 80 161 77 123', 'Q-69 202 -80 143'],
  ['长脸', 'C-72 168 -38 190 0 190C38 190 72 168 77 123', 'Q-62 216 -80 143'],
  ['方脸', 'L-72 155Q-68 175 -33 182H33Q68 175 72 155L77 123','L-37 182Q-73 187 -80 143'],
  ['瓜子脸', 'Q-73 164 0 188Q73 164 77 123', 'L-45 184Q-70 191 -80 143'],
  ['包子脸', 'C-91 165 -53 178 0 178C53 178 91 165 77 123','Q-73 197 -80 143'],
] as const;

export const brows = [
  ['自然眉','M-18 -26Q-6 -34 11 -27',2.3],
  ['平眉','M-18 -27H13',3],
  ['剑眉','M-20 -31L-13 -32L13 -24',3.5],
  ['柳叶眉','M-21 -25Q-10 -39 12 -27',1.7],
  ['浓眉','M-18 -28Q-13 -32 12 -27',5],
  ['八字眉','M-18 -24Q1 -26 10 -34',2.8],
  ['短眉','M-9 -27L6 -28',4],
  ['挑眉','M-18 -26L-9 -33L13 -28',2.6],
] as const;

export const smiles = [
  ['微笑','M-9 149Q0 156 9 148'],
  ['浅笑','M-7 150Q0 153 7 150'],
  ['猫嘴','M-10 148Q-6 155 0 149Q6 155 10 148'],
  ['抿嘴','M-7 151L7 151'],
  ['弯月','M-11 147Q0 161 11 147'],
  ['梨涡','M-11 148Q0 157 11 148M-13 150L-11 147M11 147L13 150'],
] as const;

export const eyeShapes = [
  ['杏眼'], ['水滴眼'], ['冷月眼'], ['无辜眼'], ['猫瞳'],
  ['豆豆眼'], ['星芒眼'], ['丹凤眼'], ['爱心眼'], ['半睁眼'],
] as const;

export const eyeDetails = {
  pupil: [['随眼型'], ['圆瞳'], ['竖瞳'], ['四芒星'], ['桃心'], ['菱形'], ['月牙']],
  lashes: [['随眼型'], ['自然'], ['外翘'], ['扇形'], ['下睫毛']],
  glint: [['随眼型'], ['无高光'], ['双点'], ['星屑'], ['弧光'], ['水光']],
} as const;
export const portraitLabels = { face: '脸型', brows: '眉形', smile: '嘴型', eyes: '眼型', pupil: '瞳孔', lashes: '睫毛', glint: '高光' };
export const portraitOptions = { face: faces, brows, smile: smiles, eyes: eyeShapes, ...eyeDetails };
export type Portrait = Record<keyof typeof portraitOptions, number>;
export const neutral: Portrait = {face: 0, brows: 0, smile: 0, eyes: 0, pupil: 0, lashes: 0, glint: 0};

export function readPortrait(value: unknown): Portrait | undefined {
  if (value === undefined) return neutral;
  if (!value || typeof value !== 'object') return;
  const result = { ...neutral };
  for (const key of Object.keys(neutral) as Array<keyof Portrait>) {
    const index = (value as Portrait)[key];
    if (index === undefined && Object.hasOwn(eyeDetails, key)) continue;
    if (!Number.isInteger(index) || !portraitOptions[key][index]) return;
    result[key] = index;
  }
  return result;
}

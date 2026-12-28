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
  ['杏眼',1,1,3],['圆眼',0.94,1.08,0],['细长眼',1.06,0.69,0],
  ['下垂眼',1,0.87,-11],['上挑眼',1,0.83,12],['豆豆眼',0.64,0.72,0],
  ['大眼',1.1,1.09,0],['凤眼',1.09,0.66,11],['温柔眼',0.91,0.86,-6],['窄圆眼',0.8,1.02,2],
] as const;

export const portraitOptions = { face: faces, brows, smile: smiles, eyes: eyeShapes };
export type Portrait = Record<keyof typeof portraitOptions, number>;
export const neutral: Portrait = {face: 0, brows: 0, smile: 0, eyes: 0};

export function readPortrait(value: unknown): Portrait | undefined {
  if (value === undefined) return neutral;
  if (!value || typeof value !== 'object') return;
  const result = { ...neutral };
  for (const key of Object.keys(neutral) as Array<keyof Portrait>) {
    const index = (value as Portrait)[key];
    if (!Number.isInteger(index) || !portraitOptions[key][index]) return;
    result[key] = index;
  }
  return result;
}

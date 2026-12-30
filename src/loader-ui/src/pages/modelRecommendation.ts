export type Model = { id: string; name: string; bytes: number; installed: boolean; spark?: boolean };
export type Hardware = { freeRam: number; freeVram?: number; disk?: number; engine: boolean };
export const gib = 2 ** 30;

export function hasSpace(model: Model, hardware: Hardware) {
  return model.installed || hardware.disk == null || hardware.disk >= model.bytes + gib / 2;
}

export function recommend(models: Model[], hardware: Hardware) {
  if (!hardware.engine) return;
  // 预留上下文和运行时空间。未读到显存时按 CPU 可用内存估算。
  const budget = hardware.freeVram == null
    ? hardware.freeRam * 0.45
    : Math.min(hardware.freeVram * 0.72, hardware.freeRam * 0.75);
  return models.filter(m => m.spark && hasSpace(m, hardware) && m.bytes + gib / 2 <= budget)
    .sort((a, b) => b.bytes - a.bytes)[0];
}

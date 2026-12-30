export type Model = {
  id: string;
  name: string;
  bytes: number;
  remaining?: number;
  installed: boolean;
  family?: "spark" | "rwkv7" | "qwen4" | null;
};
export type Hardware = {
  ram: number;
  freeRam: number;
  vram?: number | null;
  freeVram?: number | null;
  disk?: number | null;
  engine: boolean;
};
export const gib = 2 ** 30;

export function hasSpace(model: Model, hardware: Hardware) {
  const required = model.remaining ?? model.bytes;
  return model.installed || hardware.disk == null || hardware.disk >= required + gib / 2;
}

export function recommend(models: Model[], hardware: Hardware) {
  if (!hardware.engine) return;
  // 24 GB 显卡配合 64 GB 内存可卸载部分专家。按标称容量留出系统保留空间。
  if ((hardware.vram ?? 0) >= 24e9 && hardware.ram >= 64e9 &&
      (hardware.freeVram ?? 0) >= 18 * gib && hardware.freeRam >= 40 * gib) {
    const qwen = models.find(m => m.family === "qwen4" && hasSpace(m, hardware));
    if (qwen) return qwen;
  }
  // 预留上下文和运行时空间。未读到显存时按 CPU 可用内存估算。
  const budget = hardware.freeVram == null
    ? hardware.freeRam * 0.45
    : Math.min(hardware.freeVram * 0.72, hardware.freeRam * 0.75);
  return models.filter(m => m.family === "spark" && hasSpace(m, hardware) && m.bytes + gib / 2 <= budget)
    .sort((a, b) => b.bytes - a.bytes)[0];
}

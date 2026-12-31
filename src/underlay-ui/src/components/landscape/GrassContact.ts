/** Screen-space contacts for the desktop lawn. */
interface Footprint {
    x: number;
    y: number;
    width: number;
    weight: number;
}

const feet = new Set<Footprint>();

export class GrassContact {
    private readonly soles: Footprint[];

    constructor(width = 22, relativeWeight = 1) {
        const weight = .76 * relativeWeight;
        this.weight = weight;
        this.soles = [0, 1].map(() => ({ x: 0, y: 0, width, weight }));
    }
    private readonly weight: number;

    // Ignore small pose jitter, but keep pressure under a sliding planted shoe.
    place(x: number, y: number, offsets: readonly (number | null)[]) {
        for (let i = 0; i < 2; i++) {
            const foot = this.soles[i];
            const offset = offsets[i];
            if (offset == null || !Number.isFinite(offset)) {
                feet.delete(foot);
                continue;
            }
            const soleX = x + offset;
            if (!feet.has(foot) || Math.abs(foot.x - soleX) > 3 || Math.abs(foot.y - y) > 2) {
                foot.x = soleX;
                foot.y = y;
                foot.weight = this.weight;
                feet.add(foot);
            }
        }
    }

    lift() {
        for (const foot of this.soles) feet.delete(foot);
    }

    static bend(x: number, y: number) {
        let pressure = 0;
        for (const foot of feet) {
            if (Math.abs(y - foot.y) > 6) continue;
            const dx = x - foot.x;
            const strength = foot.weight * Math.min(1, (foot.width - Math.abs(dx)) / 3);
            if (strength > Math.abs(pressure)) pressure = dx < 0 ? -strength : strength;
        }
        return pressure;
    }
}

export function compress(current: number, target: number, seconds: number) {
    // Apply contact on the rendered touchdown frame. Only recovery takes time.
    return target !== 0 ? target : current * Math.exp(-2.2 * seconds);
}

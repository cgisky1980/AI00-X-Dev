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

    constructor(width = 11, relativeWeight = 1) {
        const weight = .76 * relativeWeight;
        this.weight = weight;
        this.soles = [0, 1].map(() => ({ x: 0, y: 0, width, weight }));
    }
    private readonly weight: number;

    // Lock each print at touchdown. Never sweep it across the lawn with the torso.
    place(x: number, y: number, offsets: readonly (number | null)[]) {
        for (let i = 0; i < 2; i++) {
            const foot = this.soles[i];
            const offset = offsets[i];
            if (offset == null || !Number.isFinite(offset)) {
                feet.delete(foot);
                continue;
            }
            const soleX = x + offset;
            if (feet.has(foot) && (Math.abs(foot.x - soleX) > 2 * foot.width || Math.abs(foot.y - y) > 5)) {
                // Wait for a real lift before making another print, even if a pose slides.
                foot.weight = 0;
            }
            if (!feet.has(foot)) {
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
    // Settle quickly under the sole, recover 90% over roughly one second.
    const rate = target !== 0 ? 25 : 2.2;
    return current + (target - current) * (1 - Math.exp(-rate * seconds));
}

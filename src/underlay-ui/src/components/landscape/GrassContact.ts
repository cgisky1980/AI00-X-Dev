/** Screen-space contacts for the desktop lawn. */
const feet = new Set<GrassContact>();

export class GrassContact {
    private x = 0;
    private y = 0;

    place(x: number, y: number) {
        this.x = x;
        this.y = y;
        feet.add(this);
    }

    lift() {
        feet.delete(this);
    }

    static bend(x: number, y: number) {
        let pressure = 0;
        for (const foot of feet) {
            if (Math.abs(y - foot.y) > 12) continue;
            const dx = x - foot.x;
            const strength = Math.min(1, (36 - Math.abs(dx)) / 22);
            if (strength > Math.abs(pressure)) pressure = dx < 0 ? -strength : strength;
        }
        return pressure;
    }
}

export function compress(current: number, target: number, seconds: number) {
    const rate = Math.abs(target) >= Math.abs(current) ? 22 : 5;
    return current + (target - current) * (1 - Math.exp(-rate * seconds));
}

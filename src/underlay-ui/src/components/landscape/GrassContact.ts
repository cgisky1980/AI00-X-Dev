/** Screen-space feet shared by the lawn and the smaller widget platforms. */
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

    static pressure(x: number, y: number) {
        let pressure = 0;
        for (const foot of feet) {
            if (Math.abs(y - foot.y) > 8) continue;
            pressure = Math.max(pressure, 1 - Math.abs(x - foot.x) / 31);
        }
        return pressure;
    }
}

export function compress(current: number, target: number, seconds: number) {
    const rate = target > current ? 22 : 5;
    return current + (target - current) * (1 - Math.exp(-rate * seconds));
}

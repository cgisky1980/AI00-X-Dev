import { Container, Rectangle, Sprite, Texture, UPDATE_PRIORITY, type Application } from 'pixi.js';
import { LAWN_FOOT_INSET, type GroundSystem } from './GroundSystem';
import type { ParkBench } from './ParkBench';
import type { FlowerSystem } from './FlowerSystem';
import type { GrassSystem } from './GrassSystem';
import type { VineSystem } from './VineSystem';
import { meadowRandom, meadow as palette, type Season } from './seasons';
import { GrassContact, compress } from './GrassContact';
import benchUrl from './lake/bench.webp';
import lamp from './lake/lamp.webp';
import earth from './lake/earth.webp';
import meadow from './lake/meadow.webp';
import fern from './lake/fern.webp';
import oats from './lake/oats.webp';
import poppy from './lake/poppy.webp';
import daisy from './lake/daisy.webp';
import rocks from './lake/rocks.webp';
import willow from './lake/willow.webp';
import hosta from './lake/hosta.webp';
import foxtail from './lake/foxtail.webp';
import lupine from './lake/lupine.webp';
import cosmos from './lake/cosmos.webp';
import coreopsis from './lake/coreopsis.webp';

const seasonal = import.meta.glob<string>('./lake/*/*.webp', { eager: true, query: '?url', import: 'default' });
function gardenUrls(season: Season) {
    if (season === 'summer') return {
        benchUrl, lamp, rocks, earth, meadow, hosta,
        blooms: [daisy, poppy, lupine, cosmos, coreopsis],
        foliage: [fern, willow, oats, hosta, foxtail],
    };
    const asset = (name: string) => seasonal[`./lake/${season}/${name}.webp`];
    return {
        benchUrl: asset('bench'), lamp: asset('lamp'), rocks: asset('rocks'),
        earth: asset('earth'), meadow: asset('meadow'), hosta: asset('hosta'),
        blooms: ['daisy', 'cluster', 'cup', 'cosmos', season === 'winter' ? 'fruit' : 'star'].map(asset),
        foliage: ['fern', season === 'autumn' ? 'sprigs' : 'tree', 'oats', 'hosta', 'foxtail'].map(asset),
    };
}

export async function loadGardenArt(season: Season) {
    const assets = gardenUrls(season);
    const { earth, meadow, benchUrl, lamp, rocks, blooms, foliage } = assets;
    const urls = [benchUrl, lamp, rocks, ...blooms, ...foliage];
    const images = await Promise.all([earth, meadow, ...urls].map(async url => {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
    }));
    return { season, assets, urls, soil: images[0], lawn: images[1], sprites: images.slice(2) };
}

/** Physics, bench reservations and weather stay mounted across seasons. */
export function mountLakeGarden(app: Application, ground: GroundSystem, bench: ParkBench,
    grass: GrassSystem, flowers: FlowerSystem, art: Awaited<ReturnType<typeof loadGardenArt>>, vines: VineSystem) {
    const { season, urls, assets: { benchUrl, lamp, rocks, blooms, foliage, hosta } } = art;
    const winter = season === 'winter';
    const back = new Container({ zIndex: -10, label: 'lake-bank' });
    const front = new Container({ zIndex: 20, label: 'lake-flowers' });
    const seat = new Container({ zIndex: 8, label: 'lake-seat' });
    const textures = new Map(urls.map((url, i) => [url, Texture.from(art.sprites[i], true)]));
    // The image has a horizontal seam below the seat. Only stretch the two leg sections.
    const wood = textures.get(benchUrl)!;
    const seam = Math.round(wood.height * .62);
    const half = bench.dragBounds.width / 2;
    const seatBottom = -28;
    function part(x: number, y: number, width: number, height: number) {
        const texture = new Texture({ source: wood.source, frame: new Rectangle(x, y, width, height) });
        const sprite = new Sprite(texture);
        seat.addChild(sprite);
        return sprite;
    }
    const chair = part(0, 0, wood.width, seam);
    chair.position.set(-half, bench.perch.y - bench.view.y);
    chair.width = half * 2;
    chair.height = seatBottom - chair.y;
    const legs = [-1, 1].map(side => {
        const leg = part(side < 0 ? 0 : wood.width / 2, seam, wood.width / 2, wood.height - seam);
        leg.position.set(side < 0 ? -half : 0, seatBottom);
        leg.width = half;
        return { leg, side };
    });
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const plants: Sprite[] = [];
    const lights: Sprite[] = [];
    // Transparent, tapered blades pivot at a single root. Soil never moves with them.
    const bladeCanvas = document.createElement('canvas');
    bladeCanvas.width = 32;
    bladeCanvas.height = 96;
    const pen = bladeCanvas.getContext('2d')!;
    const green = palette[season];
    const fill = pen.createLinearGradient(0, 96, 0, 0);
    fill.addColorStop(0, green.shade);
    fill.addColorStop(.55, green.blades[0]);
    fill.addColorStop(1, green.blades[2]);
    pen.fillStyle = fill;
    pen.moveTo(7, 96);
    pen.quadraticCurveTo(3, 42, 31, 0);
    pen.quadraticCurveTo(16, 42, 24, 96);
    pen.fill();
    const blade = Texture.from(bladeCanvas, true);
    const tufts: { sprite: Sprite; lean: number; pressure: number }[] = [];
    const halo = document.createElement('canvas');
    halo.width = halo.height = 64;
    const brush = halo.getContext('2d')!;
    const gradient = brush.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, 'lightyellow');
    gradient.addColorStop(.22, 'gold');
    gradient.addColorStop(1, 'transparent');
    brush.fillStyle = gradient;
    brush.fillRect(0, 0, 64, 64);
    const glow = Texture.from(halo, true);
    const banks: Texture[] = [];
    function heightAt(x: number) {
        return ground.surfaceY(x, app.screen.height);
    }
    function clearBank() {
        for (const layer of [back, front]) {
            for (const child of layer.removeChildren()) child.destroy();
        }
        for (const texture of banks.splice(0)) texture.destroy(true);
        plants.length = lights.length = tufts.length = 0;
    }
    function layout() {
        clearBank();
        const width = Math.ceil(app.screen.width);
        const bottom = app.screen.height;
        // Bake narrow strips only on resize. Each column follows the same samples as the feet.
        const tile = document.createElement('canvas');
        tile.width = 720;
        tile.height = 210;
        const ctx = tile.getContext('2d')!;
        ctx.drawImage(art.soil, 0, 48, 360, 162);
        ctx.save();
        ctx.scale(-1, 1);
        ctx.drawImage(art.soil, -720, 48, 360, 162);
        ctx.restore();
        for (let x = -90; x < 720; x += 90) ctx.drawImage(art.lawn, x, 12, 150, 48);
        for (let start = 0; start < width; start += 2048) {
            const strip = document.createElement('canvas');
            strip.width = Math.min(width - start, 2048);
            strip.height = tile.height;
            const pen = strip.getContext('2d')!;
            for (let x = 0; x < strip.width; x++) {
                const u = start + x;
                pen.drawImage(tile, u % tile.width, 0, 1, tile.height, x,
                    Math.round(heightAt(u) - bottom + strip.height - 48), 1, tile.height);
            }
            const texture = Texture.from(strip, true);
            banks.push(texture);
            const sprite = new Sprite(texture);
            sprite.position.set(start, bottom - strip.height);
            back.addChild(sprite);
        }
        function place(layer: Container, url: string, x: number, height: number, depth = 6) {
            const texture = textures.get(url);
            if (!texture) throw new Error('Missing garden artwork: ' + url);
            const sprite = new Sprite(texture);
            sprite.anchor.set(.5, 1);
            sprite.scale.set(height / sprite.texture.height);
            sprite.position.set(x, heightAt(x) + depth);
            layer.addChild(sprite);
            return sprite;
        }
        const garden = meadowRandom({ spring: 43, summer: 87, autumn: 59, winter: 108 }[season]);
        // Cycle through every species before repeating, avoiding adjacent duplicates.
        function picker(species: string[]) {
            const bag: string[] = [];
            let last: string;
            return () => {
                if (!bag.length) bag.push(...species);
                let index = Math.floor(garden() * bag.length);
                if (bag[index] === last) index = (index + 1) % bag.length;
                last = bag.splice(index, 1)[0];
                return last;
            };
        }
        const flower = picker(blooms);
        const leaf = picker(foliage);
        function plant(layer: Container, url: string, x: number, height: number, depth = 6) {
            const sprite = place(layer, url, x, height, depth);
            if (garden() < .5) sprite.scale.x *= -1;
            plants.push(sprite);
        }
        for (let x = 28; x < width; x += 285 + garden() * 158) {
            const tall = leaf();
            const low = tall === hosta || (season === 'autumn' && tall === foliage[1]);
            plant(back, tall, x, (low ? 63 : 91) + garden() * 34);
            const side = garden() < .5 ? -1 : 1;
            plant(back, leaf(), x + side * (52 + garden() * 34), 52 + garden() * 33);
            if (garden() < .6) place(back, rocks, x - side * 46, 35 + garden() * 26);
            plant(back, flower(), x + 110 + garden() * 62, 56 + garden() * 26, 16);
            plant(front, flower(), x + 45 + garden() * 42, 34 + garden() * 15, 14);
            plant(front, flower(), x + 206 + garden() * 46, 48 + garden() * 20, 18);
        }
        const random = meadowRandom(87);
        const blades = new Container({ label: 'foreground-blades' });
        front.addChildAt(blades, 0);
        for (let x = 0; x < width; x += 1 + random() * 2) {
            const sprite = new Sprite(blade);
            sprite.anchor.set(.5, 1);
            sprite.position.set(x, heightAt(x) + 15 + random() * 3);
            sprite.height = (winter ? 10 + random() * 12 : 13 + random() * 16) + 5 * Math.sin(x / 29);
            sprite.width = 5 + random() * 6;
            const lean = (random() - .5) * .85;
            if (lean < 0) sprite.scale.x *= -1;
            sprite.alpha = .65 + random() * .35;
            blades.addChild(sprite);
            tufts.push({ sprite, lean, pressure: 0 });
        }
        const post = place(back, lamp, width * .776, 265);
        const lantern = new Sprite(glow);
        lantern.anchor.set(.5);
        lantern.position.set(post.x, post.y - 215);
        lantern.scale.set(1.8);
        lantern.alpha = .45;
        lantern.blendMode = 'add';
        back.addChild(lantern);
        const fireflies = season === 'summer' ? width / 48 : 0;
        for (let i = 0; i < fireflies; i++) {
            const light = new Sprite(glow);
            light.anchor.set(.5);
            light.scale.set(.22);
            light.blendMode = 'add';
            light.x = random() * width;
            lights.push(light);
            front.addChild(light);
        }
    }
    function original(visible: boolean) {
        ground.container.visible = bench.view.visible = visible;
        flowers.container.visible = flowers.frontContainer.visible = visible;
        if (grass.meshBack) grass.meshBack.visible = visible;
        if (grass.meshFront) grass.meshFront.visible = visible;
    }
    function update() {
        seat.position.copyFrom(bench.view.position);
        for (const { leg, side } of legs) {
            leg.height = heightAt(seat.x + side * half * .88) - seat.y - seatBottom + LAWN_FOOT_INSET + 6;
        }
        const still = motion.matches || document.hidden;
        const t = still ? 0 : performance.now() / 1000;
        for (const tuft of tufts) {
            const s = tuft.sprite;
            const load = GrassContact.bend(s.x, s.y - 16);
            tuft.pressure = still ? 0 : compress(tuft.pressure, load, app.ticker.deltaMS / 1000);
            s.rotation = tuft.lean * (1 - Math.abs(tuft.pressure)) + tuft.pressure * 1.23
                + .08 * Math.sin(t * 2 - s.x * .018);
        }
        for (const p of plants) p.skew.x = .05 * Math.sin(t * 1.7 - p.x * .008);
        lights.forEach((light, i) => {
            light.y = heightAt(light.x) - 72 + 54 * Math.cos(t * .5 + i * 1.7);
            light.alpha = .52 + .42 * Math.cos(t * 2 + i);
        });
    }
    layout();
    update();
    const soilTexture = Texture.from(art.soil, true);
    vines.setGardenArt({ soil: soilTexture, blade, flowers: blooms.map(url => textures.get(url)!) });
    original(false);
    app.stage.addChild(back, seat, front);
    app.renderer.on('resize', layout);
    // Sample this frame's shoe positions after avatar ticks and before Pixi renders.
    app.ticker.add(update, undefined, UPDATE_PRIORITY.LOW + 1);
    return () => {
        app.ticker.remove(update);
        app.renderer.off('resize', layout);
        original(true);
        vines.setGardenArt();
        soilTexture.destroy(true);
        clearBank();
        blade.destroy(true);
        chair.texture.destroy(false);
        for (const { leg } of legs) leg.texture.destroy(false);
        for (const layer of [back, seat, front]) layer.destroy({ children: true });
        for (const texture of textures.values()) texture.destroy(true);
        glow.destroy(true);
    };
}

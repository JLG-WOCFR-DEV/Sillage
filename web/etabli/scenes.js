// Scenes of the workbench. `build(world, W)` fills a scene W metres wide and 10 high; it may give labels and an `update`, called at every step.
import { materials } from "./materials.js";
import { gearDistance, gearPhase } from "./shapes.js";
import { SPACING } from "./water.js";

const TAU = 2 * Math.PI;
const tints = [[.90, .22, .20], [.96, .52, .16], [.94, .80, .26], [.32, .74, .30], [.16, .66, .62], [.20, .44, .86], [.52, .30, .82], [.88, .38, .62]];
const warm = [1, .74, .42], cold = [.42, .66, 1], red = [1, .24, .20], green = [.36, 1, .46];
// Same scene at each opening.
const dice = seed => () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pick = (list, r) => list[Math.floor(r() * list.length)];

export function tank(world, x, y, w, h, material = "glass", wall = .06) {
  world.add({ shape: "box", size: [w / 2 + 2 * wall, wall], material, x, y: y + wall, fixed: true });
  for (const side of [-1, 1]) world.add({ shape: "box", size: [wall, h / 2], material, x: x + side * (w / 2 + wall), y: y - h / 2, fixed: true });
}
const anything = r => pick([
  () => ({ shape: "box", size: [.16 + .22 * r(), .16 + .16 * r()] }), () => ({ shape: "ball", size: [.15 + .17 * r()] }),
  () => ({ shape: "polygon", size: [.26 + .14 * r(), 3] }), () => ({ shape: "polygon", size: [.22 + .12 * r(), 6] }), () => ({ shape: "star", size: [.28 + .14 * r()] }),
  () => ({ shape: "ring", size: [.24 + .14 * r()] }), () => ({ shape: "box", size: [.45, .07] })], r)();

export const scenes = {
  matieres: {
    name: "Dix matériaux", hint: "Des gouttes tombent sur dix surfaces. Le verre les étale, le caoutchouc les renvoie, la brique et le sable les boivent.", light: 2,
    build(world, W) {
      world.setRoom(W, false);
      const r = dice(7), gap = W / 10, y = 5.6, half = Math.min(.62, .40 * gap);
      const labels = materials.map((m, i) => ({ text: m.name, x: gap * (i + .5), y: y + 1.35, material: m.key }));
      materials.forEach((m, i) => {
        const x = gap * (i + .5);
        if (m.key === "sand") {
          tank(world, x, y + .5, 2 * half, .85, "steel", .045);
          for (let k = 0; k < 62; k++) world.add({ shape: "ball", size: [.055 + .02 * r()], material: "sand", x: x + (r() - .5) * 1.7 * half, y: y + .4 - .06 * (k / 8 | 0) - .02 * r() });
        } else if (m.key === "water") { tank(world, x, y + .8, 2 * half, 1.15); world.water.fill(x - half, y - .15, x + half, y + .8); }
        else world.add({ shape: "box", size: [half, .1], material: m.key, x, y, angle: .19, fixed: true });
      });
      let next = 1, turn = 0;
      return { labels, update(time) {
        if (time < next) return;
        // Small drops everywhere, then one large drop on each surface in turn.
        const wave = turn++ % 16;
        if (wave < 6) { for (let i = 0; i < 10; i++) world.water.drop(gap * (i + .5) + (r() - .5) * half, .5 - r() * .8, .10); next = time + .55; }
        else { world.water.drop(gap * (wave - 6 + .42), .4, .3); next = time + 1.1; }
      } };
    }
  },
  engrenages: {
    name: "Engrenages", hint: "Un moteur fait tourner le premier engrenage, ses dents poussent les autres. Glisse un objet entre les dents.", light: 0,
    build(world, W) {
      world.setRoom(W, true);
      const module = W / 80, r = dice(3);
      const list = [[20, tints[3], 0], [11, tints[1], 0], [9, warm, 5], [14, tints[5], 0], [8, red, 4], [12, tints[0], 0]], ways = [.42, -.80, .55, -.85, .32];
      let x = W * .17, y = 4.4, angle = 0;
      list.forEach(([teeth, color, glow], i) => {
        if (i) { const [before] = list[i - 1], way = ways[i - 1], d = gearDistance(module, before, teeth); x += d * Math.cos(way); y += d * Math.sin(way); angle = gearPhase(way, angle, before, teeth); }
        const gear = world.add({ shape: "gear", size: [module, teeth], material: "plastic", x, y, angle, color, glow, friction: .08 });
        const link = world.hinge(gear, null, x, y);
        if (!i) world.motor(link, .9, 4000);
      });
      for (const side of [0, 1]) for (let i = 0; i < 14; i++) world.add({ ...anything(r), material: "plastic", x: side ? W - .5 - .8 * (i % 5) : .5 + .8 * (i % 5), y: 9.4 - .8 * (i / 5 | 0), color: pick(tints, r), glow: i % 5 === 2 ? 3.5 : 0 });
    }
  },
  piles: {
    name: "Tours et boulet", hint: "Attrape le boulet, tire-le vers la gauche, puis lâche-le.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const floor = 9.88, w = .3, h = .15;
      for (const [cx, across, up] of [[W - 9.3, 5, 26], [W - 4.8, 7, 16], [W - 1.3, 3, 20]]) for (let j = 0; j < up; j++) {
        // Every other row starts and ends with half a brick.
        const y = floor - h - j * 2 * h, odd = j & 1, brick = (x, half) => world.add({ shape: "box", size: [half, h], material: "brick", x, y, color: j % 7 === 3 ? [.80, .52, .26] : null });
        for (let i = 0; i < across - odd; i++) brick(cx + (i - (across - 1 - odd) / 2) * 2 * w, w);
        if (odd) for (const side of [-1, 1]) brick(cx + side * (across * w - w / 2), w / 2);
      }
      // The ball hangs just beside the first tower, and weighs enough to go through it.
      const x = W - 11.5, y = 1.2;
      const ball = world.add({ shape: "ball", size: [.55], material: "steel", x, y: y + 4.2, density: 40, color: [.34, .36, .40] });
      world.chain(x, y, x, y + 3.7, { to: ball });
      for (const [lx, color] of [[.6, warm], [W - 7.35, warm], [W - 2.45, cold]]) world.add({ shape: "ball", size: [.2], material: "glass", x: lx, y: 9.6, color, glow: 6 });
    }
  },
  bricabrac: {
    name: "Bric-à-brac", hint: "Cent soixante objets, quelques lampes. Remue le tas : la lumière passe entre les pièces.", light: 0,
    build(world, W) {
      world.setRoom(W, true);
      const r = dice(21), lamps = [warm, warm, green, cold, red];
      for (const [x, h] of [[.20, 1.5], [.40, 1.0], [.60, 1.0], [.80, 1.5]]) world.add({ shape: "box", size: [.12, h], material: "stone", x: W * x, y: 9.88 - h, fixed: true });
      for (const [x, color] of [[.10, warm], [.90, cold]]) { world.add({ shape: "box", size: [.7, .07], material: "stone", x: W * x, y: 4.6, fixed: true }); world.add({ shape: "ball", size: [.22], material: "glass", x: W * x, y: 4.3, color, glow: 6 }); }
      for (let i = 0; i < 160; i++) { const lit = i % 16 === 5; world.add({ ...(lit ? { shape: "ball", size: [.2] } : anything(r)), material: lit ? "glass" : pick(["plastic", "wood", "ceramic", "rubber"], r), x: W * (.23 + .54 * r()), y: 8.6 - i * .075, angle: TAU * r(), color: lit ? lamps[(i / 16 | 0) % 5] : pick(tints, r), glow: lit ? 6 : 0 }); }
    }
  },
  bassin: {
    name: "Bassin", hint: "Un filet d’eau fait tourner la roue. Le bois et le plastique flottent, la pierre et l’acier coulent.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const r = dice(5), half = Math.min(5.2, W * .33), x = W * .5;
      for (const side of [-1, 1]) world.add({ shape: "box", size: [.12, 1.25], material: "stone", x: x + side * (half + .12), y: 9.88 - 1.25, fixed: true });
      world.water.fill(x - half, 9.88 - 1.55, x + half, 9.88);
      const wheel = world.add({ shape: "wheel", size: [1.3, 8], material: "wood", x: x + .4, y: 5.3, color: tints[3] });
      world.hinge(wheel, null, x + .4, 5.3);
      world.add({ shape: "box", size: [2.1, .07], material: "plastic", x: x - 2.1, y: 2.75, angle: .30, color: [.46, .47, .49], fixed: true });
      ["wood", "plastic", "wood", "rubber", "steel", "stone", "plastic", "wood"].forEach((material, i) => world.add({ ...anything(r), material, x: x - half + 1 + i * (2 * half - 2) / 7, y: 7.4 - .3 * (i % 2), color: ["steel", "stone"].includes(material) ? null : pick(tints, r), glow: i === 1 || i === 6 ? 5 : 0 }));
      let next = 0;
      // The tap stops when the basin is full enough: the water is not endless.
      return { update(time) { if (time < next || world.water.count > 3900) return; next = time + SPACING / 2.4; for (let k = 0; k < 4; k++) world.water.add(x - 3.9, 1.72 + k * SPACING, 2.4, .7); } };
    }
  },
  vide: { name: "Table vide", hint: "À toi de construire.", light: 1, build(world, W) { world.setRoom(W, true); } }
};

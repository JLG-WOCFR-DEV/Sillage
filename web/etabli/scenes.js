// Scenes of the workbench. `build(world, W)` fills a scene W metres wide and 10 high; it may give labels and an `update`, called at every step.
import { materials as all, dyeOf } from "./materials.js";
import { gearDistance, gearPhase, mouldWall } from "./shapes.js";
import { SPACING } from "./water.js";

const TAU = 2 * Math.PI, materials = all.slice(0, 10);
const tints = [[.90, .22, .20], [.96, .52, .16], [.94, .80, .26], [.32, .74, .30], [.16, .66, .62], [.20, .44, .86], [.52, .30, .82], [.88, .38, .62]];
const warm = [1, .74, .42], cold = [.42, .66, 1], red = [1, .24, .20], green = [.36, 1, .46];
// Same scene at each opening.
const dice = seed => () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
// Radius of one pinch of sand, in metres. The picture draws it as many small grains.
export const grain = (r = Math.random) => .03 + .012 * r();
const pick = (list, r) => list[Math.floor(r() * list.length)];

export function tank(world, x, y, w, h, material = "glass", wall = .06) {
  world.add({ shape: "box", size: [w / 2 + 2 * wall, wall], material, x, y: y + wall, fixed: true });
  for (const side of [-1, 1]) world.add({ shape: "box", size: [wall, h / 2], material, x: x + side * (w / 2 + wall), y: y - h / 2, fixed: true });
}
const anything = r => pick([
  () => ({ shape: "box", size: [.16 + .22 * r(), .16 + .16 * r()] }), () => ({ shape: "ball", size: [.15 + .17 * r()] }),
  () => ({ shape: "polygon", size: [.26 + .14 * r(), 3] }), () => ({ shape: "polygon", size: [.22 + .12 * r(), 6] }), () => ({ shape: "star", size: [.28 + .14 * r()] }),
  () => ({ shape: "ring", size: [.24 + .14 * r()] }), () => ({ shape: "box", size: [.45, .07] })], r)();

// A wire between terminal i of a and terminal j of b.
const plug = (world, a, i, b, j, length) => { const at = (o, k) => { const [x, y] = o.poles[k]; return { item: o, x: o.x + x * o.cos - y * o.sin, y: o.y + x * o.sin + y * o.cos }; }; return world.chains.make(at(a, i), at(b, j), { wire: true, length }); };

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
          for (let k = 0; k < 150; k++) world.add({ shape: "ball", size: [grain(r)], material: "sand", x: x + (r() - .5) * 1.7 * half, y: y + .4 - .045 * (k / 14 | 0) - .02 * r() });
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
      world.chains.make({ x, y }, { x, y: y + 3.7, item: ball });
      for (const [lx, color] of [[.6, warm], [W - 7.35, warm], [W - 2.45, cold]]) world.add({ shape: "ball", size: [.2], material: "glass", x: lx, y: 9.6, color, glow: 6 });
    }
  },
  bricabrac: {
    name: "Bric-à-brac", hint: "Cent soixante objets, quelques lampes. Remue le tas : la lumière passe entre les pièces.", light: 0,
    build(world, W) {
      world.setRoom(W, true);
      world.breaking.from = 5; // the heap falls first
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
  distillation: {
    name: "Distillation", hint: "Le feu fait bouillir l’eau. La vapeur se condense sous la plaque froide, et l’eau coule dans le bol. L’outil Lampe éteint et rallume le feu.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const x = W * .5 - 1.6, top = 8.55, plate = .28, dark = [.24, .25, .29];
      // A bench holds everything above the tools of the page.
      world.add({ shape: "box", size: [4.3, .12], material: "wood", x: x + 1.55, y: top + .12, fixed: true, safe: true });
      for (const side of [-1, 1]) world.add({ shape: "box", size: [.3, .545], material: "brick", x: x + 1.55 + side * 3.6, y: 9.88 - .545, fixed: true });
      world.add({ shape: "burner", size: [1.35, .45], material: "steel", x, y: top - .45, color: dark, fixed: true, fire: 1 });
      world.add({ shape: "pan", size: [1.6, .7], material: "steel", x, y: top - 1.6, fixed: true });
      world.water.fill(x - 1.5, top - 1.95, x + 1.5, top - 1);
      // The cold plate leans towards the bowl, a little further than its end because the water leaves it with some speed; its skirt keeps the steam under it.
      const half = 3, cx = x + .75, cy = 4.35, end = cx + half * Math.cos(plate) + .4;
      world.add({ shape: "box", size: [half, .08], material: "glass", x: cx, y: cy, angle: plate, fixed: true });
      world.add({ shape: "box", size: [.08, .95], material: "glass", x: cx - half * Math.cos(plate), y: cy - half * Math.sin(plate) + .93, fixed: true });
      world.add({ shape: "pan", size: [1.15, .75], material: "ceramic", x: end, y: top - .75, fixed: true });
      return { labels: [{ text: "Gamelle", x: x - 2.2, y: top - 1.6 }, { text: "Plaque froide", x: cx + .5, y: 3.7 }, { text: "Eau récupérée", x: end + 1.95, y: top - .8 }], pan: x, bowl: end };
    }
  },
  glace: {
    name: "Glace et cire", hint: "La glace flotte et fond. À droite, l’eau gèle. À gauche, la cire fond. L’outil Lampe éteint le feu et la plaque froide : tout s’inverse.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const top = 8.55, mid = W / 2, side = Math.min(5.2, W * .345), dark = [.24, .25, .29];
      world.add({ shape: "box", size: [side + 1.6, .12], material: "wood", x: mid, y: top + .12, fixed: true, safe: true });
      for (const s of [-1, 1]) world.add({ shape: "box", size: [.3, .545], material: "brick", x: mid + s * (side + .6), y: 9.88 - .545, fixed: true });
      // Wax over a fire.
      world.add({ shape: "burner", size: [1.05, .4], material: "steel", x: mid - side, y: top - .4, color: dark, fixed: true, fire: 1 });
      world.add({ shape: "pan", size: [1.3, .65], material: "steel", x: mid - side, y: top - 1.45, fixed: true });
      [[-.7, .3], [0, .3], [.7, .3], [-.35, .9], [.35, .9]].forEach(([u, v], i) => world.add({ shape: "box", size: [.3, .24], material: "wax", x: mid - side + u, y: top - 1.1 - v, angle: .1 * (i - 2), color: [[.86, .16, .16], [.95, .78, .34], [.18, .38, .82], [.95, .90, .78], [.20, .62, .40]][i] }));
      // Ice in water.
      tank(world, mid, top - .12, 3, 1.75); world.water.fill(mid - 1.5, top - 1.35, mid + 1.5, top - .12);
      world.add({ shape: "box", size: [.5, .34], material: "ice", x: mid - .7, y: top - 1.9 }); world.add({ shape: "ball", size: [.3], material: "ice", x: mid + .35, y: top - 1.9 }); world.add({ shape: "star", size: [.36], material: "ice", x: mid + 1.05, y: top - 2 });
      // Water on a cold plate.
      world.add({ shape: "cooler", size: [1.3, .12], material: "steel", x: mid + side, y: top - .12, color: [.60, .68, .76], fixed: true, chill: 1 });
      world.add({ shape: "pan", size: [1.3, .65], material: "steel", x: mid + side, y: top - .89, fixed: true }); world.water.fill(mid + side - 1.2, top - 1.15, mid + side + 1.2, top - .4);
      return { labels: [{ text: "Cire", x: mid - side, y: top - 2.75 }, { text: "Glace", x: mid, y: top - 2.75 }, { text: "Plaque froide", x: mid + side, y: top - 2.75 }] };
    }
  },
  casse: {
    name: "Casse sous le choc", hint: "Des boules d’acier tombent sur sept matières. Reprends une boule avec la Main et frappe, ou lance un objet contre un autre. Annuler recolle tout.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const gap = W / 7, half = Math.min(.85, .40 * gap), top = 7.6, list = ["ice", "glass", "ceramic", "brick", "wood", "steel"], xs = [0, 1, 2, 3, 4, 5, 6].map(i => gap * (i + .5));
      list.forEach((material, i) => {
        for (const side of [-1, 1]) world.add({ shape: "box", size: [.07, (9.88 - top) / 2], material: "steel", x: xs[i] + side * (half - .1), y: (9.88 + top) / 2, fixed: true, color: [.30, .32, .37] });
        world.add({ shape: "box", size: [half, .11], material, x: xs[i], y: top - .11 });
      });
      // A bowl of glass, full of water.
      world.add({ shape: "pan", size: [half, .75, .045], material: "glass", x: xs[6], y: 9.13 }); world.water.fill(xs[6] - half + .1, 8.65, xs[6] + half - .1, 9.76);
      let n = 0, next = .2; // ice first: it melts, and slides off
      return { labels: [...list, "bowl"].map((key, i) => ({ text: all.find(m => m.key === key)?.name ?? "Bol plein", x: xs[i], y: top - 1.1 })), update(time) { if (n > 6 || time < next) return; next = time + .8; world.add({ shape: "ball", size: [n === 6 ? .3 : .22], material: "steel", x: xs[n] + .06, y: -.3 }); n++; } };
    }
  },
  loupe: {
    name: "Loupe et prisme", hint: "Glisse la loupe le long du rayon : quand la tache est petite sur le brûleur, il s’allume. Attrape un objet de verre par un bout, ou tourne la molette, pour l’incliner.", light: 0,
    build(world, W) {
      world.setRoom(W, true);
      const top = 8.55, mid = W * .5, x = mid + 1.2, y = top - .5, dark = [.24, .25, .29];
      world.add({ shape: "box", size: [6.4, .12], material: "wood", x: mid - .6, y: top + .12, fixed: true, safe: true });
      for (const side of [-1, 1]) world.add({ shape: "box", size: [.3, .545], material: "brick", x: mid - .6 + side * 5.6, y: 9.88 - .545, fixed: true });
      world.add({ shape: "projector", size: [.4, .42], material: "steel", x: mid - 6.2, y, color: dark, beam: 1 });
      // Too close to the burner at the start: the light is still spread.
      world.add({ shape: "lens", size: [.44], material: "glass", x: x - 1.6, y, name: "loupe" });
      world.add({ shape: "burner", size: [.95, .45], material: "steel", x, y: top - .45, color: dark, fixed: true });
      world.add({ shape: "pan", size: [1.15, .5], material: "steel", x, y: top - 1.4, fixed: true });
      world.water.fill(x - 1.05, top - 1.55, x + 1.05, top - 1);
      world.add({ shape: "projector", size: [.4, .3], material: "steel", x: mid - 6.4, y: 5.2, angle: -.42, color: dark, beam: 1 });
      world.add({ shape: "prism", size: [.75], material: "glass", x: mid - 2.55, y: 3.45, angle: -1.57, name: "prisme" });
      return { labels: [{ text: "Loupe", on: "loupe" }, { text: "Prisme", on: "prisme", side: "below" }, { text: "Brûleur", x: x + 1.6, y: top - .5 }] };
    }
  },
  miroirs: {
    name: "Miroir et eau", hint: "Tourne le miroir (molette, ou prends-le par un bout) pour envoyer le rayon dans la loupe : le feu s’allume. À gauche, l’eau courbe la lumière.", light: 0,
    build(world, W) {
      world.setRoom(W, true);
      const top = 8.55, mid = W * .5, dark = [.24, .25, .29], left = mid - 6.8, right = mid - 1.4, x = mid + 4.6;
      world.add({ shape: "box", size: [7.5, .12], material: "wood", x: mid, y: top + .12, fixed: true, safe: true });
      for (const side of [-1, 1]) world.add({ shape: "box", size: [.3, .545], material: "brick", x: mid + side * 6.6, y: 9.88 - .545, fixed: true });
      // The wheel turns slowly at the surface: its waves make the light dance on the bottom.
      tank(world, (left + right) / 2, top - .12, right - left, 2.9);
      world.water.fill(left, top - 2.1, right, top - .12);
      const wheel = world.add({ shape: "wheel", size: [.5, 6], material: "plastic", x: right - .75, y: top - 2.3, color: tints[4] });
      world.motor(world.hinge(wheel, null, wheel.x, wheel.y), .9, 60);
      world.add({ shape: "projector", size: [.4, .42], material: "steel", x: left + .4, y: 3.5, angle: .82, color: dark, beam: 1 });
      world.add({ shape: "projector", size: [.4, .32], material: "steel", x: mid - .6, y: 2.4, color: dark, beam: 1 });
      world.add({ shape: "mirror", size: [.55], material: "steel", x, y: 2.4, angle: .35 });
      world.add({ shape: "lens", size: [.42], material: "glass", x, y: top - 1.4, angle: Math.PI / 2 });
      world.add({ shape: "burner", size: [.8, .36], material: "steel", x, y: top - .36, color: dark, fixed: true });
      return { labels: [{ text: "L’eau courbe la lumière", x: (left + right) / 2 + .8, y: top - 3.6 }, { text: "Miroir", x: x + 1.1, y: 1.7 }, { text: "Loupe", x: x + 1, y: top - 1.4 }, { text: "Brûleur", x: x + 1.5, y: top - .4 }] };
    }
  },
  loupehuile: {
    name: "Loupe et huile", hint: "Monte la loupe de droite : quand la tache est la plus petite sur l’huile, l’huile fume, puis prend feu. À gauche, la même lumière traverse l’eau sans rien allumer.", light: 0,
    build(world, W) {
      world.setRoom(W, true);
      const top = 8.8, xs = [.28, .70].map(k => W * k), wide = Math.min(3.6, W * .28), full = top - 1.3, dark = [.24, .25, .29];
      world.add({ shape: "box", size: [W * .42, .12], material: "stone", x: W * .49, y: top + .12, fixed: true });
      for (const side of [-1, 1]) world.add({ shape: "box", size: [.3, .42], material: "brick", x: W * .49 + side * W * .34, y: 9.88 - .42, fixed: true });
      xs.forEach((x, oil) => {
        tank(world, x, top - .12, wide, 1.7); world.water.fill(x - wide / 2, full, x + wide / 2, top - .12, oil);
        world.add({ shape: "projector", size: [.4, .32], material: "steel", x, y: 2.6, angle: Math.PI / 2, color: dark, fixed: true, beam: 1 });
        // Left: at the right distance. Right: too low at the start, the light is still spread.
        world.add({ shape: "lens", size: [.42], material: "glass", x, y: full - (oil ? .6 : 1.35), angle: Math.PI / 2, name: oil ? "loupe" : undefined });
      });
      return { labels: [{ text: "Eau", x: xs[0] - wide / 2 - .5, y: full + .5 }, { text: "Huile", x: xs[1] + wide / 2 + .6, y: full + .5 }, { text: "Loupe", on: "loupe", side: "right" }] };
    }
  },
  melanges: {
    name: "Sable, huile, colorant", hint: "Le sable fait déborder le bac plein. L’huile remonte sur l’eau. Le colorant se répand : brasse avec la Main.", light: 2,
    build(world, W) {
      world.setRoom(W, true);
      const top = 8.5, xs = [.18, .5, .82].map(k => W * k), wide = Math.min(2.4, W * .2);
      world.add({ shape: "box", size: [W * .46, .12], material: "stone", x: W * .5, y: top + .12, fixed: true });
      xs.forEach((x, i) => { tank(world, x, top - .12, wide, 2.6); world.water.fill(x - wide / 2, top - (i ? 1.9 : 2.68), x + wide / 2, top - .12); });
      let next = 1.5, n = 0;
      return { labels: ["Sable", "Huile", "Colorant"].map((text, i) => ({ text, x: xs[i], y: 3.9 })), update(time) {
        if (time < next || n > 380) return;
        next = time + .035; n++;
        const j = () => Math.random() - .5;
        if (n % 3) world.add({ shape: "ball", size: [grain()], material: "sand", x: xs[0] + .5 * j(), y: 4.6 });
        if (n < 80) for (const k of [-1, 1]) world.water.add(xs[1] + .05 * k, 4.6, 0, 1.5, undefined, 1);
        if (n % 16 === 0 && n < 290) { const k = n / 16 % 2; world.water.add(xs[2] + (k ? .6 : -.6), 4.6, 0, 1, undefined, 0, ...dyeOf(k ? [.06, .20, .92] : [.95, .10, .30]).map(v => 14 * v)); }
      } };
    }
  },
  chateau: {
    name: "Sable sec, sable mouillé", hint: "Soulève les deux moules par le haut : le sable sec s’écroule, le sable mouillé tient debout. Verse ensuite de l’eau sur le tas sec et modèle-le à la Main, ou noie le château : il coule.", light: 2,
    build(world, W) {
      world.setRoom(W, true);
      const r = dice(5), foot = 8.5, w = 1.25, h = 1.05, wall = mouldWall(w - .1, h - .1), named = ["sec", "mouillé"], xs = [.24, .76].map(k => W * k);
      xs.forEach((x, wet) => {
        world.add({ shape: "box", size: [2.6, .1], material: "stone", x, y: foot + .1, fixed: true }); world.add({ shape: "mould", size: [w, h], material: "glass", x, y: foot - h - .045, safe: true, name: named[wet] });
        // Packed as it is at rest: the space between two walls of the mould, at each height.
        const inside = (u, v) => { let n = 0; for (let k = 1; k < wall.length; k++) { const [a, b] = wall[k - 1], [c, d] = wall[k]; if ((b > v) !== (d > v) && u < a + (v - b) / (d - b) * (c - a)) n++; } return n & 1; };
        for (let j = 0, v = h - .14; v > -.62 * h; v -= .066, j++) for (let u = -w + .038 * (j & 1); u < w; u += .076) if (inside(Math.abs(u), v)) world.add({ shape: "ball", size: [grain(r)], material: "sand", x: x + u, y: foot - h - .045 + v }).wet = .5 * wet;
      });
      return { labels: ["Sable sec", "Sable mouillé"].map((text, i) => ({ text, x: xs[i], y: 5.7 })) };
    }
  },
  friture: {
    name: "Huile en feu", hint: "À gauche, l’huile chauffe, fume, puis prend feu toute seule. Un filet d’eau tombe dedans : écarte-toi ! Pose le couvercle pour l’étouffer. À droite, la nappe brûle sur l’eau.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const x = W * .27, dark = [.24, .25, .29], mid = W * .70, half = Math.min(3.1, W * .20);
      world.add({ shape: "burner", size: [1.15, .42], material: "steel", x, y: 9.88 - .42, color: dark, fixed: true, fire: 1 });
      world.add({ shape: "pan", size: [1.35, .62], material: "steel", x, y: 9.04 - .62, fixed: true });
      world.water.fill(x - 1.28, 8.5, x + 1.28, 8.98, 1); world.water.heat.fill(235, 0, world.water.count); world.water.warm = true; // already hot, so that the wait is short
      // The lid waits on a shelf.
      world.add({ shape: "box", size: [1.6, .08], material: "stone", x, y: 4.3, fixed: true });
      world.add({ shape: "box", size: [1.5, .07], material: "steel", x, y: 4.14, color: [.62, .66, .72] });
      tank(world, mid, 9.88 - .12, 2 * half, 1.9); world.water.fill(mid - half, 9.88 - 1.45, mid + half, 9.88 - .12); world.water.fill(mid - half, 9.88 - 1.72, mid + half, 9.88 - 1.46, 1);
      const log = world.add({ shape: "box", size: [.3, .1], material: "wood", x: mid - half + .7, y: 5.2 }); world.burning.light(log, log.x, log.y);
      // Once the oil burns, a little water falls in it now and then.
      let next = 1e9, left = 0;
      return { labels: [{ text: "Couvercle", x: x - 2.3, y: 4.2 }], update(time) {
        const W = world.water; if (next > 1e8) { for (let i = 0; i < W.count; i++) if (W.fire[i] > 0 && W.x[i] < x + 1.3) { next = time + 6; break; } return; }
        if (time < next) return; if (!left) left = 26; next = time + (--left ? .03 : 14); W.add(x - .35 + .06 * Math.random(), 5.4, 0, 2);
      } };
    }
  },
  fumee: {
    name: "Bois et plastique au feu", hint: "Le bois fait une fumée claire, le plastique et le caoutchouc une fumée noire. Verse de l’eau pour éteindre.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const mid = W * .5, dark = [.24, .25, .29], y = 8.95;
      for (const [x, material, color] of [[mid - 4.2, "wood", null], [mid, "plastic", tints[0]], [mid + 4.2, "rubber", null]]) {
        world.add({ shape: "burner", size: [.95, .42], material: "steel", x, y, color: dark, fixed: true, fire: 1 });
        world.add({ shape: "box", size: [1.1, .09], material, x, y: y - .54, color });
        world.add({ shape: "box", size: [.3, .2], material, x: x - .4, y: y - .85, color }); world.add({ shape: "ball", size: [.24], material, x: x + .4, y: y - .9, color });
      }
      return { labels: [["Bois", -4.2], ["Plastique", 0], ["Caoutchouc", 4.2]].map(([text, dx]) => ({ text, x: mid + dx + 1.75, y: y - .3 })) };
    }
  },
  ronge: {
    name: "Le feu ronge le bois", hint: "Le feu part d’un point et avance. Le pont se troue, casse et lâche sa charge. Verse de l’eau : il s’arrête là où il en est.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const mid = W * .33, top = 7.1, right = W * .76;
      for (const side of [-1, 1]) world.add({ shape: "box", size: [.28, (9.88 - top) / 2], material: "stone", x: mid + 2.3 * side, y: (9.88 + top) / 2, fixed: true });
      world.add({ shape: "box", size: [2.55, .16], material: "wood", x: mid, y: top - .16 });
      for (let i = -1; i <= 1; i++) world.add({ shape: "ball", size: [.26], material: "steel", x: mid + .54 * i, y: top - .58 });
      world.add({ shape: "burner", size: [.4, .3], material: "steel", x: mid, y: top + .78, color: [.24, .25, .29], fixed: true, fire: 1 });
      // A panel and a frame, lit at one corner.
      const panel = world.add({ shape: "box", size: [1.15, .85], material: "wood", x: right, y: 9.02 }), ring = world.add({ shape: "ring", size: [.75], material: "wood", x: right, y: 7.4 });
      world.burning.light(panel, right - 1.15, 9.86); world.burning.light(ring, right + .75, 7.4);
    }
  },
  braises: {
    name: "Brasero", hint: "Le bois brûle, puis tombe en braises. Elles s’entassent, éclairent et allument la caisse en bas. Remue-les avec un objet, verse de l’eau, ou allume le ventilateur avec l’outil Lampe.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const mid = W * .5, dark = [.24, .25, .29], y = 6.6;
      // A basket of bars over a slope: the embers fall between the bars, and slide to the crate.
      for (let i = -3; i <= 3; i++) world.add({ shape: "box", size: [.05, .16], material: "steel", x: mid + .52 * i, y, color: dark, fixed: true });
      for (const side of [-1, 1]) world.add({ shape: "box", size: [.07, .85], material: "steel", x: mid + 1.78 * side, y: y - .68, angle: .22 * side, color: dark, fixed: true });
      world.add({ shape: "box", size: [2.15, .12], material: "stone", x: mid - .1, y: 8.42, angle: .56, fixed: true });
      const logs = [[-1.05, -.34, .5, .16], [0, -.34, .5, .16], [1.05, -.34, .5, .16], [-.55, -.70, .62, .16], [.72, -.70, .62, .16], [0, -1.06, .8, .16], [-.45, -1.48, .24, .24], [.4, -1.48, .24, .24]];
      logs.forEach(([dx, dy, w, h]) => world.add({ shape: "box", size: [w, h], material: "wood", x: mid + dx, y: y + dy }));
      for (const b of world.bodies.filter(b => b.material.key === "wood" && b.y > y - .5)) world.burning.light(b, b.x, b.y + .16);
      world.add({ shape: "box", size: [.38, .38], material: "wood", x: mid + 2.35, y: 9.5 });
      world.add({ shape: "fan", size: [.3, .95], material: "steel", x: mid - 3.8, y: 6.2, angle: .5, color: [.52, .56, .62], beam: 0 });
    }
  },
  vapeur: {
    name: "Vapeur sous pression", hint: "La vapeur enfermée pousse : le couvercle claque, le jet fait tourner la roue, et l’eau jaillit du tube. Bouche le col de la cuve avec un objet, et regarde le cadran.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const low = 9.88, dark = [.24, .25, .29], [a, b, c] = [.16, .47, .84].map(k => W * k), fire = x => world.add({ shape: "burner", size: [1, .42], material: "steel", x, y: low - .42, color: dark, fixed: true, fire: 1 }), part = (size, x, y, material = "steel") => world.add({ shape: "box", size, material, x, y, fixed: true });
      const base = low - .84;
      // A pan whose lid turns on one side.
      fire(a); world.add({ shape: "pan", size: [1.2, .65], material: "steel", x: a, y: base - .65, fixed: true }); world.water.fill(a - 1.08, base - .6, a + 1.08, base - .12);
      const lid = world.add({ shape: "lid", size: [1.2], material: "steel", x: a, y: base - 1.36 }); world.hinge(lid, null, a + 1.15, base - 1.36); // it opens away from the wheel
      // A tank with an open neck: its jet turns a wheel, which drives two gears. Steam turns to water on it, and wood would hold the drops. The wheel passes in front of the gears (group).
      fire(b); world.add({ shape: "boiler", size: [1.2, .75], material: "steel", x: b, y: base - .75, fixed: true }); world.water.fill(b - 1.08, base - .85, b + 1.08, base - .12);
      const wx = b + .72, wy = 5.75, wheel = world.add({ shape: "wheel", size: [1.05, 8], material: "plastic", x: wx, y: wy, color: tints[4], safe: true, group: 0x0004fffd }), m = .12, n1 = 11, n2 = 20, way = -.95, d = 1.05 * gearDistance(m, n1, n2); // so small, the teeth need a little more play
      world.hinge(wheel, null, wx, wy); const small = world.add({ shape: "gear", size: [m, n1], material: "plastic", x: wx, y: wy, color: tints[1], friction: .08, density: .5, safe: true, group: 0x0002ffff }); world.hinge(small, wheel, wx, wy); world.hinge(small, wheel, wx + .4, wy);
      const gx = wx + d * Math.cos(way), gy = wy + d * Math.sin(way), big = world.add({ shape: "gear", size: [m, n2], material: "plastic", x: gx, y: gy, angle: gearPhase(way, 0, n1, n2), color: tints[5], friction: .08, density: .5, safe: true, group: 0x0002ffff }); world.hinge(big, null, gx, gy);
      // A closed tank with a pipe that goes down into the water.
      fire(c); world.add({ shape: "pan", size: [1.2, 1.1], material: "steel", x: c, y: base - 1.1, fixed: true }); const first = world.water.count; world.water.fill(c - 1.08, base - 1.7, c + 1.08, base - .12);
      part([1.005, .05], c - .195, base - 2.25); part([.05, 1.02], c + .76, base - 1.42); part([.05, .1], c + 1.15, base - 2.3);
      const r = dice(6); for (let i = 0; i < world.water.count; i++) world.water.heat[i] = 88 + (i < first ? 0 : 210 * r()); world.water.warm = true; // so that the wait is short
      return { labels: [{ text: "Couvercle", x: a, y: base - 2.1 }, { text: "Cuve à vapeur", x: b - 1.5, y: base - 1.75 }, { text: "Geyser", x: c - .4, y: base - 2.75 }] };
    }
  },
  canon: {
    name: "Canon à vapeur", hint: "La vapeur pousse la boule dans le canon. Le cadran monte, puis le coup part. L’outil Lampe éteint et rallume le feu.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const x = W / 2 - 4.6, y = 8.1, lean = .88, dark = [.24, .25, .29], cos = Math.cos(lean), sin = Math.sin(lean), r = dice(4), put = (u, v) => ({ x: x + u * cos - v * sin, y: y + u * sin + v * cos });
      world.add({ shape: "burner", size: [1.1, .3], material: "steel", x: x + .1, y: 9.55, color: dark, fixed: true, fire: 1 });
      world.add({ shape: "boiler", size: [.95, .6], material: "steel", x, y, angle: lean, fixed: true });
      for (const s of [-1, 1]) world.add({ shape: "box", size: [.06, .95], material: "steel", ...put(.32 * s, -1.58), angle: lean, fixed: true, color: [.55, .46, .30] });
      for (let u = -.8; u < .8; u += SPACING) for (let v = -.45; v < .45; v += .866 * SPACING) { const p = put(u, v); if (p.y > y - .3) world.water.add(p.x, p.y, 0, 0, 90 + 250 * r()); } // about to boil
      // Something to hit.
      const wall = x + 7.2; for (let row = 0; row < 10; row++) for (let i = 0; i < 3; i++) world.add({ shape: "box", size: [.26, .26], material: ["wood", "glass", "ceramic"][(row + i) % 3], x: wall + .53 * i, y: 9.62 - .52 * row });
      const load = () => world.add({ shape: "ball", size: [.23], material: "stone", ...put(0, -1.1), color: [.30, .32, .36], name: "boulet" }); load(); let next = 0, left = 14;
      return { update(time) { if (time < next) return; next = time + .5; const p = put(0, -1.5); if (left && world.bodies.length < 200 && !world.bodies.some(b => b.spec.name === "boulet" && b.y < y && Math.hypot(b.x - p.x, b.y - p.y) < 2.2)) { left--; load(); } } };
    }
  },
  ballons: {
    name: "Ballons et montgolfière", hint: "Quatre ballons portent la caisse. Une pointe, une flamme ou un choc les éclate. L’outil Lampe éteint le brûleur : la montgolfière redescend.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const r = dice(9), [a, b, c] = [.15, .46, .84].map(k => W * k), balloon = (x, y, size, color) => world.add({ shape: "balloon", size: [size], material: "rubber", density: .05, x, y, color }), string = (from, to, length) => world.chains.make(from, to, { length, cord: true });
      // A crate that hangs from four balloons, and a string to the floor that keeps it.
      const crate = world.add({ shape: "box", size: [.34, .3], material: "wood", x: a, y: 6.2 });
      [[-.9, 3.5], [-.32, 2.9], [.32, 3.5], [.9, 2.9]].forEach(([dx, y], i) => { const one = balloon(a + dx, y, .42, tints[[0, 2, 5, 3][i]]); string({ x: a + .2 * dx, y: 5.95, item: crate }, { x: one.x, y: y + .56, item: one }); });
      string({ x: a, y: 9.86 }, { x: a, y: 6.45, item: crate }, 3.6);
      // A fan blows each new balloon under the points. Its ball falls on a wheel.
      world.add({ shape: "fan", size: [.24, .8], material: "steel", x: b - 1.6, y: 6.4, color: [.52, .56, .62], beam: 1 });
      const end = b + 1.75; for (let i = 0; i < 5; i++) world.add({ shape: "polygon", size: [.24, 3], material: "steel", x: end - .7 + .35 * i, y: 1.3, angle: Math.PI / 2, fixed: true }); world.add({ shape: "box", size: [1, .06], material: "steel", x: end, y: 1.13, fixed: true });
      const wheel = world.add({ shape: "wheel", size: [1, 8], material: "wood", x: end - .55, y: 7.9, color: tints[4], safe: true }); world.hinge(wheel, null, wheel.x, wheel.y);
      let next = 0, turn = 0;
      // A hot-air balloon with a load.
      world.add({ shape: "aerostat", size: [.85], material: "cloth", x: c, y: 7.85, color: tints[1], fire: 1, name: "montgolfière" }); world.add({ shape: "box", size: [.17, .15], material: "wood", x: c, y: 9.42 });
      return { labels: [{ text: "Ventilateur", x: b - 1.6, y: 7.5 }], update(time) {
        // The pilot: it only acts when the ship is too low or too high.
        const ship = world.named("montgolfière"); if (ship) { if (ship.y > 7.7) ship.fire = 1; else if (ship.y < 2.4) ship.fire = 0; }
        if (time < next) return; next = time + 3.2;
        const x = b - .75, one = balloon(x, 8.1, .38, tints[turn++ % 7]), ball = world.add({ shape: "ball", size: [.15], material: "wood", x, y: 9.5, name: "bille" }); if (one && ball) { string({ x, y: 9.35, item: ball }, { x, y: 8.62, item: one }); }
        for (const old of world.bodies.filter(b => b.spec.name === "bille").slice(0, -9)) { for (const s of world.chains.list.filter(s => s.ends.some(e => e.item === old))) world.chains.remove(s); world.remove(old); }
      } };
    }
  },
  electricite: {
    name: "Pile, lampes et dynamo", hint: "Les points de lumière montrent le courant. L’outil Lampe ouvre et ferme les interrupteurs. L’outil Chaîne, réglé sur Fil, relie les bornes. À droite, le vent fait la lumière.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const [a, b, c] = [.17, .50, .84].map(k => W * k), cell = (x, y) => world.add({ shape: "cell", size: [.42, .2], material: "steel", x, y, fixed: true }), lamp = (x, y) => world.add({ shape: "bulb", size: [.24], material: "glass", color: [1, .80, .50], x, y });
      const key = (x, y) => world.add({ shape: "switch", size: [.34], material: "steel", x, y, beam: 1 }), motor = (x, y) => world.add({ shape: "motor", size: [.42], material: "steel", x, y });
      // Two lamps side by side, and two in a row: the same cell for all.
      { const own = cell(a, 9.1), k = key(a + 1.05, 8), [p, q, r, s] = [[-.75, 6.3], [.75, 6.3], [-.75, 4], [.75, 4]].map(([x, y]) => lamp(a + x, y));
        plug(world, own, 1, k, 1); plug(world, k, 0, q, 1, 1.9); plug(world, own, 0, p, 0, 3); plug(world, p, 0, q, 0); plug(world, p, 1, q, 1);
        plug(world, p, 0, r, 0, 2.6); plug(world, r, 1, s, 0); plug(world, s, 1, q, 1, 2.6); }
      // A motor with a small gear on its shaft, and a large one.
      { const own = cell(b, 9.1), k = key(b + .95, 8), m = motor(b - .55, 6.2), size = .13, n1 = 11, n2 = 24, way = -1.2, d = 1.03 * gearDistance(size, n1, n2), x = m.x + d * Math.cos(way), y = m.y + d * Math.sin(way);
        const small = world.add({ shape: "gear", size: [size, n1], material: "plastic", x: m.x, y: m.y, color: tints[1], friction: .08, safe: true }), big = world.add({ shape: "gear", size: [size, n2], material: "plastic", x, y, angle: gearPhase(way, 0, n1, n2), color: tints[5], friction: .08, safe: true });
        world.hinge(small, m, m.x, m.y); world.hinge(big, null, x, y); plug(world, own, 1, k, 1); plug(world, k, 0, m, 1, 2.1); plug(world, m, 0, own, 0, 2.9); }
      // The wind turns a wheel, the wheel turns a motor: it lights a lamp.
      { const m = motor(c, 5), wheel = world.add({ shape: "wheel", size: [1.15, 8], material: "plastic", x: c, y: 5, color: tints[4], safe: true }), l = lamp(c, 8.2); world.hinge(wheel, m, c, 5);
        world.add({ shape: "fan", size: [.22, .62], material: "steel", x: c - 2.05, y: 5.95, color: [.52, .56, .62], beam: 1 }); plug(world, m, 0, l, 0, 3.2); plug(world, m, 1, l, 1, 3.2); }
      return { labels: [{ text: "En file", x: a, y: 3.2 }, { text: "Côte à côte", x: a, y: 5.55 }, { text: "Moteur", x: b - .55, y: 7.25 }, { text: "Dynamo", x: c, y: 7.45 }] };
    }
  },
  aimants: {
    name: "Aimants et grue", hint: "La grue attire l’acier, pas le bois. Quand l’interrupteur s’ouvre, l’électroaimant lâche tout. À droite, prends un aimant : deux bouts de même couleur se repoussent.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const r = dice(11), left = W * .12, right = W * .43, dark = [.24, .25, .29], tub = x => world.add({ shape: "pan", size: [1.15, .42], material: "ceramic", x, y: 9.44, fixed: true, color: [.80, .78, .72] }); tub(left); tub(right);
      for (let i = 0; i < 16; i++) world.add({ shape: "ball", size: [.13], material: i % 4 === 3 ? "wood" : "steel", x: left - .7 + .28 * (i % 6), y: 9.5 - .29 * (i / 6 | 0) });
      world.add({ shape: "box", size: [.5 * (right - left) + .7, .07], material: "steel", x: .5 * (left + right), y: 1.25, fixed: true, color: dark });
      const coil = world.add({ shape: "coil", size: [.34, .30], material: "steel", x: left, y: 6, name: "électroaimant" }); world.chains.make({ x: left, y: 1.33 }, { x: left, y: 5.72, item: coil }, { length: 4.4 });
      const mid = .5 * (left + right), own = world.add({ shape: "cell", size: [.42, .2], material: "steel", x: mid, y: 9.3, fixed: true }), k = world.add({ shape: "switch", size: [.34], material: "steel", x: mid, y: 8.2, beam: 0, name: "interrupteur" });
      const far = 4.6 + .5 * (right - left); plug(world, own, 1, k, 1, 1.4); plug(world, k, 0, coil, 1, far); plug(world, own, 0, coil, 0, far + .6); coil.body.setLinearDamping(1.2);
      // Magnets and steel to play with.
      const x = W * .80, table = world.add({ shape: "box", size: [Math.min(2.3, W * .15), .1], material: "wood", x, y: 7.6, fixed: true, safe: true });
      for (const [dx, y, angle] of [[-1.1, 7.3, 0], [.9, 7.3, Math.PI]]) world.add({ shape: "magnet", size: [.46], material: "steel", x: x + dx, y, angle });
      const hung = world.add({ shape: "magnet", size: [.5], material: "steel", x, y: 4.6, angle: Math.PI / 2 }); world.chains.make({ x, y: 2.2 }, { x, y: 4.12, item: hung }, { cord: true });
      for (let i = 0; i < 14; i++) world.add({ ...pick([{ shape: "ball", size: [.1] }, { shape: "box", size: [.12, .09] }, { shape: "polygon", size: [.13, 6] }], r), material: "steel", x: x - 1.5 + .23 * i, y: 9.6 - .3 * (i % 2) });
      // One turn of the crane, by seconds: down, catch, up, across, down, let go, up. The next turn brings the steel back.
      let goal = left, from = 0; const low = 7.35, high = 4.3;
      return { labels: [{ text: "Électroaimant", x: mid, y: 1.75 }], update(time) {
        const coil = world.named("électroaimant"), k = world.named("interrupteur"), rope = coil && world.chains.list.find(c => !c.wire && c.ends[1].item === coil); if (!rope || !k) return;
        const t = (time - from) % 12, there = goal === left ? right : left; if (time - from >= 12) { from = time; goal = there; }
        k.beam = t > 2.2 && t < 8.6 ? 1 : 0; const deep = t < 3 || t > 7.6 && t < 9.4; world.chains.setLength(rope, deep ? low : high);
        const aim = t > 4 ? there : goal, pace = (right - left) / 340, at = rope.ends[0].x; if (Math.abs(aim - at) > 1e-3) world.chains.moveEnd(rope, 0, at + Math.max(-pace, Math.min(pace, aim - at)), 1.33);
      } };
    }
  },
  poudre: {
    name: "Poudre et mèche", hint: "La mèche brûle, allume la traînée de poudre, puis les tonneaux sautent. Pose les tiens, relie-les avec l’outil Chaîne réglé sur Mèche, et allume avec l’outil Lampe. L’eau éteint.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const x0 = W / 2 - 7, wall = x0 + 8.4, r = dice(5);
      // Left: a shelf with a trail of powder, up to a first keg.
      const shelf = world.add({ shape: "box", size: [1.9, .1], material: "stone", x: x0 + 2.7, y: 7.5, fixed: true, name: "étagère" });
      for (let i = 0; i < 520; i++) world.embers.pour(x0 + 1.25 + 2.85 * r(), 7.36 - .16 * r());
      const first = world.add({ shape: "keg", size: [.22, .28], material: "powder", x: x0 + 4.3, y: 7.11 });
      world.chains.make({ x: x0 + .25, y: 5 }, { x: x0 + 1.4, y: 7.38, item: shelf }, { length: 2.8, cord: true });
      // Right: a second keg against a wall of bricks, with things to break on top and a shelter behind.
      for (let row = 0; row < 10; row++) for (let i = 0; i < 3; i++) world.add({ shape: "box", size: row & 1 ? i ? [.245, .12] : [.12, .12] : i < 2 ? [.245, .12] : [.12, .12], material: "brick", x: wall + (row & 1 ? [.125, .5, 1][i] : [.25, .75, 1.125][i]), y: 9.76 - .24 * row });
      const second = world.add({ shape: "keg", size: [.34, .44], material: "powder", x: wall - .5, y: 9.44 });
      world.add({ shape: "box", size: [.8, .08], material: "wood", x: wall + .62, y: 7.4 });
      for (const [dx, m, s] of [[.1, "glass", .22], [.62, "ceramic", .22], [1.14, "glass", .22]]) world.add({ shape: "box", size: [s, s], material: m, x: wall + dx, y: 7.32 - s });
      for (const [dx, y] of [[2.2, 9.6], [2.8, 9.6], [2.5, 9.04]]) world.add({ shape: "box", size: [.28, .28], material: "wood", x: wall + dx, y });
      world.chains.make({ x: first.x, y: first.y - .2, item: first }, { x: second.x, y: 9.1, item: second }, { length: 4.6, cord: true });
      let lit = false; return { update(time) { if (!lit && time > 1.5) { lit = true; const start = world.chains.list.find(c => c.ends[1].item?.spec.name === "étagère"); if (start) world.powder.light(start.links[0], undefined, undefined, -1); } } };
    }
  },
  ventilateur: {
    name: "Fumée et ventilateur", hint: "Le vent couche les flammes, attise le feu et emporte la fumée. Ses étincelles allument la caisse plus loin. Prends le ventilateur par un bout, ou tourne la molette, pour l’orienter. L’outil Lampe l’arrête.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const dark = [.24, .25, .29], x = W * .36, y = 8.95;
      world.add({ shape: "burner", size: [.95, .42], material: "steel", x, y, color: dark, fixed: true, fire: 1 });
      world.add({ shape: "fan", size: [.3, .95], material: "steel", x: W * .13, y: 7, color: [.52, .56, .62], beam: 1 });
      // The wind must catch only the bottom of the wheel: in the middle of the jet, both halves are pushed the same and it stops.
      const wheel = world.add({ shape: "wheel", size: [1.05, 6], material: "wood", x: W * .76, y: 4.5, color: tints[4], safe: true }); world.hinge(wheel, null, wheel.x, wheel.y);
      const log = () => { world.add({ shape: "box", size: [1.05, .1], material: "wood", x, y: y - .55 }); world.add({ shape: "box", size: [.34, .2], material: "plastic", x, y: y - .87, color: tints[0] }); };
      // Too far for the flames: only the sparks that fly with the wind light it.
      world.add({ shape: "box", size: [.42, .5], material: "stone", x: x + 2.6, y: 9.38, fixed: true });
      const crate = () => world.add({ shape: "box", size: [.3, .3], material: "wood", x: x + 2.6, y: 8.57 }), isCrate = b => b.material.key === "wood" && b.spec.size[0] === .3;
      log(); crate(); let next = 0;
      return { labels: [{ text: "Ventilateur", x: W * .13, y: 8.2 }], update(time) { // new fuel as soon as the old one is gone
        if (time < next) return; next = time + 1; if (!world.bodies.some(isCrate)) crate(); if (!world.bodies.some(b => b.material.burns && !b.spec.safe && !isCrate(b))) log(); } };
    }
  },
  vagues: {
    name: "Vent et vagues", hint: "Le ventilateur lève des vagues, qui courent jusqu’à la plage. L’outil Lampe l’arrête : l’eau redevient plate.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const r = dice(11), low = 9.76, level = low - 1.35, left = W * .19, right = W - .45, foot = right - 3.6, slope = .42, wide = right - left;
      tank(world, left + wide / 2, 9.88, wide, 1.95);
      // The beach: its top goes from the bottom of the tank to above the water.
      world.add({ shape: "box", size: [2.1, .35], material: "stone", x: foot + 2 * Math.cos(slope) + .35 * Math.sin(slope), y: low - 2 * Math.sin(slope) + .35 * Math.cos(slope), angle: -slope, fixed: true });
      for (let px = left + SPACING / 2, k = 0; px < right; px += .866 * SPACING, k++) for (let py = level + (k & 1) * SPACING / 2; py < low - .04 - Math.max(0, px - foot + .1) * Math.tan(slope); py += SPACING) world.water.add(px, py);
      world.add({ shape: "fan", size: [.3, .95], material: "steel", x: W * .09, y: 6.85, angle: .14, color: [.52, .56, .62], beam: 1 });
      const mid = left + .55 * wide;
      world.add({ shape: "box", size: [.75, .1], material: "wood", x: mid, y: level - .12 }); world.add({ shape: "box", size: [.2, .2], material: "plastic", x: mid - .1, y: level - .43, color: tints[2] });
      for (let i = 0; i < 3; i++) world.add({ shape: "ball", size: [.17 + .06 * r()], material: "plastic", x: left + [.14, .38, .70][i] * wide, y: level - .25, color: tints[[0, 5, 1][i]] });
    }
  },
  souple: {
    name: "Gelée et mousse", hint: "La gelée tremble et s’étale sous le choc. La mousse amortit et garde l’empreinte un moment. Attrape-les, étire-les, pose-les avec le matériau « Gelée » ou « Mousse ».", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const soft = (shape, size, x, y, color, material = "jelly") => world.add({ shape, size, material, x, y, color });
      // Left: jellies on a shelf, and a slope that sends them down.
      world.add({ shape: "box", size: [1.5, .09], material: "wood", x: W * .13, y: 6.2, angle: .30, fixed: true });
      soft("ball", [.42], W * .08, 4.9, tints[3]); soft("box", [.42, .3], W * .13, 3.2, tints[4]); soft("star", [.5], W * .11, 1.6, tints[6]);
      // Middle: a big jelly takes what falls on it.
      const mid = W * .47; world.add({ shape: "box", size: [1.25, .1], material: "ceramic", x: mid, y: 9.78, fixed: true, color: [.92, .90, .85] }); soft("box", [1, .62], mid, 9.05, tints[0]);
      world.add({ shape: "ball", size: [.26], material: "steel", x: mid - .15, y: 3, name: "bille" }); world.add({ shape: "box", size: [.26, .26], material: "wood", x: mid + .3, y: 1, name: "cube" });
      // Right: the same glass falls on foam and on stone.
      const a = W * .74, b = W * .90; world.add({ shape: "box", size: [.85, .42], material: "stone", x: b, y: 9.46, fixed: true }); soft("box", [.85, .42], a, 9.44, tints[2], "foam");
      const glass = x => world.add({ shape: "box", size: [.27, .27], material: "glass", x, y: 3.6, name: "verre" }); let next = 1;
      return { labels: [{ text: "Gelée", x: mid, y: 7.6 }, { text: "Mousse", x: a, y: 8.3 }, { text: "Pierre", x: b, y: 8.3 }], update(time) {
        if (time >= next) { next = time + 9; for (const p of world.bodies.filter(p => p.spec.name === "verre" || p.material.key === "glass" && p.spec.cut)) world.remove(p); glass(a); glass(b); for (const [o, x, y] of [[world.named("bille"), mid - .15, 3], [world.named("cube"), mid + .3, 1]]) if (o && world.held?.item !== o) { o.body.setTranslation({ x, y }, true); o.body.setLinvel({ x: 0, y: 0 }, true); o.body.setAngvel(0, true); } }
      } };
    }
  },
  gelee: {
    name: "Gelée coupée et fondue", hint: "La lame tranche ce qui tombe dessus. Attrape celle du milieu et pousse sa pointe dans la gelée ; la molette la tourne. Le feu fait couler la gelée, l’eau chaude la dissout et prend sa couleur.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const dark = [.24, .25, .29], soft = (shape, size, x, y, color) => world.add({ shape, size, material: "jelly", x, y, color })?.soft, steel = (x, y, w, h, angle = 0) => world.add({ shape: "box", size: [w, h], material: "steel", x, y, angle, fixed: true, color: dark }), burner = (x, y, w, name) => world.add({ shape: "burner", size: [w, .2], material: "steel", x, y, color: dark, fixed: true, fire: 1, name });
      // Left: jellies fall on a blade.
      const left = W * .13; world.add({ shape: "blade", size: [.05, .75], material: "steel", x: left, y: 7.2, fixed: true }); steel(left, 8.92, .07, .97);
      const falls = [["box", [.52, .36], tints[0]], ["ball", [.44], tints[3]], ["star", [.58], tints[6]], ["ring", [.52], tints[1]]]; let next = .3, n = 0, old = [];
      // Middle: a big jelly, and a blade for the hand.
      const mid = W * .37; world.add({ shape: "box", size: [1.15, .1], material: "ceramic", x: mid, y: 9.78, fixed: true, color: [.92, .90, .85] }); soft("box", [.95, .5], mid, 9.17, tints[2]); world.add({ shape: "blade", size: [.05, .75], material: "steel", x: mid, y: 6.6, angle: Math.PI });
      // Then: a jelly on a warm slope. A post holds it, what melts runs below the post into a bowl.
      const warm_ = W * .60; steel(warm_, 7.35, 1.05, .05, .17); burner(warm_ - .1, 8.35, .75); steel(warm_ - .1, 9.22, .07, .67); steel(warm_ + .80, 6.90, .04, .32); steel(warm_ - 1.02, 6.88, .04, .32); soft("box", [.55, .42], warm_ - .3, 6.78, tints[7]); world.add({ shape: "pan", size: [.62, .42], material: "glass", x: warm_ + 1.42, y: 9.45, fixed: true });
      // Right: jellies in hot water.
      const right = W * .87; steel(right, 9.79, .9, .09); burner(right, 9.5, .85, "feu du bain"); world.add({ shape: "pan", size: [1.05, .75], material: "steel", x: right, y: 8.45, fixed: true, hot: 80, name: "bain" }); world.water.fill(right - .94, 8.25, right + .94, 9.09); for (let i = 0; i < world.water.count; i++) world.water.heat[i] = 75; world.water.warm = true;
      let bath = 3, count = 0;
      return { labels: [{ text: "Lame", x: left, y: 5.9 }, { text: "À toi de couper", x: mid, y: 5.4 }, { text: "Fondue", x: warm_, y: 5.9 }, { text: "Eau chaude", x: right, y: 7.1 }], update(time) {
        if (time >= next) { next = time + 6; for (const b of world.soft.list.filter(b => old.includes(b.seed))) if (world.held?.item.soft !== b) world.soft.remove(b); const [shape, size, color] = falls[n++ % falls.length], b = soft(shape, size, left + (n % 2 ? .06 : -.05), 2.2, color); old = b ? [b.seed = .01 + n * .001 % .9] : []; }
        if (time >= bath && count < 3) { bath = time + 11; soft(["star", "ball", "box"][count], [[.45], [.36], [.36, .3]][count], right + .1, 5.4, tints[[2, 1, 0][count]]); count++; }
        const low = world.named("feu du bain"), pan = world.named("bain"); if (low && pan) low.fire = pan.hot > 95 ? 0 : pan.hot < 78 ? 1 : low.fire;
      } };
    }
  },
  moule: {
    name: "Moule à gelée", hint: "Le feu fait couler la gelée dans le moule, où le sirop reprend. Quand il ne bouge plus, soulève le moule par le haut : la gelée garde sa forme. Repose-la sur la pente chaude pour recommencer.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const dark = [.24, .25, .29], steel = (x, y, w, h, angle = 0) => world.add({ shape: "box", size: [w, h], material: "steel", x, y, angle, fixed: true, color: dark }), mould = (x, foot, w, h, name) => world.add({ shape: "mould", size: [w, h], material: "glass", x, y: foot - h - .045, safe: true, name });
      // Left: syrup runs into a mould from the start.
      const left = W * .15; world.add({ shape: "box", size: [1.3, .1], material: "ceramic", x: left, y: 9.78, fixed: true, color: [.92, .90, .85] }); mould(left, 9.68, .92, .7, "moule"); let next = 0, poured = 0;
      // Middle: a jelly on a warm slope. A post holds it, what melts runs below the post into a mould on a cold plate.
      const mid = W * .44, tilt = .36, on = (along, up) => [mid + along * Math.cos(tilt) + up * Math.sin(tilt), 6.6 + along * Math.sin(tilt) - up * Math.cos(tilt)];
      steel(mid, 6.6, 1.1, .05, tilt); steel(...on(.5, .62), .04, .30, tilt); steel(...on(-1.06, .40), .04, .40, tilt); world.add({ shape: "burner", size: [.75, .2], material: "steel", x: mid - .1, y: 7.5, color: dark, fixed: true, fire: 1 }); steel(mid - .4, 8.79, .07, 1.09); world.add({ shape: "box", size: [.6, .44], material: "jelly", x: on(-.2, .52)[0], y: on(-.2, .52)[1], angle: tilt, color: tints[3] });
      const cold_ = mid + 1.06; steel(cold_, 7.42, .03, .5); world.add({ shape: "cooler", size: [1.05, .12], material: "steel", x: cold_, y: 9.76, fixed: true, chill: 1 }); mould(cold_, 9.64, .68, .54);
      // Right: a blade to cut what comes out.
      const right = W * .86; world.add({ shape: "blade", size: [.05, .75], material: "steel", x: right, y: 7.9, fixed: true }); steel(right, 9.26, .07, .62);
      return { labels: [{ text: "Soulève le moule", x: left, y: 6.8, until: w => { const m = w.named("moule"); return !m || Math.hypot(m.x - left, m.y - 8.935) > .3; } }, { text: "Fondue", x: mid, y: 5.1 }, { text: "Plaque froide", x: cold_ + 1.5, y: 8.9 }, { text: "Lame", x: right, y: 6.6 }], update(time) { if (time < next || poured >= 310) return; next = time + .016; if (world.water.add(left + .03 * (poured % 3 - 1), 7.2, 0, 2.5, 42, 4, ...tints[0].map(v => 1.3 * v))) poured++; } };
    }
  },
  eponge: {
    name: "Éponge et balance", hint: "L’éponge boit, devient lourde et fait pencher la balance. Elle sèche et remonte. À droite, l’éponge finit par couler, pas le bois.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      // Left: a sponge under a trickle, a stone of a middle weight on the other side. Two pegs stop the beam.
      const x = W * .27, y = 3.1, arm = Math.min(2.2, W * .15), dark = [.24, .25, .29], hang = (item, side, up) => world.chains.make({ x: x + side * arm, y, item: beam }, { x: item.x, y: item.y - up, item }, { cord: true });
      const beam = world.add({ shape: "box", size: [arm + .12, .07], material: "wood", x, y, safe: true }); world.hinge(beam, world.add({ shape: "box", size: [.06, (9.88 - y) / 2], material: "steel", x, y: (9.88 + y) / 2, fixed: true, color: dark }), x, y);
      for (const side of [-1, 1]) world.add({ shape: "ball", size: [.09], material: "steel", x: x + .5 * arm * side, y: y + .42, fixed: true, color: dark });
      const sponge = world.add({ shape: "box", size: [.7, .42], material: "sponge", x: x - arm, y: 6, name: "éponge" }), stone = world.add({ shape: "box", size: [.26, .24], material: "stone", x: x + arm, y: 6, name: "pierre" });
      hang(sponge, -1, .36); hang(stone, 1, .18); tank(world, x - arm, 9.76, Math.min(3.4, 2 * (x - arm) - .4), .7);
      // Right: two rafts in the same water.
      const right = W * .74, wide = Math.min(5.6, W * .36), full = 7.4; tank(world, right, 9.76, wide, 3); world.water.fill(right - wide / 2, full, right + wide / 2, 9.76);
      for (const [side, material] of [[-1, "sponge"], [1, "wood"]]) { world.add({ shape: "box", size: [.8, .28], material, x: right + side * .25 * wide, y: full - .4, density: side > 0 ? .5 : undefined, name: side > 0 ? "radeau de bois" : "radeau d’éponge" }); world.add({ shape: "box", size: [.29, .135], material: "steel", x: right + side * .25 * wide, y: full - .83 }); }
      let pours = true, next = 2;
      return { labels: [{ text: "Éponge", on: "éponge", side: "left" }, { text: "Pierre", on: "pierre", side: "right" }, { text: "Éponge", on: "radeau d’éponge" }, { text: "Bois", on: "radeau de bois" }], update(time) {
        const sponge = world.named("éponge"); if (!sponge) return;
        if (sponge.wet > .75) pours = false; else if (sponge.wet < .2) pours = true;
        if (pours && time >= next) { next = time + .03; world.water.add(x - arm + .5 * (Math.random() - .5), 4.4, 0, 1.5); }
      } };
    }
  },
  essorage: {
    name: "Presser l’éponge", hint: "Trois éponges pleines d’eau : plus le bloc est lourd, plus elles en rendent. À droite, la presse serre l’éponge, puis la laisse boire. Attrape une éponge et appuie-la contre le sol pour l’essorer.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const dark = [.24, .25, .29], steel = (x, y, w, h) => world.add({ shape: "box", size: [w, h], material: "steel", x, y, fixed: true, color: dark }), soaked = (x, y, name) => { const b = world.add({ shape: "box", size: [.7, .42], material: "sponge", x, y, name }); b.wet = 1; b.drunk = Math.floor(b.room); };
      // Left: the same sponge on three racks, each one over its glass, and a block for each.
      const blocks = [["wood", "Bois"], ["stone", "Pierre"], ["steel", "Acier"]], places = blocks.map((_, i) => W * (.11 + .185 * i));
      for (const x of places) { tank(world, x, 9, 1.7, .8); steel(x, 9.5, .07, .38); for (const s of [-1, 0, 1]) steel(x + .5 * s, 7.6, .05, .05); soaked(x, 7.12); }
      // Right: a wheel lifts a heavy block between two rails and lets it down on a sponge that lies in water.
      const x = W * .80, wide = Math.min(3.6, W * .22); tank(world, x, 9.76, wide, 1); for (const s of [-1, 1]) world.water.fill(Math.min(x + .74 * s, x + wide / 2 * s), 9.3, Math.max(x + .74 * s, x + wide / 2 * s), 9.76); soaked(x, 9.34, "éponge");
      for (const s of [-1, 1]) { steel(x + .90 * s, 7.2, .05, 1.5); steel(x + .87 * s, 9.68, .05, .08); } // the rails, and two stops for the sponge
      const block = world.add({ shape: "box", size: [.8, .3], material: "steel", x, y: 7.4, name: "presse" }), wheel = world.add({ shape: "wheel", size: [1, 6], material: "wood", x, y: 2.4, safe: true });
      world.motor(world.hinge(wheel, null, x, 2.4), .8, 4000); world.chains.make({ x, y: 1.55, item: wheel }, { x, y: 7.1, item: block }, { cord: true });
      let next = 0, drop = 0;
      return { labels: [...blocks.map(([key, text]) => ({ text, on: "bloc " + key })), { text: "Presse", on: "presse", side: "right" }], update(time) {
        if (next < 3 && time >= 2 + 1.5 * next) { const [key] = blocks[next]; world.add({ shape: "box", size: [.55, .4], material: key, x: places[next++], y: 6, name: "bloc " + key }); }
        const sponge = world.named("éponge"); if (time >= drop && sponge?.wet < .4 && sponge.flat[1] < .1) { drop = time + .06; world.water.add(x + .42 * wide, 8, 0, 1); } // the air dries it
      } };
    }
  },
  toile: {
    name: "Toile et trampoline", hint: "La toile plie, claque au vent, retient l’eau et renvoie ce qui tombe dessus. Pose-la avec « Fixe » pour tenir ses deux bouts. L’outil Axe tient un seul point.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const sheet = (x, y, half, color, own = {}) => world.add({ shape: "sheet", size: [half], material: "cloth", x, y, color, fixed: true, ...own }), post = (x, y) => world.add({ shape: "box", size: [.07, (9.88 - y) / 2], material: "wood", x, y: (9.88 + y) / 2, fixed: true });
      // Left: a flag before a fan.
      const pole = W * .17; world.add({ shape: "fan", size: [.3, .85], material: "steel", x: W * .06, y: 3.2, color: [.52, .56, .62], beam: 1 });
      const flag = sheet(pole, 3.4, .95, tints[0], { angle: Math.PI / 2, fixed: false }).soft; world.hinge(flag.nodes[0], null, flag.nodes[0].x, flag.nodes[0].y);
      // Middle: a trampoline.
      const mid = W * .47; for (const s of [-1, 1]) post(mid + 1.75 * s, 7.5); sheet(mid, 7.45, 1.7, tints[5]);
      world.add({ shape: "ball", size: [.32], material: "wood", x: mid - .3, y: 2.5 }); world.add({ shape: "star", size: [.42], material: "jelly", x: mid + .5, y: 4.4, color: tints[6] });
      // Right: a hammock that fills with rain.
      const right = W * .82; for (const s of [-1, 1]) post(right + 1.27 * s, 6); const slack = Array.from({ length: 33 }, (_, i) => { const t = i / 16 - 1; return { x: right + 1.2 * t, y: 5.95 + .85 * (1 - t * t) }; }); sheet(right, 5.95, 1.6, tints[1], { nodes: slack, name: "hamac" }); let next = 1.5, poured = 0; const r = dice(5);
      return { labels: [{ text: "Drapeau", x: pole, y: 5.9 }, { text: "Trampoline", x: mid, y: 9.2 }, { text: "Hamac", x: right, y: 8.6 }], update(time) { if (time < next || poured > 230 || !world.named("hamac")) return; next = time + .035; poured++; world.water.add(right + .5 * (r() - .5), 1.2, 0, 2); } };
    }
  },
  tissus: {
    name: "Rideau, matelas et hamac en feu", hint: "Le feu court sur la toile, plus vite vers le haut. La mousse noircit et se troue. Le hamac cède du côté sec : son eau tombe sur le feu de bois. Verse de l’eau pour sauver le reste.", light: 1,
    build(world, W) {
      world.setRoom(W, true);
      const dark = [.24, .25, .29], steel = (x, y, w, h) => world.add({ shape: "box", size: [w, h], material: "steel", x, y, fixed: true, color: dark }), burner = (x, y, w, name) => world.add({ shape: "burner", size: [w, .2], material: "steel", x, y, color: dark, fixed: true, name });
      // Left: a curtain, lit from below.
      const left = W * .13; steel(left, 3.95, .8, .06); steel(left, 9.6, .8, .28); burner(left, 9.12, .66, "feu du rideau");
      for (const [dx, half, color] of [[-.42, 2.2, tints[0]], [.42, 2.05, tints[2]]]) { const s = world.add({ shape: "sheet", size: [half], material: "cloth", x: left + dx, y: 4.1 + half, angle: Math.PI / 2, color }).soft; world.hinge(s.nodes[0], null, s.nodes[0].x, s.nodes[0].y); }
      // Middle: a foam mattress that sticks out of its bed.
      const mid = W * .44; steel(mid + .25, 8.6, 1.1, .08); for (const s of [-.75, 1.25]) steel(mid + s, 9.28, .07, .6); world.add({ shape: "box", size: [1.4, .34], material: "foam", x: mid, y: 8.17, color: tints[2] });
      steel(mid - 1.15, 9.68, .34, .2); burner(mid - 1.15, 9.28, .26, "feu du matelas");
      // Right: a hammock full of water over a wood fire.
      const right = W * .80, slack = Array.from({ length: 33 }, (_, i) => { const t = i / 16 - 1; return { x: right + 1.2 * t, y: 5.2 + .85 * (1 - t * t) }; });
      for (const s of [-1, 1]) steel(right + 1.36 * s, 7.5, .07, 2.38); world.add({ shape: "sheet", size: [1.6], material: "cloth", x: right, y: 5.2, fixed: true, nodes: slack, color: tints[5], name: "hamac" });
      steel(right - 1.62, 6.42, .24, .06); burner(right - 1.05, 6.42, .2, "feu du hamac");
      for (const [x, y, a] of [[-.35, 9.76, 0], [.35, 9.76, 0], [0, 9.52, .1]]) world.add({ shape: "box", size: [.46, .11], material: "wood", x: right + x, y, angle: a, hot: x ? 20 : 330 });
      let poured = 0, next = .5; const r = dice(5), fires = [["feu du rideau", 1], ["feu du matelas", 1.5], ["feu du hamac", 7]];
      return { labels: [{ text: "Rideau", x: left, y: 3.5 }, { text: "Matelas", x: mid, y: 7.3 }, { text: "Hamac", x: right, y: 4.7 }], update(time) {
        while (fires.length && time >= fires[0][1]) { const b = world.named(fires.shift()[0]); if (b) b.fire = 1; }
        if (time >= next && poured < 170 && world.named("hamac")) { next = time + .03; poured++; world.water.add(right + .3 * (r() - .5), 4.4, 0, 2); }
      } };
    }
  },
  vide: { name: "Table vide", hint: "À toi de construire.", light: 1, build(world, W) { world.setRoom(W, true); } }
};

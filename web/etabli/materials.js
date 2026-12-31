// The materials of the workbench: solids, liquids and the light things that bend. The place in the list is the number that the shader knows: a new one goes last. Solids: density (water = 1), friction, bounce.
// Water on them: pull (how strongly the surface draws a drop, or repels it when negative), drag (how much it slows the drop), splash (bounce of a drop),
// soak (share of the touching drops swallowed each second) and room (drops held by one square metre before it is full: they make the body heavier, see `weigh` in world.js).
// squeeze: the newtons per metre of side that flatten it half way, and send half of its water out (sponge.js).
// burns: catches fire at `at` degrees, lasts `time` seconds for a middle-sized body, `soot`: from pale smoke (0) to black (1). `runs`: metres per second of the fire in a soft body.
// drips: when it burns, some of it falls as drops of this kind.
// melts: at `at` degrees, into drops of this `kind` (water.js); `fusion`: heat it takes, in degrees of water for one drop.
// breaks: under a shock of `at` for one metre to split (the mean width of the body: a thin plate breaks first), into about `many` pieces; `spread`: how much they gather where it was hit; `grain`: how much further a crack goes along the wood.
// quick: burns in its own way, see powder.js. soft: bends and comes back, see soft.js. hidden: not in the list of the page.
// heat: share of the difference of temperature that a touching drop receives each second.
export const materials = [
  { key: "steel", name: "Acier", density: 5, friction: .35, bounce: .2, pull: 40, drag: .05, splash: .12, soak: 0, room: 0, heat: 1.5, color: [.56, .62, .70] },
  { key: "wood", name: "Bois", density: .6, friction: .5, bounce: .25, pull: 40, drag: .16, splash: .05, soak: .25, room: 26, heat: .05, burns: { at: 280, time: 24, soot: .22 }, breaks: { at: 40, many: 3, grain: 4, spread: 1 }, color: [.62, .40, .20] },
  { key: "plastic", name: "Plastique", density: .9, friction: .3, bounce: .45, pull: 8, drag: .03, splash: .22, soak: 0, room: 0, heat: .05, burns: { at: 340, time: 17, soot: 1 }, drips: 3, color: [.86, .20, .24] },
  { key: "glass", name: "Verre", density: 2.5, friction: .2, bounce: .3, pull: 140, drag: .03, splash: .04, soak: 0, room: 0, heat: .5, breaks: { at: 10, many: 9, spread: 3 }, color: [.62, .84, .92] },
  { key: "ceramic", name: "Céramique", density: 2.3, friction: .35, bounce: .2, pull: 90, drag: .05, splash: .08, soak: 0, room: 0, heat: .6, breaks: { at: 15, many: 6 }, color: [.92, .90, .85] },
  { key: "rubber", name: "Caoutchouc", density: 1.15, friction: .95, bounce: .8, pull: -20, drag: .02, splash: .5, soak: 0, room: 0, heat: .04, burns: { at: 380, time: 26, soot: 1 }, color: [.16, .17, .20] },
  { key: "stone", name: "Pierre", density: 2.6, friction: .7, bounce: .08, pull: 40, drag: .22, splash: .05, soak: .3, room: 12, heat: .4, breaks: { at: 110, many: 3 }, color: [.46, .47, .49] },
  { key: "brick", name: "Brique", density: 1.9, friction: .75, bounce: .08, pull: 45, drag: .3, splash: .02, soak: 2.2, room: 70, heat: .2, breaks: { at: 40, many: 3 }, color: [.64, .27, .18] },
  { key: "sand", name: "Sable", density: 2.6, friction: .85, bounce: 0, pull: 40, drag: .12, splash: 0, soak: 5, room: 90, heat: .3, color: [.78, .60, .32], poured: true },
  { key: "water", name: "Eau", density: 1, friction: 0, bounce: 0, pull: 0, drag: 0, splash: 0, soak: 0, room: 0, heat: 0, color: [.20, .56, .74], poured: true },
  { key: "oil", name: "Huile", density: .8, friction: 0, bounce: 0, pull: 0, drag: 0, splash: 0, soak: 0, room: 0, heat: 0, color: [.88, .66, .16], poured: true },
  { key: "dye", name: "Colorant", density: 1, friction: 0, bounce: 0, pull: 0, drag: 0, splash: 0, soak: 0, room: 0, heat: 0, color: [.80, .16, .52], poured: true },
  { key: "ice", name: "Glace", density: .92, friction: .04, bounce: .08, pull: 40, drag: .03, splash: .06, soak: 0, room: 0, heat: .5, melts: { at: 0, kind: 0, fusion: 80 }, breaks: { at: 12, many: 6 }, color: [.70, .87, .96] },
  { key: "wax", name: "Cire", density: .9, friction: .5, bounce: .1, pull: 10, drag: .06, splash: .08, soak: 0, room: 0, heat: .3, melts: { at: 55, kind: 2, fusion: 30 }, breaks: { at: 60, many: 2, spread: 1 }, color: [.93, .80, .52] },
  { key: "powder", name: "Poudre", density: 1.1, friction: .6, bounce: .1, pull: 20, drag: .1, splash: .06, soak: 0, room: 0, heat: .1, burns: { at: 250, time: 1, soot: .4 }, quick: true, color: [.13, .13, .15], poured: true },
  { key: "cord", name: "Mèche", density: .6, friction: .8, bounce: 0, pull: 20, drag: .1, splash: .02, soak: 0, room: 0, heat: .1, burns: { at: 250, time: 1, soot: .2 }, quick: true, color: [.80, .68, .46], hidden: true },
  { key: "cloth", name: "Toile", density: .07, friction: .5, bounce: .1, pull: 5, drag: .1, splash: .05, soak: 0, room: 0, heat: .5, burns: { at: 240, time: 2.4, soot: .25, runs: .13 }, color: [.90, .22, .20], hidden: true },
  { key: "wire", name: "Fil", density: .5, friction: .5, bounce: 0, pull: 0, drag: .05, splash: 0, soak: 0, room: 0, heat: 0, color: [.78, .16, .12], hidden: true },
  { key: "jelly", name: "Gelée", density: 1.02, friction: .8, bounce: .1, pull: 20, drag: .05, splash: .2, soak: 0, room: 0, heat: .3, melts: { at: 40, kind: 4, fusion: 18 }, soft: true, color: [.90, .16, .26] },
  { key: "foam", name: "Mousse", density: .22, friction: .9, bounce: 0, pull: 8, drag: .1, splash: .05, soak: 0, room: 0, heat: .3, burns: { at: 260, time: 7, soot: 1, runs: .07 }, soft: true, color: [.94, .80, .34] },
  { key: "sponge", name: "Éponge", density: .12, friction: .9, bounce: .02, pull: 15, drag: .3, splash: 0, soak: 3, room: 160, squeeze: 15, heat: .1, color: [1, .84, .40] }
];
// What a dye takes from the light, for red, green and blue: 1 for the colour it stops best.
export function dyeOf(color) { const stops = color.map(v => -Math.log(Math.max(.03, v))), most = Math.max(...stops); return stops.map(v => v / most); }
export const materialIndex = Object.fromEntries(materials.map((m, i) => [m.key, i]));

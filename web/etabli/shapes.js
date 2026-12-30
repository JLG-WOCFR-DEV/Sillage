// Shapes of the workbench. Each one gives its solid parts (balls and convex outlines, for the physics and the water)
// and four numbers for the picture (kind, p0, p1, p2: see `distanceTo` in render.js, which draws the same outline).
const TAU = 2 * Math.PI;
const polygon = (n, r, turn = 0) => Array.from({ length: n }, (_, i) => [r * Math.cos(turn + i * TAU / n), r * Math.sin(turn + i * TAU / n)]);
const turned = (points, a) => points.map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]);
const box = (w, h) => [[-w, -h], [w, -h], [w, h], [-w, h]];
const disc = r => ({ ball: r });
const hull = points => ({ points });
const tub = (w, h, t) => [hull([[-w, h - 2 * t], [w, h - 2 * t], [w, h], [-w, h]]), ...[-1, 1].map(side => hull([[side * w, -h], [side * (w - 2 * t), -h], [side * (w - 2 * t), h], [side * w, h]]))];

export const NECK = { half: .15, high: .22, wall: .05 }; // of a boiler, in metres
export const LONG = 1.28, BASKET = { w: .38, h: .25, y: 2.04 }; // lower half of a balloon, for a radius of one; basket of a hot-air balloon: half width, half height, middle
// Wall of a mould, its right half from the foot to the funnel, for a half width and a half height: a crown with three points, open at the bottom and at the top.
export const mouldWall = (w, h) => [[1, 1], [.9, -.05], [.64, -.48], [.40, -.12], [.22, -.62], [.22, -.80], [.42, -1]].map(([x, y]) => [x * w, y * h]);
export const shapes = {
  // Half width and half height. A box says that it is one: Rapier piles its cuboids well, but a wall of convex outlines side by side bursts.
  box: (w, h = w) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [0, w, h, 0], reach: Math.hypot(w, h) }),
  // One link of a chain, seen from the front or from the side.
  // What drops make when they set: only its cells count (melt.js). A cold plate freezes what it touches.
  lump: (w, h) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [0, w, h, 0], reach: Math.hypot(w, h) }),
  cooler: (w, h) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [14, w, h, 0], reach: Math.hypot(w, h) }),
  link: (w, h, side = 0) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [7, w, side ? .55 * h : 1.35 * h, side], reach: Math.hypot(w, 1.35 * h) }),
  // One link of a fuse. The two last numbers: what the fire has left of it, along its length.
  cord: (w, h) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [15, w, -w, w], reach: w + h }),
  // A keg of powder.
  keg: (w, h) => ({ parts: [hull([[-.82 * w, -h], [.82 * w, -h], [.955 * w, -.5 * h], [w, 0], [.955 * w, .5 * h], [.82 * w, h], [-.82 * w, h], [-.955 * w, .5 * h], [-w, 0], [-.955 * w, -.5 * h]])], look: [16, w, h, 0], reach: Math.hypot(.82 * w, h) }),
  // Half width, half height, half thickness: open at the top. A burner has the same outline: the fire sits at the bottom, and a pan rests on the two sides.
  pan: (w, h, t = .05) => ({ parts: tub(w, h, t), look: [8, w, h, t], reach: Math.hypot(w, h) }),
  // Half width, half height, half thickness. Syrup goes in by the top and sets; the mould is then lifted off. It is greased (`slick`: its own pull on the drops, in place of the one of its material).
  mould: (w, h, t = .045) => { const wall = mouldWall(w, h); return { parts: [1, -1].flatMap(s => wall.slice(1).map(([bx, by], i) => { const [ax, ay] = wall[i], l = Math.hypot(bx - ax, by - ay), ux = (bx - ax) / l * t, uy = (by - ay) / l * t; return hull([[ax - .6 * ux - uy, ay - .6 * uy + ux], [bx + .6 * ux - uy, by + .6 * uy + ux], [bx + .6 * ux + uy, by + .6 * uy - ux], [ax - .6 * ux + uy, ay - .6 * uy - ux]].map(([x, y]) => [s * x, y])); })), look: [29, w, h, t], reach: Math.hypot(w, h) + t, slick: 20 }; },
  burner: (w, h, t = .06) => ({ parts: tub(w, h, t), look: [9, w, h, t], reach: Math.hypot(w, h) }),
  // A lid for a pan of the same width: two lips keep it in place, a knob stands on top.
  lid: (w, t = .05) => ({ parts: [hull(box(w, t)), ...[-1, 1].map(s => hull([[s * (w - .15), t], [s * (w - .23), t], [s * (w - .23), t + .12], [s * (w - .15), t + .12]])), hull([[-.1, -t], [.1, -t], [.13, -t - .1], [-.13, -t - .1]])], look: [17, w, t, 0], reach: Math.hypot(w, t + .12) }),
  // A closed tank with a narrow neck on top, and a dial that shows its pressure. Half width and half height of the tank.
  boiler: (w, h) => { const t = NECK.wall, n = NECK.half + 2 * t, high = NECK.high; return { parts: [...tub(w, h, t), ...[-1, 1].flatMap(s => [hull([[s * w, -h], [s * (n - 2 * t), -h], [s * (n - 2 * t), -h + 2 * t], [s * w, -h + 2 * t]]), hull([[s * n, -h - high], [s * (n - 2 * t), -h - high], [s * (n - 2 * t), -h + 2 * t], [s * n, -h + 2 * t]])])], look: [18, w, h, t], reach: Math.hypot(w, h + high) }; },
  // A balloon: round on top, longer below, with its knot. Radius.
  balloon: r => ({ parts: [hull(Array.from({ length: 24 }, (_, i) => { const a = i * TAU / 24, y = r * Math.sin(a); return [r * Math.cos(a), y > 0 ? LONG * y : y]; })), hull([[0, LONG * r - .02], [.045, LONG * r + .07], [-.045, LONG * r + .07]])], look: [19, r, 0, 0], reach: LONG * r + .07, airy: true }),
  // A hot-air balloon: radius of its envelope. The burner sits below the mouth, the basket is open at the top. `heavy`: how much denser than the cloth.
  aerostat: r => { const w = BASKET.w * r, h = BASKET.h * r, at = ([x, y]) => [x, y + BASKET.y * r], round = Array.from({ length: 21 }, (_, i) => { const a = .572 - i / 20 * (Math.PI + 2 * .572); return [r * Math.cos(a), r * Math.sin(a)]; });
    return { parts: [hull([...round, [-.32 * r, 1.35 * r], [.32 * r, 1.35 * r]]), ...tub(w, h, .03).map(p => ({ ...hull(p.points.map(at)), heavy: 6 }))], look: [20, r, 0, 0], reach: (BASKET.y + BASKET.h) * r + .05, airy: true }; },
  // Electric things. `poles`: their two terminals, 0 and 1, where the wires hold (electric.js). A cell pushes the current out of terminal 1.
  cell: (w, h) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }, hull([[w - .01, -.4 * h], [w + .05, -.4 * h], [w + .05, .4 * h], [w - .01, .4 * h]])], look: [21, w, h, 0], reach: Math.hypot(w + .05, h), poles: [[-w, 0], [w + .05, 0]] }),
  bulb: r => ({ parts: [disc(r), hull([[-.5 * r, .8 * r], [.5 * r, .8 * r], [.42 * r, 1.65 * r], [-.42 * r, 1.65 * r]])], look: [22, r, 0, 0], reach: 1.7 * r, poles: [[-.42 * r, 1.45 * r], [.42 * r, 1.45 * r]], floats: true }),
  motor: r => ({ parts: [hull(polygon(20, r))], look: [23, r, 0, 0], reach: r, poles: [[-.62 * r, .78 * r], [.62 * r, .78 * r]], floats: true }),
  switch: (w, h = .28 * w) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [24, w, h, 0], reach: Math.hypot(w, h), poles: [[-w + .07, 0], [w - .07, 0]], floats: true }),
  coil: (w, h) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [25, w, h, 0], reach: Math.hypot(w, h), poles: [[-w, -.62 * h], [w, -.62 * h]] }),
  // A blade: its tip, at the top, cuts soft bodies (blade.js). Half width of the wedge, half length; the handle is the last quarter.
  blade: (w, h) => ({ parts: [hull([[0, -h], [w, -h + 7 * w], [w, .5 * h], [-w, .5 * h], [-w, -h + 7 * w]]), hull([[-2 * w, .5 * h], [2 * w, .5 * h], [2 * w, h], [-2 * w, h]])], look: [28, w, h, 0], reach: Math.hypot(2 * w, h), floats: true }),
  magnet: (w, h = .32 * w) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [26, w, h, 0], reach: Math.hypot(w, h) }),
  wire: (w, h) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [27, w, h, 0], reach: w + h }),
  // Five things that stay in the air where the hand leaves them (`floats`). Half height of the lens: its focus is about three times that far.
  lens: h => { const radius = 3.2 * h, rim = .02, deep = Math.sqrt(radius * radius - h * h), face = Array.from({ length: 13 }, (_, i) => { const y = h * (i / 6 - 1); return [rim + Math.sqrt(radius * radius - y * y) - deep, y]; });
    return { parts: [hull([...face, ...face.map(([x, y]) => [-x, -y])])], look: [10, h, rim, radius], reach: h, floats: true }; },
  prism: r => ({ ...shapes.polygon(r, 3), floats: true }),
  mirror: (w, h = .045) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [12, w, h, 0], reach: Math.hypot(w, h), floats: true }),
  projector: (w, h) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [11, w, h, 0], reach: Math.hypot(w, h), floats: true, poles: [[-.9 * w, -.55 * h], [-.9 * w, .55 * h]] }),
  // Seen from the side: a motor behind, blades in a thin cage in front.
  fan: (w, h) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [13, w, h, 0], reach: Math.hypot(w, h), floats: true, poles: [[-.9 * w, -.2 * h], [-.9 * w, .2 * h]] }),
  // One ball of a soft body, and a sheet of cloth seen from its edge (soft.js).
  node: r => ({ parts: [disc(r)], look: [1, r, 0, 0], reach: r, node: true }),
  sheet: (w, h = .028) => ({ parts: [{ ...hull(box(w, h)), half: [w, h] }], look: [0, w, h, 0], reach: Math.hypot(w, h) }),
  ball: r => ({ parts: [disc(r)], look: [1, r, 0, 0], reach: r }),
  // Regular outline with n sides.
  polygon: (r, n = 3) => ({ parts: [hull(polygon(n, r))], look: [2, r, n, 0], reach: r }),
  star: r => ({ parts: Array.from({ length: 5 }, (_, i) => hull(turned([[0, 0], [r * .5 * Math.cos(TAU / 10), -r * .5 * Math.sin(TAU / 10)], [r, 0], [r * .5 * Math.cos(TAU / 10), r * .5 * Math.sin(TAU / 10)]], i * TAU / 5))), look: [3, r, .5 * r, 0], reach: r }),
  // Outer and inner radius. The hole is a real one.
  ring: (r, inside = .6 * r) => ({ parts: Array.from({ length: 16 }, (_, i) => { const a = i * TAU / 16, b = (i + 1) * TAU / 16; return hull([[inside * Math.cos(a), inside * Math.sin(a)], [r * Math.cos(a), r * Math.sin(a)], [r * Math.cos(b), r * Math.sin(b)], [inside * Math.cos(b), inside * Math.sin(b)]]); }), look: [4, r, inside, 0], reach: r }),
  // Hub with n straight blades.
  wheel: (r, n = 4, half = .055 * r) => ({ parts: [disc(.16 * r), ...Array.from({ length: n }, (_, i) => hull(turned([[0, -half], [r, -half], [r, half], [0, half]], i * TAU / n)))], look: [5, r, n, half], reach: Math.hypot(r, half) }),
  // Gears with the same module fit together at gearDistance(module, n1, n2).
  gear: (module, teeth) => {
    const { root, tip, atRoot, atTip } = gearSizes(module, teeth), foot = .9 * root;
    return { parts: [disc(root), ...Array.from({ length: teeth }, (_, i) => hull(turned([[foot, -atRoot], [root, -atRoot], [tip, -atTip], [tip, atTip], [root, atRoot], [foot, atRoot]], i * TAU / teeth)))], look: [6, module, teeth, 0], reach: tip };
  }
};
export function gearSizes(module, teeth) {
  const pitch = module * teeth / 2, root = pitch - 1.15 * module, tip = pitch + .85 * module;
  const middle = Math.PI * module / 4 - .07 * module, slope = Math.tan(20 * Math.PI / 180);
  return { pitch, root, tip, atRoot: middle + slope * 1.15 * module, atTip: middle - slope * .85 * module };
}
export const gearDistance = (module, a, b) => module * (a + b) / 2 * 1.002;
// Angle of the second gear, seen from the first in the direction `way`, so that its gaps receive the teeth.
export const gearPhase = (way, angle, a, b) => way + Math.PI + (way - angle) * a / b + Math.PI / b;

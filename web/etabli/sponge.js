// Squeezing a sponge: what presses it from two opposite sides flattens it, and what it can no longer hold comes out as drops, where nothing covers it. Let go, it takes its shape again and can drink.
// Its own weight, a hook or a push from one side only do not squeeze it: only what a force meets on the other side counts.
import { solidOf } from "./breaking.js";
const GENTLE = 6, SLOW = .25, BACK = 1.2, THIN = .5, RUN = 3, OUT = .045, FREE = .03, TIGHT = .02; // newtons per metre of side it bears without a change; seconds to follow the squeeze, and to come back; share of its height lost under an endless squeeze; share of the water in excess that leaves each second; metres: how far a drop starts from the sponge, and the room it needs among the bodies, and among the drops

export function makeSponge({ world, water, bodies, at, fill, weigh, readPart, inside, hand }) {
  const raw = item => item.whole ??= solidOf(item.spec).map(p => p.ball ? { ...p, points: Array.from({ length: 24 }, (_, i) => [p.ball * Math.cos(i * Math.PI / 12), p.ball * Math.sin(i * Math.PI / 12)]) } : p);
  // `flat`: how much the body is squeezed along its width and its height, from 0 to 1.
  function shape(item) {
    const [sx, sy] = item.flat.map(q => 1 - THIN * q), round = sx === 1 && sy === 1, { body } = item;
    const parts = raw(item).map(p => ({ points: p.points.map(([x, y]) => [x * sx, y * sy]), half: p.half && [p.half[0] * sx, p.half[1] * sy], ball: round ? p.ball : undefined }));
    // New colliders: with a new shape on the old ones, Rapier keeps the old points of contact, and the load stays in the air.
    while (body.numColliders()) { const old = body.collider(0); world.contactPairsWith(old, other => other.parent()?.wakeUp()); world.removeCollider(old, true); }
    fill(body, parts, item.spec, item.material); item.load = 1; item.parts = parts.map(readPart); item.squash = [sx, sy]; item.shown = [...item.flat]; weigh(item); body.recomputeMassPropertiesFromColliders();
    item.sides = parts.flatMap(({ points }) => readPart({ points }).edges.map(([nx, ny], i) => { const a = points[i], b = points[(i + 1) % points.length]; return { a, b, nx, ny, long: Math.hypot(b[0] - a[0], b[1] - a[1]) }; }));
  }
  // Newtons that meet each other through the body, along its width and its height.
  function squeezeOf(item) {
    let sumX = 0, sumY = 0, allX = 0, allY = 0; const { cos, sin } = item;
    const push = (x, y) => { const fx = x * cos + y * sin, fy = y * cos - x * sin; sumX += fx; sumY += fy; allX += Math.abs(fx); allY += Math.abs(fy); };
    for (let k = item.body.numColliders(); k--;) { const mine = item.body.collider(k); world.contactPairsWith(mine, other => world.contactPair(mine, other, (pair, flipped) => {
      let j = 0; for (let i = 0; i < pair.numContacts(); i++) j += pair.contactImpulse(i); if (!j) return;
      const n = pair.normal(), f = (flipped ? j : -j) / world.timestep; push(f * n.x, f * n.y);
    })); }
    const pull = hand(item); if (pull) push(pull.x, pull.y);
    if (item.fixed) { allX += Math.abs(sumX); allY += Math.abs(sumY); sumX = sumY = 0; } // what holds it pushes back
    return [(allX - Math.abs(sumX)) / 2, (allY - Math.abs(sumY)) / 2];
  }
  // A free place along the outline: the lowest of three.
  function leave(item) {
    const all = item.sides.reduce((s, e) => s + e.long, 0); let best = null;
    for (let n = 0, found = 0; n < 12 && found < 3; n++) {
      let r = Math.random() * all, k = 0; while (k < item.sides.length - 1 && r > item.sides[k].long) r -= item.sides[k++].long;
      const { a, b, nx, ny, long } = item.sides[k], t = r / long, px = a[0] + t * (b[0] - a[0]) + OUT * nx, py = a[1] + t * (b[1] - a[1]) + OUT * ny, x = item.x + px * item.cos - py * item.sin, y = item.y + px * item.sin + py * item.cos;
      if (best && y < best.y || !inside(x, y, FREE) || at(x, y, FREE)) continue;
      let crowded = false; water.around(x, y, TIGHT, () => { crowded = true; }); if (crowded) continue;
      found++; best = { x, y, nx: nx * item.cos - ny * item.sin, ny: nx * item.sin + ny * item.cos };
    }
    if (!best) return false;
    const fast = .3 + 1.2 * Math.max(...item.flat);
    return water.add(best.x, best.y, item.vx + fast * best.nx, item.vy + fast * best.ny, Math.max(1, Math.min(99, item.hot)), 0, ...item.ink);
  }
  function step(dt) {
    for (const item of bodies) {
      const firm = item.material.squeeze; if (!firm) continue;
      if (!item.span) { const points = raw(item).flatMap(p => p.points); item.span = [0, 1].map(k => 2 * Math.max(...points.map(p => Math.abs(p[k])))); }
      squeezeOf(item).forEach((f, k) => { const p = Math.max(0, f / item.span[1 - k] - GENTLE), to = p / (p + firm), gap = to - item.flat[k]; item.flat[k] = Math.abs(gap) < .002 ? to : item.flat[k] + gap * dt / (gap > 0 ? SLOW : BACK); });
      if (item.flat.some((q, k) => q !== item.shown[k] && (Math.abs(q - item.shown[k]) > .008 || q === 0))) shape(item);
      item.hold = (1 - item.flat[0]) * (1 - item.flat[1]);
      const over = (item.wet - item.hold) * item.room; if (over < 1 || !item.sides) { item.owed = 0; continue; }
      for (item.owed = Math.min(6, item.owed + RUN * over * dt + dt); item.owed >= 1; item.owed--) { if (!leave(item)) break; item.wet = Math.max(0, item.wet - 1 / item.room); item.drunk--; }
    }
  }
  return { step, shape };
}

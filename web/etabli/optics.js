// Light of the projectors, ray by ray. Glass and water bend it at each face (Snell), bare steel and mirrors send it back,
// and every other body stops it, takes its heat and shows the spot.
// A lens needs nothing special: its two curved faces gather the rays, and the bright curves around the focus (the caustic) come out by themselves.
import { COLD } from "./heat.js";
import { makeSurface } from "./surface.js";

const RAYS = 56, BOUNCES = 20, FAR = 40, LIGHT = 9; // rays of one projector, faces met by one ray, metres, heat per metre of beam (same unit as FIRE in heat.js)
const WATER = 1.33, DULL = new Set(["burner", "pan", "projector", "fan", "link"]); // how much water bends light; steel too dark or too rough to be a mirror
const SPOT = .04, GATHERED = 5.5, WAIT = 1.6; // half width of the spot that starts a fire, how many times the plain beam it needs, seconds at a perfect focus
const DRIFT = .15; // oil moves: a hot place this near the one before is still the same place
// White is the sum of these colours. `index`: how much ordinary glass bends each one, wider apart than in nature so that a rainbow fits on the bench.
const hill = (at, middle, wide) => Math.max(0, 1 - ((at - middle) / wide) ** 2), TONES = 14;
const COLOURS = Array.from({ length: TONES }, (_, i) => i / (TONES - 1)).map(t => [hill(t, .12, .36) + .45 * hill(t, 1, .22), hill(t, .45, .33), hill(t, .80, .36)]);
const sums = [0, 1, 2].map(k => COLOURS.reduce((s, c) => s + c[k], 0));
const split = COLOURS.map((c, i) => ({ rgb: c.map((v, k) => v / sums[k]), index: 1.48 + .14 * i / (COLOURS.length - 1) })), white = { rgb: [1, .95, .86], index: 1.5 };
const WHOLE = white.rgb[0] + white.rgb[1] + white.rgb[2];
export const MAX_LINES = 9000;

export function makeOptics({ R, world, water, bodies, light, oilfire }) {
  const surface = makeSurface(water);
  const lines = new Float32Array(8 * MAX_LINES), spots = []; // from, to, colour, unused · { x, y, rgb }
  let shores = [], glows = []; // where light enters a liquid from the air { x, y, share } · places on the oil that heat up { x, y, ember }
  const ray = new R.Ray({ x: 0, y: 0 }, { x: 1, y: 0 });
  let count = 0, clock = 0;
  let bright = 1; // rays further apart are drawn stronger: a wide beam is as bright as a narrow one
  const line = (x0, y0, x1, y1, rgb, k) => { if (count >= MAX_LINES) return; if (rgb !== white.rgb) k *= 1.9; /* colours alone look dim */ lines.set([x0, y0, x1, y1, bright * rgb[0] * k, bright * rgb[1] * k, bright * rgb[2] * k, 0], 8 * count++); };

  // The outline of a lens is made of short straight edges for the shocks; light needs the true curve.
  function curve(item, x, y, normal) {
    const [, half, rim, radius] = item.look, dx = x - item.x, dy = y - item.y, px = dx * item.cos + dy * item.sin, py = dy * item.cos - dx * item.sin;
    if (Math.abs(py) > half - .012) return false; // the metal rim
    const centre = Math.sign(px) * (rim - Math.sqrt(radius * radius - half * half)), l = Math.hypot(px - centre, py), nx = (px - centre) / l, ny = py / l;
    normal.x = nx * item.cos - ny * item.sin; normal.y = nx * item.sin + ny * item.cos;
    return true;
  }
  // Where a ray leaves the piece of glass it is in. Half of all the faces met are of this kind, and asking the physics engine for each one cost more than the bending itself.
  const out = { timeOfImpact: 0, normal: { x: 0, y: 0 } };
  function leave(collider, x, y, dx, dy) {
    const body = collider.parent(), item = body?.userData, n = item?.parts.length; let k = 0;
    if (!n || body.numColliders() !== n) return collider.castRayAndGetNormal(ray, FAR, false);
    while (k < n - 1 && body.collider(k).handle !== collider.handle) k++;
    const { cos, sin } = item, part = item.parts[k], rx = x - item.x, ry = y - item.y, px = rx * cos + ry * sin, py = ry * cos - rx * sin, ux = dx * cos + dy * sin, uy = dy * cos - dx * sin;
    let far = FAR, nx = 0, ny = 0;
    if (part.ball) { const qx = px - part.x, qy = py - part.y, b = qx * ux + qy * uy; far = Math.max(0, Math.sqrt(Math.max(0, b * b - qx * qx - qy * qy + part.ball * part.ball)) - b); nx = (qx + far * ux) / part.ball; ny = (qy + far * uy) / part.ball; }
    else for (const [ex, ey, d] of part.edges) { const along = ux * ex + uy * ey; if (along > 1e-9) { const t = Math.max(0, (d - px * ex - py * ey) / along); if (t < far) { far = t; nx = ex; ny = ey; } } }
    out.timeOfImpact = far; out.normal.x = nx * cos - ny * sin; out.normal.y = nx * sin + ny * cos;
    return out;
  }
  // `inside`: the piece of glass the ray is in, or null. `wet`: the ray is in water. Only a ray that is still white splits.
  function trace(x, y, dx, dy, tone, power, from, inside, wet, left, hits) {
    const normal = { x: 0, y: 0 };
    // Turns the ray at a face, from a matter to another one. False: the light cannot leave, the face sends it back.
    const bend = (before, after) => {
      let along = dx * normal.x + dy * normal.y; if (along > 0) { normal.x = -normal.x; normal.y = -normal.y; along = -along; }
      const ratio = before / after, square = 1 - ratio * ratio * (1 - along * along);
      if (square < 0) { bounce(); return false; }
      const k = -ratio * along - Math.sqrt(square); dx = ratio * dx + k * normal.x; dy = ratio * dy + k * normal.y;
      const l = Math.hypot(dx, dy); dx /= l; dy /= l; x += 1e-4 * dx; y += 1e-4 * dy;
      return true;
    };
    const bounce = () => { const along = dx * normal.x + dy * normal.y, side = along > 0 ? -1 : 1; dx -= 2 * along * normal.x; dy -= 2 * along * normal.y; x += side * 1e-4 * normal.x; y += side * 1e-4 * normal.y; };
    for (let skip = 0; left > 0 && power > .02; left--) {
      ray.origin.x = x; ray.origin.y = y; ray.dir.x = dx; ray.dir.y = dy;
      const hit = inside ? leave(inside, x, y, dx, dy) : world.castRayAndGetNormal(ray, FAR, true, undefined, undefined, undefined, from), far = hit?.timeOfImpact ?? FAR;
      const shore = inside ? -1 : surface.cross(x, y, dx, dy, far, wet, skip); skip = 0;
      // Drops never quite touch what holds them: this thin gap is not a surface.
      if (shore >= 0 && !(wet && hit && far - shore < .09)) {
        const x0 = x, y0 = y; x += shore * dx; y += shore * dy; line(x0, y0, x, y, tone.rgb, power); from = undefined; skip = .06;
        if (!wet && water.oils) shores.push({ x, y, share: power * (tone.rgb[0] + tone.rgb[1] + tone.rgb[2]) / WHOLE });
        if (!surface.normal(x, y, normal) || bend(wet ? WATER : 1, wet ? 1 : WATER)) wet = !wet;
        continue;
      }
      if (!hit) { line(x, y, x + FAR * dx, y + FAR * dy, tone.rgb, power); return; }
      const x0 = x, y0 = y, collider = inside ?? hit.collider, item = collider.parent().userData; normal.x = hit.normal.x; normal.y = hit.normal.y;
      x += far * dx; y += far * dy; line(x0, y0, x, y, tone.rgb, power); from = undefined;
      const back = !item || item.material.key !== "steel" || DULL.has(item.shape) ? 0 : item.shape === "mirror" ? .96 : .8;
      const clear = item?.material.key === "glass" && (item.shape !== "lens" || curve(item, x, y, normal));
      if (!clear) hits.push({ x, y, dx, dy, item, power: power * (1 - back), rgb: tone.rgb });
      if (back && (normal.x || normal.y)) { power *= back; bounce(); continue; }
      if (!clear) return;
      if (!inside && far < 1e-6 && !normal.x && !normal.y) { inside = collider; continue; }
      if (inside) { // a wheel or a ring is made of several pieces: between two of them there is no face
        const body = collider.parent(), many = body.numColliders(), px = x + 1e-4 * dx, py = y + 1e-4 * dy; let next = null;
        for (let k = 0; k < many && !next && many > 1; k++) { const c = body.collider(k); if (c.handle !== collider.handle && c.containsPoint({ x: px, y: py })) next = c; }
        if (next) { inside = next; x = px; y = py; continue; }
        const side = dx * normal.x + dy * normal.y > 0 ? .05 : -.05, soaked = surface.inside(x + side * normal.x, y + side * normal.y);
        if (bend(tone.index, soaked ? WATER : 1)) { inside = null; wet = soaked; }
      } else if (tone === white && item.shape !== "lens") {
        const x1 = x, y1 = y, dx1 = dx, dy1 = dy;
        for (const colour of split) { x = x1; y = y1; dx = dx1; dy = dy1; if (bend(wet ? WATER : 1, colour.index)) trace(x, y, dx, dy, colour, .96 * power, undefined, collider, false, left - 1, hits); else trace(x, y, dx, dy, colour, .96 * power, undefined, null, wet, left - 1, hits); }
        return;
      } else if (bend(wet ? WATER : 1, tone.index)) inside = collider;
      power *= .98;
    }
  }
  // Light is computed one step out of two: 60 times a second.
  function step(dt) {
    clock++; if (clock & 1) return;
    count = 0; spots.length = 0; dt *= 2;
    for (const item of bodies) if (item.ember) item.ember = Math.max(0, item.ember - .4 * dt);
    for (const g of glows) g.ember -= .4 * dt; glows = glows.filter(g => g.ember > 0);
    // Two projectors have all their rays; more of them share the same number.
    const shining = bodies.filter(b => b.beam && b.shape === "projector"), rays = Math.max(14, Math.round(RAYS * Math.min(1, 2 / shining.length)));
    if (shining.length) surface.build();
    for (const item of shining) {
      const [, w, h] = item.look, half = .86 * h, hits = [], part = 2 * half / rays; shores.length = 0;
      bright = part / .01;
      for (let k = 0; k < rays; k++) { const v = (2 * (k + .5) / rays - 1) * half, x = item.x + w * item.cos - v * item.sin, y = item.y + w * item.sin + v * item.cos; trace(x, y, item.cos, item.sin, white, 1, item.body, null, surface.inside(x, y), BOUNCES, hits); }
      for (const hit of hits) {
        const share = hit.power * (hit.rgb[0] + hit.rgb[1] + hit.rgb[2]) / WHOLE;
        hit.share = share; spots.push({ share, x: hit.x - .01 * hit.dx, y: hit.y - .01 * hit.dy, rgb: hit.rgb, power: bright * hit.power });
        if (hit.item) hit.item.hot += LIGHT * part * share * Math.max(0, 1 - hit.item.hot / 500) * dt / hit.item.store;
      }
      kindle(hits, part, dt); kindleOil(part, dt);
    }
  }
  const warming = gain => .4 + Math.min(1, (gain - GATHERED) / 2 + .15) / WAIT; // each second; .4 of it is lost again
  // A burner that is off, or a body that can burn, lights up when enough light meets on one small spot for long enough.
  function kindle(hits, part, dt) {
    const best = new Map();
    for (const a of hits) {
      if (!a.item || a.item.fire || a.item.burning || a.item.shape !== "burner" && (!a.item.material.burns || a.item.spec.safe || a.item.wet > .3)) continue;
      let sum = 0; for (const b of hits) if (b.item === a.item && Math.hypot(a.x - b.x, a.y - b.y) < SPOT) sum += b.share;
      const gain = sum * part / (2 * SPOT); if (gain > (best.get(a.item)?.gain ?? 0)) best.set(a.item, { gain, x: a.x, y: a.y });
    }
    for (const [item, { gain, x, y }] of best) {
      if (gain < GATHERED) continue;
      item.ember = (item.ember ?? 0) + warming(gain) * dt; item.emberX = x; item.emberY = y;
      if (item.ember >= 1) { item.ember = 0; if (item.shape !== "burner") light(item, item.emberX, item.emberY); else { item.fire = 1; item.hot = Math.max(item.hot, COLD + 100); } }
    }
  }
  // The same for oil, at its surface: it smokes, then burns. The light still goes through it.
  function kindleOil(part, dt) {
    let gain = 0, best = null;
    for (const a of shores) { let sum = 0; for (const b of shores) if (Math.hypot(a.x - b.x, a.y - b.y) < SPOT) sum += b.share; if (sum * part / (2 * SPOT) > gain) { gain = sum * part / (2 * SPOT); best = a; } }
    if (gain < GATHERED || !oilfire.ready(best.x, best.y)) return;
    let glow = glows.find(g => Math.hypot(g.x - best.x, g.y - best.y) < DRIFT); if (!glow) glows.push(glow = { ember: 0 });
    glow.x = best.x; glow.y = best.y; glow.ember += warming(gain) * dt; oilfire.smoke(best.x, best.y, dt);
    if (glow.ember >= 1) { glow.ember = 0; oilfire.light(best.x, best.y); }
  }
  return { lines, spots, step, clear() { count = 0; spots.length = glows.length = 0; }, get count() { return count; } };
}

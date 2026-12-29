// Light of the projectors, ray by ray. Glass bends it at each face (Snell), and every other body stops it, takes its heat and shows the spot.
// A lens needs nothing special: its two curved faces gather the rays, and the bright curves around the focus (the caustic) come out by themselves.
import { COLD } from "./heat.js";

const RAYS = 56, BOUNCES = 14, FAR = 40, LIGHT = 9; // rays of one projector, faces met by one ray, metres, heat per metre of beam (same unit as FIRE in heat.js)
const SPOT = .04, GATHERED = 5.5, WAIT = 1.6; // half width of the spot that starts a fire, how many times the plain beam it needs, seconds at a perfect focus
// White is the sum of these colours. `index`: how much ordinary glass bends each one, wider apart than in nature so that a rainbow fits on the bench.
const hill = (at, middle, wide) => Math.max(0, 1 - ((at - middle) / wide) ** 2), TONES = 14;
const COLOURS = Array.from({ length: TONES }, (_, i) => i / (TONES - 1)).map(t => [hill(t, .12, .36) + .45 * hill(t, 1, .22), hill(t, .45, .33), hill(t, .80, .36)]);
const sums = [0, 1, 2].map(k => COLOURS.reduce((s, c) => s + c[k], 0));
const split = COLOURS.map((c, i) => ({ rgb: c.map((v, k) => v / sums[k]), index: 1.48 + .14 * i / (COLOURS.length - 1) })), white = { rgb: [1, .95, .86], index: 1.5 };
const WHOLE = white.rgb[0] + white.rgb[1] + white.rgb[2];
export const MAX_LINES = 9000;

export function makeOptics({ R, world, bodies }) {
  const lines = new Float32Array(8 * MAX_LINES), spots = []; // from, to, colour, unused · { x, y, rgb }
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
  // `inside`: the piece of glass the ray is in, or null. Only a ray that is still white splits.
  function trace(x, y, dx, dy, tone, power, from, inside, left, hits) {
    for (let faces = left; faces > 0; faces--) {
      ray.origin.x = x; ray.origin.y = y; ray.dir.x = dx; ray.dir.y = dy;
      const hit = inside ? inside.castRayAndGetNormal(ray, FAR, false) : world.castRayAndGetNormal(ray, FAR, true, undefined, undefined, undefined, from);
      if (!hit) { line(x, y, x + FAR * dx, y + FAR * dy, tone.rgb, power); return; }
      const far = hit.timeOfImpact, qx = x + far * dx, qy = y + far * dy, collider = inside ?? hit.collider, item = collider.parent().userData, normal = { x: hit.normal.x, y: hit.normal.y };
      line(x, y, qx, qy, tone.rgb, power); from = undefined;
      const clear = item?.material.key === "glass" && (item.shape !== "lens" || curve(item, qx, qy, normal));
      if (!clear) { hits.push({ x: qx, y: qy, dx, dy, item, power, rgb: tone.rgb }); return; }
      let along = dx * normal.x + dy * normal.y; if (along > 0) { normal.x = -normal.x; normal.y = -normal.y; } along = -Math.abs(along);
      x = qx + 1e-4 * dx; y = qy + 1e-4 * dy;
      if (!inside && far < 1e-6 && !normal.x && !normal.y) { inside = collider; continue; }
      if (inside) { // a wheel or a ring is made of several pieces: between two of them there is no face
        let next = null; const body = collider.parent();
        for (let k = 0; k < body.numColliders() && !next && body.numColliders() > 1; k++) { const c = body.collider(k); if (c.handle !== collider.handle && c.containsPoint({ x, y })) next = c; }
        if (next) { inside = next; continue; }
      }
      const bend = (colour, on) => {
        const ratio = inside ? colour.index : 1 / colour.index, square = 1 - ratio * ratio * (1 - along * along);
        if (square < 0) return on(dx - 2 * along * normal.x, dy - 2 * along * normal.y, inside, qx + 1e-4 * normal.x, qy + 1e-4 * normal.y); // the light stays in the glass
        const k = -ratio * along - Math.sqrt(square), nx = ratio * dx + k * normal.x, ny = ratio * dy + k * normal.y, l = Math.hypot(nx, ny);
        return on(nx / l, ny / l, inside ? null : collider, qx + 1e-4 * nx, qy + 1e-4 * ny);
      };
      if (tone === white && item.shape !== "lens" && !inside) { for (const colour of split) bend(colour, (nx, ny, where, px, py) => trace(px, py, nx, ny, colour, .96 * power, undefined, where, faces - 1, hits)); return; }
      bend(tone, (nx, ny, where, px, py) => { dx = nx; dy = ny; inside = where; x = px; y = py; });
      power *= .98;
    }
  }
  // Light is computed one step out of two: 60 times a second.
  function step(dt) {
    clock++; if (clock & 1) return;
    count = 0; spots.length = 0; dt *= 2;
    for (const item of bodies) if (item.ember) item.ember = Math.max(0, item.ember - .4 * dt);
    // Two projectors have all their rays; more of them share the same number.
    const shining = bodies.filter(b => b.beam), rays = Math.max(14, Math.round(RAYS * Math.min(1, 2 / shining.length)));
    for (const item of shining) {
      const [, w, h] = item.look, half = .86 * h, hits = [], part = 2 * half / rays;
      bright = part / .01;
      for (let k = 0; k < rays; k++) { const v = (2 * (k + .5) / rays - 1) * half; trace(item.x + w * item.cos - v * item.sin, item.y + w * item.sin + v * item.cos, item.cos, item.sin, white, 1, item.body, null, BOUNCES, hits); }
      for (const hit of hits) {
        const share = hit.power * (hit.rgb[0] + hit.rgb[1] + hit.rgb[2]) / WHOLE;
        hit.share = share; spots.push({ share, x: hit.x - .01 * hit.dx, y: hit.y - .01 * hit.dy, rgb: hit.rgb, power: bright * hit.power });
        if (hit.item) hit.item.hot += LIGHT * part * share * Math.max(0, 1 - hit.item.hot / 500) * dt / hit.item.store;
      }
      kindle(hits, part, dt);
    }
  }
  // A burner that is off lights up when enough light meets on one small spot for long enough.
  function kindle(hits, part, dt) {
    const best = new Map();
    for (const a of hits) {
      if (a.item?.shape !== "burner" || a.item.fire) continue;
      let sum = 0; for (const b of hits) if (b.item === a.item && Math.hypot(a.x - b.x, a.y - b.y) < SPOT) sum += b.share;
      const gain = sum * part / (2 * SPOT); if (gain > (best.get(a.item)?.gain ?? 0)) best.set(a.item, { gain, x: a.x, y: a.y });
    }
    for (const [item, { gain, x, y }] of best) {
      if (gain < GATHERED) continue;
      item.ember = (item.ember ?? 0) + dt * (.4 + Math.min(1, (gain - GATHERED) / 2 + .15) / WAIT); item.emberX = x; item.emberY = y;
      if (item.ember >= 1) { item.ember = 0; item.fire = 1; item.hot = Math.max(item.hot, COLD + 100); }
    }
  }
  return { lines, spots, step, clear() { count = 0; spots.length = 0; }, get count() { return count; } };
}

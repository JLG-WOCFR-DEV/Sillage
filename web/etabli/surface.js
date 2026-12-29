// Where the water is, for the light: the soft spots of the drops on a fine grid, the same sum as the picture draws.
import { SPOT, SPOT_TOP, SURFACE } from "./water.js";

const CELL = .04, BLOCK = 8, STEP = .03; // metres, cells in one block, metres between two looks along a ray
const RING = [.07, .14, .2].flatMap(r => Array.from({ length: 16 }, (_, i) => [Math.cos(i * Math.PI / 8), Math.sin(i * Math.PI / 8), r]));

export function makeSurface(water) {
  let full = new Float32Array(0), some = new Uint8Array(0), left = 0, top = 0, wide = 0, high = 0, across = 0, ready = false;

  function build() {
    ready = water.count > 0; if (!ready) return;
    let x1 = -1e9, y1 = -1e9; left = top = 1e9;
    for (let i = 0; i < water.count; i++) { left = Math.min(left, water.x[i]); x1 = Math.max(x1, water.x[i]); top = Math.min(top, water.y[i]); y1 = Math.max(y1, water.y[i]); }
    left -= .5; top -= .5; wide = Math.ceil((x1 + .5 - left) / CELL) + 2; high = Math.ceil((y1 + .5 - top) / CELL) + 2; across = Math.ceil(wide / BLOCK);
    const blocks = across * Math.ceil(high / BLOCK);
    if (full.length < wide * high) full = new Float32Array(1.3 * wide * high | 0); else full.fill(0, 0, wide * high);
    if (some.length < blocks) some = new Uint8Array(2 * blocks); else some.fill(0, 0, blocks);
    const reach = SPOT / CELL;
    for (let i = 0; i < water.count; i++) {
      const cx = (water.x[i] - left) / CELL, cy = (water.y[i] + water.lift(i) - top) / CELL, strong = SPOT_TOP * (1 + .55 * water.alone[i]);
      const i0 = Math.ceil(cx - reach), i1 = Math.floor(cx + reach), j0 = Math.ceil(cy - reach), j1 = Math.floor(cy + reach);
      for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) { const w = 1 - ((k - cx) ** 2 + (j - cy) ** 2) / (reach * reach); if (w > 0) full[j * wide + k] += w * w * strong; }
      for (let j = (j0 - 1) / BLOCK | 0; j <= ((j1 + 1) / BLOCK | 0); j++) for (let k = (i0 - 1) / BLOCK | 0; k <= ((i1 + 1) / BLOCK | 0); k++) some[j * across + k] = 1;
    }
  }
  function sample(x, y) {
    const px = (x - left) / CELL, py = (y - top) / CELL; if (!(px >= 0 && py >= 0 && px < wide - 1 && py < high - 1)) return 0;
    const i = px | 0, j = py | 0, u = px - i, v = py - j, at = j * wide + i;
    return (full[at] * (1 - u) + full[at + 1] * u) * (1 - v) + (full[at + wide] * (1 - u) + full[at + wide + 1] * u) * v;
  }
  const inside = (x, y) => ready && sample(x, y) > SURFACE;
  // Distance to the first place, before `far`, where a ray enters the water, or leaves it when it is `wet`. -1: none.
  function cross(x, y, dx, dy, far, wet, from) {
    if (!ready) return -1;
    let t = from, before = null;
    if (!wet) { // straight to the box that holds all the water
      const span = (at, way, a, b) => Math.abs(way) < 1e-9 ? at < a || at > b ? [1, 0] : [-1e9, 1e9] : way > 0 ? [(a - at) / way, (b - at) / way] : [(b - at) / way, (a - at) / way];
      const h = span(x, dx, left, left + (wide - 1) * CELL), v = span(y, dy, top, top + (high - 1) * CELL);
      t = Math.max(t, h[0], v[0]); far = Math.min(far, h[1], v[1]);
    }
    for (; t < far; t += STEP) {
      const px = x + t * dx, py = y + t * dy;
      if (!wet) { // an empty block is crossed at once
        const i = (px - left) / CELL / BLOCK, j = (py - top) / CELL / BLOCK, bi = Math.floor(i), bj = Math.floor(j);
        if (bi >= 0 && bj >= 0 && !some[bj * across + bi]) {
          const go = Math.min(dx > 0 ? (bi + 1 - i) / dx : dx < 0 ? (bi - i) / dx : 1e9, dy > 0 ? (bj + 1 - j) / dy : dy < 0 ? (bj - j) / dy : 1e9) * CELL * BLOCK;
          t += Math.max(0, go - STEP) + 1e-4; before = null; continue;
        }
      }
      const f = sample(px, py);
      if (f > SURFACE !== wet) return before === null ? t : t - STEP * (f - SURFACE) / (f - before);
      before = f;
    }
    return -1;
  }
  // Which way the water lies around a point of the surface. A ring of looks, so that single drops do not show as bumps.
  function normal(x, y, to) {
    let nx = 0, ny = 0;
    for (const [cx, cy, r] of RING) { const f = Math.min(1, sample(x + r * cx, y + r * cy) / (1.3 * SURFACE)); nx += f * cx; ny += f * cy; }
    const l = Math.hypot(nx, ny); if (l < 1e-3) return false;
    to.x = nx / l; to.y = ny / l; return true;
  }
  return { build, inside, cross, normal };
}

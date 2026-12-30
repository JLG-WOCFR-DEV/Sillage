// The free outline of a jelly that has set (softmelt.js): a grid that holds, for each place, how deep it is under the surface. The outline follows the syrup, and stops at the walls of what held it, so the jelly keeps the shape of its mould.
import { DROP, SPOT, SPOT_TOP, SURFACE } from "./water.js";
import { GRID } from "./cells.js";

const OUT = .04, DEEP = .18, FINE = .035, EDGE = OUT / DEEP * 255; // metres kept outside the outline, metres between 0 and 255, least side of a cell; the outline itself, in the numbers of the grid. render.js reads the same numbers
export const FIELD = { OUT, DEEP };
const known = new WeakMap(); // parts of a form, computed once

// `drops`: [x, y] of the syrup; `wall(x, y)`: metres to the nearest solid, negative inside. Gives the middle of the jelly and its form, or null when it does not fit in the grid.
export function formOf(drops, wall, widest) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const [x, y] of drops) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const wide = x1 - x0 + 2 * SPOT, high = y1 - y0 + 2 * SPOT; if (Math.max(wide, high) > widest) return null;
  const side = Math.max(FINE, Math.max(wide, high) / (GRID - 3)), nx = Math.ceil(wide / side) + 2, ny = Math.ceil(high / side) + 2, x = (x0 + x1) / 2, y = (y0 + y1) / 2, left = x - (nx - 1) / 2 * side, top = y - (ny - 1) / 2 * side, sum = new Float64Array(nx * ny), far = Math.ceil(SPOT / side);
  for (const [px, py] of drops) { const a = Math.round((px - left) / side), b = Math.round((py - top) / side); for (let j = Math.max(1, b - far); j <= Math.min(ny - 2, b + far); j++) for (let i = Math.max(1, a - far); i <= Math.min(nx - 2, a + far); i++) { const w = 1 - ((left + i * side - px) ** 2 + (top + j * side - py) ** 2) / (SPOT * SPOT); if (w > 0) sum[j * nx + i] += w * w * SPOT_TOP; } }
  const field = sum.map((s, k) => s ? Math.min(.1 * (s - SURFACE), wall(left + k % nx * side, top + (k / nx | 0) * side) - .004) : -OUT);
  // True distances to that outline.
  const line = outlineOf({ nx, ny, side }, k => field[k]).map(([a, b]) => [a[0], a[1], b[0] - a[0], b[1] - a[1]]); if (!line.length) return null;
  const v = Array.from(field, (f, k) => {
    const px = (k % nx - (nx - 1) / 2) * side, py = ((k / nx | 0) - (ny - 1) / 2) * side; let near = DEEP * DEEP;
    for (const [ax, ay, ux, uy] of line) { const t = Math.max(0, Math.min(1, ((px - ax) * ux + (py - ay) * uy) / (ux * ux + uy * uy + 1e-12))), d = (ax + t * ux - px) ** 2 + (ay + t * uy - py) ** 2; if (d < near) near = d; }
    return Math.round(255 * Math.max(0, Math.min(1, (OUT + Math.sign(f) * Math.sqrt(near)) / DEEP)));
  });
  const form = { nx, ny, side, v, dense: 1 }, area = formParts(form).reduce((s, p) => s + p.area, 0); if (!area) return null;
  form.dense = drops.length * DROP / area; // so that not a drop is lost
  return { x, y, size: [nx * side / 2, ny * side / 2], form };
}

// The square between four places of the grid, without what is outside. `cut`: sides of the outline that cross it.
function clip(form, value, i, j) {
  const { nx, ny, side } = form, k = j * nx + i, x = (i - (nx - 1) / 2) * side, y = (j - (ny - 1) / 2) * side, square = [[x, y, value(k)], [x + side, y, value(k + 1)], [x + side, y + side, value(k + nx + 1)], [x, y + side, value(k + nx)]], points = [], cut = [];
  square.forEach((a, n) => { const b = square[(n + 1) % 4]; if (a[2] > 0) points.push([a[0], a[1]]); if (a[2] > 0 !== b[2] > 0) { const t = a[2] / (a[2] - b[2]), p = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]; points.push(p); cut.push(p); } });
  return { points, cut, in: square.filter(p => p[2] > 0).length };
}
function outlineOf(form, value) { const out = []; for (let j = 0; j < form.ny - 1; j++) for (let i = 0; i < form.nx - 1; i++) { const { cut } = clip(form, value, i, j); for (let k = 0; k + 1 < cut.length; k += 2) out.push([cut[k], cut[k + 1]]); } return out; }

const areaOf = points => { let s = 0; points.forEach((a, i) => { const b = points[(i + 1) % points.length]; s += a[0] * b[1] - b[0] * a[1]; }); return Math.abs(s) / 2; };
// The matter as convex outlines: full squares joined in rectangles, and what the outline leaves of the others.
export function formParts(form) {
  if (known.has(form)) return known.get(form);
  const { nx, ny, side, v } = form, out = [], open = new Map(), value = k => v[k] - EDGE, px = i => (i - (nx - 1) / 2) * side, py = j => (j - (ny - 1) / 2) * side;
  for (let j = 0; j < ny; j++) {
    const rows = new Map();
    if (j < ny - 1) for (let i = 0, from = -1; i < nx; i++) {
      const piece = i < nx - 1 ? clip(form, value, i, j) : { in: 0 };
      if (piece.in === 4) { if (from < 0) from = i; continue; }
      if (from >= 0) { rows.set(from * 100 + i, { from, to: i, row: j }); from = -1; }
      if (piece.in) { const area = areaOf(piece.points); if (area > 1e-6) out.push({ points: piece.points, area }); }
    }
    for (const [key, r] of open) if (!rows.has(key)) { out.push({ points: [[px(r.from), py(r.row)], [px(r.to), py(r.row)], [px(r.to), py(j)], [px(r.from), py(j)]], area: (r.to - r.from) * (j - r.row) * side * side }); open.delete(key); }
    for (const [key, r] of rows) if (!open.has(key)) open.set(key, r);
  }
  known.set(form, out); return out;
}
// The same grid as the picture needs it, see cells.js.
export const formCells = ({ nx, ny, side, v }) => ({ nx, ny, x0: -nx * side / 2, y0: -ny * side / 2, sx: side, sy: side, left: v.map(n => n / 255), was: v.map(() => 1), heat: v.map(() => 0), black: v.map(() => 0), version: 0 });
export const goodForm = f => !!f && typeof f === "object" && [f.nx, f.ny].every(n => Number.isInteger(n) && n > 2 && n <= GRID) && f.side > .01 && f.side < .3 && f.dense > .2 && f.dense < 5 && Array.isArray(f.v) && f.v.length === f.nx * f.ny && f.v.every(n => Number.isInteger(n) && n >= 0 && n <= 255);

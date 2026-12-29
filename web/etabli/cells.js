// What fire leaves of a body. When it lights, a body gets a grid of small cells over its outline. Fire goes from cell to cell, each one burns out and leaves a hole:
// the body loses that part for good, in the picture and in the physics, and falls into pieces when nothing holds them together any more.
export const GRID = 48; // cells on one side of the picture of a body, see render.js
const CELL = .05, MOST = GRID - 2, WEAK = .3; // metres; a cell with less than WEAK of its wood holds nothing

// `parts`: the solid parts as the world reads them; `saved`: { left, heat, black } of a kept bench, or of the body this piece comes from.
// `seed`: number of the body, so that no two burn alike.
const chance = (x, y, seed) => { const v = Math.sin(x * 127.1 + y * 311.7 + seed * 740.3) * 43758.5453; return v - Math.floor(v); };
function smooth(x, y, seed) { const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v), at = (p, q) => chance(i + p, j + q, seed); return (at(0, 0) * (1 - a) + at(1, 0) * a) * (1 - b) + (at(0, 1) * (1 - a) + at(1, 1) * a) * b; }
export function makeCells(parts, points, seed, saved = null) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const p of points) if (p.ball) { x0 = Math.min(x0, -p.ball); x1 = Math.max(x1, p.ball); y0 = Math.min(y0, -p.ball); y1 = Math.max(y1, p.ball); } else for (const [x, y] of p.points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const size = Math.max(CELL, (x1 - x0) / MOST, (y1 - y0) / MOST), nx = Math.max(2, Math.round((x1 - x0) / size)), ny = Math.max(2, Math.round((y1 - y0) / size)), sx = (x1 - x0) / nx, sy = (y1 - y0) / ny, n = nx * ny;
  // was: 1 where the whole body had matter; left: share not burnt yet; heat: 1 and more when the cell burns; black: how charred it looks; own: how fast it takes and burns, softer here, harder there.
  const was = new Uint8Array(n), left = new Float32Array(n), heat = new Float32Array(n), black = new Float32Array(n), own = new Float32Array(n), near = .35 * Math.min(sx, sy);
  let all = 0;
  for (let i = 0; i < n; i++) {
    const x = x0 + (i % nx + .5) * sx, y = y0 + ((i / nx | 0) + .5) * sy;
    own[i] = .60 + .9 * smooth(x / .27, y / .27, seed) + .3 * (chance(x * 9, y * 9, seed) - .5);
    if (parts.some(p => p.ball ? Math.hypot(x - p.x, y - p.y) < p.ball + near : p.edges.every(e => x * e[0] + y * e[1] < e[2] + near))) { was[i] = left[i] = 1; all++; }
  }
  if (saved) { left.set(saved.left); heat.set(saved.heat); black.set(saved.black); }
  return { nx, ny, x0, y0, sx, sy, was, left, heat, black, own, all, version: 0 };
}
const short = list => Array.from(list, v => Math.round(v * 100) / 100);
export const packCells = c => ({ left: short(c.left).map((v, i) => c.left[i] > 0 ? Math.max(.01, v) : 0), heat: short(c.heat), black: short(c.black) });

// The matter that remains, as few rectangles as possible: rows first, then equal rows together.
export function cellParts(c) {
  const open = new Map(), out = [];
  const close = r => { const w = (r.to - r.from) * c.sx / 2, h = (r.end - r.row) * c.sy / 2, x = c.x0 + r.from * c.sx + w, y = c.y0 + r.row * c.sy + h; out.push({ half: [w, h], at: [x, y], points: [[x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]] }); };
  for (let j = 0; j <= c.ny; j++) {
    const here = new Set();
    if (j < c.ny) for (let i = 0; i < c.nx; i++) if (c.left[j * c.nx + i] > 0) { const from = i; while (i < c.nx && c.left[j * c.nx + i] > 0) i++; const key = from * 100 + i; here.add(key); const r = open.get(key); if (r) r.end = j + 1; else open.set(key, { from, to: i, row: j, end: j + 1 }); }
    for (const [key, r] of open) if (!here.has(key)) { close(r); open.delete(key); }
  }
  return out;
}
// Length of the outline, in metres, and how far it goes from the middle of the body.
export function outline(c) {
  let round = 0, reach = 0;
  for (let i = 0; i < c.left.length; i++) if (c.left[i] > 0) {
    const a = i % c.nx, b = i / c.nx | 0, x = c.x0 + (a + .5) * c.sx, y = c.y0 + (b + .5) * c.sy;
    round += (a === 0 || !(c.left[i - 1] > 0) ? c.sy : 0) + (a === c.nx - 1 || !(c.left[i + 1] > 0) ? c.sy : 0) + (b === 0 || !(c.left[i - c.nx] > 0) ? c.sx : 0) + (b === c.ny - 1 || !(c.left[i + c.nx] > 0) ? c.sx : 0);
    reach = Math.max(reach, Math.hypot(Math.abs(x) + c.sx / 2, Math.abs(y) + c.sy / 2));
  }
  return { round, reach };
}
// Pieces that hold together: for each one, its cells.
export function pieces(c) {
  const of = new Int16Array(c.left.length).fill(-1), list = [], next = (i, visit) => { const a = i % c.nx; if (a > 0) visit(i - 1); if (a < c.nx - 1) visit(i + 1); if (i >= c.nx) visit(i - c.nx); if (i < c.left.length - c.nx) visit(i + c.nx); };
  for (const least of [WEAK, 0]) for (let i = 0; i < c.left.length; i++) {
    if (of[i] >= 0 || !(c.left[i] > least)) continue;
    if (least === 0) { let to = -1; next(i, k => { if (of[k] >= 0) to = of[k]; }); if (to >= 0) { of[i] = to; list[to].push(i); continue; } } // a weak cell stays with a neighbour
    const piece = [i]; of[i] = list.length;
    for (let k = 0; k < piece.length; k++) next(piece[k], q => { if (of[q] < 0 && c.left[q] > least) { of[q] = list.length; piece.push(q); } });
    list.push(piece);
  }
  return list;
}
// Nearest cell with matter, and its distance.
export function nearestCell(c, x, y) {
  let best = -1, near = 1e9;
  for (let i = 0; i < c.left.length; i++) if (c.left[i] > 0) { const d = Math.hypot(c.x0 + (i % c.nx + .5) * c.sx - x, c.y0 + ((i / c.nx | 0) + .5) * c.sy - y); if (d < near) { near = d; best = i; } }
  return { cell: best, far: near };
}
// One step of the fire. `up`: way of the sky in the frame of the body, `wind`: way and strength of the air there. `each(i)`: a cell has just burnt out.
export function spread(c, dt, lasts, up, wind, fed, each) {
  const { nx, ny, left, heat, black, own } = c, n = nx * ny, warm = new Float32Array(n); let lit = 0, sum = 0;
  const bare = i => { const a = i % nx; return a === 0 || a === nx - 1 || i < nx || i >= n - nx || !(left[i - 1] > 0 && left[i + 1] > 0 && left[i - nx] > 0 && left[i + nx] > 0); };
  for (let i = 0; i < n; i++) if (left[i] > 0) {
    sum += left[i]; if (heat[i] < 1) continue;
    lit++; const a = i % nx;
    const give = (k, x, y) => { if (left[k] > 0 && heat[k] < 1) warm[k] += Math.max(.15, 1 + .8 * (x * up.x + y * up.y) + .9 * (x * wind.x + y * wind.y)) * (bare(k) ? 1 : .45); };
    if (a > 0) give(i - 1, -1, 0); if (a < nx - 1) give(i + 1, 1, 0); if (i >= nx) give(i - nx, 0, -1); if (i < n - nx) give(i + nx, 0, 1);
  }
  for (let i = 0; i < n; i++) if (left[i] > 0) {
    if (heat[i] >= 1) { black[i] = Math.min(1, black[i] + 1.2 * dt); left[i] -= dt / lasts * own[i] * (1 + 1.2 * fed) * (bare(i) ? 1 : .4); if (left[i] <= 0) { left[i] = 0; heat[i] = 0; each(i); } }
    else if (warm[i]) { heat[i] += 1.05 * dt * own[i] * warm[i] * (1 + .5 * fed); black[i] = Math.max(black[i], Math.min(.7, .7 * heat[i])); }
  }
  c.version++;
  return { lit, sum };
}
// What the picture needs: matter, black and embers of each cell. Around the outline, the picture goes on with what is beside.
// `soft`: what melts has round edges; what burns keeps its cells.
export function drawCells(c, to, soft = false) {
  to.fill(0);
  for (let j = 0; j < c.ny; j++) for (let i = 0; i < c.nx; i++) {
    const k = j * c.nx + i, at = 4 * (j * GRID + i); let l = c.left[k], b = c.black[k], e = c.heat[k] >= 1 ? 1 : 0;
    if (!c.was[k]) { let n = 0; l = b = e = 0; for (let v = Math.max(0, j - 1); v <= Math.min(c.ny - 1, j + 1); v++) for (let u = Math.max(0, i - 1); u <= Math.min(c.nx - 1, i + 1); u++) { const q = v * c.nx + u; if (c.was[q]) { n++; l += c.left[q]; b += c.black[q]; e += c.heat[q] >= 1 ? 1 : 0; } } if (n) { l /= n; b /= n; e /= n; } }
    to[at] = 255 * l; to[at + 1] = 255 * b; to[at + 2] = 255 * e; to[at + 3] = 255;
  }
  if (!soft) return;
  for (const [step, across] of [[4, true], [4 * GRID, false]]) for (let u = 0; u < (across ? c.ny : c.nx); u++) {
    const start = u * (across ? 4 * GRID : 4), n = across ? c.nx : c.ny; let before = to[start];
    for (let k = 0; k < n; k++) { const at = start + k * step, own = to[at], next = k < n - 1 ? to[at + step] : own; to[at] = (before + 2 * own + next) / 4; before = own; }
  }
}

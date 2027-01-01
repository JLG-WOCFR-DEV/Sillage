// Bodies that break under a shock. The energy of the shock is compared to what the material holds: glass and ice shatter, brick and stone split, wood splits along its grain.
// A piece is the same shape as before, cut by straight lines: `cut`, a list of [nx, ny, far], keeps the side where x * nx + y * ny < far. So it has the same frame, the same picture and the same marks, and can break again.
import { shapes } from "./shapes.js";
import { cellParts } from "./cells.js";
import { formParts } from "./form.js";

export const CUTS = 8; // most lines of one piece, see Card in render.js
const SHOCK = 1.2, YOUNG = .15, CRUMB = .0012, SMALL = .006, CROWD = 420, MOST = 18, GAP = .001; // metres per second lost in one step; seconds a new piece cannot break; square metres: a smaller piece is dust, and the mean size of the smallest pieces; bodies on the bench that make breaks coarser; pieces of one break; half width of a crack, in metres: pieces that just touch would push each other away too hard
const SOFT = { jelly: .06, foam: .03, cloth: .05, rubber: .12, sand: .3, wax: .5, plastic: .6, wood: .7 }; // share of the energy that hurts when this is what it hits

export const areaOf = points => { let s = 0; for (let i = 0; i < points.length; i++) { const a = points[i], b = points[(i + 1) % points.length]; s += a[0] * b[1] - b[0] * a[1]; } return Math.abs(s) / 2; };
// The side of a convex outline that a line keeps.
function clip(points, [nx, ny, far]) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length], da = a[0] * nx + a[1] * ny - far, db = b[0] * nx + b[1] * ny - far;
    if (da <= 0) out.push(a);
    if (da < 0 && db > 0 || da > 0 && db < 0) { const t = da / (da - db); out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]); }
  }
  return out.filter((p, i) => { const q = out[(i + 1) % out.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4; });
}
// Solid parts of a shape, without what is on the other side of the lines.
export function cutParts(parts, cut) {
  if (!cut) return parts;
  const out = [];
  for (const part of parts) {
    let points = part.points ?? Array.from({ length: 24 }, (_, i) => [part.ball * Math.cos(i * Math.PI / 12), part.ball * Math.sin(i * Math.PI / 12)]);
    for (const line of cut) { points = clip(points, line); if (points.length < 3) break; }
    if (points.length > 2 && areaOf(points) > 2e-5) out.push({ points });
  }
  return out;
}
export const solidOf = (spec, cells) => cutParts(cells ? cellParts(cells) : spec.form ? formParts(spec.form) : shapes[spec.shape](...[spec.size].flat()).parts, spec.cut);
export const within = (cut, x, y, more = 0) => cut.every(([nx, ny, far]) => x * nx + y * ny < far + more);

// Two convex outlines touch when no side of one keeps the other one away.
function touch(a, b) {
  const apart = (p, q) => p.some((s, i) => { const e = p[(i + 1) % p.length], l = Math.hypot(e[0] - s[0], e[1] - s[1]) || 1, nx = (e[1] - s[1]) / l, ny = (s[0] - e[0]) / l, side = Math.sign(p.reduce((m, r) => m + (r[0] - s[0]) * nx + (r[1] - s[1]) * ny, 0)); return q.every(r => ((r[0] - s[0]) * nx + (r[1] - s[1]) * ny) * side < -.002); });
  return !apart(a, b) && !apart(b, a);
}
const middleOf = points => [points.reduce((s, p) => s + p[0], 0) / points.length, points.reduce((s, p) => s + p[1], 0) / points.length];

export function makeBreaking({ world, bodies, split, now, impact }) {
  let broken = 0, from = 0; // from: time of the bench when shocks begin to count, for a scene that starts with a fall
  const can = item => item.material.breaks && !item.floats && !item.spec.safe && !item.chain && !item.glow && item.shape !== "burner" && item.shape !== "cooler" && !(now() - item.born < YOUNG);

  // Cracks run half way between points spread in the body, more of them near `hit`. Gives the pieces: { cut, area }.
  function shatter(item, hit, many) {
    const solid = solidOf(item.spec, item.cells).map(p => p.points ?? cutParts([p], [])[0].points), size = solid.map(areaOf), all = size.reduce((a, b) => a + b, 0), { grain = 1, spread = 2 } = item.material.breaks;
    const whole = solidOf({ ...item.spec, cut: null }, item.cells), some = () => { // any place of the matter
      let r = Math.random() * all, k = 0; while (k < size.length - 1 && r > size[k]) r -= size[k++];
      const p = solid[k]; r = Math.random() * size[k]; let i = 1; for (; i < p.length - 2; i++) { const t = areaOf([p[0], p[i], p[i + 1]]); if (r < t) break; r -= t; }
      let u = Math.random(), v = Math.random(); if (u + v > 1) { u = 1 - u; v = 1 - v; } return [0, 1].map(k => p[0][k] + u * (p[i][k] - p[0][k]) + v * (p[i + 1][k] - p[0][k]));
    };
    const away = p => Math.hypot(p[0] - hit[0], p[1] - hit[1]), sites = [], old = item.spec.cut ?? [];
    for (let i = 0; i < many; i++) { let p = some(); for (let k = 1; k < spread; k++) { const q = some(); if (away(q) < away(p)) p = q; } sites.push(p); }
    // Along the grain a crack goes further.
    const long = item.look[0] === 0 && item.look[2] > item.look[1], mx = long ? grain * grain : 1, my = long ? 1 : grain * grain;
    let list = [];
    for (let turn = 0; turn < 5; turn++) {
      list = []; let more = false;
      sites.slice().forEach((a, i) => {
        let lines = [...old];
        sites.forEach((b, j) => { if (i === j) return; const nx = (b[0] - a[0]) * mx, ny = (b[1] - a[1]) * my, l = Math.hypot(nx, ny); if (l > 1e-6) lines.push([nx / l, ny / l, (nx * (a[0] + b[0]) + ny * (a[1] + b[1])) / 2 / l]); });
        // Only the lines around this place count, then only those that take matter away.
        const far = 2 * item.reach; let cell = [[-far, -far], [far, -far], [far, far], [-far, far]]; for (const line of lines) cell = clip(cell, line);
        lines = lines.filter(([nx, ny, at]) => cell.filter(p => Math.abs(p[0] * nx + p[1] * ny - at) < 1e-4).length > 1);
        const matter = cut => cutParts(whole, cut).reduce((s, p) => s + areaOf(p.points), 0); let area = matter(lines);
        for (let k = lines.length - 1; k >= 0; k--) { const less = lines.toSpliced(k, 1), more = matter(less); if (more < area + 1e-5) { lines = less; area = more; } }
        while (lines.length > CUTS) lines = lines.map((_, k) => lines.toSpliced(k, 1)).map(cut => ({ cut, area: matter(cut) })).reduce((p, q) => q.area < p.area ? q : p).cut;
        const parts = cutParts(whole, lines); if (!parts.length) return;
        // A crack also goes between two parts that do not hold together.
        const own = [parts[0]], rest = parts.slice(1); for (let k = 0; k < own.length; k++) for (let q = rest.length - 1; q >= 0; q--) if (touch(own[k].points, rest[q].points)) own.push(...rest.splice(q, 1));
        if (rest.length && turn < 4 && sites.length < 2 * MOST) { sites.push(middleOf(rest[0].points)); sites[i] = middleOf(own.reduce((p, q) => areaOf(q.points) > areaOf(p.points) ? q : p).points); more = true; }
        list.push({ cut: lines.map(line => old.includes(line) ? line : [line[0], line[1], line[2] - GAP]), area: parts.reduce((s, p) => s + areaOf(p.points), 0) });
      });
      if (!more) break;
    }
    return list.filter(p => p.area > CRUMB);
  }

  // `struck`: bodies whose speed has just jumped.
  function step(struck) {
    if (now() < from) return;
    for (const item of struck) {
      if (item.gone) continue;
      let best = null; const mass = item.body.mass();
      for (let k = item.body.numColliders() - 1; k >= 0; k--) { const mine = item.body.collider(k); world.contactPairsWith(mine, other => world.contactPair(mine, other, pair => { let push = 0; for (let i = 0; i < pair.numContacts(); i++) push += pair.contactImpulse(i); if (push > (best?.push ?? 0) && pair.numSolverContacts()) { const p = pair.solverContactPoint(0); best = { push, other: other.parent()?.userData ?? null, x: p.x, y: p.y }; } })); }
      if (!best) continue;
      const { other: b, x, y } = best, jx = item.vx - item.ux, jy = item.vy - item.uy, jump = Math.hypot(jx, jy), speed = Math.abs((item.ux - (b?.ux ?? 0)) * jx + (item.uy - (b?.uy ?? 0)) * jy) / jump, energy = .5 * mass * jump * speed;
      impact?.(item, x, energy, false, b);
      const load = (a, by) => can(a) ? energy * (SOFT[by?.material.key] ?? 1) / (a.material.breaks.at * a.area / (2 * a.reach)) : 0, mine = load(item, b), its = b ? load(b, item) : 0;
      const [first, by, strong] = mine > its ? [item, b, mine] : [b, item, its]; if (strong < 1) continue;
      if (!crack(first, x, y, strong, speed)) continue;
      // What it cost is lost for the other one, which goes on with the rest.
      const keep = .8 * (1 - 1 / strong);
      if (by && !by.fixed) { by.body.setLinvel({ x: by.vx + keep * (by.ux - by.vx), y: by.vy + keep * (by.uy - by.vy) }, true); by.vx += keep * (by.ux - by.vx); by.vy += keep * (by.uy - by.vy); }
      const second = by === item ? mine : its; if (by && second > 1 && !by.gone) crack(by, x, y, second, speed);
    }
  }
  function crack(item, x, y, load, speed) {
    const { many } = item.material.breaks, dx = x - item.x, dy = y - item.y, hit = [dx * item.cos + dy * item.sin, dy * item.cos - dx * item.sin];
    const n = Math.min(MOST, Math.round(many * (.5 + .5 * Math.min(3, load)) * (bodies.length > CROWD ? .5 : 1)), Math.floor(item.area / SMALL)); if (n < 2) return false;
    const list = shatter(item, hit, n); if (list.length < 2) return false;
    broken++;
    impact?.(item, x, .5 * item.area * item.material.density * speed * speed, true);
    for (const piece of split(item, list)) {
      const c = piece.body.worldCom(), l = Math.hypot(c.x - x, c.y - y) || 1, fast = Math.min(3, .16 * speed) * (.4 + Math.random()), v = piece.body.linvel();
      piece.born = now(); piece.body.setLinvel({ x: v.x + fast * (c.x - x) / l, y: v.y + fast * (c.y - y) / l }, true); piece.body.setAngvel(piece.body.angvel() + 2 * fast * (Math.random() - .5), true); piece.vx = piece.body.linvel().x; piece.vy = piece.body.linvel().y;
    }
    return true;
  }
  return { step, crack, can, SHOCK, get broken() { return broken; }, set from(t) { from = t; }, clear() { broken = from = 0; } };
}

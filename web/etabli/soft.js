// Soft bodies. Small balls fill the outline; each group of neighbours is drawn back to its own shape, turned as it is now ("shape matching").
// The balls are bodies like the others: water, wind, chains, axles and the hand need nothing more.
// `jelly` wobbles and swells on the sides when it is pressed, `foam` keeps the print for a while, a `sheet` is one row of balls held by springs.
import { DROP } from "./water.js";
import { formCells } from "./form.js";
import { solidOf, cutParts, within, areaOf, CUTS } from "./breaking.js";

const KINDS = { // pull: share of the way back at each round; rounds: how far a push goes in one step; swell: 0 to 1, how much it keeps its area; print, back: how fast a print goes in and out, each second; calm: share of the inner motion lost each second
  jelly: { pull: .07, rounds: 3, swell: .55, print: 0, back: 0, calm: 2.2 }, foam: { pull: .06, rounds: 2, swell: 0, print: 2.6, back: .55, calm: 14 } };
const SLENDER = { pull: .3, rounds: 6, swell: 0 }; // a ring or a strip would fall flat
const SHEET = { gap: .1, ball: .056, stiff: 2600, damp: 3.5 }, MANY = 46, LEAST = .11, WIDEST = .3, NEXT = 1.55, PIECE = 14, TINY = .07, CRUMB = .02, GAP = .002; // balls of a body, the limits of their distance in metres, and how far two neighbours can be, in distances; for a piece cut by a blade: least balls, least distance, least size in square metres, and half width of the cut
export const SOFT_SHAPES = new Set(["box", "ball", "polygon", "star", "ring", "sheet"]);
const thin = { box: ([w, h = w]) => 2 * Math.min(w, h), ring: ([r, inside = .6 * r]) => r - inside };

// Places of the balls in the outline of a shape, each one at least `r` inside. Gives [x, y] and the distance to the outline of any point (negative inside).
function layOut(parts, gap, r) {
  const inside = (x, y, skip) => parts.some(p => p !== skip && (p.ball ? Math.hypot(x, y) < p.ball : p.edges.every(e => x * e[0] + y * e[1] < e[2] + 1e-6))), edge = [];
  const mark = (x, y, nx, ny, part) => { if (!inside(x + .004 * nx, y + .004 * ny, part)) edge.push([x, y]); };
  for (const part of parts) {
    if (part.ball) { const n = Math.ceil(TAU * part.ball / (.25 * gap)); for (let i = 0; i < n; i++) { const a = TAU * i / n; mark(part.ball * Math.cos(a), part.ball * Math.sin(a), Math.cos(a), Math.sin(a), part); } continue; }
    part.points.forEach((a, i) => { const b = part.points[(i + 1) % part.points.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.ceil(l / (.25 * gap)), e = part.edges[i]; for (let k = 0; k < n; k++) { const t = (k + .5) / n; mark(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), e[0], e[1], part); } });
  }
  const closest = (x, y) => { let best = null, near = Infinity; for (const p of edge) { const d = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (d < near) { near = d; best = p; } } return [best, Math.sqrt(near)]; };
  const far = (x, y) => closest(x, y)[1] * (inside(x, y) ? -1 : 1), list = [], reach = Math.max(...edge.map(p => Math.hypot(...p)));
  for (let j = -Math.ceil(reach / gap / .866); j * .866 * gap <= reach; j++) for (let i = -Math.ceil(reach / gap) - 1; i * gap <= reach + gap; i++) { const x = (i + (j & 1) / 2) * gap, y = j * .866 * gap; if (far(x, y) < -.45 * r) list.push([x, y]); }
  for (let turn = 0; turn < 40; turn++) {
    for (let i = 0; i < list.length; i++) for (let k = 0; k < i; k++) { const a = list[i], b = list[k], dx = a[0] - b[0], dy = a[1] - b[1], d = Math.hypot(dx, dy) || 1e-6, push = .25 * Math.max(0, gap - d) / d; a[0] += push * dx; a[1] += push * dy; b[0] -= push * dx; b[1] -= push * dy; }
    for (const p of list) { const [b, d] = closest(...p), out = !inside(...p); if (out || d < 1.45 * r) { const s = (out ? -1 : 1) * r / (d || 1e-6); p[0] = b[0] + s * (p[0] - b[0]); p[1] = b[1] + s * (p[1] - b[1]); } }
  }
  return { list: list.filter(([x, y]) => inside(x, y)), far };
}
const TAU = 2 * Math.PI;

export function makeSoft({ R, world, add, discard, forget, rehang, room, shapes, readPart, walls }) {
  const list = []; let turn = 0;
  function make({ shape, size, material, x, y, angle = 0, fixed = false, color = null, glow = 0, seed = list.length * .618 % 1, nodes = null, keep = null, cut = null, form: free = null, name }, m, from = null) {
    const dims = [size].flat(), slender = (thin[shape]?.(dims) ?? 9) < .4, sheet = shape === "sheet", form = shapes[shape](...dims), outline = solidOf({ shape, size, form: free }, null), parts = (cut ? cutParts(outline, cut) : outline).map(p => ({ ...p, ...readPart(p) })), c = Math.cos(angle), s = Math.sin(angle);
    const sizeOf = list => list.reduce((a, p) => a + (p.ball ? Math.PI * p.ball ** 2 : areaOf(p.points)), 0), area = sizeOf(parts); if (!parts.length) return null;
    const spots = (cut || free) && parts.flatMap(p => p.points).filter((_, i) => !free || i % 4 === 0), thick = spots ? area / spots.reduce((far, a) => spots.reduce((far, b) => Math.max(far, Math.hypot(a[0] - b[0], a[1] - b[1])), far), .01) : 9; // a slice is as thin as its area for its length
    const kind = sheet ? null : { ...KINDS[m.key], ...(slender || thick < .16 ? SLENDER : {}) };
    if (kind && !slender) kind.pull *= Math.max(.8, Math.min(2.4, Math.sqrt(2.5 / area))); // a small one falls from as high as a big one, and would crumple
    let places, far, gap, r;
    if (sheet) { const n = Math.max(3, Math.round(2 * dims[0] / SHEET.gap)); gap = 2 * dims[0] / n; r = SHEET.ball; places = Array.from({ length: n + 1 }, (_, i) => [i * gap - dims[0], 0]); if (cut) places = places.filter(([px]) => within(cut, px, 0)); far = px => cut && !within(cut, px, 0, .6 * gap) ? 9 : -1; }
    else if (shape === "box" && !cut) { // straight rows
      const [w, h = w] = dims, best = Math.max(LEAST, Math.min(WIDEST, Math.sqrt(4 * w * h / MANY))), a = Math.max(1, Math.round(2 * w / best)), b = Math.max(1, Math.round(2 * h / best)), gx = 2 * w / a, gy = 2 * h / b;
      gap = Math.max(gx, gy); r = Math.min(gx, gy) / 2; places = Array.from({ length: a * b }, (_, i) => [(i % a + .5) * gx - w, ((i / a | 0) + .5) * gy - h]); far = (px, py) => Math.max(Math.abs(px) - w, Math.abs(py) - h);
      if (a > 1 && b === 1 && gap > 1.3 * 2 * r) { const n = Math.ceil(2 * w / (2.4 * r)); gap = 2 * (w - r) / (n - 1); places = Array.from({ length: n }, (_, i) => [i * gap - w + r, 0]); }
    } else { gap = Math.max(Math.min(LEAST, thin[shape]?.(dims) ?? 1), Math.min(WIDEST, Math.sqrt(sizeOf(outline) / MANY / .9), thin[shape]?.(dims) ?? 1)); if (cut) gap = Math.max(TINY, Math.min(gap, thick, Math.sqrt(area / PIECE / .9))); r = gap / 2; ({ list: places, far } = layOut(parts, gap, r)); }
    const all = places, near = from && all.map(p => nearestOf(from.whole, p)); if (near && near.some(k => !from.own.includes(k))) keep = all.map((_, i) => i).filter(i => from.own.includes(near[i]));
    if (keep) { if (keep.some(k => !all[k])) return null; places = keep.map(k => all[k]); } // what fire has left of it
    if (places.length < 2 || room() < places.length) return null;
    // One bit of the collision groups for each soft body: its own balls do not push each other.
    const bit = 3 + turn++ % 13, group = ((1 << bit) << 16 | 0xffff & ~(1 << bit)) >>> 0, low = Math.max(...all.map(p => p[1])), row = all.every(p => Math.abs(p[1] - low) < .01);
    const body = { shape, size: dims, ball: r, drops: area * (free?.dense ?? m.density) / DROP / all.length, cells: free && formCells(free), spec: { shape, size: dims, material, fixed, cut, form: free ?? undefined, name }, material: m, look: form.look, reach: form.reach, color: color ?? m.color, glow, seed, kind, sheet, gap, far, bit, whole: all, own: keep ?? all.map((_, i) => i), rest: places, still: 0, since: null, asleep: false, nodes: [], angle, x, y };
    if (from) nodes = places.map(p => follow(from, p));
    const lowest = Math.max(...outline.flatMap(p => p.ball ? [p.ball] : p.points.map(q => q[1]))), density = (sheet ? 1 : free?.dense ?? m.density) * (sheet ? 4 * dims[0] * .05 / (Math.round(2 * dims[0] / gap) + 1) : area / all.length) / (Math.PI * r * r);
    places.forEach(([px, py], i) => {
      const held = fixed && (cut ? sheet ? Math.abs(px) > dims[0] - .01 : py > lowest - 1.6 * r : row ? body.own[i] === 0 || body.own[i] === all.length - 1 : py > low - .5 * r), at = nodes?.[i];
      const item = add({ shape: "node", size: [r], material, x: at?.x ?? x + px * c - py * s, y: at?.y ?? y + px * s + py * c, fixed: held, density, group, color: body.color, seed }); item.soft = body; item.index = i; item.node = true; body.nodes.push(item);
    });
    const n = places.length;
    if (sheet) for (let i = 1; i < n; i++) if (body.own[i] === body.own[i - 1] + 1) world.createImpulseJoint(R.JointData.spring(.985 * gap, SHEET.stiff, SHEET.damp, { x: 0, y: 0 }, { x: 0, y: 0 }), body.nodes[i - 1].body, body.nodes[i].body, true);
    body.groups = groupsOf(places, gap);
    body.print = new Float64Array(2 * n); body.ax = new Float64Array(4 * n); // how each group is turned and stretched: xx, xy, yx, yy
    for (let i = 0; i < n; i++) { body.ax[4 * i] = body.ax[4 * i + 3] = c; body.ax[4 * i + 1] = -s; body.ax[4 * i + 2] = s; }
    if (from) places.forEach((_, i) => { const b = body.nodes[i], at = nodes[i], old = from.nodes[at.near]; Object.assign(b, { hot: old.hot, wet: old.wet, char: old.char, burning: old.burning }); body.ax.set(from.ax.subarray(4 * at.near, 4 * at.near + 4), 4 * i); body.print.set(from.print.subarray(2 * at.near, 2 * at.near + 2), 2 * i); if (!b.fixed) { b.vx = at.vx; b.vy = at.vy; b.body.setLinvel({ x: at.vx, y: at.vy }, true); } });
    ready(body); list.push(body); return body;
  }
  const nearestOf = (places, [x, y]) => { let best = 0, near = Infinity; places.forEach((p, i) => { const d = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (d < near) { near = d; best = i; } }); return best; };
  // Where a place of the body at rest is now, how fast it goes, and the ball next to it.
  function follow({ nodes, rest, ax, gap }, [x, y]) {
    const close = rest.map((p, k) => [(p[0] - x) ** 2 + (p[1] - y) ** 2, k]).sort((a, b) => a[0] - b[0]).slice(0, 4), out = { x: 0, y: 0, vx: 0, vy: 0, near: close[0][1] }; let all = 0;
    for (const [d, k] of close) { const w = 1 / (d + .12 * gap * gap) ** 2, b = nodes[k], u = x - rest[k][0], v = y - rest[k][1]; all += w; out.x += w * (b.x + ax[4 * k] * u + ax[4 * k + 1] * v); out.y += w * (b.y + ax[4 * k + 2] * u + ax[4 * k + 3] * v); out.vx += w * b.vx; out.vy += w * b.vy; }
    out.x /= all; out.y /= all; out.vx /= all; out.vy /= all; return out;
  }
  // A blade cuts the body along a line of the scene: through (x, y), in the direction (ux, uy). Each side is laid out again as a body of its own, bent and moving as it was. Gives the pieces, or null when there is nothing to cut.
  function slice(body, x, y, ux, uy) {
    const { nodes, rest, ax, spec, sheet } = body; if (sheet) lean(body);
    const i = nearestOf(nodes.map(b => [b.x, b.y]), [x, y]), b = nodes[i], [a, c, d, e] = ax.subarray(4 * i, 4 * i + 4), size = a * e - c * d, dx = x - b.x, dy = y - b.y, [cos, sin] = turnOf(body);
    let px = rest[i][0], py = rest[i][1], nx = 1, ny = 0;
    if (Math.abs(size) > .1) { px += (e * dx - c * dy) / size; py += (a * dy - d * dx) / size; }
    if (sheet) { const k = i + (px > rest[i][0] ? 1 : -1), other = rest[k] ?? rest[i + (k > i ? -1 : 1)]; if (!other) return null; px = (rest[i][0] + other[0]) / 2; }
    else { const wx = ux * cos + uy * sin, wy = uy * cos - ux * sin; nx = -wy; ny = wx; }
    const far = nx * px + ny * py, whole = solidOf({ ...spec, cut: null }, null), matter = cut => cutParts(whole, cut).reduce((s, p) => s + areaOf(p.points), 0), sides = [];
    for (const s of [1, -1]) {
      let cut = [...(spec.cut ?? []), [s * nx, s * ny, s * far - GAP]]; const area = matter(cut);
      if (sheet ? rest.filter(p => within(cut, ...p)).length < 2 : area < CRUMB) return null;
      for (let k = cut.length - 1; k >= 0; k--) if (cut.length > 1 && matter(cut.toSpliced(k, 1)) < area + 1e-5) cut = cut.toSpliced(k, 1); // lines that take nothing away any more
      if (cut.length > CUTS) return null; sides.push(cut);
    }
    if (room() < 3 * nodes.length + 2 * PIECE) return null;
    const made = []; for (const cut of sides) { const piece = make({ ...spec, cut, x: body.x, y: body.y, angle: body.angle, color: body.color, glow: body.glow, seed: body.seed }, body.material, body); if (piece) made.push(piece); }
    if (made.length < 2) { made.forEach(remove); return null; }
    rehang(body, made.flatMap(b => b.nodes)); remove(body);
    for (const piece of [...made]) { const count = list.length; lose(piece, []); if (!list.includes(piece)) made.splice(made.indexOf(piece), 1); made.push(...list.slice(count)); } // a star or a ring can fall in more than two
    return made;
  }
  function ready(body) { const n = body.nodes.length; body.q = new Float64Array(2 * n); body.p = new Float64Array(2 * n); body.free = Float64Array.from(body.nodes, b => b.fixed ? 0 : 1); body.mesh = body.since = null; body.asleep = false; body.still = 0; }
  function groupsOf(places, gap) { return places.map(([x, y]) => { const all = places.map((p, k) => [Math.hypot(p[0] - x, p[1] - y), k]).sort((a, b) => a[0] - b[0]), own = all.filter(([d]) => d < NEXT * gap); return Int16Array.from((own.length < 3 ? all.slice(0, 3) : own), q => q[1]); }); }
  // Fire took these balls. What still holds together stays one body, each other piece becomes its own. Gives the balls left alone, which go too.
  function lose(body, dead) {
    const { nodes, rest, own, print, ax, gap } = body, left = nodes.map((_, i) => i).filter(i => !dead.includes(i)), pieces = [], alone = [];
    for (const i of dead) { forget(nodes[i]); discard(nodes[i]); }
    while (left.length) { const piece = [left.pop()]; for (const i of piece) for (let k = left.length - 1; k >= 0; k--) if (Math.hypot(rest[left[k]][0] - rest[i][0], rest[left[k]][1] - rest[i][1]) < NEXT * gap) piece.push(...left.splice(k, 1)); pieces.push(piece.sort((a, b) => a - b)); }
    pieces.sort((a, b) => b.length - a.length); const kept = pieces.filter(p => p.length > (body.sheet ? 1 : 2) || (alone.push(...p.map(i => nodes[i])), p.forEach(i => { forget(nodes[i]); discard(nodes[i]); }), false));
    if (!kept.length) { list.splice(list.indexOf(body), 1); return alone; }
    const old = { ...body };
    kept.forEach((piece, k) => {
      const it = k ? { ...old } : body; if (k) list.push(it);
      it.nodes = piece.map(i => nodes[i]); it.rest = piece.map(i => rest[i]); it.own = piece.map(i => own[i]); it.groups = groupsOf(it.rest, gap);
      it.print = Float64Array.from(piece.flatMap(i => [print[2 * i], print[2 * i + 1]])); it.ax = Float64Array.from(piece.flatMap(i => Array.from(ax.subarray(4 * i, 4 * i + 4))));
      ready(it); it.nodes.forEach((b, i) => { b.soft = it; b.index = i; if (!b.fixed) b.body.wakeUp(); });
    });
    return alone;
  }
  function remove(body) { const i = list.indexOf(body); if (i < 0) return; list.splice(i, 1); for (const b of body.nodes) { forget(b); discard(b); } }

  function match(body, dt) {
    const { nodes, groups, rest, print, q, p, free, ax, kind } = body, n = nodes.length;
    for (let i = 0; i < n; i++) { const b = nodes[i]; p[2 * i] = q[2 * i] = b.x + b.vx * dt; p[2 * i + 1] = q[2 * i + 1] = b.y + (b.vy + (free[i] ? 9.81 * dt : 0)) * dt; }
    for (let round = 0; round < kind.rounds; round++) for (let j = 0; j < n; j++) {
      const g = groups[(round & 1) ? n - 1 - j : j], own = (round & 1) ? n - 1 - j : j, many = g.length; let cx = 0, cy = 0, rx = 0, ry = 0;
      for (const i of g) { cx += q[2 * i]; cy += q[2 * i + 1]; rx += rest[i][0] + print[2 * i]; ry += rest[i][1] + print[2 * i + 1]; }
      cx /= many; cy /= many; rx /= many; ry /= many;
      let a = 0, b = 0, c = 0, d = 0, xx = 1e-9, xy = 0, yy = 1e-9;
      for (const i of g) { const u = rest[i][0] + print[2 * i] - rx, v = rest[i][1] + print[2 * i + 1] - ry, x = q[2 * i] - cx, y = q[2 * i + 1] - cy; a += x * u; b += x * v; c += y * u; d += y * v; xx += u * u; xy += u * v; yy += v * v; }
      const l = Math.hypot(a + d, c - b) || 1e-9, cos = (a + d) / l, sin = (c - b) / l; let fa = cos, fb = -sin, fc = sin, fd = cos;
      const det = xx * yy - xy * xy; // a row of balls has no width: only its turn counts
      if (det > 1e-3 * (xx + yy) ** 2) {
        const sa = (a * yy - b * xy) / det, sb = (b * xx - a * xy) / det, sc = (c * yy - d * xy) / det, sd = (d * xx - c * xy) / det, size = sa * sd - sb * sc;
        if (size > .15) { const k = 1 / Math.sqrt(size), w = kind.swell; fa += w * (k * sa - fa); fb += w * (k * sb - fb); fc += w * (k * sc - fc); fd += w * (k * sd - fd); if (round === kind.rounds - 1) { ax[4 * own] = sa; ax[4 * own + 1] = sb; ax[4 * own + 2] = sc; ax[4 * own + 3] = sd; } }
        else if (round === kind.rounds - 1) { ax[4 * own] = ax[4 * own + 3] = cos; ax[4 * own + 1] = -sin; ax[4 * own + 2] = sin; }
      } else if (round === kind.rounds - 1) { ax[4 * own] = ax[4 * own + 3] = cos; ax[4 * own + 1] = -sin; ax[4 * own + 2] = sin; }
      for (const i of g) if (free[i]) { const u = rest[i][0] + print[2 * i] - rx, v = rest[i][1] + print[2 * i + 1] - ry; q[2 * i] += kind.pull * (cx + fa * u + fb * v - q[2 * i]); q[2 * i + 1] += kind.pull * (cy + fc * u + fd * v - q[2 * i + 1]); }
      if (kind.print && !round) { // the print: where the ball is now, seen from its group
        const x = q[2 * own] - cx, y = q[2 * own + 1] - cy, u = x * cos + y * sin - (rest[own][0] + print[2 * own] - rx), v = y * cos - x * sin - (rest[own][1] + print[2 * own + 1] - ry), most = .45 * body.gap;
        for (const [k, e] of [[2 * own, u], [2 * own + 1, v]]) print[k] = Math.max(-most, Math.min(most, print[k] + dt * (kind.print * e - kind.back * print[k])));
      }
    }
    // Inner motion dies out: the speed of each ball goes towards the one of a stiff body. `slow`: it stops rocking too.
    let mx = 0, my = 0, vx = 0, vy = 0, turning = 0, around = 1e-9;
    for (const b of nodes) { mx += b.x; my += b.y; vx += b.vx; vy += b.vy; } mx /= n; my /= n; vx /= n; vy /= n;
    for (const b of nodes) { const x = b.x - mx, y = b.y - my; turning += x * (b.vy - vy) - y * (b.vx - vx); around += x * x + y * y; }
    const w = turning / around, keep = Math.exp(-kind.calm * dt) - 1, slow = -.8 * dt * w; body.x = mx; body.y = my;
    for (let i = 0; i < n; i++) if (free[i]) {
      const b = nodes[i], dx = (q[2 * i] - p[2 * i]) / dt + keep * (b.vx - vx + w * (b.y - my)) - slow * (b.y - my), dy = (q[2 * i + 1] - p[2 * i + 1]) / dt + keep * (b.vy - vy - w * (b.x - mx)) + slow * (b.x - mx), mass = b.weight ??= b.body.mass();
      spot.x = dx * mass; spot.y = dy * mass; b.body.applyImpulse(spot, true);
    }
  }
  const spot = { x: 0, y: 0 };
  function step(dt, held) {
    for (const body of list) {
      const { nodes } = body;
      // A body at rest sleeps as a whole, and wakes as a whole.
      if (body.asleep) { if (nodes.every(b => b.fixed || b.body.isSleeping()) && held?.item.soft !== body) continue; body.asleep = false; body.still = 0; for (const b of nodes) b.body.wakeUp(); }
      if (body.sheet) { let x = 0, y = 0; for (const b of nodes) { x += b.x; y += b.y; } body.x = x / nodes.length; body.y = y / nodes.length; continue; }
      match(body, dt);
      // At rest the balls still tremble on the floor: what counts is that none has moved for a second.
      if (!body.since || nodes.some((b, i) => Math.abs(b.x - body.since[2 * i]) + Math.abs(b.y - body.since[2 * i + 1]) > .004)) { body.since = Float64Array.from(nodes.flatMap(b => [b.x, b.y])); body.still = 0; }
      if ((body.still += dt) > 1 && held?.item.soft !== body) { body.asleep = true; for (const b of nodes) if (!b.fixed) { b.vx = b.vy = 0; b.body.setLinvel(ZERO, false); b.body.sleep(); } }
    }
  }
  const ZERO = { x: 0, y: 0 };
  // The hand holds the balls around the one it took, and carries the weight of the whole.
  function pull({ item, x, y }, dt) {
    const { nodes, rest, free } = item.soft, wide = Math.max(.22, 1.2 * item.soft.gap), mine = rest[item.index], hold = rest.map(p => Math.exp(-(((p[0] - mine[0]) ** 2 + (p[1] - mine[1]) ** 2) / wide / wide))), many = Math.min(4, nodes.length / hold.reduce((a, b) => a + b, 0));
    let fx = 180 * (x - item.x) - 22 * item.vx, fy = 180 * (y - item.y) - 22 * item.vy; const strong = Math.hypot(fx, fy); if (strong > 260) { fx *= 260 / strong; fy *= 260 / strong; }
    nodes.forEach((b, i) => { if (!free[i]) return; const mass = b.weight ??= b.body.mass(); spot.x = fx * many * hold[i] * mass * dt; spot.y = (fy * many * hold[i] - 9.81) * mass * dt; b.body.applyImpulse(spot, true); });
  }
  // The picture: a grid laid over the outline follows the balls. Writes 6 corners for each cell as x, y in the scene, then x, y in the body at rest, then how burnt it is and if it is on fire; gives how many corners.
  function meshOf(body) {
    const { rest, whole, own, gap, far, sheet, size } = body, m = .05, points = solidOf(body.spec, null).flatMap(p => p.ball ? [[p.ball, p.ball]] : p.points), wide = Math.max(...points.map(p => Math.abs(p[0]))) + m, high = Math.max(...points.map(p => Math.abs(p[1]))) + m;
    const nx = Math.ceil(2 * wide / (sheet ? gap : .8 * gap)), ny = sheet ? 1 : Math.ceil(2 * high / (.8 * gap)), sx = 2 * wide / nx, sy = 2 * high / ny, spots = [], cells = [], number = new Map();
    const share = (x, y) => { const list = whole.map((p, k) => [(p[0] - x) ** 2 + (p[1] - y) ** 2, k]).sort((a, b) => a[0] - b[0]).slice(0, sheet ? 2 : 4), w = list.map(([d]) => 1 / (d + .12 * gap * gap)), all = w.reduce((a, b) => a + b, 0); return list.map(([, k], q) => [k, w[q] / all]); }; // which balls blacken this corner, the burnt ones too
    const corner = (i, j) => { const key = j * (nx + 1) + i; if (!number.has(key)) { const x = i * sx - wide, y = j * sy - high, list = rest.map((p, k) => [(p[0] - x) ** 2 + (p[1] - y) ** 2, k]).sort((a, b) => a[0] - b[0]).slice(0, sheet ? 2 : 4), w = list.map(([d]) => 1 / (d + .12 * gap * gap) ** 2), all = w.reduce((a, b) => a + b, 0); number.set(key, spots.length); spots.push({ x, y, list: list.map(([, k], q) => [k, w[q] / all]), heat: share(x, y) }); } return number.get(key); };
    const mine = new Set(own);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (far((i + .5) * sx - wide, (j + .5) * sy - high) < .75 * Math.max(sx, sy) + m) { const four = [corner(i, j), corner(i + 1, j), corner(i, j + 1), corner(i + 1, j + 1)]; if (four.some(k => spots[k].heat.some(([q]) => mine.has(q)))) cells.push([four[0], four[1], four[2], four[2], four[1], four[3]]); }
    return { spots, order: cells.flat(), at: new Float32Array(4 * spots.length), burnt: new Float32Array(whole.length).fill(1), lit: new Float32Array(whole.length) };
  }
  function draw(body, out, from, ahead) {
    const { spots, order, at, burnt, lit } = body.mesh ??= meshOf(body), { nodes, rest, ax, own } = body, fire = nodes.some(b => b.burning) ? 1 : 0; if (6 * (from + order.length) > out.length) return 0;
    if (body.sheet) lean(body);
    lit.fill(fire); own.forEach((k, i) => { burnt[k] = nodes[i].char; lit[k] = nodes[i].burning; });
    spots.forEach(({ x, y, list, heat }, i) => { let px = 0, py = 0; for (const [k, w] of list) { const b = nodes[k], u = x - rest[k][0], v = y - rest[k][1]; px += w * (b.x + b.vx * ahead + ax[4 * k] * u + ax[4 * k + 1] * v); py += w * (b.y + b.vy * ahead + ax[4 * k + 2] * u + ax[4 * k + 3] * v); } let c = 0, l = 0; for (const [k, w] of heat) { c += w * burnt[k]; l += w * lit[k]; } at[4 * i] = px; at[4 * i + 1] = py; at[4 * i + 2] = c; at[4 * i + 3] = l; });
    order.forEach((k, i) => { const o = 6 * (from + i); out[o] = at[4 * k]; out[o + 1] = at[4 * k + 1]; out[o + 2] = spots[k].x; out[o + 3] = spots[k].y; out[o + 4] = at[4 * k + 2]; out[o + 5] = at[4 * k + 3]; });
    return order.length;
  }
  // A sheet turns ball by ball, along its neighbours.
  function lean({ nodes, rest, ax }) { nodes.forEach((b, i) => { const a = nodes[Math.max(0, i - 1)], c = nodes[Math.min(nodes.length - 1, i + 1)], dx = c.x - a.x, dy = c.y - a.y, l = Math.hypot(dx, dy) || 1, k = l / Math.abs(rest[c.index][0] - rest[a.index][0]); ax[4 * i] = k * dx / l; ax[4 * i + 1] = -dy / l; ax[4 * i + 2] = k * dy / l; ax[4 * i + 3] = dx / l; }); }
  // How the whole is turned, for the light on its surface.
  function turnOf({ ax }) { let c = 0, s = 0; for (let i = 0; i < ax.length; i += 4) { c += ax[i] + ax[i + 3]; s += ax[i + 2] - ax[i + 1]; } const l = Math.hypot(c, s) || 1; return [c / l, s / l]; }
  const PLAIN = v => Math.round(v * 1e5) / 1e5;
  return { list, make, remove, lose, slice, step, pull, draw, turnOf,
    save: () => list.map(b => ({ ...b.spec, x: b.x, y: b.y, angle: b.angle, color: b.color, glow: b.glow, seed: b.seed, keep: b.own.length < b.whole.length ? b.own : undefined, print: b.kind?.print ? Array.from(b.print, PLAIN) : undefined, nodes: b.nodes.map(n => { const p = n.body.translation(), v = n.body.linvel(); return { x: p.x, y: p.y, vx: v.x, vy: v.y, wet: n.wet, hot: n.hot, char: n.char || undefined, burning: n.burning || undefined }; }) })),
    load(kept, make_) { return kept.map(d => { const b = make_(d); if (!b) return null; if (d.print) b.print.set(d.print); b.nodes.forEach((n, i) => { const k = d.nodes[i]; n.wet = k.wet; n.hot = k.hot; n.char = Number(k.char) || 0; n.burning = k.burning ? 1 : 0; if (!n.fixed) { n.body.setLinvel({ x: k.vx, y: k.vy }, true); n.vx = k.vx; n.vy = k.vy; } }); return b; }); },
    clear() { for (const b of [...list]) remove(b); turn = 0; } };
}

// Every gesture, symmetric copy, comb tine and persistent element becomes one
// 64-byte record read by fluid.wgsl (struct Stroke). See the layout there.
export const maxStrokes = 256;
export const maxElements = 24;
export const elementKinds = { vortex: 1, blackhole: 2, jet: 3, source: 4 };
export const symmetries = {
  none: { folds: 1, mirror: false },
  mirror: { folds: 1, mirror: true },
  r3: { folds: 3, mirror: false },
  r4: { folds: 4, mirror: false },
  r6: { folds: 6, mirror: false },
  r8: { folds: 8, mirror: false },
  k6: { folds: 6, mirror: true }
};
const ASPECT = 1.6;

export function hexToRgb(hex) {
  const n = parseInt(String(hex ?? "#d24a2c").slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
// Saturated pigment that walks around the hue circle.
export function cyclingTint(t) {
  const h = ((t % 1) + 1) % 1 * 6, s = .78, l = .5;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(h % 2 - 1)), m = l - c / 2;
  const [r, g, b] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}

// Copies of a point and a vector under the chosen symmetry, in aspect space
// around the centre. Grid cells are square, so velocities rotate unchanged.
function copies(symmetry) {
  const spec = symmetries[symmetry] ?? symmetries.none;
  const list = [];
  for (let k = 0; k < spec.folds; k++) {
    const a = 2 * Math.PI * k / spec.folds;
    list.push({ cos: Math.cos(a), sin: Math.sin(a), flip: false });
    if (spec.mirror) list.push({ cos: Math.cos(a), sin: Math.sin(a), flip: true });
  }
  return list;
}
function mapPoint(p, t) {
  let x = (p[0] - .5) * ASPECT, y = p[1] - .5;
  if (t.flip) x = -x;
  return [(t.cos * x - t.sin * y) / ASPECT + .5, t.sin * x + t.cos * y + .5];
}
function mapVector(v, t) {
  const x = t.flip ? -v[0] : v[0], y = v[1];
  return [t.cos * x - t.sin * y, t.sin * x + t.cos * y];
}

export function makeStrokeList() {
  const data = new Float32Array(maxStrokes * 16);
  let lastRequested = 0, lastEmitted = 0, lastDroppedGroups = 0;
  function build(config, time) {
    let count = 0;
    let requested = 0;
    let droppedGroups = 0;
    const push = (start, end, force, style, tint) => {
      if (count >= maxStrokes) return;
      const o = count * 16;
      data[o] = start[0]; data[o + 1] = start[1]; data[o + 2] = end[0]; data[o + 3] = end[1];
      data.set(force, o + 4); data.set(style, o + 8);
      data[o + 12] = tint[0]; data[o + 13] = tint[1]; data[o + 14] = tint[2]; data[o + 15] = 1;
      count++;
    };
    const transforms = copies(config.symmetry);
    const groupSize = transforms.length;
    const reserveGroup = () => {
      requested += groupSize;
      if (count + groupSize > maxStrokes) {
        droppedGroups++;
        return false;
      }
      return true;
    };
    const baseTint = config.inkCycle === false ? hexToRgb(config.inkColor) : null;
    const tintFor = hue => baseTint ?? cyclingTint(time * .045 * (config.hueSpeed ?? 1) + hue * .16);

    // Emit persistent elements first in complete symmetry groups so comb/gesture strokes never evict scene sources.
    for (const e of (config.elements ?? []).slice(0, maxElements)) {
      if (!reserveGroup()) continue;
      const kind = elementKinds[e.kind] ?? 1;
      const tint = e.autoTint
        ? cyclingTint(time * .045 * (e.hueSpeed ?? config.hueSpeed ?? 1) + (e.hue ?? 0) * .16)
        : e.tint ?? tintFor(e.hue ?? 0);
      for (const t of transforms) {
        const p = mapPoint(e.pos, t);
        const axis = mapVector(e.axis ?? [1, 0], t);
        push(p, p, [axis[0], axis[1], (t.flip ? -1 : 1) * (e.spin ?? 1), e.radius ?? 2.2],
          [kind, e.load ?? 1, e.hue ?? 0, (e.strength ?? 1) * (config.elementStrength ?? 1)], tint);
      }
    }

    const gestures = [];
    if (config.drawing) {
      const end = config.brush.slice(0, 2);
      gestures.push({ start: config.brushStart ?? end, end, force: config.brush.slice(2, 4),
        pressure: config.pressure ?? 1, tilt: config.tilt ?? [0, 0], hue: 0, eraser: !!config.eraser, barrel: !!config.barrel });
    }
    (config.contacts ?? []).forEach((c, i) => gestures.push({ start: c.start, end: c.end, force: c.force,
      pressure: c.pressure ?? 1, tilt: c.tilt ?? [0, 0], hue: c.hue ?? (i + 1) * 2.1, eraser: !!c.eraser, barrel: !!c.barrel }));

    const comb = config.tool === "comb";
    const tines = comb ? Math.max(2, Math.round(config.combTines ?? 7)) : 1;
    const spacing = config.combSpacing ?? .06;
    for (const g of gestures) {
      // Pen pressure widens the stroke and loads more ink; tilt turns the hue
      // and relaxes the swirl that a round brush drags behind it.
      const pressure = Math.max(.05, Math.min(1.5, g.pressure));
      const tiltAmount = Math.min(1, Math.hypot(g.tilt[0], g.tilt[1]) / 60);
      const radius = (.55 + .8 * pressure) * (comb ? .42 : 1);
      const load = (.45 + .75 * pressure) * (comb ? .3 : 1);
      const hue = g.hue + g.tilt[0] * .035;
      // The pen's barrel button turns the wake the other way.
      const swirl = (1 - .7 * tiltAmount) * (g.barrel ? -1 : 1);
      if (g.eraser) {
        // Windows Ink eraser: wide, no impulse, no ink; lifts pigment and calms the flow.
        if (!reserveGroup()) continue;
        for (const t of transforms) push(mapPoint(g.start, t), mapPoint(g.end, t), [0, 0, 0, 1.6 * (.6 + .6 * pressure)], [5, 0, 0, 1], [1, 1, 1]);
        continue;
      }
      let dx = (g.end[0] - g.start[0]) * ASPECT, dy = g.end[1] - g.start[1];
      if (Math.hypot(dx, dy) < 1e-5) { dx = g.force[0]; dy = g.force[1]; }
      const len = Math.hypot(dx, dy) || 1;
      const across = [-dy / len / ASPECT, dx / len];
      for (let k = 0; k < tines; k++) {
        if (!reserveGroup()) continue;
        const offset = (k - (tines - 1) / 2) * spacing;
        const start = [g.start[0] + across[0] * offset, g.start[1] + across[1] * offset];
        const end = [g.end[0] + across[0] * offset, g.end[1] + across[1] * offset];
        for (const t of transforms) {
          push(mapPoint(start, t), mapPoint(end, t), [...mapVector(g.force, t), t.flip ? -swirl : swirl, radius],
            [0, load, hue, 1], tintFor(hue));
        }
      }
    }

    lastRequested = requested;
    lastEmitted = count;
    lastDroppedGroups = droppedGroups;
    return count;
  }
  return { data, build, stats: () => ({ requested: lastRequested, emitted: lastEmitted, droppedGroups: lastDroppedGroups, capacity: maxStrokes }) };
}

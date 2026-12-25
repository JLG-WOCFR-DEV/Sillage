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

// The colours of a palette (32 numbers, rgba) that show up as paint. Most palettes start and end almost black:
// good for the hollows of the ink, but a stroke of that colour looks like a hole. The three lightest always stay.
export function paintColours(palette) {
  const all = Array.from({ length: 8 }, (_, i) => {
    const rgb = [palette[i * 4], palette[i * 4 + 1], palette[i * 4 + 2]];
    return { rgb, light: .2126 * rgb[0] ** 2.2 + .7152 * rgb[1] ** 2.2 + .0722 * rgb[2] ** 2.2 };
  });
  const third = all.map(c => c.light).sort((a, b) => b - a)[2];
  return all.filter(c => c.light >= Math.min(.045, third)).map(c => c.rgb);
}
// The same walk through these colours, for paints that belong to the picture.
export function paintTint(colours, t) {
  const n = colours.length, u = ((t % 1) + 1) % 1 * n, i = Math.floor(u) % n, j = (i + 1) % n, w = (u - i) * (u - i) * (3 - 2 * (u - i));
  return [0, 1, 2].map(k => colours[i][k] * (1 - w) + colours[j][k] * w);
}

// Copies of a point and a vector under the chosen symmetry, in aspect space
// around the centre. Grid cells are square, so velocities rotate unchanged.
export function copies(symmetry) {
  const spec = symmetries[symmetry] ?? symmetries.none;
  const list = [];
  for (let k = 0; k < spec.folds; k++) {
    const a = 2 * Math.PI * k / spec.folds;
    list.push({ cos: Math.cos(a), sin: Math.sin(a), flip: false });
    if (spec.mirror) list.push({ cos: Math.cos(a), sin: Math.sin(a), flip: true });
  }
  return list;
}
export function mapPoint(p, t) {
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
  function build(config, time, palette = null) {
    const paints = palette && paintColours(palette);
    const walk = t => paints ? paintTint(paints, t) : cyclingTint(t);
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
    const tintFor = hue => baseTint ?? walk(time * .045 * (config.hueSpeed ?? 1) + hue * .16);

    // Emit persistent elements first in complete symmetry groups so comb/gesture strokes never evict scene sources.
    for (const e of (config.elements ?? []).slice(0, maxElements)) {
      if (!reserveGroup()) continue;
      const kind = elementKinds[e.kind] ?? 1;
      const tint = e.autoTint
        ? walk(time * .045 * (e.hueSpeed ?? config.hueSpeed ?? 1) + (e.hue ?? 0) * .16)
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
        pressure: config.pressure ?? 1, tilt: config.tilt ?? [0, 0], hue: 0, share: 1, eraser: !!config.eraser, barrel: !!config.barrel });
    }
    (config.contacts ?? []).forEach((c, i) => gestures.push({ start: c.start, end: c.end, force: c.force,
      pressure: c.pressure ?? 1, tilt: c.tilt ?? [0, 0], hue: c.hue ?? (i + 1) * 2.1, share: c.share ?? 1, eraser: !!c.eraser, barrel: !!c.barrel }));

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
      const swirl = (1 - .7 * tiltAmount) * (g.barrel ? -1 : 1) * g.share;
      if (g.eraser) {
        // Windows Ink eraser: wide, no impulse, no ink; lifts pigment and calms the flow.
        if (!reserveGroup()) continue;
        for (const t of transforms) push(mapPoint(g.start, t), mapPoint(g.end, t), [0, 0, 0, 1.6 * (.6 + .6 * pressure)], [5, 0, 0, g.share], [1, 1, 1]);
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

// Every velocity step loses a little energy (semi-Lagrangian filtering, then projection), so one step per
// image made a 165 Hz screen up to 40 % calmer than a 60 Hz one. The velocity keeps steps near 1/60 s whatever
// the display: it skips images on a fast one and takes two or three steps on a slow one, or at double speed.
// Gestures of skipped images are joined, with the same total push. Ink and grains still move on every image.
const flowStep = 1 / 60, maxSkipped = 3, maxFlowSteps = 3;
export function makeFlowClock() {
  let owed = 0, skipped = 0, gestures = [];
  const near = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) < 1e-6;
  function collect(start, end, force, dt, rest) {
    const push = [force[0] * dt, force[1] * dt];
    const known = gestures.find(g => near(g.end, start) && g.eraser === rest.eraser && g.barrel === rest.barrel);
    if (!known) { gestures.push({ start: [...start], end: [...end], force: push, share: dt, ...rest }); return; }
    Object.assign(known, rest, { end: [...end], force: [known.force[0] + push[0], known.force[1] + push[1]], share: known.share + dt });
  }
  return {
    reset(left) { owed = left?.owed ?? 0; skipped = left?.skipped ?? 0; gestures = []; },
    // Time the velocity still owes to the images already shown.
    left: () => ({ owed, skipped }),
    // The step due on this image, {dt, steps, config}, or null when the velocity waits for a later one.
    advance(config, dt, now = false) {
      if (config.drawing) collect(config.brushStart ?? config.brush.slice(0, 2), config.brush.slice(0, 2), config.brush.slice(2, 4), dt,
        { pressure: config.pressure, tilt: config.tilt, eraser: !!config.eraser, barrel: !!config.barrel });
      for (const c of config.contacts ?? []) collect(c.start, c.end, c.force, dt,
        { pressure: c.pressure, tilt: c.tilt, eraser: !!c.eraser, barrel: !!c.barrel });
      owed += dt;
      if (!now && skipped < maxSkipped && owed + dt / 2 < flowStep - 1e-6) { skipped++; return null; }
      const steps = Math.max(1, Math.min(maxFlowSteps, Math.round(owed / flowStep)));
      const contacts = gestures.map(g => ({ ...g, force: g.force.map(v => v / owed), share: Math.min(1, g.share / owed) }));
      const due = { dt: owed / steps, steps, config: { ...config, drawing: false, contacts } };
      owed = 0; skipped = 0; gestures = [];
      return due;
    }
  };
}

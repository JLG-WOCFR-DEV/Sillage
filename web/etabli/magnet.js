// Magnets. A bar has a red end and a blue one: two ends of the same colour push each other away, and steel comes to both. A coil is a magnet as long as a current goes through it.
import { metal } from "./electric.js";
const PULL = 30, FAR = 2.4, NEAR = .15, MOST = 120, POLE = .55, THICK = .25; // force on one square metre of steel at one metre; metres; what keeps the force finite when they touch; most metres per second squared on a light body; force between two ends at one metre; square metres of steel that count at most

export function makeMagnet({ bodies, nearest }) {
  const strong = b => b.shape === "magnet" ? 1 : b.shape === "coil" ? b.power ?? 0 : 0;
  const endsOf = b => { const [, w, h] = b.look, far = b.shape === "coil" ? h : w - .06; return [-1, 1].map(s => b.shape === "coil" ? { x: b.x - s * far * b.sin, y: b.y + s * far * b.cos, s } : { x: b.x + s * far * b.cos, y: b.y + s * far * b.sin, s }); };
  const give = (b, x, y, at, dt) => { if (!b.fixed && !b.floats) b.body.applyImpulseAtPoint({ x: x * dt, y: y * dt }, at, true); };
  function step(dt) {
    const all = bodies.filter(b => Math.abs(strong(b)) > .05); if (!all.length) return;
    for (let i = 0; i < all.length; i++) {
      const m = all[i], power = strong(m), size = Math.abs(power), ends = endsOf(m);
      for (const b of bodies) {
        if (!metal(b) || b.floats || Math.hypot(b.x - m.x, b.y - m.y) > FAR + m.reach + b.reach || b.chain?.ends.some(e => e.item === m) || b.fixed && m.fixed) continue;
        for (const p of ends) {
          const q = b.chain ? b : nearest(b, p), dx = p.x - q.x, dy = p.y - q.y, d = Math.hypot(dx, dy); if (d > FAR || !(d > 1e-4)) continue;
          const mass = b.fixed ? 1e3 : b.body.mass(), f = Math.min(MOST * mass, PULL * size * size * Math.min(THICK, b.area) / (d + NEAR) ** 2 * (1 - d / FAR)) / d;
          if (b.fixed || !b.body.isSleeping() || f * d > .3 * 9.81 * mass) give(b, f * dx, f * dy, q, dt);
          give(m, -f * dx, -f * dy, p, dt);
        }
      }
      for (let j = i + 1; j < all.length; j++) { const o = all[j]; if (Math.hypot(o.x - m.x, o.y - m.y) > FAR + m.reach + o.reach) continue;
        for (const p of ends) for (const q of endsOf(o)) {
          const dx = p.x - q.x, dy = p.y - q.y, d = Math.hypot(dx, dy) || 1e-4, f = -PULL * POLE * power * strong(o) * p.s * q.s / (d + NEAR) ** 2 * Math.max(0, 1 - d / FAR) / d; // above zero: they come together
          give(o, f * dx, f * dy, q, dt); give(m, -f * dx, -f * dy, p, dt);
        } }
    }
  }
  return { step };
}

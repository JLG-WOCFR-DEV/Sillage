// Blades cut soft bodies. The tip that goes into jelly, foam or cloth, or that is pressed on it for a moment, cuts the whole body along the blade; the wedge then parts the two pieces.
const FAST = .8, PRESSED = .35, REST = .3; // metres per second along the blade that cut at once; seconds of contact that cut slowly; seconds before a new piece can be cut again

export function makeBlade({ world, bodies, soft, now }) {
  let cuts = 0;
  function step(dt) {
    for (let k = bodies.length - 1; k >= 0; k--) {
      const item = bodies[k]; if (item?.shape !== "blade") continue;
      const ux = item.sin, uy = -item.cos, h = item.look[2], x = item.x + h * ux, y = item.y + h * uy, met = new Map(); // u: the way the tip points
      for (let i = item.body.numColliders() - 1; i >= 0; i--) world.contactPairsWith(item.body.collider(i), other => {
        const b = other.parent()?.userData; if (!b?.node) return;
        const dx = b.x - x, dy = b.y - y, ahead = dx * ux + dy * uy, aside = Math.abs(dx * uy - dy * ux), r = b.look[1];
        if (ahead < -.02 || ahead > r + .04 || aside > r + .02) return;
        met.set(b.soft, Math.max(met.get(b.soft) ?? 0, item.vx * ux + item.vy * uy - Math.min(b.vx * ux + b.vy * uy, b.ux * ux + b.uy * uy))); // `ux`, `uy` of the ball: before it met the blade
      });
      for (const [body, speed] of met) {
        if (now() - (body.born ?? -9) < REST) continue;
        body.pressed = now() - (body.metAt ?? -9) < .1 ? body.pressed + dt : 0; body.metAt = now();
        if (speed < FAST && body.pressed < PRESSED) continue;
        body.pressed = 0; const made = soft.slice(body, x, y, ux, uy); if (made) { cuts++; for (const b of made) b.born = now(); }
      }
    }
  }
  return { step, get cuts() { return cuts; }, clear() { cuts = 0; } };
}

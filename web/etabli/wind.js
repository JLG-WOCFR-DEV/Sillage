// Wind of the fans, and of the steam that leaves a hole (`jets`, filled by pressure.js). Each one blows a jet that widens and slows down; what stands in it stops it, and is pushed.
// Steam, smoke and flames ask how fast the air goes where they are.
const RAYS = 11, FAR = 14, SPEED = 6, WIDEN = .16, PUSH = .055; // rays across the mouth, metres, metres per second at the mouth, metres across for one metre ahead, force on one metre of body

export function makeWind({ R, world, bodies }) {
  const ray = new R.Ray({ x: 0, y: 0 }, { x: 1, y: 0 }), air = { x: 0, y: 0 };
  const jets = []; let fans = [], clock = 0;
  const slow = (half, ahead) => half / (half + WIDEN * ahead);
  function step(dt) {
    fans = []; clock += dt;
    for (const item of [...bodies.filter(b => b.shape === "fan" && b.beam), ...jets]) {
      const jet = !item.body, w = jet ? .22 : item.look[1], half = jet ? item.half : item.look[2], speed = item.speed ?? SPEED, reach = new Float32Array(RAYS); fans.push({ item, w, half, speed, reach });
      for (let k = 0; k < RAYS; k++) {
        const share = (2 * k + 1) / RAYS - 1, side = share * half, l = Math.hypot(1, share * WIDEN), ax = 1 / l, ay = share * WIDEN / l;
        ray.origin.x = item.x + w * item.cos - side * item.sin; ray.origin.y = item.y + w * item.sin + side * item.cos;
        ray.dir.x = ax * item.cos - ay * item.sin; ray.dir.y = ax * item.sin + ay * item.cos;
        const hit = world.castRayAndGetNormal(ray, FAR, true, undefined, undefined, undefined, item.body), far = hit?.timeOfImpact ?? FAR; reach[k] = far;
        const other = hit?.collider.parent().userData; if (!other || other.fixed || other.floats) continue;
        // The faster the body already goes with the wind, the less it is pushed.
        const hx = ray.origin.x + far * ray.dir.x, hy = ray.origin.y + far * ray.dir.y, v = other.body.velocityAtPoint({ x: hx, y: hy }), gain = speed * slow(half, far) * (1 - share * share * .5) - v.x * ray.dir.x - v.y * ray.dir.y;
        if (gain <= 0) continue;
        const face = Math.abs(ray.dir.x * hit.normal.x + ray.dir.y * hit.normal.y), force = PUSH * gain * gain * face * 2 * half / RAYS / slow(half, far) * (other.soft?.sheet ? 1 + 1.6 * Math.sin(13 * clock - .55 * other.index) : 1); // cloth flaps
        // It pushes along the face it meets, half way between the wind and the inside of the body.
        const nx = ray.dir.x - hit.normal.x, ny = ray.dir.y - hit.normal.y, n = Math.hypot(nx, ny) || 1;
        if (!other.body.isSleeping() || Math.abs(force) * RAYS > .6 * other.body.mass()) other.body.applyImpulseAtPoint({ x: force * dt * nx / n, y: force * dt * ny / n }, { x: hx, y: hy }, true);
      }
    }
  }
  // Speed of the air at a place. The same object is given back at each call.
  function at(px, py) {
    air.x = air.y = 0;
    for (const { item, w, half, speed, reach } of fans) {
      const dx = px - item.x, dy = py - item.y, ahead = dx * item.cos + dy * item.sin - w, side = dy * item.cos - dx * item.sin;
      if (ahead < -.1 || ahead > FAR) continue;
      const share = side / (half + WIDEN * Math.max(0, ahead)); if (Math.abs(share) >= 1) continue;
      if (ahead > reach[Math.min(RAYS - 1, (share + 1) * RAYS / 2 | 0)]) continue;
      const v = speed * slow(half, Math.max(0, ahead)) * (1 - share * share) * Math.min(1, 2 * (1 - ahead / FAR)); air.x += v * item.cos; air.y += v * item.sin;
    }
    return air;
  }
  return { step, at, jets, clear() { clock = 0; fans = []; jets.length = 0; }, get blows() { return fans.length > 0; } };
}

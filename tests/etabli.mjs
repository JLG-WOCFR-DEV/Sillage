// Physics of the workbench (web/etabli), without a browser or a graphics card: a few seconds. Usage: node tests/etabli.mjs
import R from "../web/etabli/rapier.js";
import { makeWorld } from "../web/etabli/world.js";
import { scenes } from "../web/etabli/scenes.js";
import { gearDistance, gearPhase } from "../web/etabli/shapes.js";

await R.init();
let failed = 0, total = 0;
const check = (name, ok, detail = "") => { total++; if (!ok) failed++; console.log(`${ok ? "✔" : "✘"} ${name}${detail ? " — " + detail : ""}`); };
const run = (world, seconds, update) => { for (let i = 0; i < seconds * 120; i++) { update?.(world.time); world.step(); } };
const floor = 9.88;

{ // Teeth push teeth, in the ratio of their numbers.
  const w = makeWorld(R), m = .2, way = .4, d = gearDistance(m, 20, 11), a = w.add({ shape: "gear", size: [m, 20], x: 5, y: 5, friction: .08 }), b = w.add({ shape: "gear", size: [m, 11], x: 5 + d * Math.cos(way), y: 5 + d * Math.sin(way), angle: gearPhase(way, 0, 20, 11), friction: .08 });
  w.motor(w.hinge(a, null, a.x, a.y), 1, 4000); w.hinge(b, null, b.x, b.y);
  // Turns are counted from the angles, step after step.
  const turn = (now, before) => Math.atan2(Math.sin(now - before), Math.cos(now - before));
  let ta = 0, tb = 0; for (let i = 0; i < 2400; i++) { const ra = a.body.rotation(), rb = b.body.rotation(); w.step(); if (i >= 120) { ta += turn(a.body.rotation(), ra); tb += turn(b.body.rotation(), rb); } }
  check("engrenages : rapport des vitesses = rapport des dents", Math.abs(tb / ta + 20 / 11) < .04, `${(tb / ta).toFixed(3)} pour ${(-20 / 11).toFixed(3)}`);
}
{ // A wall of 300 blocks stays up, then falls asleep.
  const w = makeWorld(R), all = [];
  for (let j = 0; j < 25; j++) for (let i = 0; i < 12; i++) all.push(w.add({ shape: "box", size: [.3, .15], material: "brick", x: 4 + i * .6 + (j & 1) * .2, y: floor - .15 - j * .3 }));
  const from = all.map(b => [b.x, b.y]); run(w, 8);
  const far = Math.max(...all.map((b, i) => Math.hypot(b.x - from[i][0], b.y - from[i][1])));
  check("pile : 300 blocs collés restent en place", far < .15, `écart le plus grand ${far.toFixed(3)} m`);
  check("pile : elle s’endort", w.asleep === 300, `${w.asleep} endormis`);
}
{ // The towers of the scene wait for the wrecking ball.
  const w = makeWorld(R); scenes.piles.build(w, 16);
  const all = w.bodies.filter(b => b.material.key === "brick"), from = all.map(b => [b.x, b.y]); run(w, 5);
  const far = Math.max(...all.map((b, i) => Math.hypot(b.x - from[i][0], b.y - from[i][1])));
  check("tours : elles tiennent debout toutes seules", far < .15, `${all.length} briques, écart le plus grand ${far.toFixed(3)} m`);
  // The hand pulls the ball to the left, then lets go.
  const ball = w.bodies.find(b => b.shape === "ball" && b.reach > .5), { x, y } = ball;
  w.grab(x, y); for (let i = 0; i < 144; i++) { const t = Math.min(1, i / 84); w.move(x - 3 * t, y - 2 * t); w.step(); } w.release(); run(w, 5);
  const moved = all.filter((b, i) => Math.hypot(b.x - from[i][0], b.y - from[i][1]) > .3).length;
  check("tours : le boulet lâché en abat une partie", moved > 50, `${moved} briques déplacées`);
}
{ // A chain with a weight hangs without stretching.
  const w = makeWorld(R), ball = w.add({ shape: "ball", size: [.5], material: "steel", x: 8, y: 6.5 }), links = w.chain(8, 1, 8, 6, { to: ball });
  run(w, 5);
  check("chaîne : elle porte un boulet sans s’étirer", Math.abs(ball.y - 6.5) < .12, `${links.length} maillons, boulet à ${ball.y.toFixed(2)} m pour 6.50`);
}
{ // Light bodies float, heavy ones sink, and no water leaks.
  const w = makeWorld(R, { width: 5 }); w.water.fill(0, 8.2, 5, floor);
  const start = w.water.count, bodies = ["wood", "plastic", "stone", "steel"].map((material, i) => w.add({ shape: "box", size: .28, material, x: .7 + i * 1.2, y: 7.4 }));
  run(w, 6);
  check("eau : le bois et le plastique flottent", bodies.slice(0, 2).every(b => b.y < 8.6), bodies.slice(0, 2).map(b => b.y.toFixed(2)).join(" · "));
  check("eau : la pierre et l’acier coulent", bodies.slice(2).every(b => b.y > floor - .5), bodies.slice(2).map(b => b.y.toFixed(2)).join(" · "));
  const drunk = bodies.reduce((s, b) => s + b.drunk, 0);
  check("eau : gouttes restantes + bues = gouttes versées", w.water.count + drunk + w.lost === start && w.lost === 0, `${w.water.count} + ${drunk} = ${start}`);
}
{ // The same drop on flat plates: it spreads on glass, stays round on rubber, and brick drinks it.
  const seen = {};
  for (const material of ["glass", "steel", "rubber", "brick"]) {
    const w = makeWorld(R); w.add({ shape: "box", size: [2, .1], material, x: 8, y: 8, fixed: true }); w.water.drop(8, 7.6, .28);
    const start = w.water.count; run(w, 4);
    const xs = Array.from(w.water.x.subarray(0, w.water.count)).sort((a, b) => a - b);
    seen[material] = { wide: xs.length ? xs.at(-1) - xs[0] : 0, left: w.water.count / start };
  }
  check("mouillage : la goutte s’étale plus sur le verre que sur le caoutchouc", seen.glass.wide > 1.25 * seen.rubber.wide, `verre ${seen.glass.wide.toFixed(2)} m · acier ${seen.steel.wide.toFixed(2)} m · caoutchouc ${seen.rubber.wide.toFixed(2)} m`);
  check("mouillage : la brique boit, le verre non", seen.brick.left < .5 && seen.glass.left === 1, `reste ${Math.round(100 * seen.brick.left)} % sur la brique`);
}
for (const [key, scene] of Object.entries(scenes)) { // Every scene, at two widths: finite, inside, and fast enough for 60 pictures a second.
  for (const W of [16, 21]) {
    const w = makeWorld(R, { width: W }), made = scene.build(w, W) ?? {}, start = w.bodies.length, from = performance.now();
    run(w, 6, made.update);
    const ms = (performance.now() - from) / 360, sane = w.bodies.every(b => Number.isFinite(b.x + b.y + b.vx + b.vy)) && w.water.x.subarray(0, w.water.count).every(Number.isFinite);
    check(`${scene.name} · ${W} m`, sane && w.bodies.length === start && ms < 12, `${w.bodies.length}/${start} corps, ${w.water.count} gouttes, ${w.asleep} endormis, ${ms.toFixed(1)} ms par image`);
  }
}
console.log(`\n${total - failed}/${total} vérifications de l’Établi réussies`);
process.exitCode = failed ? 1 : 0;

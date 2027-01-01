// Physics of the workbench (web/etabli), without a browser or a graphics card: a few seconds. Usage: node tests/etabli.mjs
import R from "../web/etabli/rapier.js";
import { makeWorld } from "../web/etabli/world.js";
import { scenes } from "../web/etabli/scenes.js";
import { pack, unpack } from "../web/etabli/file.js";
import { gearDistance, gearPhase } from "../web/etabli/shapes.js";
import { SPOT, SPOT_TOP, SURFACE } from "../web/etabli/water.js";
import { benchSounds } from "../web/etabli/sounds.js";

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
  const w = makeWorld(R), ball = w.add({ shape: "ball", size: [.5], material: "steel", x: 8, y: 6.5 }), chain = w.chains.make({ x: 8, y: 1 }, { x: 8, y: 6, item: ball });
  run(w, 5);
  check("chaîne : elle porte un boulet sans s’étirer", Math.abs(ball.y - 6.5) < .12, `${chain.links.length} maillons, boulet à ${ball.y.toFixed(2)} m pour 6.50`);
  w.chains.setLength(chain, 2.5); run(w, 4);
  check("chaîne : raccourcie, elle remonte le boulet", Math.abs(ball.y - 4) < .15 && Math.abs(ball.x - 8) < .4, `boulet à ${ball.y.toFixed(2)} m pour 4.00`);
  w.chains.dropEnd(chain, 0, null, 5, 2); run(w, 14);
  check("chaîne : son départ déplacé, le boulet suit", Math.abs(Math.hypot(ball.x - 5, ball.y - 2) - 3) < .05 && ball.x < 7, `boulet à ${Math.hypot(ball.x - 5, ball.y - 2).toFixed(2)} m du nouveau départ pour 3.00`);
  w.chains.setFree(chain, 1, true); run(w, 3);
  check("chaîne : son arrivée libérée, le boulet tombe", ball.y > 9.2 && chain.ends[0].free === false, `boulet à ${ball.y.toFixed(2)} m`);
}
{ // Changed during a pause, a loaded chain does not throw its load when time starts again.
  const w = makeWorld(R), ball = w.add({ shape: "ball", size: [.5], material: "steel", x: 8, y: 6 }), chain = w.chains.make({ x: 8, y: 1 }, { x: 8, y: 6, item: ball });
  w.chains.setLength(chain, 2.5, true); let most = 0; for (let i = 0; i < 360; i++) { w.step(); most = Math.max(most, Math.hypot(ball.vx, ball.vy)); }
  check("chaîne : raccourcie en pause, elle hisse sans à-coup", most < 6 && Math.abs(ball.y - 3.5) < .15, `${most.toFixed(1)} m/s au plus, boulet à ${ball.y.toFixed(2)} m`);
}
{ // Both ends hold where they were put, and pulling one further makes the chain longer.
  const w = makeWorld(R), chain = w.chains.make({ x: 3, y: 2 }, { x: 7, y: 3 }), ends = () => { const l = w.chains.line(chain); return [l[0], l.at(-1)]; };
  const off = (a, b) => Math.max(Math.hypot(a[0][0] - b[0][0], a[0][1] - b[0][1]), Math.hypot(a[1][0] - b[1][0], a[1][1] - b[1][1]));
  run(w, 3); const first = off(ends(), [[3, 2], [7, 3]]), before = chain.length;
  w.chains.dropEnd(chain, 1, null, 12, 4); run(w, 3); const second = off(ends(), [[3, 2], [12, 4]]);
  check("chaîne : départ et arrivée tiennent au mur, même déplacés", first < .03 && second < .03 && chain.length > before, `écart ${(100 * first).toFixed(1)} puis ${(100 * second).toFixed(1)} cm, ${before.toFixed(1)} → ${chain.length.toFixed(1)} m`);
  const n = chain.links.length; w.remove(chain.links[n >> 1]); run(w, 2);
  check("chaîne : couper un maillon en fait deux", w.chains.list.length === 2 && w.bodies.length === n - 1 && w.chains.list.every(c => c.ends.filter(e => e.free).length === 1), w.chains.list.map(c => c.links.length).join(" + ") + " maillons");
}
{ // A chain may start from the middle of a body: the two do not fight.
  const w = makeWorld(R), a = w.add({ shape: "box", size: [.5, .4], material: "wood", x: 6, y: 9.45 }), b = w.add({ shape: "box", size: [.5, .3], material: "wood", x: 9, y: 9.5 }); w.chains.make({ x: 6, y: 9.4, item: a }, { x: 9, y: 9.5, item: b });
  run(w, 4); check("chaîne : accrochée au milieu de deux objets, rien ne s’agite", Math.max(...w.bodies.map(q => Math.hypot(q.vx, q.vy))) < .1, `${w.asleep}/${w.bodies.length} endormis`);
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
{ // Half a tank of water falls, spreads and comes to rest: the surface, as drawn, is flat from one side to the other.
  const w = makeWorld(R, { width: 6 }), W = w.water; W.fill(0, 6.9, 3, floor);
  for (let i = 0; i < 1200; i++) { w.step(); if (i & 1) W.settle(1 / 60); }
  const tops = [];
  for (let k = 0, px; k < 117; k++) for (let y = 7; y < floor; y += .004) {
    px = .1 + .05 * k; let sum = 0; for (let i = 0; i < W.count; i++) { const d = 1 - ((W.x[i] - px) ** 2 + (W.y[i] + W.lift(i) - y) ** 2) / SPOT ** 2; if (d > 0) sum += d * d * SPOT_TOP; }
    if (sum > SURFACE) { tops.push(y); break; }
  }
  const relief = Math.max(...tops) - Math.min(...tops);
  check("eau : au repos, la surface est plate", tops.length === 117 && relief < .03, `${(100 * relief).toFixed(1)} cm d’écart sur 6 m`);
}
{ // A splash in a bowl: the water lies flat again two seconds later, as drawn, however little there is. Bodies still float at their height.
  const gaps = [9.1, 8.95].map(from => { const w = makeWorld(R, { width: 8 }), W = w.water, tops = []; w.add({ shape: "pan", size: [1.15, .75], material: "ceramic", x: 4, y: 8.6, fixed: true }); W.fill(2.95, from, 5.05, 9.2);
    const settle = seconds => { for (let i = 0; i < seconds * 120; i++) { w.step(); if (i & 1) W.settle(1 / 60); } }; settle(3); W.drop(3.5, 7.6, .2, 0, 3); settle(2.5);
    for (let px = 3.1; px < 4.9; px += .05) for (let y = 8.3; y < 9.3; y += .005) { let sum = 0; for (let i = 0; i < W.count; i++) { const d = 1 - ((W.x[i] - px) ** 2 + (W.y[i] + W.lift(i) - y) ** 2) / SPOT ** 2; if (d > 0) sum += d * d * SPOT_TOP; } if (sum > SURFACE) { tops.push(y); break; } }
    return 100 * (Math.max(...tops) - Math.min(...tops)); });
  check("eau : dans un bol, la surface redevient plate", Math.max(...gaps) < 4, gaps.map(g => g.toFixed(1)).join(" et ") + " cm d’écart");
}
{ // Each liquid runs at its own pace: water, oil, melted wax, melted jelly, melted plastic.
  const far = [0, 1, 2, 4, 3].map(kind => { const w = makeWorld(R, { width: 14 }), W = w.water; W.fill(0, 8.4, 1.2, floor, kind); W.heat.fill([20, 20, 100, 250, 100][kind], 0, W.count); W.warm = true; run(w, 1.2); return Array.from(W.x.subarray(0, W.count)).sort((a, b) => a - b)[W.count * .9 | 0]; });
  check("liquides : du plus fluide au plus épais", far.every((v, i) => !i || v < far[i - 1] - .05) && far[0] > 1.6 * far[4], far.map(v => v.toFixed(2)).join(" > ") + " m en 1,2 s");
}
{ // The bench survives a visit to Sillage: same bodies, same water, and the gears still turn.
  const a = makeWorld(R), b = makeWorld(R); scenes.engrenages.build(a, 16); a.chains.make({ x: 2, y: 1 }, { x: 4, y: 1 }); a.water.fill(6, 8.5, 10, floor); run(a, 2);
  b.load(JSON.parse(JSON.stringify(a.save()))); b.step(); a.step();
  const far = Math.max(...a.bodies.map((p, i) => Math.hypot(p.x - b.bodies[i].x, p.y - b.bodies[i].y))); run(b, 2);
  check("établi gardé : objets, attaches et eau reviennent en place", b.bodies.length === a.bodies.length && b.links.length === a.links.length && b.chains.list.length === 1 && b.water.count === a.water.count && far < .01, `${b.bodies.length} objets, écart ${(1000 * far).toFixed(1)} mm`);
  check("établi gardé : le moteur tourne toujours", Math.abs(b.bodies[0].spin - .9) < .1, `${b.bodies[0].spin.toFixed(2)} rad/s`);
}
{ // Fire, steam and back to water: the still gives most of its water to the bowl and loses none. Without fire, nothing leaves.
  const w = makeWorld(R), { bowl } = scenes.distillation.build(w, 16), start = w.water.count, fire = w.bodies.find(b => b.shape === "burner");
  fire.fire = 0; run(w, 4); const cold = w.water.count;
  fire.fire = 1; run(w, 45); const kept = makeWorld(R); kept.load(JSON.parse(JSON.stringify(w.save())));
  const pan = q => q.bodies.find(b => b.shape === "pan");
  check("établi gardé : chaleur, feu et vapeur reviennent", kept.heat.count === w.heat.count && w.heat.count > 0 && Math.abs(pan(kept).hot - pan(w).hot) < 1 && kept.bodies.some(b => b.fire === 1) && Math.abs(kept.water.hottest - w.water.hottest) < 500, `${kept.heat.count} en vapeur, gamelle à ${pan(kept).hot.toFixed(0)} °C`);
  const bowlful = () => { let n = 0; for (let i = 0; i < w.water.count; i++) if (Math.abs(w.water.x[i] - bowl) < 1.2 && w.water.y[i] > 6.9 && w.water.y[i] < 8.6) n++; return n; };
  // Steam wanders at random: some runs need more time.
  run(w, 35); for (let k = 0; k < 6 && bowlful() <= .6 * start; k++) run(w, 10); const back = bowlful();
  const drunk = w.bodies.reduce((s, b) => s + b.drunk, 0), all = w.water.count + w.heat.count + drunk + w.lost;
  check("feu : sans lui, aucune goutte ne s’évapore", cold === start, `${cold}/${start}`);
  check("feu : l’eau bout, se condense et arrive dans le bol", back > .6 * start, `${back} gouttes sur ${start}`);
  check("feu : gouttes + vapeur = eau du départ", all === start, `${w.water.count} + ${w.heat.count} + ${drunk} bues = ${start}`);
}
{ // The magnifying glass lights the burner only where its rays meet, and stays in the air where it was left.
  const w = makeWorld(R); scenes.loupe.build(w, 16);
  const [lens, burner] = ["lens", "burner"].map(shape => w.bodies.find(b => b.shape === shape)), { x, y } = lens;
  run(w, 5); const early = burner.fire, moved = Math.hypot(lens.x - x, lens.y - y);
  w.grab(x, y); w.move(x - .7, y); run(w, 1); w.release(); const kept = makeWorld(R); kept.load(JSON.parse(JSON.stringify(w.save()))); run(w, 3); run(kept, 4);
  check("loupe : elle flotte, et n’allume rien hors du foyer", moved < .01 && !early, `écart ${(100 * moved).toFixed(1)} cm`);
  check("loupe : au foyer, elle allume le feu, aussi sur l’établi gardé", burner.fire === 1 && kept.bodies.find(b => b.shape === "burner").fire === 1);
}
{ // The water that a sponge drinks weighs exactly its drops, also on a saved bench. It dries, and is light again, even with no water left around.
  const w = makeWorld(R, { width: 4 }), b = w.add({ shape: "box", size: [.5, .3], material: "sponge", x: 2, y: 9.5 }), dry = b.body.mass(); w.water.fill(1.4, 8.6, 2.6, 9.1); run(w, 5);
  const full = b.body.mass(), want = dry + b.wet * b.room * w.DROP, kept = makeWorld(R, { width: 4 }); kept.load(JSON.parse(JSON.stringify(w.save()))); run(kept, .1); const again = kept.bodies[0].body.mass(); w.water.clear(); run(w, 61);
  check("éponge : l’eau bue pèse, aussi sur l’établi gardé, puis sèche", b.drunk > 40 && full > 4 * dry && Math.abs(full / want - 1) < .02 && Math.abs(again / full - 1) < .03 && Math.abs(b.body.mass() / dry - 1) < .01, `${dry.toFixed(2)} → ${full.toFixed(2)} → ${b.body.mass().toFixed(2)}, ${b.drunk} gouttes bues`);
}
{ // A heavier load squeezes more water out of a sponge, and flattens it more; alone or dry it gives nothing. No drop is made or lost, also from a file. Let go in its water, it drinks again.
  const press = (load, wet = 1) => { const w = makeWorld(R, { width: 4 }), b = w.add({ shape: "box", size: [.7, .42], material: "sponge", x: 2, y: 9.46 }); b.wet = wet; b.drunk = Math.floor(wet * b.room); const had = b.drunk, top = load && w.add({ shape: "box", size: [.55, .4], material: load, x: 2, y: 8.6 }); run(w, 5); return { w, b, top, out: w.water.count, kept: w.water.count + w.lost + w.bodies.reduce((s, q) => s + q.drunk, 0) === had }; };
  const all = [press(null), press("steel", 0), press("stone"), press("steel")], [alone, dry, stone, steel] = all, high = steel.b.squash[1];
  check("éponge : pressée, elle rend son eau, plus sous un poids plus lourd", !alone.out && !dry.out && stone.out > 30 && steel.out > 1.4 * stone.out && high < stone.b.squash[1] - .05 && all.every(a => a.kept), all.map(a => a.out).join(", ") + ` gouttes, hauteur ${Math.round(100 * high)} %`);
  const copy = makeWorld(R, { width: 4 }); copy.load(unpack(pack({ scene: "vide", light: 1, width: 6, ...steel.w.save() }), scenes)); let jump = 0; run(copy, 1, () => { jump = Math.max(jump, Math.abs(copy.bodies[1].vy)); });
  const { w, b, top } = steel, low = b.drunk; w.remove(top); run(w, 4);
  check("éponge : gardée pressée, et lâchée elle reprend sa forme et boit", jump < .3 && Math.abs(copy.bodies[0].squash[1] - high) < .03 && b.squash[1] > .95 && b.drunk > low + 5, `${low} → ${b.drunk} gouttes, saut ${jump.toFixed(2)} m/s`);
}
{ // The same lens lights oil, only at the right distance. Never water, even with the light at its smallest.
  const w = makeWorld(R); scenes.loupehuile.build(w, 16); const lens = w.bodies.filter(b => b.shape === "lens")[1], { x, y } = lens;
  run(w, 5); const early = w.oilfire.lit; w.grab(x, y); w.move(x, y - .8); run(w, 1); w.release(); run(w, 5); let wet = 0; for (let i = 0; i < w.water.count; i++) if (w.water.fire[i] > 0 && w.water.x[i] < 8) wet++;
  check("loupe : elle allume l’huile au foyer, pas l’eau", !early && w.oilfire.lit > 10 && !wet, `${early} puis ${w.oilfire.lit} gouttes en feu`);
}
{ // A prism bends violet more than red. No light is made on the way.
  const w = makeWorld(R); w.setRoom(16, false); w.add({ shape: "projector", size: [.4, .2], material: "steel", x: 2, y: 5.2, angle: -.42, fixed: true, beam: 1 }); w.add({ shape: "prism", size: [.75], material: "glass", x: 5, y: 3.8, angle: -Math.PI / 2, fixed: true }); run(w, .1);
  const wall = w.optics.spots.filter(s => s.x > 15.9 && s.y > 0), mean = k => wall.reduce((s, p) => s + p.y * p.rgb[k], 0) / wall.reduce((s, p) => s + p.rgb[k], 0);
  check("prisme : l’arc-en-ciel va du rouge au bleu", mean(2) - mean(0) > .5, `rouge à ${mean(0).toFixed(2)} m, bleu à ${mean(2).toFixed(2)} m`);
  const sum = w.optics.spots.reduce((s, p) => s + p.share, 0); check("prisme : aucune lumière en trop", sum > 20 && sum <= 56.01, `${sum.toFixed(1)} rayons arrivés sur 56`);
}
{ // Still water bends light as real water does: 45° in the air, 32.1° under the surface.
  const w = makeWorld(R, { width: 8 }), W = w.water; W.fill(0, 7.4, 8, floor); w.add({ shape: "projector", size: [.4, .4], material: "steel", x: 1.5, y: 4.5, angle: Math.PI / 4, fixed: true, beam: 1 });
  for (let i = 0; i < 1200; i++) { w.step(); if (i & 1) W.settle(1 / 60); }
  const slopes = []; for (let i = 0; i < w.optics.count; i++) { const [x0, y0, x1, y1] = w.optics.lines.subarray(8 * i, 8 * i + 4); if (y0 < 8.2 && y1 > 9.8) slopes.push(Math.atan2(x1 - x0, y1 - y0) * 180 / Math.PI); }
  const mean = slopes.reduce((s, v) => s + v, 0) / slopes.length;
  check("eau : elle courbe la lumière (loi de Snell)", slopes.length > 50 && Math.abs(mean - 32.1) < 1, `${mean.toFixed(1)}° pour 32.1°, ${slopes.length} rayons au fond`);
}
{ // The mirror sends the beam into the lens only when it is well turned.
  const w = makeWorld(R); scenes.miroirs.build(w, 16); const [mirror, burner] = ["mirror", "burner"].map(shape => w.bodies.find(b => b.shape === shape));
  run(w, 4); const early = burner.fire; w.turn(mirror, Math.PI / 4 - mirror.body.rotation()); run(w, 4);
  check("miroir : tourné à 45°, il guide le rayon et allume le feu", !early && burner.fire === 1);
}
{ // A burner put under water goes out.
  const w = makeWorld(R, { width: 4 }), fire = w.add({ shape: "burner", size: [.6, .3], material: "steel", x: 2, y: 9.55, fire: 1 }); w.water.fill(0, 7.6, 4, 9.2); run(w, 4);
  check("feu : l’eau l’éteint", fire.fire === 0, `${w.water.count} gouttes, ${w.heat.count} en vapeur`);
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
{ // Sand poured into a full tank sinks, takes the place of the water, and makes it overflow.
  const w = makeWorld(R, { width: 10 }), wall = (size, x, y) => w.add({ shape: "box", size, material: "glass", x, y, fixed: true }); wall([1.12, .06], 5, 9); wall([.06, .8], 3.94, 8.2); wall([.06, .8], 6.06, 8.2); w.water.fill(4, 7.5, 6, 8.94);
  const start = w.water.count, spilt = () => { let n = w.lost; for (let i = 0; i < w.water.count; i++) if (w.water.x[i] < 3.9 || w.water.x[i] > 6.1) n++; return n; }; let before = 0;
  for (let i = 0; i < 1300; i++) { if (i === 100) before = spilt(); if (i > 100 && i % 4 === 0 && i < 1140) w.add({ shape: "ball", size: [.036], material: "sand", x: 5 + .4 * (Math.random() - .5), y: 6.6 }); w.step(); if (i & 1) w.water.settle(1 / 60); }
  const sand = w.bodies.filter(b => b.material.key === "sand"), low = sand.filter(b => b.y > 8).length;
  check("sable : versé dans un bac plein, il coule et fait déborder l’eau", before === 0 && spilt() > 10 && low > .9 * sand.length, `${spilt()} gouttes dehors sur ${start}, ${low}/${sand.length} grains au fond`);
}
{ // Two columns of sand lose their boards: the dry one falls down, the wet one stands. Then grains dry and are taken away while they hold their neighbours.
  const w = makeWorld(R), xs = [4, 12], boards = xs.flatMap(x => [-1, 1].map(k => w.add({ shape: "box", size: [.05, 1.4], material: "steel", x: x + .55 * k, y: 8.5, fixed: true }))), sand = xs.map((x, wet) => Array.from({ length: 240 }, (_, i) => { const b = w.add({ shape: "ball", size: [.036], material: "sand", x: x - .42 + .077 * (i % 12) + .01 * (i / 12 & 1), y: 9.8 - .075 * (i / 12 | 0) }); b.wet = .5 * wet; return b; }));
  const high = l => 9.9 - l.map(b => b.y).sort((a, b) => a - b)[8]; run(w, 3); const before = sand.map(high); boards.forEach(b => w.remove(b)); run(w, 8); const kept = sand.map((l, i) => high(l) / before[i]), still = sand[1].filter(b => b.body.isSleeping()).length;
  for (const b of sand[1].slice(0, 120)) { b.wet = 0; w.remove(b); w.step(); }
  check("sable : sec il s’écroule, mouillé il tient debout, et on peut en effacer", kept[0] < .65 && kept[1] > .8, `sec ${Math.round(100 * kept[0])} %, mouillé ${Math.round(100 * kept[1])} % de la hauteur, ${still}/240 endormis`);
}
{ // Oil put at the bottom comes back over the water. Dye spreads in the water, stays out of the oil, and no dye is made or lost.
  const w = makeWorld(R, { width: 3 }), W = w.water; W.fill(0, 8.6, 3, floor); W.drop(1.5, 9.3, .45, 0, 0, 1); for (let i = 0; i < 6; i++) W.add(.3 + .05 * i, 8.4, 0, 1, undefined, 0, 1, 5, 9);
  const all = () => W.dye[2].subarray(0, W.count).reduce((s, v) => s + v, 0), start = all(); run(w, 12);
  let oil = 0, sea = 0, inOil = 0, wide = 0; for (let i = 0; i < W.count; i++) if (W.oil[i]) { oil += W.y[i] / W.oils; inOil += W.dye[2][i]; } else { sea += W.y[i] / (W.count - W.oils); if (W.dye[2][i] > .02) wide++; }
  check("huile : posée au fond, elle remonte sur l’eau", W.oils > 100 && oil < sea - .4, `huile à ${oil.toFixed(2)} m, eau à ${sea.toFixed(2)} m`);
  check("colorant : il se répand dans l’eau, pas dans l’huile, sans perte", wide > 60 && inOil === 0 && Math.abs(all() / start - 1) < .01, `${wide} gouttes colorées depuis 6`);
}
{ // Steam leaves the dye in the pan.
  const w = makeWorld(R); scenes.distillation.build(w, 16); const W = w.water, before = W.count; for (let i = 0; i < W.count; i++) W.dye[0][i] = .5; W.add(W.x[0], W.y[0] - .3, 0, 0, undefined, 0, 1); run(w, 30);
  const total = W.dye[0].subarray(0, W.count).reduce((s, v) => s + v, 0); check("colorant : l’eau qui bout le laisse dans la gamelle", w.heat.count > 0 && total > .97 * (.5 * before + 1), `${total.toFixed(0)} pour ${(.5 * before + 1).toFixed(0)}`);
}
{ // Fire: wood above a burner lights, smokes and ends as embers; steel does not; water puts it out.
  const over = material => { const w = makeWorld(R), b = w.add({ shape: "box", size: [.5, .1], material, x: 5, y: 8.75, fixed: true }); w.add({ shape: "burner", size: [.6, .3], material: "steel", x: 5, y: 9.5, fixed: true, fire: 1 }); let smoke = 0, lit = 0; for (let i = 0; i < 40 * 120 && w.bodies.includes(b); i++) { w.step(); smoke = Math.max(smoke, w.burning.count); if (!lit && b.burning) lit = w.time; } return { gone: !w.bodies.includes(b), smoke, lit, embers: w.embers.count }; };
  const wood = over("wood"), steel = over("steel");
  check("brûler : le bois prend feu, fume et finit en braises, pas l’acier", wood.gone && wood.embers > 20 && wood.smoke > 20 && wood.lit > 1 && !steel.gone && !steel.smoke, `allumé après ${wood.lit.toFixed(1)} s, ${wood.smoke} bouffées, ${wood.embers} braises`);
  const w = makeWorld(R, { width: 10 }), b = w.add({ shape: "box", size: [.5, .2], material: "wood", x: 5, y: 9.6 }); w.burning.light(b); run(w, 2); const on = b.burning, kept = makeWorld(R); kept.load(JSON.parse(JSON.stringify(w.save()))); w.water.fill(3.5, 7, 6.5, 8); const start = w.water.count; run(w, 4);
  check("brûler : l’eau l’éteint, sans perdre une goutte", on && !b.burning && w.water.count + w.heat.count + b.drunk + w.lost === start && kept.bodies[0].burning === 1 && kept.bodies[0].char > 0, `${Math.round(100 * b.char)} % brûlé`);
}
{ // Embers pile up and come to rest on the floor, a slab holds them, water puts them out, and they end by going away.
  const w = makeWorld(R), e = w.embers; w.add({ shape: "box", size: [1.5, .1], material: "stone", x: 11, y: 7, fixed: true });
  for (let i = 0; i < 6 * 120; i++) { if (i % 2) e.add(5 + .2 * Math.random(), 8.5, 0, 0, undefined, 1); if (i % 8 === 0) e.add(11, 6, 0, 0, undefined, 1); w.step(); } run(w, 5); const px = e.x.slice(), py = e.y.slice(); run(w, 1);
  const of = (list, a, b) => [...list.subarray(0, e.count)].filter((_, i) => e.x[i] > a && e.x[i] < b), left = of(e.y, 3, 7), slab = of(e.y, 9.4, 12.6), high = floor - Math.min(...left), low = Math.max(...e.y.subarray(0, e.count)), moved = [...e.x.subarray(0, e.count)].filter((x, i) => Math.hypot(x - px[i], e.y[i] - py[i]) > .02).length;
  check("braises : elles font un tas qui tient, au sol et sur une dalle", e.count === 450 && high > .35 && low < floor && slab.length > 80 && slab.every(y => y < 6.95) && moved < 9, `tas de ${high.toFixed(2)} m, ${slab.length} sur la dalle, ${moved} bougent encore`);
  const heat = (world, a, b) => { const E = world.embers; let sum = 0, n = 0; for (let i = 0; i < E.count; i++) if (E.x[i] > a && E.x[i] < b) { sum += E.hot[i]; n++; } return sum / n; };
  const kept = makeWorld(R); kept.load(JSON.parse(JSON.stringify(w.save()))); const same = kept.embers.count === e.count && Math.abs(heat(kept, 0, 16) - heat(w, 0, 16)) < .01;
  w.water.fill(4, 7.5, 6.4, 8.6); run(w, 4); const wet = heat(w, 4, 6.4), dry = heat(w, 9.4, 12.6); run(kept, 100);
  check("braises : l’eau les éteint, l’établi gardé les retrouve, puis elles disparaissent", same && wet < .5 * dry && !kept.embers.count, `chaleur ${wet.toFixed(2)} dans l’eau, ${dry.toFixed(2)} au sec`);
}
{ // Oil burns where it meets the air. Water sinks through it and does not put it out; a lid does. Water in very hot oil throws it up.
  const S = w => w.water, oils = w => [...S(w).oil.subarray(0, S(w).count)].filter(k => k === 1).length, lit = w => S(w).fire.subarray(0, S(w).count).filter(v => v > 0).length, pan = (w, material = "glass") => w.add({ shape: "pan", size: [2, 1], material, x: 8, y: 8.86, fixed: true });
  const w = makeWorld(R); pan(w); S(w).fill(6.1, 8.7, 9.9, 9.8); S(w).fill(6.1, 8.45, 9.9, 8.7, 1); run(w, 1); const oil = oils(w), water = S(w).count - oil; w.embers.add(8, 7, 0, 0, .03, 1, 90); run(w, 5); const on = lit(w);
  for (let i = 0; i < 240; i++) { if (i % 3 === 0) S(w).add(7 + 2 * Math.random(), 6, 0, 2); w.step(); } run(w, 4); const wet = lit(w), kept = makeWorld(R); kept.load(JSON.parse(JSON.stringify(w.save())));
  check("huile en feu : une braise l’allume, le feu gagne la nappe, l’eau versée ne l’éteint pas", on > 40 && wet > .7 * on && lit(kept) === wet, `${on} gouttes en feu, ${wet} après l’eau`);
  run(w, 90); check("huile en feu : elle se consume, l’eau reste", oils(w) < .4 * oil && Math.abs(S(w).count - oils(w) + w.heat.count + w.lost - water - 80) < 2, `${oil} → ${oils(w)} gouttes d’huile, ${water + 80} d’eau`);
  const f = makeWorld(R), q = S(f); pan(f, "steel"); q.fill(6.1, 9.2, 9.9, 9.8, 1); q.heat.fill(330, 0, q.count); q.warm = true; run(f, 3); const alone = lit(f); let high = 9; for (let i = 0; i < 240; i++) { if (i < 60 && i % 4 === 0) q.add(8, 6.5, 0, 2); f.step(); for (let k = 0; k < q.count; k++) if (q.oil[k]) high = Math.min(high, q.y[k]); }
  f.add({ shape: "box", size: [2.2, .07], material: "steel", x: 8, y: 7.78 }); run(f, 16);
  let inside = 0; for (let k = 0; k < q.count; k++) if (q.fire[k] > 0 && q.y[k] > 8 && Math.abs(q.x[k] - 8) < 1.96) inside++; // what was thrown out goes on burning outside
  check("huile en feu : très chaude, elle s’allume seule, l’eau la projette, un couvercle l’étouffe", alone > 25 && high < 8.2 && inside < 5, `${alone} gouttes en feu, jet à ${(9.88 - high).toFixed(1)} m du sol, puis ${inside} sous le couvercle`);
}
{ // A fuse burns at its own speed, holds a load until then, and dies in water. A keg goes off, lights the next one, breaks glass, but not behind a wall. Powder keeps its state in a saved bench.
  const keg = (w, x, y = 9.55) => w.add({ shape: "keg", size: [.26, .33], material: "powder", x, y }), kegs = w => w.bodies.filter(b => b.shape === "keg").length, glass = w => w.add({ shape: "box", size: [.3, .3], material: "glass", x: 7.4, y: 9.58 });
  const w = makeWorld(R), load = w.add({ shape: "box", size: [.3, .3], material: "steel", x: 8, y: 6 }), cord = w.chains.make({ x: 3, y: 4 }, { x: 7, y: 4 }, { length: 5, cord: true }); w.chains.make({ x: 8, y: 3 }, { x: 8, y: 5.7, item: load }, { cord: true }); run(w, 1);
  const high = load.y; w.powder.light(cord.links[0]); w.powder.light(w.chains.list[1].links[2]); let lasts = 0; for (let i = 0; i < 20 * 120 && w.chains.list.length; i++) { w.step(); lasts += w.STEP; }
  check("mèche : cinq mètres brûlent en dix secondes, et la charge tenue tombe", Math.abs(lasts - 10) < 1.5 && high < 6.6 && load.y > 9.3, `${lasts.toFixed(1)} s, charge à ${high.toFixed(1)} puis ${load.y.toFixed(1)} m`);
  const wet = makeWorld(R); wet.add({ shape: "pan", size: [1.5, .8, .06], material: "steel", x: 8, y: 9.05 }); wet.water.fill(6.7, 8.6, 9.3, 9.7); const dips = wet.chains.make({ x: 5, y: 7 }, { x: 8, y: 9.5 }, { length: 4.4, cord: true }); run(wet, 3); wet.powder.light(dips.links[0]); run(wet, 13);
  const left = wet.bodies.filter(b => b.chain).length, out = !wet.bodies.some(b => b.burning), open = makeWorld(R), shut = makeWorld(R); for (const v of [open, shut]) { keg(v, 3.4); keg(v, 5); glass(v); } shut.add({ shape: "box", size: [.08, 1.2], material: "steel", x: 6.4, y: 8.68, fixed: true }); for (const v of [open, shut]) { run(v, .5); v.powder.light(v.bodies[0]); run(v, 2); }
  check("tonneau : il allume son voisin et casse le verre, pas derrière un mur ; l’eau éteint la mèche", left > 2 && out && !kegs(open) && !kegs(shut) && open.breaking.broken > 0 && !shut.breaking.broken, `${left} maillons mouillés restent, verre cassé ${open.breaking.broken} fois à découvert, ${shut.breaking.broken} à l’abri`);
  const v = makeWorld(R); for (let i = 0; i < 300; i++) v.embers.pour(6 + 2 * Math.random(), 9.7); const fuse = v.chains.make({ x: 3, y: 7 }, { x: 6.1, y: 9.8 }, { length: 4.3, cord: true }); keg(v, 8.3); run(v, 1); v.powder.light(fuse.links[0]); run(v, 3); const kept = makeWorld(R); kept.load(JSON.parse(JSON.stringify(v.save()))); const lit = kept.bodies.filter(b => b.burning).length; run(kept, .1); const grains = kept.embers.powder; run(kept, 10);
  check("poudre : l’établi gardé reprend la mèche en feu, la traînée puis le tonneau", lit === 1 && grains === 300 && !kept.bodies.length && kept.embers.powder < 60, `${lit} maillon en feu, ${grains} grains, puis ${kept.embers.powder} grains et ${kept.bodies.length} objet`);
}
{ // A shock breaks brittle bodies: the matter is kept, a light shock does nothing, and a kept bench gives the same pieces.
  const area = w => w.bodies.reduce((s, b) => s + b.area, 0), fall = (material, height) => { const w = makeWorld(R), b = w.add({ shape: "box", size: [.3, .2], material, x: 8, y: 9.68 - height, angle: .2 }), all = b.area; run(w, 3); return { n: w.bodies.length, kept: area(w) / all, w }; };
  const [low, high, brick, steel] = [fall("glass", .3), fall("glass", 5), fall("brick", 8), fall("steel", 9)];
  check("casse : le verre éclate, la brique se fend, l’acier tient, un petit choc ne fait rien", low.n === 1 && high.n > 8 && brick.n > 1 && brick.n < 9 && steel.n === 1 && high.kept > .94 && high.kept < 1.001, `${low.n} · ${high.n} · ${brick.n} · ${steel.n} morceaux, matière ${high.kept.toFixed(3)}`);
  const kept = makeWorld(R); kept.load(JSON.parse(JSON.stringify(high.w.save()))); run(kept, 1);
  check("casse : l’établi gardé retrouve les éclats", kept.bodies.length === high.n && Math.abs(area(kept) / area(high.w) - 1) < 1e-3 && !kept.breaking.broken);
  const w = makeWorld(R), pane = w.add({ shape: "box", size: [.06, .9], material: "glass", x: 8, y: 5, fixed: true }), ball = w.add({ shape: "ball", size: [.2], material: "steel", x: 6.5, y: 4.8 }); ball.body.setLinvel({ x: 9, y: -1 }, true); run(w, .6);
  check("casse : une boule traverse une vitre fixe", ball.x > 8.6 && !pane.fixed && w.bodies.length > 6, `boule à ${ball.x.toFixed(1)} m, ${w.bodies.length - 1} éclats`);
  const pan = makeWorld(R); pan.add({ shape: "pan", size: [.8, .7, .05], material: "glass", x: 8, y: 9.18 }); pan.water.fill(7.3, 8.7, 8.7, 9.7); run(pan, 2); const calm = pan.breaking.broken; pan.add({ shape: "ball", size: [.25], material: "steel", x: 8.75, y: 3 }); run(pan, 5);
  let out = 0; for (let i = 0; i < pan.water.count; i++) if (Math.abs(pan.water.x[i] - 8) > .85) out++;
  check("casse : un bol plein tient, puis un choc le vide", !calm && pan.breaking.broken > 0 && out > .2 * pan.water.count, `${out} gouttes dehors sur ${pan.water.count}`);
}
{ // What melts gives its drops back, what freezes takes them: no matter is lost either way.
  const of = (w, key) => w.bodies.filter(b => b.material.key === key), stock = (w, key) => of(w, key).reduce((s, b) => s + b.stock, 0), all = w => w.water.count + w.heat.count + stock(w, "ice");
  const w = makeWorld(R, { width: 10 }); w.add({ shape: "pan", size: [1.6, .9], material: "glass", x: 5, y: 8.98, fixed: true }); w.water.fill(3.5, 8.6, 6.5, 9.76); const b = w.add({ shape: "box", size: [.45, .3], material: "ice", x: 5, y: 8 }), first = all(w); run(w, 4); const high = b.y; run(w, 36);
  check("glace : elle flotte, refroidit l’eau, fond et rend ses gouttes", high < 8.8 && !of(w, "ice").length && Math.abs(all(w) - first) < 2 && w.water.coldest < 18, `${first.toFixed(0)} → ${all(w).toFixed(0)} gouttes, eau à ${w.water.coldest.toFixed(0)} °C`);
  const f = makeWorld(R, { width: 10 }), plate = f.add({ shape: "cooler", size: [1.3, .12], material: "steel", x: 5, y: 9.76, fixed: true, chill: 1 }); f.add({ shape: "pan", size: [1.3, .6], material: "steel", x: 5, y: 9.03 }); f.water.fill(3.8, 9, 6.2, 9.5); const start = all(f); run(f, 20); const frozen = stock(f, "ice");
  const kept = makeWorld(R, { width: 10 }); kept.load(JSON.parse(JSON.stringify(f.save()))); plate.chill = 0; run(f, 60);
  check("glace : l’eau gèle sur la plaque froide, et fond quand on l’arrête", frozen > .6 * start && stock(f, "ice") < .5 * frozen && Math.abs(all(f) - start) < 2, `${frozen.toFixed(0)} gouttes gelées sur ${start}, puis ${stock(f, "ice").toFixed(0)}`);
  check("glace : l’établi gardé retrouve les glaçons", Math.abs(stock(kept, "ice") - frozen) < .5 && of(kept, "ice").every(b => b.cells && b.shape === "lump"), `${stock(kept, "ice").toFixed(0)} gouttes`);
  const c = makeWorld(R, { width: 10 }), fire = c.add({ shape: "burner", size: [1, .35], material: "steel", x: 5, y: 9.5, fixed: true, fire: 1 }); c.add({ shape: "pan", size: [1.2, .6], material: "steel", x: 5, y: 8.5, fixed: true }); for (const i of [-1, 1]) c.add({ shape: "box", size: [.25, .2], material: "wax", x: 5 + .4 * i, y: 8.6 }); const wax = stock(c, "wax"); run(c, 18); const melted = c.water.count; fire.fire = 0; run(c, 60);
  check("cire : elle fond au feu, puis reprend en refroidissant", melted > wax - 3 && stock(c, "wax") > .8 * wax && Math.abs(stock(c, "wax") + c.water.count - wax) < 2, `${melted} gouttes, puis ${of(c, "wax").length} morceaux`);
}
{ // Fire eats a body from the place where it starts. A bridge breaks under its load; what is not burnt stays, with its hole, once water stops the fire.
  const w = makeWorld(R); scenes.ronge.build(w, 16); const balls = w.bodies.filter(b => b.shape === "ball"), wood = () => w.bodies.filter(b => b.shape === "box" && b.spec.size[0] === 2.55), mass = wood()[0].body.mass(); let early = 0, kept = null;
  for (let i = 0; i < 34 * 120; i++) { w.step(); if (i === 1440) early = Math.max(...balls.map(b => b.y)); if (!kept && wood().length > 1) { kept = makeWorld(R); kept.load(JSON.parse(JSON.stringify(w.save()))); } }
  const same = kept?.bodies.filter(b => b.shape === "box" && b.spec.size[0] === 2.55) ?? [];
  check("feu qui ronge : le pont casse et lâche sa charge", early < 6.9 && Math.max(...balls.map(b => b.y)) > 8 && wood().reduce((s, b) => s + b.body.mass(), 0) < .8 * mass, `${wood().length} morceaux`);
  check("feu qui ronge : l’établi gardé retrouve les morceaux et leurs trous", same.length > 1 && same.every(b => b.cells && b.burning && b.area < 1.5), same.map(b => b.area.toFixed(2)).join(" · "));
  const q = makeWorld(R, { width: 10 }), b = q.add({ shape: "box", size: [.8, .4], material: "wood", x: 5, y: 9.4 }); q.burning.light(b, 4.2, 9); run(q, 45); const part = b.area; q.water.fill(3, 6.6, 7, 8.6); run(q, 5); const stopped = !b.burning, then = b.area; run(q, 5);
  check("feu qui ronge : l’eau l’arrête, le trou reste", part < 1.15 && stopped && then === b.area && b.area > .3, `${(100 * b.area / 1.28).toFixed(0)} % du bois reste`);
  // An axle and a chain let go when the wood that holds them has burnt.
  const h = makeWorld(R), beam = h.add({ shape: "box", size: [.9, .1], material: "wood", x: 5, y: 3 }); h.hinge(beam, null, 4.2, 3); h.hinge(beam, null, 5.8, 3); h.chains.make(h.chains.hook(beam, 5, 3), { x: 5, y: 5, item: h.add({ shape: "ball", size: [.3], material: "steel", x: 5, y: 5.2, fixed: false }) }); h.burning.light(beam, 5, 3.1); run(h, 60);
  check("feu qui ronge : axes et chaîne lâchent avec le bois", !h.links.length && !h.bodies.some(b => b.material.key === "wood") && h.bodies.find(b => b.shape === "ball" && b.material.key === "steel").y > 9, `${h.links.length} axes`);
}
{ // The fan carries the smoke away, lays the flames down and turns the wheel. A wall stops its wind.
  // A new log hides the flame from the wind for a second or two: the lean is the largest of the last five seconds.
  const seen = [0, 1].map(on => { const w = makeWorld(R), { update } = scenes.ventilateur.build(w, 16), s = w.burning; w.bodies.find(b => b.shape === "fan").beam = on; run(w, 10, update); let lean = 0; run(w, 5, time => { update(time); lean = Math.max(lean, ...w.heat.flames.map(f => f.lean)); }); return { x: s.x.subarray(0, s.count).reduce((a, v) => a + v / s.count, 0), lean, spin: Math.abs(w.bodies.find(b => b.shape === "wheel").spin) }; });
  check("ventilateur : il emporte la fumée, couche les flammes et fait tourner la roue", seen[1].x > seen[0].x + 2 && seen[0].lean === 0 && seen[1].lean > .3 && seen[1].spin > .5 && seen[0].spin < .01, `fumée à ${seen[0].x.toFixed(1)} puis ${seen[1].x.toFixed(1)} m, roue ${seen[1].spin.toFixed(2)} rad/s`);
  // It feeds the fire too, and its sparks light a crate that the flames do not reach.
  const [calm, windy] = [0, 1].map(on => { const w = makeWorld(R), { update } = scenes.ventilateur.build(w, 16); w.bodies.find(b => b.shape === "fan").beam = on; const wood = size => w.bodies.filter(b => b.shape === "box" && b.material.key === "wood" && b.spec.size[0] === size), all = wood(1.05)[0].area; let half = 0, lit = 0; for (let i = 0; i < 30 * 120; i++) { update(w.time); w.step(); if (!half && wood(1.05).reduce((s, b) => s + b.area, 0) < .5 * all) half = w.time; if (wood(.3).some(b => b.burning)) lit = 1; } return { half, lit }; });
  check("ventilateur : il attise le feu, et ses étincelles allument plus loin", windy.half > 0 && windy.half < .9 * calm.half && windy.lit && !calm.lit, `moitié de la planche brûlée après ${windy.half.toFixed(0)} s, ${calm.half.toFixed(0)} s sans vent`);
  // On water it raises waves that run with it. Once it stops, the water lies flat again, and none is lost.
  const sea = makeWorld(R), S = sea.water; scenes.vagues.build(sea, 14); const blower = sea.bodies.find(b => b.shape === "fan"), all = S.count, tide = seconds => { let sum = 0, n = 0; for (let i = 0; i < seconds * 120; i++) { sea.step(); if (i & 1) S.settle(1 / 60); if (i % 12) continue; const tops = []; for (let px = 5; px < 7; px += .16) { let high = 99; for (let k = 0; k < S.count; k++) if (Math.abs(S.x[k] - px) < .05 && S.alone[k] < .3) high = Math.min(high, S.y[k]); tops.push(high); } const mean = tops.reduce((s, v) => s + v) / tops.length; for (const v of tops) { sum += (v - mean) ** 2; n++; } } return Math.sqrt(sum / n); };
  blower.beam = 1; tide(5); const rough = tide(4); blower.beam = 0; tide(6); const flat = tide(1), drunk = sea.bodies.reduce((s, b) => s + b.drunk, 0);
  check("ventilateur : il lève des vagues, puis l’eau redevient plate", rough > .06 && flat < .02 && S.count + drunk === all && !sea.lost, `${(100 * rough).toFixed(1)} cm, puis ${(100 * flat).toFixed(1)} cm`);
  const w = makeWorld(R); w.add({ shape: "fan", size: [.2, .6], material: "steel", x: 2, y: 5, beam: 1 }); w.step(); const open = w.wind.at(8, 5).x; w.add({ shape: "box", size: [.1, 1.5], material: "stone", x: 5, y: 5, fixed: true }); run(w, .1);
  check("ventilateur : un mur arrête le vent", open > 1 && w.wind.at(8, 5).x === 0 && w.wind.at(4, 5).x > 1, `${open.toFixed(1)} m/s à 6 m sans le mur`);
}
{ // Steam under pressure: a sealed tank stays where it is, a hole on one side pushes it the other way, glass gives way, and a lid jumps.
  const tank = (w, material, more = {}) => w.add({ shape: "boiler", size: [1.2, .75], material, x: 8, y: 9.13, ...more }), plug = w => w.add({ shape: "box", size: [.34, .6], material: "steel", density: 14, x: 8, y: 7.54 }), puff = (w, n = 1) => { for (let i = 0; i < n; i++) w.heat.add(8 + (Math.random() - .5) * 1.2, 9); };
  const w = makeWorld(R), shut = tank(w, "steel"); plug(w); run(w, 1); const x0 = shut.x, y0 = shut.y; puff(w, 60); let most = 0, moved = 0; run(w, 3, () => { most = Math.max(most, w.pressure.of(8, 8.8)); moved = Math.max(moved, Math.hypot(shut.x - x0, shut.y - y0)); });
  const v = makeWorld(R), open = v.add({ shape: "boiler", size: [1, .6], material: "steel", density: 1, friction: .05, x: 8, y: 9.27, angle: -Math.PI / 2 }); run(v, 1); const x1 = open.x; for (let i = 0; i < 80; i++) v.heat.add(7.5 + Math.random(), 9.2); run(v, 3);
  check("vapeur : une cuve bouchée ne bouge pas, un trou d’un côté la pousse de l’autre", most > 10 && moved < .02 && open.x - x1 > .5, `pression ${most.toFixed(0)}, ${(1000 * moved).toFixed(0)} mm, puis ${(open.x - x1).toFixed(1)} m`);
  const burst = ["glass", "steel"].map(material => { const w = makeWorld(R); tank(w, material, { fixed: true }); plug(w); for (let i = 0; i < 480 && !w.breaking.broken; i++) { if (i % 4 === 0) puff(w); w.step(); } return w; });
  check("vapeur : une cuve en verre éclate, une cuve en acier tient", burst[0].breaking.broken === 1 && burst[0].bodies.length > 6 && !burst[1].breaking.broken, `${burst[0].bodies.length} et ${burst[1].bodies.length} corps`);
  const pot = makeWorld(R); pot.add({ shape: "burner", size: [1, .42], material: "steel", x: 8, y: 9.46, fixed: true, fire: 1 }); pot.add({ shape: "pan", size: [1.2, .65], material: "steel", x: 8, y: 8.39, fixed: true }); pot.water.fill(6.92, 8.44, 9.08, 8.92); const all = pot.water.count, lid = pot.add({ shape: "lid", size: [1.2], material: "steel", x: 8, y: 7.68 }); pot.hinge(lid, null, 9.15, 7.68); pot.water.heat.fill(100, 0, all); pot.water.warm = true;
  let wide = 0; run(pot, 10, () => { wide = Math.max(wide, Math.abs(lid.body.rotation())); });
  check("vapeur : le couvercle d’une marmite se soulève, sans perdre une goutte", wide > .08 && pot.water.count + pot.heat.count + pot.lost + pot.bodies.reduce((s, b) => s + b.drunk, 0) === all, `${wide.toFixed(2)} rad, ${pot.water.count} gouttes et ${pot.heat.count} vapeurs sur ${all}`);
}
{ // The jet of a tank turns a wheel, and a saved bench keeps its pressure.
  const w = makeWorld(R, { width: 16 }); scenes.vapeur.build(w, 16); const wheel = w.bodies.find(b => b.shape === "wheel"), big = w.bodies.filter(b => b.shape === "gear")[1]; let fast = 0, gear = 0, high = 9; const x = 16 * .84;
  run(w, 10, () => { fast = Math.max(fast, Math.abs(wheel.spin)); gear = Math.max(gear, Math.abs(big.spin)); for (let i = 0; i < w.water.count; i++) if (Math.abs(w.water.x[i] - x) < 1.6) high = Math.min(high, w.water.y[i]); });
  check("vapeur : le jet fait tourner la roue et les engrenages, l’eau jaillit du tube", fast > .25 && gear > .12 && high < 6.5, `${fast.toFixed(1)} et ${gear.toFixed(1)} rad/s, eau à ${(9.88 - high).toFixed(1)} m`);
  const own = w.pressure.of(x - .4, 7.2), kept = makeWorld(R, { width: 16 }); kept.load(JSON.parse(JSON.stringify(w.save()))); run(kept, .05); const same = kept.pressure.of(x - .4, 7.2);
  check("vapeur : l’établi gardé reprend avec la même pression", own > 2 && Math.abs(same - own) < .25 * own + 1, `${own.toFixed(1)}, puis ${same.toFixed(1)}`);
}
{ // Lighter than the air: balloons lift a crate, sharp things burst them, and a hot-air balloon obeys its burner.
  const balloon = (w, x, y) => w.add({ shape: "balloon", size: [.42], material: "rubber", density: .05, x, y });
  const w = makeWorld(R), crate = w.add({ shape: "box", size: [.3, .3], material: "wood", x: 8, y: 9.5 }); for (let i = 0; i < 3; i++) { const b = balloon(w, 7.5 + .5 * i, 7.8 - .3 * (i % 2)); w.chains.make({ x: 8, y: 9.22, item: crate }, { x: b.x, y: b.y + .54, item: b }, { cord: true }); }
  run(w, 6); const high = crate.y, kept = makeWorld(R); kept.load(JSON.parse(JSON.stringify(w.save()))); run(kept, 1); const goes = kept.bodies[0].y < high - .2; for (const b of w.bodies.filter(b => b.shape === "balloon")) w.air.pop(b); run(w, 3); const low = crate.y; run(w, 8);
  check("ballons : trois ballons lèvent une caisse, qui retombe quand ils éclatent", high < 7.5 && goes && low > 9.4 && !w.bodies.some(b => b.material.key === "rubber"), `à ${(9.58 - high).toFixed(1)} m, puis ${Math.abs(9.58 - low).toFixed(1)} m`);
  const meets = made => { const v = makeWorld(R); v.add({ x: 8, y: 3, fixed: true, ...made }); balloon(v, 8, 5); run(v, 4); return v.air.popped; };
  const burst = [meets({ shape: "polygon", size: [.4, 3], material: "steel", angle: Math.PI / 2 }), meets({ shape: "star", size: [.4], material: "wood" })], safe = [meets({ shape: "box", size: [.4, .2], material: "steel", angle: .6 }), meets({ shape: "ball", size: [.4], material: "steel" })];
  const fire = makeWorld(R); fire.add({ shape: "burner", size: [1, .42], material: "steel", x: 8, y: 9.46, fixed: true, fire: 1 }); balloon(fire, 8, 8.4); fire.add({ shape: "box", size: [1, .1], material: "steel", x: 8, y: 7.85, fixed: true }); run(fire, 4);
  check("ballons : une pointe ou une flamme les éclate, pas un bloc ni une boule", burst.join() === "1,1" && safe.join() === "0,0" && fire.air.popped === 1, `${burst} · ${safe} · ${fire.air.popped}`);
  const v = makeWorld(R), ship = v.add({ shape: "aerostat", size: [.85], material: "cloth", x: 8, y: 7.9, fire: 1 }), load = v.add({ shape: "box", size: [.2, .18], material: "wood", x: 8, y: 9.4 }); run(v, 9); const up = ship.y, held = load.y - ship.y; ship.fire = 0; run(v, 26);
  check("montgolfière : elle monte avec sa charge, puis redescend quand le brûleur est éteint", up < 4.5 && held > 1 && held < 2 && ship.y > 6.5 && Math.abs(ship.body.rotation()) < .2, `${(7.9 - up).toFixed(1)} m plus haut, puis ${Math.abs(7.9 - ship.y).toFixed(1)} m`);
}
{ // Electricity and magnets: the current of real circuits, a motor that is also a dynamo, steel that closes a circuit, and what magnets pull.
  const at = (b, k) => { const [x, y] = b.poles[k]; return { item: b, x: b.x + x * b.cos - y * b.sin, y: b.y + x * b.sin + y * b.cos }; }, wire = (w, a, i, b, j) => w.chains.make(at(a, i), at(b, j), { wire: true });
  const cell = (w, x = 4, y = 5) => w.add({ shape: "cell", size: [.4, .2], material: "steel", x, y, fixed: true }), bulb = (w, x, y) => w.add({ shape: "bulb", size: [.22], material: "glass", color: [1, .8, .5], x, y });
  const one = makeWorld(R), c1 = cell(one), b1 = bulb(one, 6, 5); wire(one, c1, 1, b1, 0); wire(one, b1, 1, c1, 0); run(one, .2);
  const row = makeWorld(R), c2 = cell(row), [p, q] = [bulb(row, 6, 4), bulb(row, 6, 6)]; wire(row, c2, 1, p, 0); wire(row, p, 1, q, 0); wire(row, q, 1, c2, 0); run(row, .2); const asked = 9 / (20.3 + .04 * one.chains.list.reduce((s, c) => s + c.length, 0));
  check("courant : loi d’Ohm, et deux lampes en file éclairent moins", Math.abs(b1.amps - asked) < .001 && p.glow > 0 && p.glow < .5 * b1.glow && Math.abs(p.glow - q.glow) < .01, `${b1.amps.toFixed(3)} A pour ${asked.toFixed(3)}, éclat ${b1.glow.toFixed(1)} et ${p.glow.toFixed(1)}`);
  const w = makeWorld(R), c = cell(w), key = w.add({ shape: "switch", size: [.35], material: "steel", x: 5, y: 7, beam: 0 }), m = w.add({ shape: "motor", size: [.4], material: "steel", x: 8, y: 5 }), wheel = w.add({ shape: "wheel", size: [1, 6], material: "wood", x: 8, y: 5 }); w.hinge(wheel, m, 8, 5); wire(w, c, 1, key, 0); wire(w, key, 1, m, 0); wire(w, m, 1, c, 0);
  run(w, 1); const off = wheel.spin; key.beam = 1; run(w, 2); const on = wheel.spin, kept = makeWorld(R); kept.load(JSON.parse(JSON.stringify(w.save()))); run(kept, 1); const again = kept.bodies.find(b => b.shape === "wheel").spin;
  const v = makeWorld(R), light = bulb(v, 5, 5), gen = v.add({ shape: "motor", size: [.4], material: "steel", x: 8, y: 5 }), turned = v.add({ shape: "wheel", size: [1, 6], material: "wood", x: 8, y: 5 }); v.hinge(turned, gen, 8, 5); wire(v, light, 1, gen, 0); wire(v, gen, 1, light, 0); turned.body.setAngvel(5, true); run(v, .1); const flash = light.glow; run(v, 2);
  check("moteur : l’interrupteur le commande, et il éclaire une lampe quand on le tourne", Math.abs(off) < .01 && Math.abs(on) > 3 && Math.abs(again - on) < .3 && flash > 2 && Math.abs(turned.spin) < 1, `${off.toFixed(1)} → ${on.toFixed(1)} rad/s, gardé ${again.toFixed(1)}, éclat ${flash.toFixed(1)}`);
  const gap = makeWorld(R), c3 = cell(gap), b3 = bulb(gap, 6, 4), plates = [7, 8.05].map(x => gap.add({ shape: "box", size: [.5, .1], material: "steel", x, y: 8, fixed: true })); wire(gap, c3, 1, b3, 0); gap.chains.make(at(b3, 1), { item: plates[0], x: 7, y: 8 }, { wire: true }); gap.chains.make({ item: plates[1], x: 8.05, y: 8 }, at(c3, 0), { wire: true }); run(gap, 1);
  const dark = b3.glow; gap.add({ shape: "ball", size: [.2], material: "wood", x: 7.52, y: 7.3 }); run(gap, 1); const wood = b3.glow; gap.remove(gap.bodies.at(-1)); gap.add({ shape: "ball", size: [.2], material: "steel", x: 7.52, y: 7.3 }); run(gap, 2);
  check("courant : une bille d’acier ferme le circuit, pas une bille de bois", !dark && !wood && b3.glow > 3, `${dark}, ${wood}, ${b3.glow.toFixed(1)}`);
  const field = makeWorld(R); field.add({ shape: "magnet", size: [.5], material: "steel", x: 8, y: 7, fixed: true }); const steel = field.add({ shape: "ball", size: [.2], material: "steel", x: 7.56, y: 7.6 }), oak = field.add({ shape: "ball", size: [.2], material: "wood", x: 8.44, y: 7.6 }); run(field, 2);
  const pair = [0, Math.PI].map(angle => { const w = makeWorld(R), [a, b] = [7, 8.5].map((x, i) => w.add({ shape: "magnet", size: [.5], material: "steel", x, y: 9.7, angle: i * angle })); run(w, 2); return b.x - a.x; });
  check("aimants : l’acier vient, le bois tombe, deux pôles contraires se collent et deux pareils se fuient", steel.y < 7.5 && oak.y > 9.5 && pair[0] < 1.1 && pair[1] > 1.6, `${steel.y.toFixed(1)} et ${oak.y.toFixed(1)}, écarts ${pair.map(d => d.toFixed(1))}`);
  const crane = makeWorld(R, { width: 16 }), live = scenes.aimants.build(crane, 16), balls = crane.bodies.filter(b => b.shape === "ball" && b.look[1] === .13 && b.material.key === "steel"); run(crane, 11.5, live.update); const moved = balls.filter(b => b.x > 16 * .275).length;
  check("grue : l’électroaimant porte l’acier d’un bac à l’autre", moved >= 6, `${moved} billes sur ${balls.length}`);
}
{ // Soft bodies: jelly is squashed and comes back, foam keeps a print and saves the glass, cloth throws back and holds water, and a kept bench gives the same bodies.
  const high = b => { const y = b.nodes.map(n => n.y); return Math.max(...y) - Math.min(...y); };
  const w = makeWorld(R), jelly = w.add({ shape: "box", size: [.42, .3], material: "jelly", x: 4, y: 6.5 }).soft, tall = high(jelly); let low = 9; run(w, 3, () => { low = Math.min(low, high(jelly)); }); run(w, 3);
  check("gelée : elle s’écrase puis reprend sa forme et s’endort", low < .8 * tall && Math.abs(high(jelly) - tall) < .06 * tall && jelly.asleep, `${tall.toFixed(2)} → ${low.toFixed(2)} → ${high(jelly).toFixed(2)} m`);
  const foam = w.add({ shape: "box", size: [.9, .4], material: "foam", x: 10, y: 9.4 }).soft; run(w, 1); const full = high(foam), load = w.add({ shape: "box", size: [.8, .2], material: "steel", x: 10, y: 8.6 }); run(w, 4); const under = high(foam); w.remove(load); run(w, .4); const after = high(foam); run(w, 9);
  check("mousse : elle garde l’empreinte, puis revient", under < .85 * full && after < .97 * full && high(foam) > .97 * full, `${full.toFixed(2)} → ${under.toFixed(2)}, ${after.toFixed(2)}, ${high(foam).toFixed(2)} m`);
  const falls = material => { const v = makeWorld(R); v.add({ shape: "box", size: [1, .4], material, x: 8, y: 9.46, fixed: material === "stone" }); run(v, .3); v.add({ shape: "box", size: [.27, .27], material: "glass", x: 8, y: 3.6 }); run(v, 2); return v.breaking.broken; }, onFoam = falls("foam"), onStone = falls("stone");
  check("mousse : elle sauve le verre que la pierre casse", !onFoam && onStone > 0, `${onFoam} et ${onStone}`);
  const c = makeWorld(R), sheet = c.add({ shape: "sheet", size: [1.6], material: "cloth", x: 5, y: 6, fixed: true }).soft, ball = c.add({ shape: "ball", size: [.32], material: "wood", x: 5, y: 3 }); let deep = 0, back = 9, old = 0; run(c, 3, () => { deep = Math.max(deep, sheet.nodes[16].y); if (deep > 6.3 && old < 0) back = Math.min(back, ball.y); old = ball.vy; });
  const bed = c.add({ shape: "sheet", size: [1.6], material: "cloth", x: 11, y: 6, fixed: true, nodes: Array.from({ length: 33 }, (_, i) => { const t = i / 16 - 1; return { x: 11 + 1.2 * t, y: 6 + .85 * (1 - t * t) }; }) }).soft; for (let i = 0; i < 100; i++) c.water.add(10.6 + .08 * (i % 10), 4.8 + .08 * Math.floor(i / 10)); run(c, 4); let kept = 0; for (let i = 0; i < c.water.count; i++) if (c.water.y[i] < 8) kept++;
  check("toile : elle renvoie la boule et retient l’eau", back < 5 && kept > 90, `boule à ${back.toFixed(1)} m, ${kept} gouttes sur 100`);
  c.hinge(sheet.nodes[8], null, sheet.nodes[8].x, sheet.nodes[8].y); const v = makeWorld(R); v.load(JSON.parse(JSON.stringify(c.save()))); run(c, 1); run(v, 1); const gap = Math.max(...bed.nodes.map((n, i) => Math.hypot(n.x - v.soft.list[1].nodes[i].x, n.y - v.soft.list[1].nodes[i].y))); v.remove(v.soft.list[0].nodes[3]);
  check("souples : établi gardé, et la Gomme retire le corps entier", gap < .1 && v.soft.list.length === 1 && !v.links.length && v.bodies.length === bed.nodes.length + 1, `écart ${gap.toFixed(3)} m`);
}
{ // Cloth and foam that burn.
  const w = makeWorld(R), dry = w.add({ shape: "sheet", size: [1.2], material: "cloth", x: 4, y: 6, fixed: true }).soft, soaked = w.add({ shape: "sheet", size: [1.6], material: "cloth", x: 11, y: 6, fixed: true, nodes: Array.from({ length: 33 }, (_, i) => { const t = i / 16 - 1; return { x: 11 + 1.2 * t, y: 6 + .85 * (1 - t * t) }; }) }).soft;
  for (let i = 0; i < 100; i++) w.water.add(10.6 + .08 * (i % 10), 4.8 + .08 * Math.floor(i / 10)); run(w, 3); w.burning.light(dry.nodes[12]); w.burning.light(soaked.nodes[16]); run(w, 3.5);
  const split = w.soft.list.filter(b => b !== soaked); check("souples : le feu coupe la toile en deux, l’eau protège le hamac", split.length === 2 && split.every(b => b.nodes.every((n, i) => n.soft === b && n.index === i)) && soaked.nodes.length === 33 && !soaked.nodes.some(n => n.burning), `${w.soft.list.map(b => b.nodes.length).join(" + ")} boules`);
  const v = makeWorld(R); v.load(JSON.parse(JSON.stringify(w.save()))); const same = v.soft.list.map(b => b.own.join()).join("|") === w.soft.list.map(b => b.own.join()).join("|") && v.soft.list.some(b => b.nodes.some(n => n.burning)); run(v, 25);
  check("souples : une toile qui brûle se garde, puis finit en cendres", same && v.soft.list.length === 1 && v.embers.count > 3 && v.bodies.length === 33, `${v.embers.count} braises`);
  const f = makeWorld(R), foam = f.add({ shape: "box", size: [.9, .4], material: "foam", x: 5, y: 9.4 }).soft, first = foam.nodes.length, craft = f.add({ shape: "aerostat", size: [1], material: "cloth", x: 11, y: 5, fire: 1 }); run(f, 1); f.burning.light(foam.nodes[0]); f.burning.light(craft); run(f, 11); const left = foam.nodes.length; run(f, 30);
  check("souples : la mousse se troue puis disparaît, la montgolfière ne brûle pas", left < first && left > 0 && !f.soft.list.length && !craft.burning && !craft.gone, `${first} puis ${left} boules`);
}
{ // A blade cuts soft bodies, and heat melts jelly.
  const weigh = w => w.soft.list.flatMap(b => b.nodes).reduce((s, n) => s + n.body.mass(), 0), w = makeWorld(R); w.add({ shape: "blade", size: [.05, .75], material: "steel", x: 5, y: 7.5, fixed: true }); w.add({ shape: "box", size: [.6, .4], material: "jelly", x: 5.1, y: 4 });
  const flag = w.add({ shape: "sheet", size: [1], material: "cloth", x: 11, y: 4, fixed: false }).soft; w.hinge(flag.nodes[2], null, flag.nodes[2].x, flag.nodes[2].y); w.hinge(flag.nodes[18], null, flag.nodes[18].x, flag.nodes[18].y); w.chains.make({ item: flag.nodes[17], x: flag.nodes[17].x, y: flag.nodes[17].y }, { item: null, x: 12.5, y: 2 }); w.add({ shape: "blade", size: [.05, .75], material: "steel", x: 11, y: 4.81, fixed: true });
  const before = weigh(w); run(w, 3); const jelly = w.soft.list.filter(b => b.material.key === "jelly"), cloth = w.soft.list.filter(b => b.material.key === "cloth");
  check("lame : la gelée se coupe en deux et garde sa masse", jelly.length === 2 && jelly.every(b => b.spec.cut.length === 1) && Math.abs(weigh(w) / before - 1) < .02, `${jelly.map(b => b.nodes.length).join(" + ")} boules, masse ${(weigh(w) / before).toFixed(3)}`);
  check("lame : la toile coupée garde ses axes et sa chaîne", cloth.length === 2 && w.links.length === 2 && w.links.every(l => cloth.includes(l.a.soft)) && cloth.includes(w.chains.list[0].ends[0].item?.soft) && cloth.every(b => b.nodes.some(n => n.y < 4.3)), `${cloth.length} morceaux, ${w.links.length} axes`);
  const v = makeWorld(R); v.load(JSON.parse(JSON.stringify(w.save()))); const gap = Math.max(...w.soft.list.flatMap((b, k) => b.nodes.map((n, i) => { const o = v.soft.list[k]?.nodes[i]; return o ? Math.hypot(n.x - o.x, n.y - o.y) : 9; }))); check("lame : les morceaux se gardent", gap < .001, `écart ${gap.toFixed(5)} m`);
  const whole = b => b.soft.drops * b.soft.whole.length, f = makeWorld(R); f.add({ shape: "burner", size: [1, .2], material: "steel", x: 8, y: 9.6, fixed: true, fire: 1 }); f.add({ shape: "pan", size: [1.1, .4], material: "steel", x: 8, y: 8.4, fixed: true }); const dish = whole(f.add({ shape: "box", size: [.6, .4], material: "jelly", x: 8, y: 7.8 })); run(f, 3); const some = f.water.count; run(f, 13);
  check("gelée : le feu la fond peu à peu, sans perte", some > 10 && some < .8 * dish && !f.soft.list.length && Math.abs(f.water.count - dish) < 3 && f.water.oil[0] === 4, `${some} puis ${f.water.count} gouttes sur ${dish.toFixed(0)}`);
  const h = makeWorld(R); for (const x of [6.44, 9.56]) h.add({ shape: "box", size: [.06, 1.2], material: "glass", x, y: 8.7, fixed: true }); h.water.fill(6.5, 8, 9.5, 9.88); for (let i = 0; i < h.water.count; i++) h.water.heat[i] = 80; h.water.warm = true; const pool = h.water.count, bath = whole(h.add({ shape: "box", size: [.4, .3], material: "jelly", x: 8, y: 7 })), cold = makeWorld(R), kept = cold.add({ shape: "box", size: [.4, .3], material: "jelly", x: 8, y: 9.4 }).soft; run(h, 12); run(cold, 5);
  check("gelée : l’eau chaude la dissout et prend sa couleur, au frais elle ne fond pas", !h.soft.list.length && Math.abs(h.water.count - pool - bath) < 3 && h.water.oils < 4 && Math.max(...h.water.dye[1].subarray(0, h.water.count)) > .3 && !cold.water.count && kept.nodes.every(n => !n.char), `${h.water.count - pool} gouttes sur ${bath.toFixed(0)}, ${h.water.oils} de sirop`);
}
{ // Syrup sets in a mould, keeps its shape once the mould is lifted, is saved, is cut, and melts again without a loss.
  const w = makeWorld(R), foot = 9.88, m = w.add({ shape: "mould", size: [1, .75], material: "glass", x: 5, y: foot - .8, safe: true }), size = b => { const all = k => b.nodes.map(n => n[k]); return [Math.max(...all("x")) - Math.min(...all("x")), Math.max(...all("y")) - Math.min(...all("y"))]; }; w.add({ shape: "box", size: [2, .3], material: "wood", x: 11, y: 9.5, fixed: true }); for (let i = 0; i < 40; i++) w.water.add(9.2 + .09 * i, 9.14, 0, 0, 25, 4, .5, .5, .5); let poured = 0;
  run(w, 6, () => { if (poured < 330 && w.water.add(5 + .05 * (poured % 3 - 1), 8.1, 0, 1.5, 45, 4, .52, 1.04, .39)) poured++; }); const film = w.water.count - poured, early = w.soft.list.length; run(w, 20); const b = w.soft.list[0], [wide, high] = size(b), v = b.spec.form.v, { nx, ny } = b.spec.form, tops = Array.from({ length: nx }, (_, i) => { for (let j = 0; j < ny; j++) if (v[j * nx + i] > 57) return j; return ny; }), tip = tops[nx >> 1], dip = Math.max(...tops.slice(nx >> 1, Math.round(.75 * nx)));
  check("moule : le sirop chaud coule, refroidit, puis reprend en gelée", !early && w.soft.list.length === 1 && Math.abs(b.drops * b.whole.length - poured) < 3 && w.water.count === film && film === 40 && Math.abs(b.color[1] - .8) < .02, `${b.nodes.length} boules pour ${poured} gouttes, un film de ${w.water.count} gouttes reste sirop`);
  const up = w.time; w.grab(4.8, m.y - .5); run(w, 3, () => w.move(4.8, Math.max(5, 8.6 - (w.time - up) * 1.6))); w.release(); m.body.setTranslation({ x: 1.5, y: 9 }, true); run(w, 2); const now = size(b);
  check("moule : levé, il laisse une gelée à trois pointes", m.y > 8 && dip - tip > 2 && Math.abs(now[0] / wide - 1) < .1 && Math.abs(now[1] / high - 1) < .1, `${now.map(q => q.toFixed(2)).join(" × ")} m, creux de ${((dip - tip) * b.spec.form.side).toFixed(2)} m`);
  const text = pack({ scene: "moule", light: 1, width: 16, ...w.save() }), copy = makeWorld(R); copy.load(unpack(text, scenes)); const same = copy.soft.list[0], bad = change => { const d = JSON.parse(text); change(d.soft[0].form); try { unpack(JSON.stringify(d), scenes); return false; } catch { return true; } };
  check("moule : la gelée se garde dans un fichier, un contour abîmé est refusé", same.nodes.every((n, i) => Math.hypot(n.x - b.nodes[i].x, n.y - b.nodes[i].y) < .001) && bad(f => { f.v.pop(); }) && bad(f => { f.nx = 1e6; }) && bad(f => { f.v[3] = null; }) && bad(f => { f.dense = 0; }));
  const before = copy.water.count, pieces = copy.soft.slice(same, same.x, same.y, 0, 1), sum = pieces?.reduce((s, q) => s + q.drops * q.whole.length, 0) ?? 0; for (const n of copy.soft.list.flatMap(q => q.nodes)) n.hot = 400; run(copy, 1);
  check("moule : la gelée se coupe et refond sans perte", pieces?.length === 2 && Math.abs(sum / poured - 1) < .03 && !copy.soft.list.length && Math.abs(copy.water.count - before - poured) < .03 * poured, `${sum.toFixed(0)} gouttes en deux morceaux, ${copy.water.count - before} après la fonte`);
}
{ // After Undo, which makes every body anew, the scenes still act on their own bodies.
  const spans = { aimants: [14, w => w.bodies.find(b => b.shape === "coil").x, l => Math.max(...l) - Math.min(...l) > 4], canon: [18, w => w.bodies.filter(b => b.spec.name === "boulet").length, l => l.at(-1) > l[0]], toile: [6, w => w.water.count, l => l.at(-1) > l[0] + 60], tissus: [3, w => w.bodies.filter(b => b.fire).length, l => l.at(-1) === 2], gelee: [30, w => w.named("feu du bain")?.fire, l => l.includes(1) && l.includes(0)] }, stuck = [];
  for (const [key, [seconds, read, alive]] of Object.entries(spans)) { const w = makeWorld(R, { width: 16 }), made = scenes[key].build(w, 16), seen = []; run(w, key === "toile" ? 3 : .5, made.update); w.load(JSON.parse(JSON.stringify(w.save())), w.time); run(w, seconds, t => { made.update(t); seen.push(read(w)); }); if (!alive(seen)) stuck.push(key); }
  check("annuler : les scènes retrouvent leurs objets par leur nom", !stuck.length, stuck.join(" "));
}
{ // A creation in a file comes back as it was, for every scene. A broken file is refused before the bench is touched.
  let worst = 0, count = 0, text = ""; for (const [key, scene] of Object.entries(scenes)) {
    const w = makeWorld(R, { width: 16 }), made = scene.build(w, 16) ?? {}; run(w, .5, made.update); const file = pack({ scene: key, light: scene.light, width: 16, ...w.save() }), v = makeWorld(R, { width: 16 }); v.load(unpack(file, scenes)); if (key === "souple") text = file;
    const own = x => x.bodies.filter(b => !b.chain && !b.soft), a = own(w), b = own(v); if (a.length === b.length && w.water.count === v.water.count && w.soft.list.length === v.soft.list.length && w.links.length === v.links.length && w.chains.list.length === v.chains.list.length) count++;
    a.forEach((p, i) => { worst = Math.max(worst, Math.hypot(p.x - b[i]?.x, p.y - b[i]?.y)); });
  }
  check("fichier : chaque scène enregistrée se rouvre pareille", count === Object.keys(scenes).length && worst < .001, `${count} scènes, écart ${worst.toFixed(5)} m`);
  const spoil = change => { const d = JSON.parse(text); change(d); return JSON.stringify(d); }, bad = ["", "bonjour", "null", "[]", text.slice(0, -9), spoil(d => { d.format = "sillage-projet"; }), spoil(d => { d.version = 2; }), spoil(d => { d.bodies[0].shape = "constructor"; }), spoil(d => { d.bodies[0].material = "or"; }), spoil(d => { d.bodies[0].x = null; }), spoil(d => { d.bodies[0].size = [1e9]; }), spoil(d => { d.soft[0].nodes[0].y = "3"; }), spoil(d => { d.water[0] = [1]; }), spoil(d => { d.links = [{ a: 9999, b: -1, x: 1, y: 1 }]; }), spoil(d => { d.soft[0].cut = [[1, "a", 0]]; }), spoil(d => { d.water = Array(10).fill([0]); d.water[5] = [9]; }), spoil(d => { delete d.bodies; })];
  const refused = bad.filter(t => { try { unpack(t, scenes); return false; } catch (e) { return e.message.startsWith("Fichier non ouvert"); } }).length;
  check("fichier : un fichier abîmé est refusé avec un message", refused === bad.length, `${refused} sur ${bad.length}`);
}
{ // Both bodies of a shock sound, the softer one makes it duller, and a drop sounds like what it falls on.
  const hear = (plate, fill, seconds = 1.5) => {
    const list = [], sounds = benchSounds({ active: () => true, clear() {}, play: (...a) => list.push([w.time, ...a]) }), w = makeWorld(R, { impact: sounds.impact });
    w.add({ shape: "box", size: [1, .1], material: plate, x: 8, y: 8, fixed: true, safe: true }); fill(w); for (let i = 0; i < seconds * 120; i++) { w.step(); sounds.step(w); } return list;
  }, ball = w => w.add({ shape: "ball", size: [.2], material: "steel", x: 8, y: 6.5 });
  const wood = hear("wood", ball), rubber = hear("rubber", ball), kinds = list => [...new Set(list.map(e => e[1]))].sort().join("+"), cut = list => list[0][6];
  check("sons : les deux matières d’un choc s’entendent, la plus molle l’assourdit", kinds(wood) === "steel+wood" && kinds(rubber) === "rubber+steel" && cut(rubber) < .5 * cut(wood), `${kinds(wood)} ${cut(wood)} Hz, ${kinds(rubber)} ${cut(rubber)} Hz`);
  const drops = hear("glass", w => w.water.drop(8, 6.5, .15)).filter(e => e[1] !== "water"), rest = hear("glass", w => w.water.drop(8, 6.5, .15), 6).filter(e => e[0] > 4);
  check("sons : une goutte sonne selon ce qu’elle touche, l’eau calme se tait", drops.length > 0 && drops[0][1] === "rain-glass" && !rest.length, `${kinds(drops)}, ${rest.length} bruits au repos`);
  // The first shower used to keep only the fastest impact across all ten surfaces.
  const rain = new Set(), sounds = benchSounds({ active: () => true, play: (kind, level, x) => {
    if (level > 0 && kind === "rain-" + labels[Math.floor(x * 10)]?.material) rain.add(kind);
  } });
  const bench = makeWorld(R), { labels, update } = scenes.matieres.build(bench, 16);
  for (let i = 0; i < 270; i++) { update(bench.time); bench.step(); sounds.step(bench); }
  check("sons : la première averse fait entendre les dix matières à leur place", rain.size === 10, [...rain].join(", "));
  const pile = hear("stone", w => { for (let i = 0; i < 150; i++) w.add({ shape: "box", size: [.1, .1], material: "brick", x: 2 + .25 * (i % 50), y: 2 + .3 * (i / 50 | 0) }); }, 3), most = Math.max(...pile.map(e => pile.filter(f => f[0] === e[0]).length));
  check("sons : une avalanche ne joue que quatre chocs par pas", most > 1 && most <= 8, `${pile.length} sons en 3 s, ${most} au plus par pas`);
}
for (const [key, scene] of Object.entries(scenes)) { // Every scene, at two widths: finite, inside, and fast enough for 60 pictures a second.
  for (const W of [16, 21]) {
    // The usual picture, not the mean: another program that takes the processor must not make a scene look slow. A slow scene gets two more tries.
    let w, solid, start, ms = Infinity;
    for (let tries = 0; tries < 3 && ms >= 12; tries++) {
      w = makeWorld(R, { width: W }); const made = scene.build(w, W) ?? {}, times = []; solid = () => w.bodies.filter(b => b.shape !== "cord" && b.material.key !== "jelly").length; start = solid();
      for (let i = 0; i < 360; i++) { const from = performance.now(); run(w, 1 / 60, made.update); times.push(performance.now() - from); }
      ms = times.sort((a, b) => a - b)[180];
    }
    const sane = w.bodies.every(b => Number.isFinite(b.x + b.y + b.vx + b.vy)) && w.water.x.subarray(0, w.water.count).every(Number.isFinite);
    check(`${scene.name} · ${W} m`, sane && solid() >= start && ms < 12, `${solid()}/${start} corps, ${w.water.count} gouttes, ${w.asleep} endormis, ${ms.toFixed(1)} ms par image`);
  }
}
console.log(`\n${total - failed}/${total} vérifications de l’Établi réussies`);
process.exitCode = failed ? 1 : 0;

// Jelly that melts. Each ball of the body (soft.js) that is hot enough gives its matter back, drop by drop, and shrinks meanwhile; an empty ball goes away. The drops are a thick syrup.
// In warm water the jelly dissolves instead: it leaves water with its colour. Syrup that falls into water does the same.
import { COLD } from "./heat.js";
import { DROP } from "./water.js";
import { dyeOf } from "./materials.js";

const TICK = .1, AIR = .08, INSIDE = .03, SLIM = .55, DYE = 3, SHINE = 1.3, SYRUP = 4; // seconds between two looks; share of its heat that a ball gives to the air each second; share of a difference of heat that two close balls exchange in one look; share of its radius that a ball loses before it goes; strength of the colour in water, and how much brighter the syrup is than the jelly, which light goes through; its kind of drop in water.js

export function makeSoftMelt({ soft, water, melting }) {
  let clock = 0; const owed = [0, 0]; // syrup and coloured water that do not make a whole drop yet
  function pour(b, body, drops) {
    const wet = b.doused > 1 ? 1 : 0, { at, kind } = body.material.melts, tint = wet ? dyeOf(body.color).map(v => DYE * v) : body.color.map(v => SHINE * v); owed[wet] += drops;
    while (owed[wet] >= 1) { // from its upper half: below may be a wall
      const a = -3.142 * Math.random(), r = .6 * b.look[1]; if (!water.add(b.x + r * Math.cos(a), b.y + r * Math.sin(a), b.vx, b.vy, at + 5, wet ? 0 : kind, ...tint)) return; owed[wet]--; }
  }
  function slim(b, body) {
    const r = body.ball * (1 - SLIM * b.char); if (Math.abs(r - b.look[1]) < .02 * body.ball) return;
    b.body.collider(0).setRadius(r); b.look = [1, r, 0, 0]; b.reach = r; b.parts = [{ ...b.parts[0], ball: r, reach: r }]; b.edge = b.weight = undefined;
  }
  function dissolve() {
    for (let i = 0; i < water.count; i++) if (water.oil[i] === SYRUP) {
      let wet = 0, thick = 0; water.around(water.x[i], water.y[i], .13, j => { if (j !== i) water.oil[j] ? thick++ : wet++; });
      if (wet > 2 && wet > thick && Math.random() < .2) water.dissolve(i, dyeOf(water.dye.map(d => Math.min(1, d[i] / SHINE))).map(v => DYE * v));
    }
  }
  function step(dt) {
    if ((clock += dt) < TICK) return; clock = 0; if (water.oils) dissolve();
    for (const body of [...soft.list]) {
      const m = body.material.melts; if (!m) continue;
      const { nodes, groups, drops } = body, dead = []; let moved = false;
      for (const b of nodes) melting.conduct(b);
      nodes.forEach((b, i) => {
        b.hot += (COLD - b.hot) * AIR * TICK;
        for (const k of groups[i]) if (k < i) { const o = nodes[k], given = INSIDE * (b.hot - o.hot); b.hot -= given; o.hot += given; }
      });
      nodes.forEach((b, i) => {
        if (b.hot > m.at) { const part = Math.min(1 - b.char, (b.hot - m.at) * b.store / (drops * DROP * m.fusion)); b.hot = m.at; b.char += part; moved = true; pour(b, body, part * drops); if (b.char > .99) dead.push(i); }
        slim(b, body);
      });
      if (moved && !dead.length) { body.still = 0; if (body.asleep) for (const b of nodes) if (!b.fixed) b.body.wakeUp(); }
      // What the last balls still held goes with them.
      if (dead.length) for (const b of soft.lose(body, dead)) pour(b, body, (1 - b.char) * drops);
    }
  }
  return { step, clear() { clock = 0; owed.fill(0); } };
}

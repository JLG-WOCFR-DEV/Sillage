// F0: Automated static inventory & pure contract property tests (zero browser needed).
// Checks:
//  1. All looks & experiments in web/experiments.js (unique keys, [a-z0-9]+, categories, valid .webp thumbnails).
//  2. All static JS module imports under web/ are present in serve.mjs's allowlist.
//  3. Exhaustive property tests on web/contracts.js & web/strokes.js (F3, F4, E1, G1, A3, Q1a).

import { readFileSync, existsSync } from "node:fs";
import { looks, lookCategories, experiments } from "../web/experiments.js";
import { makeStrokeList, maxStrokes, symmetries } from "../web/strokes.js";
import { makeEngineRegistry, engineNeeds } from "../web/engines.js";
import { buildProjectPayload, validateProjectData } from "../web/project-io.js";
import {
  I32_MAX,
  withErrorScope,
  guardedDevice,
  gifFrameDelaysCs,
  exportSubstepPlan,
  strokeGroupBudget,
  bifluidRadiusPx,
  mpmAtomicBoundCheck,
  generateVariations,
  pickRecoverySnapshot,
  rotateRecovery,
  lerpCircular,
  evaluateTimeline,
  upsertKeyframe,
  removeKeyframe,
  buildLighthouseTimeline,
  validateTimeline,
  computeCropRect,
  LAB_GUIDED_TRACKS,
  formatMeasurementsCsv,
  computePercentiles
} from "../web/contracts.js";

let passed = 0, failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`✔ ${name}${detail ? " — " + detail : ""}`); }
  else { failed++; console.error(`✘ ${name}${detail ? " — " + detail : ""}`); }
}

// 1. Looks & categories inventory
const lookKeys = Object.keys(looks);
const catKeys = lookCategories.flatMap(c => c.keys);
const catSet = new Set(catKeys);
check("inventaire : au moins 50 rendus définis", lookKeys.length >= 50, `${lookKeys.length} rendus`);
check("inventaire : clés de rendus valides [a-z0-9]+", lookKeys.every(k => /^[a-z0-9]+$/.test(k)));
check("inventaire : aucune clé dupliquée dans lookCategories", catKeys.length === catSet.size, `${catKeys.length}/${catSet.size}`);
const missingFromCat = lookKeys.filter(k => !catSet.has(k));
const unknownInCat = catKeys.filter(k => !Object.hasOwn(looks, k));
check("inventaire : chaque rendu appartient à une catégorie", missingFromCat.length === 0 && unknownInCat.length === 0,
  `manquants=${missingFromCat.join(",")} inconnus=${unknownInCat.join(",")}`);

const badThumbs = [];
for (const key of lookKeys) {
  const path = `web/presets/${key}.webp`;
  if (!existsSync(path)) { badThumbs.push(key + ":absent"); continue; }
  const buf = readFileSync(path);
  const ok = buf.length > 32 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
  if (!ok) badThumbs.push(key + ":invalide");
  // A plain black frame compresses to about 180 bytes; the darkest real scene takes 1,380.
  else if (buf.length < 1000) badThumbs.push(key + ":vide");
}
check("inventaire : toutes les vignettes .webp existent et sont valides", badThumbs.length === 0,
  badThumbs.length ? badThumbs.join(", ") : `${lookKeys.length} vignettes RIFF/WEBP`);
check("inventaire : au moins 22 expériences de Labo", Object.keys(experiments).length >= 22, `${Object.keys(experiments).length} expériences`);

// 2. serve.mjs allowlist completeness against all relative JS imports in web/
const serveSrc = readFileSync("serve.mjs", "utf8");
const importedMods = new Set();
const htmlSrc = readFileSync("web/index.html", "utf8");
for (const m of htmlSrc.matchAll(/src=["']\.?\/?([a-z0-9_-]+\.js)["']/gi)) importedMods.add(m[1]);
const queue = [...importedMods];
const visited = new Set();
while (queue.length) {
  const mod = queue.pop();
  if (visited.has(mod)) continue;
  visited.add(mod);
  const src = readFileSync(`web/${mod}`, "utf8");
  for (const m of src.matchAll(/(?:import|from)\s+["']\.\/([a-z0-9_-]+\.js)["']/gi)) {
    importedMods.add(m[1]);
    queue.push(m[1]);
  }
}
const missingInServe = [...importedMods].filter(m => !serveSrc.includes(`"${m}"`));
check("serve.mjs : tous les modules JS importés sont dans la liste blanche", missingInServe.length === 0,
  missingInServe.length ? missingInServe.join(", ") : `${importedMods.size} modules vérifiés`);

// 3. Linear GPU error-scope contract (A3 / cargo-antt #[linear] pattern)
{
  let depth = 0, pops = 0;
  const mockDevice = {
    pushErrorScope() { depth++; },
    async popErrorScope() { depth--; pops++; return { message: "validation-err" }; }
  };
  const r1 = await withErrorScope(mockDevice, "validation", async () => { throw Error("ctor-boom"); });
  const r2 = await withErrorScope(mockDevice, "validation", async () => "ok-val");
  check("contrat A3 : withErrorScope dépile 1:1 même après exception", depth === 0 && pops === 2 && r1.error.message === "ctor-boom" && r2.error.message === "validation-err");
}

// 3b. A3 registry: two engines building at once on one device, each blamed for its own error only
{
  const scopes = [], created = [];
  const device = {
    limits: { maxBufferSize: 1 },
    pushErrorScope() { scopes.push(null); },
    popErrorScope() { return Promise.resolve(scopes.pop()); },
    createBuffer(d) { created.push(d.owner); if (d.bad) scopes[scopes.length - 1] ??= { message: "refusé " + d.owner }; return d; },
    async createComputePipelineAsync(d) { return d; }
  };
  const pause = () => new Promise(r => setTimeout(r));
  let builds = 0, gone = false;
  const maker = (owner, bad) => async d => { builds++; d.createBuffer({ owner }); await pause(); d.createBuffer({ owner, bad }); await d.createComputePipelineAsync({}); return { owner, limit: d.limits.maxBufferSize, late: () => d.createBuffer({ owner: owner + " plus tard" }) }; };
  const installed = {};
  const reg = makeEngineRegistry(device, { mpm: maker("mpm", false), waves: maker("waves", true), rd: maker("rd", false), pour: async () => { builds++; throw Error("pour"); }, swarm: maker("swarm", false) },
    { install: (name, e) => { installed[name] = e; }, isGone: () => gone });
  const scene = { mpmEnabled: true, wavesEnabled: true, pourEnabled: true, pourMode: 2 };
  const wanted = reg.missing(scene).sort().join();
  await Promise.all([reg.prepare(scene), reg.prepare(scene), reg.request("mpm")]);
  const failures = reg.failures();
  installed.mpm.late();
  check("contrat A3 : le registre partage une compilation et attribue chaque erreur à son moteur",
    wanted === "mpm,pour,rd,waves" && builds === 4 && !scopes.length && Object.keys(installed).sort().join() === "mpm,rd" && installed.mpm.limit === 1
      && failures.waves === "refusé waves" && failures.pour === "pour" && !reg.missing(scene).length && reg.state("swarm") === "absent" && created.at(-1) === "mpm plus tard", JSON.stringify(failures));
  check("contrat A3 : use() rend null pour un moteur en panne, le résultat sinon", (await reg.use("waves", e => e.owner)) === null && (await reg.use("mpm", e => e.owner)) === "mpm");
  const late = reg.request("swarm"); gone = true; await late;
  check("contrat A3 : un moteur fini après la perte de la carte est ignoré", !installed.swarm && !reg.failures().swarm);
  // Every engine flag of every look is known to the registry.
  const flags = ["swarm", "rdEnabled", "physarum", "mpmEnabled", "petalsEnabled", "pourEnabled", "rigidsEnabled", "ribbonsEnabled", "wavesEnabled", "lightningEnabled"];
  const orphan = Object.entries(looks).filter(([, l]) => flags.some(f => l[f]) && !Object.values(engineNeeds).some(need => need(l)));
  check("contrat A3 : chaque scène couplée réclame son moteur", orphan.length === 0 && engineNeeds.tracers({ particles: 1 }) && !engineNeeds.tracers({}), orphan.map(o => o[0]).join());
}

// 4. F3 stroke group budget & makeStrokeList exhaustive property tests
{
  const list = makeStrokeList();
  let ok = true, detail = "";
  const mkElems = n => Array.from({ length: n }, (_, i) => ({ kind: "source", pos: [0.2 + i * 0.02, 0.5], axis: [0, -1], radius: 2, hue: i }));
  for (const [sym, spec] of Object.entries(symmetries)) {
    const gSize = spec.folds * (spec.mirror ? 2 : 1);
    for (const nElem of [0, 2, 6, 24]) {
      for (const tines of [1, 7, 16]) {
        const cfg = {
          symmetry: sym,
          tool: tines > 1 ? "comb" : "fluid",
          combTines: tines,
          drawing: true,
          brush: [0.5, 0.5, 1, 0],
          brushStart: [0.4, 0.5],
          elements: mkElems(nElem)
        };
        const emitted = list.build(cfg, 0);
        const st = list.stats();
        const budget = strokeGroupBudget(maxStrokes, gSize, nElem, tines);
        if (emitted !== budget.emittedStrokes || emitted % gSize !== 0 || emitted > maxStrokes || st.droppedGroups !== budget.droppedGroups) {
          ok = false; detail = `${sym} elem=${nElem} tines=${tines} emitted=${emitted} expected=${budget.emittedStrokes}`;
          break;
        }
      }
      if (!ok) break;
    }
    if (!ok) break;
  }
  check("contrat F3 : groupes complets et priorité aux éléments (toutes symétries × dents)", ok, detail);
}

// 5. E1 GIF exact centisecond sums & F4 export substep plan
{
  let gifOk = true;
  for (const fps of [12, 15, 20, 24, 25, 30]) {
    for (const dur of [4, 6, 8]) {
      const delays = gifFrameDelaysCs(Math.round(dur * fps), fps);
      const sum = delays.reduce((a, b) => a + b, 0);
      if (sum !== dur * 100 || delays.some(d => d < 2)) gifOk = false;
    }
  }
  check("contrat E1 : somme exacte des délais GIF pour 4/6/8 s (12..30 Hz)", gifOk);

  let subOk = true;
  for (const fps of [15, 24, 30, 48, 60, 120]) {
    const dt = 1 / fps;
    const { subN, stepDt } = exportSubstepPlan(dt, 1 / 60);
    if (subN < 1 || stepDt > 1 / 60 + 1e-12 || Math.abs(subN * stepDt - dt) > 1e-12) subOk = false;
  }
  check("contrat F4 : sous-pas d’export <= 1/60 s et durée totale exacte", subOk);
}

// 6. G1 resolution-aware bifluid radius & Q1a i32 accumulator bounds
{
  const r720 = bifluidRadiusPx(1280, 800, 500000, 5, 0);
  const r1440 = bifluidRadiusPx(2560, 1440, 500000, 5, 0);
  const r4k = bifluidRadiusPx(3840, 2160, 500000, 5, 0);
  const rGrains = bifluidRadiusPx(2560, 1440, 500000, 5, 1);
  check("contrat G1 : rayon bifluide croît avec la résolution et Grains < Continu",
    r720 >= 1.25 && r720 < r1440 && r1440 < r4k && r1440 >= 2.5 && rGrains < r1440,
    `800p=${r720.toFixed(2)}px 1440p=${r1440.toFixed(2)}px (grains=${rGrains.toFixed(2)}px) 4K=${r4k.toFixed(2)}px`);

  const momOk = mpmAtomicBoundCheck(4095, 8.0, 65536);
  const momOver = mpmAtomicBoundCheck(4096, 8.0, 65536);
  const massOk = mpmAtomicBoundCheck(16383, 2.0, 65536);
  check("contrat Q1a : bornes exactes i32 P2G (4095 OK, 4096 déborde, masse 16383 OK)",
    momOk.safe && !momOver.safe && massOk.safe && momOver.worstSum > BigInt(I32_MAX));
}

// 7. C2 directed variations: reproducibility + locked key invariant across 100 rolls
{
  const base = { mode: 4, smokeVolumetric: true, palette: "mineral", phase: 20, sunX: 0.5, sunY: 0.3, curl: 8, drag: 0.15, symmetry: "none" };
  const v1 = generateVariations(base, 42, []);
  const v2 = generateVariations(base, 42, []);
  const repro = JSON.stringify(v1) === JSON.stringify(v2) && v1.length === 3 && v1.every(v => Object.keys(v.patch).length > 0);
  check("contrat C2 : 3 variations distinctes et reproductibles à graine fixe", repro);

  let lockOk = true;
  const locked = ["palette", "sunX", "curl"];
  for (let seed = 1; seed <= 100; seed++) {
    const vars = generateVariations(base, seed, locked);
    for (const v of vars) {
      for (const k of locked) if (Object.hasOwn(v.patch, k)) lockOk = false;
    }
  }
  check("contrat C2 : clés verrouillées inchangées sur 100 tirages", lockOk);
}

// 8. C3 Timeline: shortest-arc phase interpolation, Lighthouse sequence, fail-closed validation
{
  const mid = lerpCircular(350, 10, 0.5, 360);
  const wrapOk = Math.abs(mid - 0) < 1e-6 || Math.abs(mid - 360) < 1e-6;
  check("contrat C3 : interpolation circulaire par l’arc court (350° → 10° passe par 0°)", wrapOk, `mid=${mid}`);

  let tl = buildLighthouseTimeline();
  const at0 = evaluateTimeline(tl, 0);
  const at3 = evaluateTimeline(tl, 3);
  const at6 = evaluateTimeline(tl, 6);
  check("contrat C3 : séquence Phare boucle proprement (t=0 === t=6, t=3 déplace lumière)",
    Math.abs(at0.sunX - at6.sunX) < 1e-6 && at3.sunX > 0.75 && at0.sunX < 0.3,
    `sunX(0)=${at0.sunX} sunX(3)=${at3.sunX}`);

  tl = upsertKeyframe(tl, "sunX", 2.0, 0.62);
  const at2 = evaluateTimeline(tl, 2.0);
  tl = removeKeyframe(tl, "sunX", 2.0);
  const validOk = validateTimeline(tl) === null;
  const badRejected = validateTimeline({ duration: 99, tracks: [] }) !== null && validateTimeline({ duration: 6, tracks: [{ key: "badKey", keys: [] }] }) !== null;
  check("contrat C3 : ajout/suppression clé et validation fail-closed", Math.abs(at2.sunX - 0.62) < 1e-6 && validOk && badRejected);
}

// 9. E2 framing crop rectangle invariants (full, 1:1, 16:9, 9:16)
{
  let cropOk = true;
  for (const [w, h] of [[1280, 800], [1920, 1080], [2560, 1440], [390, 844]]) {
    for (const aspect of ["full", "1:1", "16:9", "9:16"]) {
      const r = computeCropRect(w, h, aspect);
      if (r.x < 0 || r.y < 0 || r.width < 1 || r.height < 1 || r.x + r.width > w || r.y + r.height > h) cropOk = false;
    }
  }
  const sq = computeCropRect(1280, 800, "1:1");
  const vert = computeCropRect(1280, 800, "9:16");
  check("contrat E2 : cadrage centré 1:1, 16:9 et 9:16 dans les bornes exactes",
    cropOk && sq.width === 800 && sq.height === 800 && vert.width === 450 && vert.height === 800,
    `1:1=${sq.width}×${sq.height} 9:16=${vert.width}×${vert.height}`);
}

// 10. C5 guided pedagogical tracks & CSV measurement export contract
{
  const tracksOk = LAB_GUIDED_TRACKS.length === 3 && LAB_GUIDED_TRACKS.every(t =>
    t.title && t.variable && t.prediction && t.limit2d &&
    (t.targetType === "experiment" ? Object.hasOwn(experiments, t.targetKey) : Object.hasOwn(looks, t.targetKey))
  );
  const csv = formatMeasurementsCsv({ name: "Projection", param: "projection", date: "2026-12-21" }, [
    { t: 1.5, aEnergy: 12.5, bEnergy: 10.25, aDiv: 0.42, bDiv: 0.002 },
    { t: 2, aEnergy: 3, aDiv: 0.1 }
  ]);
  const csvOk = csv.includes("unité de simulation") && csv.includes("1.500,12.500000,10.250000,0.420000,0.002000,2.250000") && csv.includes("2.000,3.000000,,0.100000,,\n");
  check("contrat C5 : 3 parcours guidés valides et export CSV sans média", tracksOk && csvOk);
}

// 10b. C1 recovery policy, over every sequence of up to 6 saves by 3 successive sessions
{
  let ok = true, cases = 0;
  const walk = (slots, last, session, depth) => {
    cases++;
    // Whatever was saved, this session is offered the last work of an earlier one.
    const offered = pickRecoverySnapshot(slots.latest, slots.previous, session);
    if ((offered?.n ?? null) !== (last[session - 1] ?? last[session - 2] ?? last[session - 3] ?? null)) ok = false;
    if (!depth) return;
    const payload = { session, n: `${session}:${depth}` };
    walk(rotateRecovery(slots.latest, slots.previous, payload), { ...last, [session]: payload.n }, session, depth - 1);
    if (session < 3) walk(slots, last, session + 1, depth - 1);
  };
  walk({ latest: null, previous: null }, {}, 1, 6);
  check("contrat C1 : éditer n’efface jamais la session précédente", ok, `${cases} états`);
}

// 11. A1 project-io pure validation & A2 WGSL/JS uniform layout sentinel
{
  const deps = { looks, experiments, elementLabels: { vortex: 1, blackhole: 1, jet: 1, source: 1 }, maxElements: 24, mineChoices: { iterations: {} } };
  const good = buildProjectPayload({ name: "Test", scene: 0, look: "panache", lab: null, values: {}, elements: [], walls: [], photo: null });
  const badMine = { ...good, lab: "mine" };
  check("contrat A1 : project-io valide un projet sain et rejette mine incomplet",
    validateProjectData(good, deps) === null && validateProjectData(badMine, deps) !== null);

  const wgsl = readFileSync("web/fluid.wgsl", "utf8");
  const solverSrc = readFileSync("web/solver.js", "utf8");
  const settingsBody = wgsl.match(/struct\s+Settings\s*\{([\s\S]*?)\}/)?.[1] ?? "";
  let wgslFloats = 0;
  for (const m of settingsBody.matchAll(/:\s*(?:array<vec4f,\s*(\d+)>|vec4f)/g)) {
    wgslFloats += (m[1] ? Number(m[1]) : 1) * 4;
  }
  const jsUniformMatch = solverSrc.match(/new\s+Float32Array\((\d+)\)/);
  const jsFloats = jsUniformMatch ? Number(jsUniformMatch[1]) : 0;
  const strokeBody = wgsl.match(/struct\s+Stroke\s*\{([\s\S]*?)\}/)?.[1] ?? "";
  const strokeVec4s = [...strokeBody.matchAll(/:\s*vec4f/g)].length;
  check("sentinelle A2 : struct Settings WGSL === Float32Array JS & struct Stroke === 64 octets",
    wgslFloats > 0 && wgslFloats === jsFloats && strokeVec4s === 4,
    `Settings=${wgslFloats}f (${wgslFloats * 4} B), Stroke=${strokeVec4s * 16} B`);

  const emptyP = computePercentiles([]);
  const p = computePercentiles([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 100]);
  check("contrat P1 : percentiles GPU bruts (vide -> null, jamais 0 ms ; p50/p95/max exacts)",
    emptyP.count === 0 && emptyP.p50 === null && p.count === 11 && p.p50 === 6 && p.p95 === 10 && p.max === 100,
    `p50=${p.p50} p95=${p.p95} max=${p.max}`);
}

console.log(`\n${passed}/${passed + failed} vérifications d’inventaire et de contrats réussies`);
if (failed > 0) process.exit(1);

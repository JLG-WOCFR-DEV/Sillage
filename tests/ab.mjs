// A/B GPU bench: the working copy against a git revision, in the same page, on two devices, in alternating
// blocks (A B B A …). A graphics card changes clock with its load, so two isolated runs do not compare.
// Usage: node tests/ab.mjs [scène,…] [--base=HEAD] [--quality=ultra] [--size=2560x1440] [--rounds=8] [--frames=60] [--set={"key":…}]
//        node tests/ab.mjs mpmrayleigh --profile     (cost of every dispatch of the working copy, by pipeline)
import { launch, wait, exportRevision } from "./harness.mjs";

const args = process.argv.slice(2);
const opt = Object.fromEntries(args.filter(a => a.startsWith("--")).map(a => { const i = a.indexOf("="); return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)]; }));
const looks = (args.find(a => !a.startsWith("--")) ?? "mpmrayleigh").split(",");
const base = opt.base ?? "HEAD", quality = opt.quality ?? "ultra", rounds = Number(opt.rounds ?? 8), frames = Number(opt.frames ?? 60);
const [width, height] = (opt.size ?? "2560x1440").split("x").map(Number);
const overrides = opt.set ? JSON.parse(opt.set) : {};

const quantile = (list, p) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))] : NaN; };

// Splits every compute pass into one timed pass per dispatch, and names it after its pipeline.
const profiler = `(() => {
  const P = GPUCommandEncoder.prototype, begin = P.beginComputePass, render = P.beginRenderPass, finish = P.finish;
  const request = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (d) { const dev = await request.call(this, d); const make = dev.createCommandEncoder.bind(dev);
    dev.createCommandEncoder = x => { const e = make(x); e.__dev = dev; e.__names = []; return e; }; return dev; };
  const MAX = 2048; window.__profile = { on: false, frames: [] };
  const stamp = (e, name) => { if (!window.__profile.on || e.__names.length * 2 + 2 > MAX) return undefined;
    e.__dev.__qs ??= e.__dev.createQuerySet({ type: "timestamp", count: MAX }); const i = e.__names.push(name) - 1;
    return { querySet: e.__dev.__qs, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 }; };
  P.beginComputePass = function (d) {
    if (!window.__profile.on) return begin.call(this, d);
    const enc = this; let pipe = null; const groups = new Map();
    return { setPipeline(p) { pipe = p; }, setBindGroup(i, ...g) { groups.set(i, g); }, end() {},
      dispatchWorkgroups(...n) { const pass = begin.call(enc, { timestampWrites: stamp(enc, pipe.label || "?") }); pass.setPipeline(pipe);
        for (const [i, g] of groups) pass.setBindGroup(i, ...g); pass.dispatchWorkgroups(...n); pass.end(); } };
  };
  let renders = 0;
  P.beginRenderPass = function (d) { return window.__profile.on ? render.call(this, { ...d, timestampWrites: stamp(this, "rendu " + (d.colorAttachments[0].view.label || "")) }) : render.call(this, d); };
  const resolve = P.resolveQuerySet; P.resolveQuerySet = function (...a) { if (!window.__profile.on) resolve.apply(this, a); };
  P.finish = function (d) {
    const dev = this.__dev, names = this.__names;
    if (window.__profile.on && names?.length) {
      const bytes = names.length * 16, b = dev.createBuffer({ size: bytes, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }), r = dev.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      resolve.call(this, dev.__qs, 0, names.length * 2, b, 0); this.copyBufferToBuffer(b, 0, r, 0, bytes);
      const out = finish.call(this, d);
      window.__profile.read = () => r.mapAsync(GPUMapMode.READ).then(() => { const t = new BigInt64Array(r.getMappedRange()), sum = {};
        names.forEach((n, i) => { sum[n] ??= [0, 0]; sum[n][0] += Number(t[i * 2 + 1] - t[i * 2]) / 1e6; sum[n][1]++; }); r.destroy(); b.destroy(); window.__profile.frames.push(sum); });
      return out;
    }
    return finish.call(this, d);
  };
})()`;

const reference = opt.profile ? null : exportRevision(base, { prefix: "base" });
const page = await launch({ width, height, mounts: reference ? { base: reference.dir } : {}, chromeArgs: ["--ignore-gpu-blocklist", "--disable-dawn-features=timestamp_quantization"] });
try {
  if (opt.profile) await page.send("Page.addScriptToEvaluateOnNewDocument", { source: profiler });
  await page.open("", 1500);
  await page.ev(`document.querySelector('[data-quality="${quality}"]').click()`); await wait(800);
  await page.ev(`pause.click()`); await wait(300);
  if (!opt.profile) await page.ev(`(async () => {
    const make = async path => { const { makeSolver } = await import(path); const c = document.createElement("canvas"); c.width = ${width}; c.height = ${height};
      Object.assign(c.style, { position: "fixed", left: "-9999px", width: "${width}px", height: "${height}px" }); document.body.append(c);
      return makeSolver(c, m => { console.error(path + " · " + m); }); };
    window.__ab = { A: await make("/base/solver.js"), B: await make("/solver.js") };
  })()`);
  for (const look of looks) {
    await page.ev(`looks.value=${JSON.stringify(look)};looks.dispatchEvent(new Event("change"))`); await wait(500);
    await page.ev(`window.__cfg={...structuredClone(JSON.parse(JSON.stringify(__sillage.config))),...${JSON.stringify(overrides)}}`);
    if (opt.profile) {
      const rows = await page.ev(`(async () => {
        const s = __sillage.solver; await s.prepare?.(__cfg); s.frame(__cfg, 0, true);
        for (let i = 0; i < 60; i++) { s.frame(__cfg, 1 / 60, false); await s.ready(); }
        __profile.on = true;
        for (let i = 0; i < ${frames}; i++) { __profile.read = null; s.frame(__cfg, 1 / 60, false); await __profile.read(); }
        __profile.on = false; return __profile.frames.splice(0);
      })()`);
      const names = Object.keys(rows.at(-1));
      const table = names.map(n => ({ passe: n, "dispatchs/image": rows.at(-1)[n][1], "p50 ms": +quantile(rows.map(r => r[n]?.[0] ?? 0), .5).toFixed(3), "p95 ms": +quantile(rows.map(r => r[n]?.[0] ?? 0), .95).toFixed(3) })).sort((a, b) => b["p50 ms"] - a["p50 ms"]);
      console.log(`${look} · ${quality} · ${width}×${height} · somme des médianes ${table.reduce((s, r) => s + r["p50 ms"], 0).toFixed(3)} ms`);
      console.table(table.filter(r => r["p50 ms"] >= .004));
      continue;
    }
    const data = await page.ev(`(async () => {
      const out = { A: [], B: [] };
      for (const k of ["A", "B"]) { const s = __ab[k]; await s.prepare?.(__cfg); s.frame(__cfg, 0, true); for (let i = 0; i < 90; i++) { s.frame(__cfg, 1 / 60, false); await s.ready(); } }
      for (let r = 0; r < ${rounds}; r++) for (const k of r % 2 ? ["B", "A"] : ["A", "B"]) {
        const s = __ab[k];
        for (let i = 0; i < 12; i++) { s.frame(__cfg, 1 / 60, false); await s.ready(); await new Promise(f => setTimeout(f)); }
        s.clearGpuStats();
        for (let i = 0; i < ${frames}; i++) { s.frame(__cfg, 1 / 60, false); await s.ready(); await new Promise(f => setTimeout(f)); }
        out[k].push(s.getGpuStats());
      }
      return out;
    })()`);
    const pick = (k, part, p) => data[k].map(g => g[part][p]);
    const med = (k, part, p) => quantile(pick(k, part, p), .5);
    const row = (part, p) => { const a = med("A", part, p), b = med("B", part, p); return { mesure: `${part} ${p}`, [`A (${base})`]: +a.toFixed(3), "B (copie de travail)": +b.toFixed(3), "écart ms": +(b - a).toFixed(3), "écart %": +(100 * (b - a) / a).toFixed(1), "blocs où B gagne": pick("A", part, p).filter((v, i) => pick("B", part, p)[i] < v).length + "/" + rounds }; };
    console.log(`${look} · ${quality} · ${width}×${height} · ${rounds} blocs alternés de ${frames} images (${data.A[0].frame.count} mesures/bloc) · médiane des blocs`);
    console.table([row("frame", "p50"), row("frame", "p95"), row("sim", "p50"), row("pressure", "p50"), row("render", "p50"), row("post", "p50")]);
  }
  if (page.errors.length) { console.error("Erreurs :", [...new Set(page.errors)].slice(0, 5)); process.exitCode = 1; }
} finally { await page.close(); reference?.remove(); }

// Cold start: navigation to the first image finished by the GPU, in a new browser profile every time, the working
// copy alternating with a git revision. The graphics driver keeps its own shader cache, which a new profile does
// not empty: a machine that never opened Sillage waits longer, in both versions.
// Usage: node tests/startup.mjs [--base=HEAD] [--rounds=5]
import { launch, wait, exportRevision } from "./harness.mjs";

const opt = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, "").split("=")));
const base = opt.base ?? "HEAD", rounds = Number(opt.rounds ?? 5);
const probe = `(() => {
  const submit = GPUQueue.prototype.submit, current = GPUCanvasContext.prototype.getCurrentTexture;
  const request = GPUAdapter.prototype.requestDevice;
  let drawn = false; window.__start = {};
  GPUAdapter.prototype.requestDevice = async function (d) { const device = await request.call(this, d); __start.device ??= performance.now(); return device; };
  GPUCanvasContext.prototype.getCurrentTexture = function () { drawn = true; return current.call(this); };
  GPUQueue.prototype.submit = function (list) { submit.call(this, list); if (drawn && !__start.asked) { __start.asked = true; this.onSubmittedWorkDone().then(() => { __start.firstImage = performance.now(); }); } };
})()`;
async function once(root) {
  const page = await launch({ ...(root ? { root } : {}), chromeArgs: ["--ignore-gpu-blocklist"] });
  try {
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: probe });
    await page.send("Page.bringToFront"); await page.send("Page.navigate", { url: page.url });
    // A headless page gets no animation frame until it is brought to the front once loaded.
    const limit = Date.now() + 15000;
    while (!await page.ev(`!!window.__start?.firstImage`).catch(() => false)) {
      if (Date.now() > limit) throw Error((root ? base : "copie de travail") + " : aucune image après 15 s — " + await page.ev(`failure.hidden ? "visible " + document.visibilityState + ", " + JSON.stringify(__start) : failure.textContent.slice(-300)`) + page.errors.slice(0, 2).join(" | "));
      await page.send("Page.bringToFront"); await wait(25);
    }
    const { firstImage: first, device } = await page.ev(`__start`);
    // Every optional engine ready (at once for a revision that builds them before the first image).
    const all = await page.ev(`(async () => { await __sillage.solver.warmUp?.(); return performance.now(); })()`);
    return { first, compile: first - device, all: Math.max(first, all), errors: page.errors.length, look: await page.ev(`looks.value`) };
  } finally { await page.close(); }
}
const reference = exportRevision(base), rows = { A: [], B: [] };
try {
  for (let r = 0; r < rounds; r++) for (const k of r % 2 ? ["B", "A"] : ["A", "B"]) rows[k].push(await once(k === "A" ? reference.dir : null));
} finally { reference.remove(); }
// The browser takes a varying second or more to open the card: "carte → image" leaves that out.
const cell = (k, f) => { const v = rows[k].map(r => r[f]).sort((a, b) => a - b).map(Math.round), n = v.length; return `${Math.round((v[(n - 1) >> 1] + v[n >> 1]) / 2)} (${v[0]}–${v[n - 1]})`; };
const line = (k, name) => ({ version: name, "première image ms": cell(k, "first"), "carte → image ms": cell(k, "compile"), "tous les moteurs ms": cell(k, "all"), erreurs: rows[k].reduce((s, r) => s + r.errors, 0) });
console.log(`Démarrage à froid · ${rounds} profils vierges par version, en alternance · médiane (min–max) · scène ${rows.B[0].look || "Soie"}`);
console.table([line("A", base), line("B", "copie de travail")]);

// Reproducible performance probe. Usage: node tests/bench.mjs [scène,…] [--profile=ultra] [--size=2560x1440] [--secs=8]
// Reports, per scene: frames/s, median and 95th-percentile frame interval, share of frames over 33 ms,
// GPU time per frame (all passes) and history memory. Uses the instrumented animation loop.
import { launch, wait } from "./harness.mjs";

const args = process.argv.slice(2);
const opt = Object.fromEntries(args.filter(a => a.startsWith("--")).map(a => a.slice(2).split("=")));
const scenesArg = args.find(a => !a.startsWith("--"));
const looks = scenesArg ? scenesArg.split(",") : ["silk", "mpmjelly", "turingink", "turbine"];
const [width, height] = (opt.size ?? "1280x800").split("x").map(Number);
const secs = Number(opt.secs ?? 8);

export async function bench({ looks, width, height, profile, secs, setup = "" , rewrite = {} }) {
  const page = await launch({ width, height, rewrite });
  const rows = [];
  try {
    // Time every animation-loop callback named "tick" (the studio's frame loop).
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__ticks=[];const raf=requestAnimationFrame.bind(window);window.requestAnimationFrame=cb=>raf(t=>{if(cb.name==="tick")__ticks.push(performance.now());return cb(t)});` });
    await page.open("", 2000);
    if (profile) { await page.ev(`document.querySelector('[data-quality="${profile}"]').click()`); await wait(1500); }
    if (setup) await page.ev(setup);
    for (const look of looks) {
      await page.ev(`looks.value=${JSON.stringify(look)};looks.dispatchEvent(new Event("change"))`);
      await wait(3000);
      await page.ev(`__ticks.length=0`);
      await wait(secs * 1000);
      rows.push(await page.ev(`(()=>{const t=__ticks,d=t.slice(1).map((v,i)=>v-t[i]).sort((a,b)=>a-b);const q=p=>d[Math.min(d.length-1,Math.floor(d.length*p))]??0;
        const g=__sillage.solver.getGpuTiming();
        return {scène:${JSON.stringify(look)},"img/s":+(1000*d.length/((t.at(-1)-t[0])||1)).toFixed(1),"médiane ms":+q(.5).toFixed(2),"p95 ms":+q(.95).toFixed(2),
          ">33 ms %":+(100*d.filter(x=>x>33.3).length/Math.max(1,d.length)).toFixed(2),"GPU ms":+(g.frameMs??0).toFixed(2),
          "historique Mio":Math.round((__sillage.solver.historyBytes?.()??0)/2**20)}})()`));
    }
  } finally { await page.close(); }
  return rows;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1].endsWith("bench.mjs")) {
  console.log(`Taille ${width}×${height}, profil ${opt.profile ?? "par défaut"}, ${secs} s par scène`);
  console.table(await bench({ looks, width, height, profile: opt.profile, secs }));
}

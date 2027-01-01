// Sillage regression scenarios. Usage: node tests/run.mjs [filtre | =nom exact]
// Without a filter, every scenario runs in its own process, four at a time; those that
// measure real time run alone afterwards, so the others cannot slow them down.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, suite, wait } from "./harness.mjs";

const only = process.argv[2];
const t = suite();
const scenarios = {};

const state = page => page.ev(`({failed:!document.getElementById("failure").hidden,fps:fps.textContent,scene:sceneTitle.textContent,notice:engineNotice.hidden?null:engineNotice.textContent})`);
const frameDiffers = async page => {
  // Two canvas captures a moment apart must differ: proves the simulation actually animates.
  const grab = async () => (await page.send("Page.captureScreenshot", { format: "jpeg", quality: 60, clip: { x: 300, y: 200, width: 400, height: 300, scale: 1 } })).data;
  const a = await grab(); await wait(700); const b = await grab();
  return a !== b;
};

scenarios.demarrage = async () => {
  const page = await launch();
  try {
    await page.open();
    const s = await state(page);
    t.check("démarrage : aucune panne", !s.failed, s.fps);
    t.check("démarrage : la toile s’anime", await frameDiffers(page));
    const dupes = await page.ev(`(()=>{const seen={},d=[];for(const n of document.querySelectorAll("[id]")){if(seen[n.id])d.push(n.id);seen[n.id]=1}return d})()`);
    t.check("identifiants du DOM uniques", dupes.length === 0, dupes.join(", "));
    t.check("aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

scenarios.coulee_en_panne = async () => {
  // Break the Coulée shader on purpose: the studio must keep running without it.
  const page = await launch({ rewrite: { "pour.js": src => src.replace("toolKind == 3u", "toolKind == 3.5") } });
  try {
    await page.open();
    let s = await state(page);
    t.check("Coulée en panne : l’atelier démarre", !s.failed, s.fps);
    t.check("Coulée en panne : la toile s’anime", await frameDiffers(page));
    const missing = await page.ev("Object.keys(window.__sillage?.solver?.unavailable?.() ?? {})");
    t.check("Coulée en panne : moteur signalé indisponible", missing.includes("pour"), missing.join(","));
    await page.ev(`looks.value="turingink";looks.dispatchEvent(new Event("change"))`); await wait(1500);
    s = await state(page);
    t.check("Coulée en panne : Encre Turing explique l’absence", !s.failed && /Coulée/.test(s.notice ?? ""), s.notice ?? "pas de message");
    await page.ev(`looks.value="silk";looks.dispatchEvent(new Event("change"))`); await wait(1200);
    s = await state(page);
    t.check("Coulée en panne : retour à Soie sans message", !s.failed && !s.notice);
    for (let i = 0; i < 10; i++) await page.ev(`looks.value=${JSON.stringify(["turingink", "silk", "turbine", "mpmjelly"][i % 4])};looks.dispatchEvent(new Event("change"))`);
    await wait(1500);
    t.check("Coulée en panne : dix changements rapides de scène", !(await state(page)).failed);
  } finally { await page.close(); }
};

scenarios.camera = async () => {
  const page = await launch();
  try {
    await page.open();
    const cam = () => page.ev(`({checked:cameraEnabled.checked,monitor:!cameraMonitor.hidden,track:document.querySelector("#cameraView video")?.srcObject?.getVideoTracks?.()[0]?.readyState??null,cfg:__sillage.config.camera})`);
    await page.ev(`cameraEnabled.click()`); await until(page, `!cameraMonitor.hidden&&!!__sillage.config.camera`); await wait(300);
    let c = await cam();
    t.check("caméra : activation", c.checked && c.monitor && c.cfg, JSON.stringify(c));
    await page.ev(`const r=document.getElementById("cameraGain");r.value=2;r.dispatchEvent(new Event("input",{bubbles:true}));r.dispatchEvent(new Event("change",{bubbles:true}))`); await wait(600);
    c = await cam();
    t.check("caméra : le couplage garde la caméra active", c.checked && c.monitor && c.cfg && c.track !== "ended", JSON.stringify(c));
    await page.ev(`cameraClose.click()`); await wait(400);
    c = await cam();
    t.check("caméra : la croix coupe et décoche", !c.checked && !c.monitor && !c.cfg, JSON.stringify(c));
  } finally { await page.close(); }
};

// Refused permission, and an answer arriving after the user changed their mind.
const mediaPatch = body => ({ "index.html": html => html.replace("<head>", `<head><script>{const gum=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=c=>{${body}};}</script>`) });
scenarios.camera_refus = async () => {
  let page = await launch({ rewrite: mediaPatch(`return Promise.reject(new DOMException("Permission refusée","NotAllowedError"))`) });
  try {
    await page.open();
    await page.ev(`cameraEnabled.click()`); await wait(800);
    const c = await page.ev(`({checked:cameraEnabled.checked,cfg:__sillage.config.camera,status:cameraStatus.textContent,failed:!failure.hidden})`);
    t.check("caméra refusée : décochée et expliquée, atelier intact", !c.checked && !c.cfg && /indisponible/.test(c.status) && !c.failed, c.status);
  } finally { await page.close(); }
  page = await launch({ rewrite: mediaPatch(`return new Promise(r=>setTimeout(r,1500)).then(()=>gum(c))`) });
  try {
    await page.open();
    await page.ev(`cameraEnabled.click()`); await wait(300);
    await page.ev(`if(cameraEnabled.checked)cameraEnabled.click();else cameraEnabled.dispatchEvent(new Event("change",{bubbles:true}))`); await wait(2500);
    const c = await page.ev(`({checked:cameraEnabled.checked,cfg:__sillage.config.camera,monitor:!cameraMonitor.hidden})`);
    t.check("caméra tardive : la réponse après annulation est ignorée", !c.checked && !c.cfg && !c.monitor, JSON.stringify(c));
  } finally { await page.close(); }
};

// A lost GPU device shows the explanation once, without reloading in a loop.
scenarios.perte_gpu = async () => {
  const page = await launch({ rewrite: { "solver.js": js => js.replace("const context = canvas.getContext(\"webgpu\");", "window.__device = device;\n  const context = canvas.getContext(\"webgpu\");") } });
  try {
    await page.open();
    const origin = await page.ev(`performance.timeOrigin`);
    await page.ev(`__device.destroy()`); await wait(3000);
    const f = await page.ev(`({failed:!failure.hidden,text:failure.innerText.slice(0,200),origin:performance.timeOrigin,retry:!!failure.querySelector("button")})`);
    t.check("perte GPU : message affiché avec Réessayer", f.failed && /perdu|graphique/i.test(f.text) && f.retry, f.text.replace(/\s+/g, " "));
    t.check("perte GPU : pas de rechargement en boucle", f.origin === origin);
  } finally { await page.close(); }
};

scenarios.soufflerie = async () => {
  const page = await launch();
  try {
    await page.open();
    await page.ev(`document.querySelector('[data-scene="3"]').click()`); await wait(2500);
    const aero = () => page.ev(`({panel:!aeroPanel.hidden,box:aeroHud.checked})`);
    let a = await aero();
    t.check("soufflerie : état initial cohérent", a.panel === a.box, JSON.stringify(a));
    await page.ev(`aeroHud.click()`); await wait(300); a = await aero();
    t.check("soufflerie : décocher masque les mesures", !a.panel && !a.box, JSON.stringify(a));
    await page.ev(`aeroHud.click()`); await wait(300); a = await aero();
    t.check("soufflerie : recocher les réaffiche", a.panel && a.box, JSON.stringify(a));
    await page.ev(`aeroHud.click()`); await wait(400);
    await page.open();
    await page.ev(`document.querySelector('[data-scene="3"]').click()`); await wait(2000); a = await aero();
    t.check("soufflerie : préférence gardée après rechargement", !a.panel && !a.box, JSON.stringify(a));
  } finally { await page.close(); }
};

// Slows the display down to about 30 then 15 images per second: the tunnel
// must keep real time at 30 Hz, and say so when it cannot keep up at 15 Hz.
const slowRaf = ms => ({ "index.html": html => html.replace("<head>",
  `<head><script>{const raf=requestAnimationFrame.bind(window);window.requestAnimationFrame=cb=>setTimeout(()=>raf(cb),${ms});}</script>`) });
scenarios.soufflerie_lente = async () => {
  for (const [ms, label] of [[28, "30 Hz"], [62, "15 Hz"]]) {
    const page = await launch({ rewrite: slowRaf(ms) });
    try {
      await page.open();
      await page.ev(`document.querySelector('[data-scene="3"]').click()`); await wait(2500);
      await page.ev(`window.__frames=0;(function f(){__frames++;requestAnimationFrame(f)})()`);
      const sample = () => page.ev(`({sim:__sillage.simClock,real:performance.now()/1000,behind:!aeroBehind.hidden,frames:__frames})`);
      const a = await sample(); await wait(4000); const b = await sample();
      const ratio = (b.sim - a.sim) / (b.real - a.real);
      const fps = ((b.frames - a.frames) / (b.real - a.real)).toFixed(0) + " img/s";
      if (label === "30 Hz") {
        t.check("soufflerie lente : à 30 Hz le temps simulé suit le temps réel", ratio > .9 && ratio < 1.1, ratio.toFixed(2) + " · " + fps);
        t.check("soufflerie lente : à 30 Hz pas d’avertissement", !b.behind);
      } else {
        t.check("soufflerie lente : à 15 Hz le rattrapage reste borné", ratio > .5 && ratio < .85, ratio.toFixed(2) + " · " + fps);
        t.check("soufflerie lente : à 15 Hz l’avertissement s’affiche", b.behind);
      }
    } finally { await page.close(); }
  }
};

// The Lab's second view frees its GPU device once the Lab has been left a while.
scenarios.labo_memoire = async () => {
  const page = await launch({ rewrite: { "app.js": js => js.replace("secondaryKeep=20000", "secondaryKeep=1500") } });
  try {
    await page.open();
    const state = () => page.ev(`({...__sillage.secondary,comparing:document.body.classList.contains("comparing"),failed:!failure.hidden,notice:!engineNotice.hidden})`);
    await page.ev(`labToggle.click()`); await wait(2500);
    let s = await state();
    t.check("labo mémoire : le Labo crée la seconde vue", s.comparing && s.alive && !s.failed, `ouverture ${s.openMs.toFixed(0)} ms`);
    await page.ev(`labToggle.click()`); await wait(600);
    s = await state();
    t.check("labo mémoire : gardée juste après la sortie", !s.comparing && s.alive);
    await page.ev(`labToggle.click()`); await wait(600); await page.ev(`labToggle.click()`); await wait(400);
    s = await state();
    t.check("labo mémoire : un aller-retour rapide la réutilise", s.alive);
    await wait(2500);
    s = await state();
    t.check("labo mémoire : libérée ensuite, sans écran d’erreur", !s.alive && !s.failed && !s.notice, JSON.stringify(s));
    await page.ev(`labToggle.click()`); await wait(2500);
    s = await state();
    const frames = await page.ev(`new Promise(r=>{let n=0;const f=()=>{if(++n<20)requestAnimationFrame(f);else r(n)};requestAnimationFrame(f)})`);
    t.check("labo mémoire : la réouverture recrée la vue", s.comparing && s.alive && !s.failed && frames === 20, `réouverture ${s.openMs.toFixed(0)} ms`);
    t.check("labo mémoire : aucune erreur console", page.errors.length === 0, page.errors.slice(0, 3).join(" | "));
  } finally { await page.close(); }
};

scenarios.clavier = async () => {
  const page = await launch();
  try {
    await page.open();
    await page.send("Page.bringToFront");
    const paused = () => page.ev(`pause.getAttribute("aria-pressed")==="true"`);
    await page.ev(`speedDial.focus()`);
    const before = await page.ev(`speedDial.value`);
    await page.key("ArrowRight", { code: "ArrowRight", keyCode: 39 }); await wait(300);
    const after = await page.ev(`speedDial.value`);
    t.check("clavier : → règle la vitesse", after !== before, `${before} → ${after}`);
    t.check("clavier : → sur le curseur ne met pas en pause", !(await paused()));
    await page.ev(`primary.focus()`);
    await page.key("ArrowRight", { code: "ArrowRight", keyCode: 39 }); await wait(300);
    t.check("clavier : → sur la toile en lecture peint sans pause", !(await paused()));
    await page.ev(`document.activeElement.blur()`);
    await page.key(" ", { code: "Space", keyCode: 32 }); await wait(300);
    t.check("clavier : Espace met en pause", await paused());
    const clock = () => page.ev(`stepBack.title`);
    await page.key("ArrowRight", { code: "ArrowRight", keyCode: 39 }); await wait(400);
    t.check("clavier : en pause, → avance d’une image", await paused(), await clock());
  } finally { await page.close(); }
};

scenarios.galerie = async () => {
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    const page = await launch({ width: w, height: h, mobile: w < 600 });
    try {
      await page.open();
      await page.ev(`presetButton.click()`); await wait(500);
      const g = await page.ev(`(()=>{const r=scenes.getBoundingClientRect();scenes.scrollTop=1e6;return {top:r.top,bottom:r.bottom,h:innerHeight,open:scenes.matches(":popover-open")}})()`);
      t.check(`galerie ${w}×${h} : reste dans l’écran`, g.open && g.top >= 7 && g.bottom <= g.h - 7, JSON.stringify(g));
      await page.ev(`scenes.hidePopover();resetAllButton.click()`); await wait(400);
      const r = await page.ev(`(()=>{const r=resetMenu.getBoundingClientRect();return {top:r.top,bottom:r.bottom,h:innerHeight}})()`);
      t.check(`menu Réinitialiser ${w}×${h} : reste dans l’écran`, r.top >= 7 && r.bottom <= r.h - 7, JSON.stringify(r));
    } finally { await page.close(); }
  }
};

// Saved presets appear in the gallery as "Mes créations", with a thumbnail of the image.
scenarios.creations = async () => {
  const page = await launch();
  try {
    await page.open();
    await page.ev(`window.confirm=()=>true;document.activeElement.blur()`);
    await page.key("p", { code: "KeyP", keyCode: 80 }); await wait(400);
    t.check("créations : P ouvre la galerie", await page.ev(`scenes.matches(":popover-open")`));
    await page.ev(`document.querySelector('#lookTabs [data-cat="mine"]').click()`);
    t.check("créations : état vide expliqué", await page.ev(`!lookEmpty.hidden && /Aucune création/.test(lookEmptyText.textContent)`));
    await page.ev(`userPresets.open=true;presetName.value="Mon essai";presetName.dispatchEvent(new Event("input"));savePreset.click()`); await until(page, `!!document.querySelector("[data-preset] img")?.src`);
    const card = await page.ev(`(()=>{const c=document.querySelector("[data-preset]");return c&&{name:c.textContent,thumb:(c.querySelector("img").src||"").slice(0,15),visible:!c.parentElement.hidden,empty:!lookEmpty.hidden}})()`);
    t.check("créations : la vignette apparaît avec une image", card && /Mon essai/.test(card.name) && card.thumb.startsWith("data:image/jp") && card.visible && !card.empty, JSON.stringify(card));
    await page.ev(`lookSearch.value="eolienne";lookSearch.dispatchEvent(new Event("input"))`);
    t.check("galerie : la recherche regarde partout, même depuis « Mes créations »", await page.ev(`!document.querySelector('[data-look="turbine"]').parentElement.hidden`));
    await page.ev(`lookSearch.value="";lookSearch.dispatchEvent(new Event("input"))`);
    t.check("galerie : champ vidé, l’onglet d’avant revient", await page.ev(`lookTabs.querySelector('[data-cat="mine"]').getAttribute("aria-selected")==="true"`));
    await page.ev(`lookSearch.value="essai";lookSearch.dispatchEvent(new Event("input"));document.querySelector('#lookTabs [data-cat="all"]').click()`);
    t.check("créations : retrouvée par la recherche", await page.ev(`!document.querySelector("[data-preset]").parentElement.hidden`));
    await page.ev(`lookSearch.value="";lookSearch.dispatchEvent(new Event("input"))`);
    // The whole scene comes back: its look, elements and walls, under its own name, and once in the recents.
    await page.ev(`looks.value="aurora";looks.dispatchEvent(new Event("change"));(()=>{const c=__sillage.config;c.curl=11;c.elements=[{kind:"jet",pos:[.3,.4],axis:[1,0],tint:[1,.2,.1],radius:.03,strength:1}];c.wallStrokes=[{start:[.1,.1],end:[.4,.4],radius:.01,mode:1}];c.wallVersion++})();presetName.value="Complète";presetName.dispatchEvent(new Event("input"));savePreset.click()`);
    await until(page, `!!document.querySelector('[data-preset][data-name="Complète"]')`);
    await page.ev(`document.querySelector('[data-scene="1"]').click();__sillage.config.elements=[];__sillage.config.wallStrokes=[];document.querySelector('[data-preset][data-name="Complète"]').click()`); await wait(400);
    const back = await page.ev(`(()=>{const c=__sillage.config;return {titre:sceneTitle.textContent,rendu:looks.value,curl:c.curl,elements:c.elements.length,murs:c.wallStrokes.length,recents:JSON.parse(localStorage.getItem("sillage.recents.v1")).slice(0,2).join()}})()`);
    t.check("créations : un clic rouvre la scène entière", back.titre === "Complète" && back.rendu === "aurora" && back.curl === 11 && back.elements === 1 && back.murs === 1 && back.recents === "preset:Complète,scene:1", JSON.stringify(back));
    await page.ev(`document.querySelector('[data-preset][data-name="Complète"]').parentElement.querySelector(".del").click()`);
    await page.ev(`document.querySelector("[data-preset]").parentElement.querySelector(".del").click()`); await wait(200);
    t.check("créations : supprimer la retire", await page.ev(`!document.querySelector("[data-preset]") && savedPresets.disabled`));
    await page.ev(`scenes.hidePopover();presetButton.focus()`); await page.key("Enter", { code: "Enter", keyCode: 13 }); await wait(300);
    t.check("créations : Entrée sur le bouton ouvre la galerie", await page.ev(`scenes.matches(":popover-open")`), await page.ev(`document.activeElement?.id||document.activeElement?.tagName`));
    await page.key("Escape", { code: "Escape", keyCode: 27 }); await wait(300);
    t.check("créations : Échap ferme et rend le focus au bouton", await page.ev(`!scenes.matches(":popover-open") && document.activeElement===presetButton`), await page.ev(`document.activeElement?.id||document.activeElement?.tagName`));
  } finally { await page.close(); }
};

scenarios.retour = async () => {
  const page = await launch();
  try {
    await page.open();
    const look = async key => { await page.ev(`looks.value=${JSON.stringify(key)};looks.dispatchEvent(new Event("change"))`); await wait(1500); };
    await look("silk");
    await page.ev(`pause.click()`); await wait(200);
    for (let i = 0; i < 4; i++) { await page.ev(`step.click()`); await wait(120); }
    const sig = () => page.ev(`__sillage.solver.inspect({}).then(r=>JSON.stringify(r).length).catch(()=>0)`);
    const before = await page.ev(`({n:__sillage.solver.historySize(),disabled:stepBack.disabled,title:stepBack.title})`);
    t.check("retour : des images sont en mémoire en fluide seul", before.n > 0 && !before.disabled, before.title);
    await page.ev(`stepBack.click()`); await wait(200);
    const after = await page.ev(`({n:__sillage.solver.historySize(),title:stepBack.title})`);
    t.check("retour : reculer consomme une image", after.n === before.n - 1, `${before.n} → ${after.n}`);
    // Fidelity: the state restored by one step back equals the state before that step.
    const ke = () => page.ev(`__sillage.solver.inspect({}).then(r=>r.meanKE)`);
    const ref = await ke();
    await page.ev(`step.click()`); await wait(150);
    const moved = await ke();
    await page.ev(`stepBack.click()`); await wait(150);
    const back = await ke();
    t.check("retour : l’état restauré égale l’état d’avant le pas", back === ref && moved !== ref, `${ref} → ${moved} → ${back}`);
    await page.ev(`play.click()`); await wait(800);
    t.check("retour : la lecture reprend", await page.ev(`pause.getAttribute("aria-pressed")==="false"`));
    // One scene per engine: its grains, matter or waves come back with the fluid, to the pixel.
    const engines = { mpmwater: "MPM", swarmtorus: "Essaim", dust: "grains", physarum: "Physarum", youngwaves: "ondes", coral: "réaction", goldcobalt: "Coulée", petals: "pétales", turbine: "corps rigides", silkflag: "rubans", freesilk: "soie", crystal: "cristal liquide", bubblebath: "mousse", fizzbomb: "bombe de bain", inkdrop: "goutte d’encre", lavalake: "lave", sumi: "encre de Chine", watercolour: "aquarelle", glass: "vitrail", frost: "givre", fireworks: "feu d’artifice", jellyfish: "méduses", icefield: "banquise", lanterns: "lanternes", plasmaarcs: "arcs" };
    const off = [];
    for (const [key, name] of Object.entries(engines)) {
      await look(key);
      await page.ev("pause.click()"); await wait(100);
      const gap = await page.ev(`(async()=>{
        const s=__sillage.solver,c={...__sillage.config,drawing:false,contacts:[],brush:[.5,.5,0,0]},small=document.createElement("canvas");small.width=240;small.height=150;
        const g=small.getContext("2d",{willReadFrequently:true}),see=()=>{g.drawImage(primary,0,0,240,150);return g.getImageData(0,0,240,150).data;};
        const steps=n=>{for(let i=0;i<n;i++)s.frame(c,1/60,false);},far=(a,b)=>a.reduce((most,v,i)=>Math.max(most,Math.abs(v-b[i])),0);
        s.saveBookmark();s.frame(c,0,false);const then=see();steps(20);const later=see();
        if(!s.restoreBookmark())return null;s.frame(c,0,false);const back=see();steps(20);const again=see();s.clearBookmark();
        return {n:s.historySize(),disabled:stepBack.disabled,moved:far(then,later),back:far(then,back),again:far(later,again)};})()`);
      if (!gap || gap.disabled || !gap.n || !gap.moved || gap.back || gap.again) off.push(name + " " + JSON.stringify(gap));
      await page.ev("play.click()");
    }
    t.check("retour : chaque moteur revient au pixel près, et la suite est la même", !off.length, off.join(" · ") || Object.keys(engines).length + " moteurs");
    await page.ev("labToggle.click()"); await wait(1500);
    const lab = await page.ev(`({disabled:stepBack.disabled,title:stepBack.title,n:__sillage.solver.historySize()})`);
    t.check("retour : grisé dans le Laboratoire, raison affichée", lab.disabled && /Laboratoire/.test(lab.title) && lab.n === 0, lab.title);
    await page.ev("labToggle.click()"); await wait(500);
    await look("silk");
    await page.ev(`document.querySelector('[data-quality="ultra"]').click()`); await wait(4000);
    const mem = await page.ev(`({bytes:__sillage.solver.historyBytes(),n:__sillage.solver.historySize()})`);
    t.check("retour : budget de 320 Mio respecté en Ultra", mem.bytes <= 320 * 2 ** 20 && mem.n > 4, `${(mem.bytes / 2 ** 20).toFixed(1)} Mio, ${mem.n} images`);
    await page.ev(`document.querySelector('[data-quality="eco"]').click()`); await wait(4000);
    const eco = await page.ev(`({bytes:__sillage.solver.historyBytes(),n:__sillage.solver.historySize()})`);
    t.check("retour : budget de 48 Mio respecté en Éco", eco.bytes <= 48 * 2 ** 20 && eco.n > 4, `${(eco.bytes / 2 ** 20).toFixed(1)} Mio, ${eco.n} images`);
    await page.ev(`document.querySelector('[data-quality="eco"]').click()`); await wait(2000);
    t.check("retour : Ultra → Éco sans panne", !(await state(page)).failed);
  } finally { await page.close(); }
};

scenarios.projet = async () => {
  const page = await launch();
  try {
    await page.open();
    // Build a composition: two vortices, a jet, a wall stroke and a photo.
    const saved = await page.ev(`(async()=>{
      const c=__sillage.config;
      const el=(kind,x,y)=>({kind,pos:[x,y],axis:[1,0],radius:3,strength:1.2,spin:1,tint:[.9,.3,.2]});
      c.elements=[el("vortex",.3,.4),el("vortex",.6,.5),el("jet",.5,.7)];
      c.wallStrokes=[{start:[.2,.2],end:[.4,.25],radius:.012,mode:1}];c.wallVersion++;
      const cv=document.createElement("canvas");cv.width=64;cv.height=40;const g=cv.getContext("2d");g.fillStyle="#e33";g.fillRect(0,0,64,40);
      const blob=await new Promise(r=>cv.toBlob(r,"image/png"));
      const file=new File([blob],"rouge.png",{type:"image/png"});
      const dt=new DataTransfer();dt.items.add(file);photoFile.files=dt.files;photoFile.dispatchEvent(new Event("change"));
      await new Promise(r=>setTimeout(r,600));
      return JSON.stringify(__sillageProject.data());
    })()`);
    const before = JSON.parse(saved);
    t.check("projet : export complet", before.elements.length === 3 && before.walls.length === 1 && before.format === "sillage-projet");
    // Fresh profile, then re-open the file.
    const page2 = await launch();
    try {
      await page2.open();
      await page2.ev(`__sillageProject.open(${saved})`); await wait(800);
      const after = JSON.parse(await page2.ev(`JSON.stringify(__sillageProject.data())`));
      t.check("projet : éléments et murs restaurés", JSON.stringify(after.elements) === JSON.stringify(before.elements) && JSON.stringify(after.walls) === JSON.stringify(before.walls));
      t.check("projet : scène restaurée", after.scene === before.scene && after.look === before.look);
      const red = await page2.ev(`(async()=>{const p=__sillageProject.data().photo;if(!p)return null;const i=new Image();i.src=p;await i.decode();const c=document.createElement("canvas");c.width=i.width;c.height=i.height;const g=c.getContext("2d");g.drawImage(i,0,0);const d=g.getImageData(i.width>>1,i.height>>1,1,1).data;return {w:i.width,h:i.height,rgb:[...d.slice(0,3)],clear:!clearPhoto.disabled}})()`);
      t.check("projet : la photo revient avec le projet", before.photo?.startsWith("data:image/jpeg") && red && red.w === 64 && red.rgb[0] > 200 && red.rgb[1] < 80 && red.clear, JSON.stringify(red));
      t.check("projet : le moteur tourne après réouverture", await page2.ev(`failure.hidden`));
      const badWall = await page2.ev(`(async()=>{try{await __sillageProject.open({...__sillageProject.data(),walls:[{points:[[0,0],[1,1]]}]});return "ouvert"}catch(e){return e.message}})()`);
      t.check("projet : mur mal formé refusé", /mur/.test(badWall) && await page2.ev(`failure.hidden`), badWall);
      const broken = await page2.ev(`(async()=>{try{await __sillageProject.open({format:"sillage-projet",version:1,scene:9});return "ouvert"}catch(e){return e.message}})()`);
      const still = JSON.parse(await page2.ev(`JSON.stringify(__sillageProject.data())`));
      t.check("projet : fichier invalide refusé, travail intact", /scène inconnue/.test(broken) && still.elements.length === 3, broken);
      const badPhoto = await page2.ev(`(async()=>{const p=${saved};p.photo="data:image/png;base64,AAAA";try{await __sillageProject.open(p);return "ouvert"}catch(e){return "refusé: "+e.message}})()`);
      const still2 = JSON.parse(await page2.ev(`JSON.stringify(__sillageProject.data())`));
      t.check("projet : image jointe illisible, travail intact", badPhoto.startsWith("refusé") && still2.elements.length === 3, badPhoto);
      t.check("projet : aucune exception", page2.errors.length === 0, page2.errors.slice(0, 2).join(" | "));
    } finally { await page2.close(); }
  } finally { await page.close(); }
};

scenarios.comparer = async () => {
  const page = await launch();
  try {
    await page.open();
    await page.ev(`(()=>{const c=__sillage.config;c.elements=[{kind:"vortex",pos:[.4,.5],axis:[1,0],radius:3,strength:1,spin:1,tint:[.9,.4,.2]}];refreshAdv=document.getElementById("advectionScheme");})()`);
    const before = await page.ev(`__sillage.config.advectionScheme`);
    await page.ev(`labButton.click();mineParam.value="advectionScheme";mineParam.dispatchEvent(new Event("change"));mineValue.value=JSON.stringify("maccormack");mineStart.click()`); await wait(2500);
    const lab = await page.ev(`({comparing:document.body.classList.contains("comparing"),a:caseA.textContent,b:caseB.textContent,failed:!failure.hidden})`);
    t.check("comparer : deux vues, un seul réglage différent", lab.comparing && /Euler|RK2|MacCormack/.test(lab.a) && /MacCormack/.test(lab.b) && !lab.failed, `${lab.a} | ${lab.b}`);
    t.check("comparer : la composition est gardée", await page.ev(`__sillage.config.elements.length===1`));
    await page.ev(`mineSwap.click()`); await wait(1000);
    t.check("comparer : permuter A et B", /MacCormack/.test(await page.ev(`caseA.textContent`)));
    await page.ev(`mineSwap.click()`); await wait(600);
    await page.ev(`labQuit.click()`); await wait(1200);
    t.check("comparer : quitter sans adopter garde l’original", !(await page.ev(`document.body.classList.contains("comparing")`)) && (await page.ev(`__sillage.config.advectionScheme`)) === before && (await page.ev(`__sillage.config.elements.length`)) === 1);
    await page.ev(`labButton.click();mineParam.value="advectionScheme";mineParam.dispatchEvent(new Event("change"));mineValue.value=JSON.stringify("maccormack");mineStart.click()`); await wait(2000);
    await page.ev(`mineAdopt.click()`); await wait(1200);
    t.check("comparer : adopter B applique MacCormack", (await page.ev(`__sillage.config.advectionScheme`)) === "maccormack" && (await page.ev(`__sillage.config.elements.length`)) === 1);
    await page.ev(`undo.click()`); await wait(600);
    t.check("comparer : Annuler revient au réglage d’origine", (await page.ev(`__sillage.config.advectionScheme`)) === before);
    t.check("comparer : aucune exception", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

// With identical settings both Lab views must receive the same inputs and steps:
// on the same GPU their fields agree to within a documented tolerance (1e-4 relative).
scenarios.comparer_identique = async () => {
  const page = await launch();
  try {
    await page.open();
    await page.ev(`(()=>{const c=__sillage.config;c.elements=[{kind:"vortex",pos:[.4,.5],axis:[1,0],radius:3,strength:1,spin:1,hue:1,load:1,tint:[.9,.4,.2]},{kind:"jet",pos:[.2,.6],axis:[1,0],radius:1.6,strength:1,spin:1,hue:2,load:1,tint:[.2,.6,.9]}];})()`);
    await page.ev(`labButton.click();mineParam.value="curl";mineParam.dispatchEvent(new Event("change"));mineValue.selectedIndex=mineValue.options.length-1;mineStart.click()`); await wait(2500);
    const run = async () => {
      await page.ev(`(()=>{if(pause.getAttribute("aria-pressed")!=="true")pause.click();__sillage.restart();})()`); await wait(300);
      for (let i = 0; i < 40; i++) { await page.ev(`step.click()`); await wait(40); }
      await wait(300);
      return page.ev(`Promise.all([__sillage.solver.inspect({}),__sillage.secondary.solver.inspect({})]).then(([a,b])=>({a:a.meanKE,b:b.meanKE,da:a.rmsDiv,db:b.rmsDiv}))`);
    };
    const differ = await run();
    const rel = r => Math.abs(r.a - r.b) / Math.max(1e-12, Math.abs(r.a));
    t.check("comparer identique : un réglage différent donne bien deux résultats", differ.a > 0 && rel(differ) > 1e-3, JSON.stringify(differ));
    await page.ev(`(()=>{const x=__sillage.experiment;x.right={...x.left};})()`);
    const same = await run();
    t.check("comparer identique : mêmes réglages, même champ à 1e-4 près", same.a > 0 && rel(same) < 1e-4 && Math.abs(same.da - same.db) <= 1e-4 * Math.max(1e-9, same.da) + 1e-9, JSON.stringify(same) + " · écart " + rel(same).toExponential(1));
  } finally { await page.close(); }
};

scenarios.labo_avertissement = async () => {
  const page = await launch();
  try {
    await page.open();
    await page.ev(`labToggle.click()`); await wait(2500);
    t.check("labo : pas d’avertissement sans entrée propre à A", await page.ev(`labWarn.hidden`));
    await page.ev(`cameraEnabled.click()`); await until(page, `!cameraMonitor.hidden&&!!__sillage.config.camera`); await wait(300);
    t.check("labo : la caméra (vue A seule) est signalée", await page.ev(`!labWarn.hidden && /caméra/.test(labWarn.textContent)`), await page.ev(`labWarn.textContent`));
    await page.ev(`cameraEnabled.click()`); await wait(400);
    t.check("labo : l’avertissement disparaît avec la caméra", await page.ev(`labWarn.hidden`));
  } finally { await page.close(); }
};

scenarios.coin_outil = async () => {
  const page = await launch();
  try {
    await page.open();
    const r = await page.ev(`(()=>{const b=document.querySelector('#toolDock [data-tool="comb"]');const r=b.getBoundingClientRect();return {x:r.right-5,y:r.bottom-5,cx:r.left+r.width/2,cy:r.top+r.height/2}})()`);
    await page.mouse("mousePressed", r.x, r.y); await page.mouse("mouseReleased", r.x, r.y); await wait(300);
    t.check("outil : le coin ouvre les réglages", await page.ev(`toolMenu.matches(":popover-open") && __sillage.config.tool==="comb"`));
    await page.ev(`toolMenu.hidePopover();document.querySelector('#toolDock [data-tool="fluid"]').click()`); await wait(200);
    await page.mouse("mousePressed", r.cx, r.cy); await page.mouse("mouseReleased", r.cx, r.cy); await wait(300);
    t.check("outil : le centre choisit l’outil sans ouvrir le menu", await page.ev(`!toolMenu.matches(":popover-open") && __sillage.config.tool==="comb"`));
  } finally { await page.close(); }
};

scenarios.calques = async () => {
  const page = await launch();
  try {
    await page.open();
    await page.ev(`(()=>{const c=__sillage.config;const e=(x)=>({kind:"vortex",pos:[x,.5],axis:[1,0],radius:3,strength:1,spin:1,hue:1,load:1,tint:[.9,.4,.2]});return __sillageProject.open({...__sillageProject.data(),elements:[e(.3),e(.7)]}).then(()=>document.getElementById("dockLayers").click());})()`); await wait(600);
    const row = await page.ev(`(()=>{const r=document.querySelectorAll("#layersList .layer-row")[1].getBoundingClientRect();return {x:r.left+20,y:r.top+r.height/2}})()`);
    await page.mouse("mouseMoved", row.x, row.y); await wait(200);
    const lit = await page.ev(`[...document.querySelectorAll("#elementMarks .el-mark")].map(m=>m.classList.contains("hover"))`);
    t.check("calques : survoler une ligne éclaire son élément", JSON.stringify(lit) === "[false,true]", JSON.stringify(lit));
  } finally { await page.close(); }
};

scenarios.fumee = async () => {
  const page = await launch();
  try {
    await page.open();
    await page.ev(`looks.value="panache";looks.dispatchEvent(new Event("change"))`); await wait(2500);
    const s = await state(page);
    const c = await page.ev(`({mode:__sillage.config.mode,obstacle:__sillage.config.obstacle,sources:__sillage.config.elements.filter(e=>e.kind==="source").length,group:!smokeGroup.hidden,controls:smokeRanges.querySelectorAll("input").length})`);
    t.check("fumée : le panache s’ouvre sans panne", !s.failed && s.scene === "Panache de fumée", s.fps);
    t.check("fumée : vue Fumée, sphère et deux sources", c.mode === 4 && c.obstacle === "cylinder" && c.sources === 2, JSON.stringify(c));
    t.check("fumée : réglages de fumée visibles", c.group && c.controls >= 4, `${c.controls} réglages`);
    t.check("fumée : la toile s’anime", await frameDiffers(page));
    // Moving the light must change the shading of a paused frame.
    await page.ev(`pause.click()`); await wait(300);
    const grab = async () => (await page.send("Page.captureScreenshot", { format: "jpeg", quality: 70, clip: { x: 300, y: 150, width: 600, height: 450, scale: .5 } })).data;
    const a = await grab();
    await page.ev(`placeSmokeLight.click()`); await wait(150);
    await page.mouse("mousePressed", 900, 300); await page.mouse("mouseReleased", 900, 300); await wait(500);
    const b = await grab();
    const l = await page.ev(`({x:__sillage.config.sunX,rays:__sillage.config.raysEnabled})`);
    t.check("fumée : la lumière se place d’un clic sans allumer les rayons", Math.abs(l.x - 900 / 1280) < .03 && !l.rays, JSON.stringify(l));
    t.check("fumée : déplacer la lumière change l’éclairage", a !== b);
    await page.ev(`looks.value="foam";looks.dispatchEvent(new Event("change"))`); await wait(800);
    t.check("fumée : Million de grains garde son rendu d’origine", await page.ev(`__sillage.config.smokeShadow===0&&__sillage.config.smokeBillows===0`));
    t.check("fumée : aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

scenarios.fiabilite_j1 = async () => {
  const page = await launch();
  try {
    await page.open();
    // F1: Panache reload preserves both sources; deleting them survives reload.
    await page.ev(`looks.value="panache";looks.dispatchEvent(new Event("change"))`); await wait(900);
    await page.reload();
    const f1Keep = await page.ev(`({sources:__sillage.config.elements.filter(e=>e.kind==="source").length,initial:__sillage.config.initial})`);
    t.check("F1 : Panache garde ses deux sources au rechargement", f1Keep.sources === 2 && f1Keep.initial === 2, JSON.stringify(f1Keep));
    await page.ev(`clearElements.click()`); await wait(300);
    await page.reload();
    const f1Del = await page.ev(`__sillage.config.elements.length`);
    t.check("F1 : suppression volontaire des sources survit au rechargement", f1Del === 0, `${f1Del}`);

    // A setting that a preset uses must come back from a save: the pour recipe was once forgotten on reload.
    const lost = await page.ev(`(async()=>{const {looks:all}=await import("./experiments.js"),c=__sillage.config,out=[];
      for(const k of Object.keys(all)){looks.value=k;looks.dispatchEvent(new Event("change"));await new Promise(r=>setTimeout(r,60));
        const keys=Object.keys(all[k]).filter(x=>x in c&&typeof c[x]!=="object"),before=keys.map(x=>c[x]);
        __sillageProject.open(__sillageProject.data());keys.forEach((x,i)=>{if(c[x]!==before[i])out.push(k+"."+x+" "+before[i]+">"+c[x]);});}
      return out;})()`);
    t.check("préréglages : chaque réglage revient après une sauvegarde", !lost.length, lost.slice(0, 6).join(" · "));

    // F2: Custom Lab comparison with iterations=40 is portable and adopts cleanly across reload.
    await page.ev(`looks.value="panache";looks.dispatchEvent(new Event("change"))`); await wait(600);
    await page.ev(`mineParam.value="iterations";mineParam.dispatchEvent(new Event("change"));mineValue.value="40";mineStart.click()`); await wait(900);
    const mineProj = await page.ev(`__sillageProject.data()`);
    t.check("F2 : projet de comparaison inclut les paramètres mine", mineProj.lab === "mine" && mineProj.mine?.param === "iterations" && mineProj.mine?.valueB === 40, JSON.stringify(mineProj.mine));
    await page.ev(`mineAdopt.click()`); await wait(500);
    const adopted = await page.ev(`({cfg:__sillage.config.iterations,ui:iterations.value})`);
    t.check("F2 : Adopter B = 40 s’affiche dans le menu itérations", adopted.cfg === 40 && adopted.ui === "40", JSON.stringify(adopted));
    await page.reload();
    const afterReload = await page.ev(`({cfg:__sillage.config.iterations,ui:iterations.value})`);
    t.check("F2 : itérations = 40 survit au rechargement", afterReload.cfg === 40 && afterReload.ui === "40", JSON.stringify(afterReload));

    // Reopen saved mine project in a completely fresh browser profile.
    const fresh = await launch();
    try {
      await fresh.open();
      await fresh.ev(`__sillageProject.open(${JSON.stringify(mineProj)})`); await wait(1200);
      const reopened = await fresh.ev(`({lab:experiment.value,title:sceneTitle.textContent,hasSwap:!mineSwap.hidden})`);
      t.check("F2 : projet mine rouvert dans une session vierge", reopened.lab === "mine" && reopened.hasSwap, JSON.stringify(reopened));
      t.check("F2 : aucune exception à la réouverture vierge", fresh.errors.length === 0, fresh.errors.slice(0, 2).join(" | "));
    } finally { await fresh.close(); }

    t.check("J1 : aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

// Defects found by the 22 December review: each check failed before its fix.
const chooseLook = async (page, key, settle = 700) => { await page.ev(`looks.value=${JSON.stringify(key)};looks.dispatchEvent(new Event("change"))`); await wait(settle); };
const catchDownloads = page => page.ev(`(()=>{window.__dl=[];const blobs={},make=URL.createObjectURL;URL.createObjectURL=b=>{const u=make(b);blobs[u]=b;return u;};HTMLAnchorElement.prototype.click=function(){window.__dl.push({name:this.download,blob:blobs[this.href]});};})()`);
const downloaded = async (page, seconds = 40) => { for (let i = 0; i < seconds * 4; i++) { if (await page.ev(`window.__dl.length`)) return true; await wait(250); } return false; };

scenarios.sources_recette = async () => {
  const page = await launch();
  try {
    await page.open();
    await chooseLook(page, "silk"); await chooseLook(page, "panache"); await chooseLook(page, "silk");
    t.check("sources : celles de Panache repartent avec lui", await page.ev(`__sillage.config.elements.length`) === 0);
    await chooseLook(page, "panache");
    await page.ev(`__sillage.config.elements=[...__sillage.config.elements,{kind:"vortex",pos:[.5,.5],axis:[1,0],spin:1,radius:2,hue:0,load:1,strength:1,tint:[1,1,1]}]`);
    await chooseLook(page, "silk");
    const kept = await page.ev(`__sillage.config.elements.map(e=>e.kind)`);
    t.check("sources : un élément ajouté à la main reste", kept.length === 1 && kept[0] === "vortex", JSON.stringify(kept));
    await page.ev(`clearElements.click()`); await chooseLook(page, "panache");
    await page.reload(); await chooseLook(page, "silk");
    t.check("sources : idem après un rechargement", await page.ev(`__sillage.config.elements.length`) === 0);
  } finally { await page.close(); }
};

scenarios.partition = async () => {
  const page = await launch();
  try {
    await page.open();
    // The light crosses its resting place (0.3) near 0.45 s: play well past it.
    await page.ev(`tlLighthouse.click();timelineButton.click()`); await wait(1700);
    const box = await page.ev(`(()=>{const d=timelineDrawer.getBoundingClientRect(),l=document.querySelector(".tl-lane").getBoundingClientRect(),k=[...document.querySelectorAll(".tl-track")][0].querySelectorAll(".tl-key"),x=[...k].map(e=>e.getBoundingClientRect().left);return {drawer:d.width,lane:l.width,span:Math.max(...x)-Math.min(...x),drawerBottom:d.bottom,button:timelineButton.getBoundingClientRect().top}})()`);
    t.check("partition : les pistes occupent le tiroir et les clés s’étalent", box.lane > box.drawer * .7 && box.span > box.lane * .9, JSON.stringify(box));
    t.check("partition : le tiroir ne couvre pas les commandes", box.drawerBottom <= box.button + 1, `${box.drawerBottom} / ${box.button}`);
    await page.ev(`tlPlay.click()`); await wait(200);
    const stop = await page.ev(`({sun:__sillage.config.sunX,time:+tlScrub.value})`);
    t.check("partition : arrêter garde l’image affichée", Math.abs(stop.sun - .3) > .001 && stop.time > 0, JSON.stringify(stop));
    const keys = () => page.ev(`document.querySelectorAll(".tl-key").length`);
    const n = await keys();
    await page.ev(`document.querySelector(".tl-key").focus()`); await page.key("Delete", { keyCode: 46 }); await wait(100);
    t.check("partition : Suppr efface la clé", await keys() === n - 1, `${n} → ${await keys()}`);
    await page.ev(`tlPlay.click()`); await chooseLook(page, "lava");
    const away = await page.ev(`({play:tlPlay.getAttribute("aria-pressed"),off:tlPlay.disabled,saved:!!__sillageProject.data().timeline})`);
    t.check("partition : elle s’endort sur une autre scène", away.play === "false" && away.off && !away.saved, JSON.stringify(away));
    await chooseLook(page, "panache");
    t.check("partition : elle se réveille au retour", await page.ev(`!tlPlay.disabled && !!__sillageProject.data().timeline`));
    await page.ev(`document.querySelector('[data-pref=aspect] [data-value="9:16"]').click()`); await wait(100);
    await page.ev(`resetEverything.click()`); await wait(700);
    const clean = await page.ev(`({guide:!cropGuide.hidden,keys:document.querySelectorAll(".tl-key").length})`);
    t.check("tout réinitialiser : ni cadrage ni partition oubliés", !clean.guide && clean.keys === 0, JSON.stringify(clean));
    t.check("partition : aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

scenarios.export_cadre = async () => {
  const page = await launch();
  try {
    await page.open(); await catchDownloads(page); await chooseLook(page, "panache");
    await page.ev(`document.querySelector('[data-pref=aspect] [data-value="1:1"]').click();document.querySelector('[data-pref=loopDuration] button').click();exportLoopGif.click()`);
    await downloaded(page);
    const gif = await page.ev(`(async()=>{const b=window.__dl.at(-1)?.blob;if(!b)return null;const i=await createImageBitmap(b);return [i.width,i.height]})()`);
    t.check("export : la boucle GIF respecte le cadrage 1:1", gif && gif[0] === gif[1], JSON.stringify(gif));
    await page.ev(`window.__dl=[];exportContactSheet.click()`); await downloaded(page);
    const sheet = await page.ev(`(async()=>{const b=window.__dl.at(-1)?.blob;if(!b)return null;const i=await createImageBitmap(b);const g=new OffscreenCanvas(i.width,i.height).getContext("2d");g.drawImage(i,0,0);const lit=[];for(const [x,y] of [[0,0],[1,0],[0,1],[1,1]]){const w=i.width>>1,h=(i.height-34)>>1,p=g.getImageData(x*w+40,y*h+60,w-80,h-100).data;let m=0;for(let k=0;k<p.length;k+=4)m=Math.max(m,p[k],p[k+1],p[k+2]);lit.push(m);}return [i.width,i.height,lit]})()`);
    t.check("export : les quatre images de la planche sont remplies", sheet && sheet[2].every(m => m > 40), JSON.stringify(sheet?.[2]));
    t.check("export : la planche prend la forme du cadrage", sheet && Math.abs(sheet[0] - (sheet[1] - 34)) <= 2, JSON.stringify(sheet));
    await wait(300);
    t.check("export : l’atelier reprend ensuite", await frameDiffers(page));
    // In a hidden tab the browser stops the display: the export must still end.
    await page.ev(`window.__dl=[];Object.defineProperty(document,"hidden",{value:true,configurable:true});window.requestAnimationFrame=()=>0;looks.value="coral";looks.dispatchEvent(new Event("change"));exportLoopGif.click()`);
    t.check("export : il aboutit aussi dans un onglet masqué", await downloaded(page, 30));
    t.check("export : aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

// The MP4 loop is written by our own code: read it back the way a viewer does.
scenarios.boucle_video = async () => {
  const page = await launch();
  try {
    await page.open(); await catchDownloads(page); await chooseLook(page, "silk"); await wait(1000);
    await page.ev(`document.querySelector('[data-pref=videoFps] [data-value="60"]').click();document.querySelector('[data-pref=loopDuration] [data-value="4"]').click();exportLoopVideo.click()`);
    await downloaded(page);
    const film = await page.ev(`(async()=>{const file=window.__dl.at(-1);if(!file)return null;
      const bytes=new Uint8Array(await file.blob.arrayBuffer()),view=new DataView(bytes.buffer);
      const at=[...bytes.subarray(0,4096)].findIndex((_,i)=>String.fromCharCode(...bytes.subarray(i,i+4))==="stsz");
      const v=document.createElement("video");v.muted=true;v.src=URL.createObjectURL(file.blob);
      await new Promise((ok,no)=>{v.onloadeddata=ok;v.onerror=()=>no(new Error("illisible"));});
      const g=new OffscreenCanvas(160,100).getContext("2d",{willReadFrequently:true});
      const shot=async i=>{await new Promise(ok=>{v.onseeked=ok;v.currentTime=(i+.5)/60;});
        // On a busy machine "seeked" comes before the image: wait for the one that carries the right date.
        for(let n=0;n<60;n++){
          let date=-1;try{const image=new VideoFrame(v);date=image.timestamp*60/1e6;if(Math.abs(date-i)<.4)g.drawImage(image,0,0,160,100);image.close();}catch{}
          if(Math.abs(date-i)<.4)return g.getImageData(0,0,160,100).data;
          await new Promise(ok=>setTimeout(ok,50));
        }
        throw new Error("image "+i+" illisible");};
      const gap=(a,b)=>a.reduce((s,x,i)=>s+Math.abs(x-b[i]),0)/a.length;
      const first=await shot(0),next=await shot(1),half=await shot(120),last=await shot(239);
      return {ext:file.name.split(".").pop(),images:at<0?0:view.getUint32(at+12),seconds:v.duration,lit:Math.max(...first.filter((_,i)=>i%4<3)),step:gap(first,next),seam:gap(last,first),half:gap(first,half)};})()`);
    t.check("boucle vidéo : MP4 de 240 images et 4 s exactes", film?.ext === "mp4" && film.images === 240 && Math.abs(film.seconds - 4) < .001, JSON.stringify(film));
    t.check("boucle vidéo : le raccord ne se voit pas", film && film.lit > 60 && film.half > 3 * film.seam && film.seam < 2.5 * film.step);
    // The export holds the scene: the gestures a preset plays by itself must go on inside it.
    await chooseLook(page, "orb"); await page.ev(`window.__dl=[];if(!document.body.classList.contains("paused"))pause.click()`); await wait(300);
    const brush = () => page.ev(`__sillage.config.brush.slice(0,2)`);
    const before = await brush(); await page.ev(`exportLoopVideo.click()`); await downloaded(page); await wait(300);
    const after = await brush(), paused = await page.ev(`document.body.classList.contains("paused")`);
    t.check("boucle vidéo : le pinceau du préréglage continue, et la pause revient", paused && Math.hypot(after[0] - before[0], after[1] - before[1]) > .03, JSON.stringify({ before, after, paused }));
    t.check("boucle vidéo : aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

// The second screen fell back to a fluid of its own without a word, and froze when the studio reloaded.
scenarios.second_ecran = async () => {
  const page = await launch({ chromeArgs: ["--disable-popup-blocking"] });
  try {
    await page.open(); await chooseLook(page, "orb");
    await page.ev(`openOutput.click()`); await wait(1800);
    const seen = () => page.ev(`(()=>{const w=window.open("","sillage-output"),d=w.document,v=d.getElementById("streamVideo"),b=d.getElementById("ball"),o=orb.getBoundingClientRect(),r=b.getBoundingClientRect();
      const k=Math.min(w.innerWidth/v.videoWidth,w.innerHeight/v.videoHeight),x=(r.left+r.width/2-(w.innerWidth-v.videoWidth*k)/2)/(v.videoWidth*k),y=(r.top+r.height/2-(w.innerHeight-v.videoHeight*k)/2)/(v.videoHeight*k);
      return {stream:!v.hidden&&v.videoWidth>0,time:v.currentTime,ball:!b.hidden,off:Math.hypot(x-(o.left+o.width/2)/innerWidth,y-(o.top+o.height/2)/innerHeight)}})()`);
    const first = await seen();
    t.check("second écran : il montre le flux de l’atelier, pas un second calcul", first.stream, JSON.stringify(first));
    t.check("second écran : la bille est à sa place", first.ball && first.off < .02, String(first.off));
    await page.reload(); const back = await seen(); await wait(500); const later = await seen();
    t.check("second écran : il reprend quand l’atelier est rechargé", back.stream && later.time > back.time && later.ball, JSON.stringify({ back, later }));
    t.check("second écran : aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

// OBS embeds its own browser: studio and output run in two browsers here, joined by the relay of the real server.
scenarios.lien_obs = async () => {
  const probe = createServer(), port = await new Promise(r => probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => r(port)); }));
  const server = spawn(process.execPath, ["serve.mjs"], { cwd: join(dirname(fileURLToPath(import.meta.url)), ".."), env: { ...process.env, PORT: String(port) }, stdio: "ignore" });
  const origin = `http://127.0.0.1:${port}/`, size = { width: 960, height: 600, origin };
  for (let i = 0; i < 40 && !await fetch(origin + "health").then(r => r.ok, () => false); i++) await wait(100);
  const [studio, obs] = await Promise.all([launch(size), launch(size)]);
  // 16 × 10 colours of the image, read in the frame that draws it.
  const image = (page, id) => page.ev(`new Promise(r=>requestAnimationFrame(()=>{const c=document.createElement("canvas");c.width=16;c.height=10;const g=c.getContext("2d");g.drawImage(document.getElementById("${id}"),0,0,16,10);r([...g.getImageData(0,0,16,10).data].filter((v,i)=>i%4<3))}))`);
  const gap = async () => { const [a, b] = await Promise.all([image(studio, "primary"), image(obs, "syncCanvas")]); return { gap: +(a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length).toFixed(1), light: Math.round(b.reduce((s, v) => s + v, 0) / b.length) }; };
  const until = async (ok, tries = 40) => { let last; for (let i = 0; i < tries; i++) { last = await gap(); if (ok(last)) break; await wait(250); } return last; };
  try {
    await studio.open(); await obs.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__heard=[];window.EventSource=class extends EventSource{constructor(u){super(u);this.addEventListener("message",e=>window.__heard.push(JSON.parse(e.data)));}}` });
    await obs.open("output.html?mode=sync&hud=0", 1500, 30000, { warm: false });
    await chooseLook(studio, "mpmrayleigh");
    // The output compiles this scene's engine in its own time: a new start puts both on the same second.
    let same;
    for (let i = 0; i < 8 && !(same?.gap < 6 && same.light > 20); i++) { await studio.ev(`__sillage.restart()`); same = await until(s => s.gap < 6 && s.light > 20, 6); }
    t.check("lien OBS : un autre navigateur montre la même image", same.gap < 6 && same.light > 20, JSON.stringify(same));
    await chooseLook(studio, "orb"); await wait(1500);
    t.check("lien OBS : la bille suit", await obs.ev(`!ball.hidden`));
    await obs.ev(`__heard.length=0`);
    await studio.mouse("mousePressed", 300, 300); for (let i = 1; i <= 30; i++) await studio.mouse("mouseMoved", 300 + i * 10, 300); await studio.mouse("mouseReleased", 600, 300); await wait(300);
    const heard = await obs.ev(`__heard.filter(m=>m.type==="gesture"&&m.drawing).map(m=>m.brush[0])`);
    // The ball strolls on its own until the press: the stroke starts at the leftmost point.
    const xs = heard.slice(heard.indexOf(Math.min(...heard)));
    t.check("lien OBS : un trait arrive dans l’ordre", xs.length > 5 && xs.at(-1) - xs[0] > .2 && xs.every((x, i) => !i || x >= xs[i - 1]), `${xs.length} gestes, ${xs[0]?.toFixed(2)} → ${xs.at(-1)?.toFixed(2)}`);
    // A picture red on the left, green on the right, as pigment.
    await studio.ev(`(()=>{const c=document.createElement("canvas");c.width=320;c.height=200;const g=c.getContext("2d");g.fillStyle="#e02020";g.fillRect(0,0,160,200);g.fillStyle="#20c040";g.fillRect(160,0,160,200);const p=__sillageProject.data();p.photo=c.toDataURL("image/jpeg");p.values.mode=11;return __sillageProject.open(p);})()`);
    const photo = await until(s => s.gap < 12 && s.light > 20), px = await image(obs, "syncCanvas"), left = px.slice(5 * 48 + 6, 5 * 48 + 9), right = px.slice(5 * 48 + 39, 5 * 48 + 42);
    t.check("lien OBS : la photo suit", left[0] > left[1] + 30 && right[1] > right[0] + 30, JSON.stringify({ ...photo, left, right }));
    const foreign = await Promise.all([fetch(origin + "relay"), fetch(origin + "relay", { method: "POST", body: "{}", headers: { "Sec-Fetch-Site": "cross-site" } })]);
    t.check("lien OBS : le relais refuse les autres sites", foreign.every(r => r.status === 403), foreign.map(r => r.status).join());
    t.check("lien OBS : aucune exception JavaScript", !studio.errors.length && !obs.errors.length, [...studio.errors, ...obs.errors].slice(0, 2).join(" | "));
  } finally { await Promise.all([studio.close(), obs.close()]); server.kill(); }
};

scenarios.labo_mesures = async () => {
  const page = await launch();
  try {
    await page.open(); await catchDownloads(page);
    await page.ev(`experiment.value="heat";experiment.dispatchEvent(new Event("change"))`); await wait(1500);
    await page.ev(`labExportCsv.click()`); await downloaded(page, 15);
    const lines = (await page.ev(`(async()=>await window.__dl.at(-1).blob.text())()`)).trim().split("\n").slice(2);
    const rows = lines.slice(1).map(l => l.split(",").map(Number));
    t.check("mesures : une série datée, pas un point à t = 0", rows.length >= 8 && rows.at(-1)[0] - rows[0][0] > 2, `${rows.length} lignes, ${rows[0]?.[0]} → ${rows.at(-1)?.[0]} s`);
    t.check("mesures : les colonnes nomment ce qu’elles contiennent", lines[0].includes("energie_cinetique") && !lines[0].includes("vitesse"), lines[0]);
    t.check("mesures : l’encre chauffée gagne de l’énergie", rows.at(-1)[2] > rows.at(-1)[1]);
    await page.ev(`labCurveButton.click()`); await wait(4000);
    const curve = await page.ev(`({shown:!labCurve.hidden,a:labCurveA.textContent,b:labCurveB.textContent,gap:labCurveGap.textContent})`);
    t.check("courbe : les deux vues sont suivies en direct", curve.shown && curve.a === "0" && parseFloat(curve.b) > 0, JSON.stringify(curve));
    // The file holds what the graph shows, at once: no second measurement.
    const files = await page.ev(`window.__dl.length`);
    await page.ev(`labExportCsv.click()`); await wait(700);
    t.check("courbe : le CSV sort la courbe affichée, sans attendre", await page.ev(`window.__dl.length`) === files + 1);
  } finally { await page.close(); }
};

scenarios.recuperation = async () => {
  const page = await launch();
  const setCurl = async v => { await page.ev(`curl.value=${v};curl.dispatchEvent(new Event("input"));curl.dispatchEvent(new Event("change"))`); await wait(650); };
  const offer = async () => { await page.ev(`exportMenu.showPopover()`); await wait(300); const r = await page.ev(`recoverLabel.textContent`); await page.ev(`exportMenu.hidePopover()`); return r; };
  try {
    await page.open(); await chooseLook(page, "panache"); await setCurl(33);
    // The snapshot is written to disk in its own time: reloading before that would lose it.
    const stored = () => page.ev(`import("/project-io.js").then(m=>m.loadRecoverySnapshot("test")).then(s=>s?.values?.curl??null)`);
    let kept = await stored();
    for (let i = 0; i < 20 && kept !== 33; i++) { await wait(250); kept = await stored(); }
    t.check("récupération : le réglage est écrit sur le disque", kept === 33, String(kept));
    await page.reload(); await chooseLook(page, "silk");
    for (const v of [5, 9, 13]) await setCurl(v);
    const label = await offer();
    t.check("récupération : plusieurs éditions n’effacent pas la session précédente", label.includes("Panache"), label);
    await page.ev(`recoverProject.click()`); await wait(1200);
    const back = await page.ev(`({scene:sceneTitle.textContent,curl:__sillage.config.curl,sources:__sillage.config.elements.length})`);
    t.check("récupération : la composition revient entière", back.scene === "Panache de fumée" && back.curl === 33 && back.sources === 2, JSON.stringify(back));
  } finally { await page.close(); }
};

// Keyboard: each drawer takes the focus, Escape closes it and gives the focus back.
// A source under the transport can still be dragged: the buttons step aside.
scenarios.clavier = async () => {
  const page = await launch();
  try {
    await page.open(); await chooseLook(page, "smokestage");
    for (const [opener, panel] of [["timelineButton", "timelineDrawer"], ["settingsButton", "settings"], ["presetButton", "scenes"], ["sceneButton", "scenes"]]) {
      await page.ev(`${opener}.focus()`); await page.key("Enter", { keyCode: 13 }); await wait(250);
      if (panel !== "scenes") t.check(`clavier : ${panel} prend le focus`, await page.ev(`${panel}.contains(document.activeElement)`));
      await page.key("Escape", { keyCode: 27 }); await wait(250);
      const after = await page.ev(`({shut:!${panel}.checkVisibility(),focus:document.activeElement.id})`);
      t.check(`clavier : Échap ferme ${panel} et revient à ${opener}`, after.shut && after.focus === opener, JSON.stringify(after));
    }
    const at = await page.ev(`(()=>{const r=document.querySelector("canvas").getBoundingClientRect(),p=__sillage.config.elements[0].pos;return [r.left+p[0]*r.width,r.top+p[1]*r.height]})()`);
    const top = () => page.ev(`!!document.elementFromPoint(${at}).closest(".pb-stack")`);
    const pos = () => page.ev(`__sillage.config.elements[0].pos.join()`);
    const covered = await top(), from = await pos();
    await page.ev(`dockLayers.click();document.querySelector("#layersList .layer-main").click();layersMenu.hidePopover()`); await wait(300);
    const freed = !await top();
    await page.mouse("mousePressed", ...at);
    for (let i = 1; i <= 6; i++) { await page.mouse("mouseMoved", at[0] + i * 20, at[1] - i * 35); await wait(20); }
    await page.mouse("mouseReleased", at[0] + 120, at[1] - 210); await wait(300);
    t.check("poignées : une source sous les commandes se déplace", covered && freed && await pos() !== from, JSON.stringify({ covered, freed, from, to: await pos() }));
    t.check("poignées : les commandes reviennent", await top() && await page.ev(`!document.querySelector(".aside")`));
    t.check("clavier : aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

// "Cette scène" borrows groups of the settings panel: they must all go back, in order, or settings get lost.
scenarios.cette_scene = async () => {
  const page = await launch();
  try {
    await page.open(); await chooseLook(page, "swarm");
    const order = () => page.ev(`[...document.querySelectorAll("#settings fieldset")].map(f=>f.querySelector("legend")?.textContent).join("|")`);
    const home = await order();
    await page.ev(`sceneSettingsButton.click()`); await wait(300);
    const seen = await page.ev(`({shape:sceneGroups.contains(swarmShape),notes:sceneBlockedList.textContent})`);
    t.check("cette scène : les réglages de l’essaim sont là, et ce qu’il cache est dit", seen.shape && seen.notes.includes("cachée par l’essaim"), JSON.stringify(seen));
    await page.ev(`sceneBlockedList.querySelector("button").click();document.querySelector("[data-matter=petalsEnabled]").click()`); await wait(300);
    const next = await page.ev(`({swarm:__sillage.config.swarm,petals:__sillage.config.petalsEnabled,group:sceneGroups.contains(petalShape)&&!petalsControls.hidden})`);
    t.check("cette scène : couper l’essaim, ajouter des pétales et les régler", !next.swarm && next.petals && next.group, JSON.stringify(next));
    await page.key("Escape", { keyCode: 27 }); await wait(300);
    t.check("cette scène : le panneau retrouve tous ses groupes, dans l’ordre", await order() === home && await page.ev(`!sceneGroups.children.length`));
    t.check("cette scène : aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

// The menus of the canvas borrow settings too, and find bodies that only exist on the graphics card.
scenarios.objets = async () => {
  const page = await launch();
  try {
    await page.open(); await chooseLook(page, "panache");
    const order = () => page.ev(`[...document.querySelectorAll("#settings input,#settings select")].map(x=>x.id).join()`);
    const menu = () => page.ev(`({open:!objectMenu.hidden,title:omTitle.textContent,rows:[...omRows.querySelectorAll("input,select")].map(x=>x.id).join()})`);
    const click = async (at, button) => { await page.mouse("mousePressed", ...at, button); await page.mouse("mouseReleased", ...at, button); await wait(500); };
    const spot = (x, y) => page.ev(`(()=>{const b=primary.getBoundingClientRect();return [b.left+${x}*b.width,b.top+${y}*b.height]})()`);
    const home = await order();
    await page.ev(`document.querySelector("#toolDock [data-tool=move]").click()`);
    const sun = await spot("__sillage.config.sunX", "__sillage.config.sunY");
    await click(sun);
    t.check("objets : le clic gauche prend la lumière sans ouvrir de menu", !(await menu()).open);
    await click(sun, "right");
    const light = await menu();
    t.check("objets : clic droit sur la lumière ouvre ses réglages", light.open && light.rows.includes("smokeShadow"), JSON.stringify(light));
    await page.key("Escape", { keyCode: 27 }); await wait(200);
    t.check("objets : Échap ferme, le panneau retrouve ses réglages dans l’ordre", !(await menu()).open && await order() === home);
    await chooseLook(page, "turbine"); await wait(500);
    // The body lives on the graphics card: the press waits for its answer, then the drag must carry it.
    const from = await spot(.56, .5), to = [from[0] - 200, from[1] + 60];
    await page.mouse("mousePressed", ...from); await wait(500); await page.mouse("mouseMoved", ...to); await page.mouse("mouseReleased", ...to); await wait(300);
    const moved = await page.ev(`(async()=>{const c=__sillage.config,b=await __sillage.solver.pickBody([c.rigidsX,c.rigidsY]);return{x:c.rigidsX,y:c.rigidsY,key:b?.key,at:b?.at}})()`);
    t.check("objets : le clic gauche déplace l’éolienne sans ouvrir de menu", moved.key === "rigidsEnabled" && moved.x < .5 && moved.y > .52 && Math.abs(moved.at[0] - moved.x) < .001 && !(await menu()).open, JSON.stringify(moved));
    await click(to, "right");
    const body = await menu();
    t.check("objets : clic droit sur l’éolienne", body.open && body.rows.includes("rigidsSize"), JSON.stringify(body));
    await page.ev(`document.querySelector("#omActions .danger").click()`); await wait(300);
    t.check("objets : Retirer enlève l’éolienne et ferme le menu", !await page.ev("__sillage.config.rigidsEnabled") && !(await menu()).open && await order() === home);
    await click(await spot(.5, .3), "right");
    t.check("objets : rien sous le pointeur, pas de menu d’objet", !(await menu()).open);
    t.check("objets : aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

scenarios.variations = async () => {
  const page = await launch();
  try {
    await page.open(); await chooseLook(page, "panache");
    const pick = `["palette","phase","sunX","smokeShadow","curl","drag"]`;
    const read = () => page.ev(`JSON.stringify(${pick}.map(k=>__sillage.config[k]))`);
    const before = await read();
    await page.ev(`presetButton.click();variationsToggle.click()`); await wait(300);
    const card = async id => { await page.ev(`document.querySelector('[data-variation=${id}]').click()`); await wait(150); return JSON.parse(await read()); };
    const a = await card("A"), b = await card("B"), orig = JSON.parse(before);
    t.check("variations : B part de l’original, sans garder A", a[0] !== orig[0] && b[0] === orig[0] && b[2] !== orig[2], JSON.stringify({ a, b }));
    await card("B");
    t.check("variations : recliquer rend l’original", await read() === before);
    const border = await page.ev(`getComputedStyle(document.querySelector("#scenes .var-card")).borderTopColor`);
    t.check("variations : les cartes se voient comme des boutons", border !== "rgba(0, 0, 0, 0)", border);
    const shots = () => page.ev(`[...document.querySelectorAll(".var-shot")].map(s=>({image:s.firstChild.hidden?"":s.firstChild.src,note:s.lastChild.textContent}))`);
    const drawn = async () => { for (let i = 0; i < 80; i++) { const now = await shots(); if (!now.some(s => s.note === "…")) return now; await wait(100); } return shots(); };
    const three = (await drawn()).map(s => s.image);
    t.check("variations : une image différente par essai", three.every(i => i.length > 1500) && new Set(three).size === 3, three.map(i => i.length).join());
    // The same steps, with and without a look at another motion in between: not one pixel may change.
    await page.ev("pause.click()"); await wait(200);
    const gap = await page.ev(`(async()=>{
      const s=__sillage.solver,c={...__sillage.config,drawing:false,contacts:[],brush:[.5,.5,0,0]},small=document.createElement("canvas");small.width=240;small.height=150;
      const g=small.getContext("2d",{willReadFrequently:true}),steps=(n,other={})=>{for(let i=0;i<n;i++)s.frame({...c,...other},1/60,false);};
      const see=()=>{g.drawImage(primary,0,0,240,150);return g.getImageData(0,0,240,150).data;};
      const far=(a,b)=>a.reduce((most,v,i)=>Math.max(most,Math.abs(v-b[i])),0);
      for(let i=0;i<5;i++)s.frame(c,1/165,false); // a fast screen: the velocity owes part of a step
      s.saveBookmark();steps(30);const plain=see();
      s.restoreBookmark();s.aside(()=>steps(8,{curl:26,symmetry:"r3"}),true);steps(30);const after=see();
      steps(1);return {trial:far(plain,after),moving:far(plain,see())};})()`);
    t.check("variations : regarder un essai ne change pas la scène", gap.trial === 0 && gap.moving > 0, JSON.stringify(gap));
    await page.ev("play.click()"); await chooseLook(page, "mpmjelly");
    const jelly = await drawn();
    t.check("variations : la matière MPM a aussi son image du mouvement", jelly.every(s => s.image.length > 1500), jelly[2].note);
    await page.ev("labToggle.click()"); await wait(1500);
    const lab = await drawn();
    t.check("variations : sans retour possible, l’aperçu dit pourquoi", lab.every(s => !s.image && /Laboratoire/.test(s.note)), lab[2].note);
    t.check("variations : aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

scenarios.tactile = async () => {
  const page = await launch({ width: 390, height: 844, mobile: true, touch: true });
  try {
    await page.open();
    await page.ev(`document.querySelector("#toolDock [data-tool=erase]").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true}))`);
    await wait(400);
    const m = await page.ev(`(()=>{const b=document.querySelector("#toolDock button").getBoundingClientRect();
      const d=toolDock.getBoundingClientRect(),t=document.querySelector("#toolDock [data-tool=erase]").getBoundingClientRect(),r=toolMenu.getBoundingClientRect();
      return {w:b.width,h:b.height,toolVisible:t.top>=d.top-1&&t.bottom<=d.bottom+1,menu:[r.left,r.right,r.bottom],vw:innerWidth,vh:innerHeight,sw:document.documentElement.scrollWidth}})()`);
    t.check("tactile : outils de 44 px", m.w >= 44 && m.h >= 44, `${m.w}×${m.h}`);
    t.check("tactile : l’outil courant reste visible dans le rail", m.toolVisible);
    t.check("tactile : réglages en panneau bas dans l’écran", m.menu[0] >= 0 && m.menu[1] <= m.vw && m.menu[2] <= m.vh, JSON.stringify(m.menu));
    t.check("tactile : pas de défilement horizontal", m.sw <= m.vw, `${m.sw}`);
    // A phone held upright shows 29 % of the domain's width: scenes must still place their things inside it.
    await page.ev(`toolMenu.hidePopover();document.querySelector("#toolDock [data-tool=move]").click()`);
    const middles = async (look, mark) => { await chooseLook(page, look); await wait(300); return page.ev(`[...document.querySelectorAll("${mark}")].map(n=>{const r=n.getBoundingClientRect();return Math.round(r.left+r.width/2)})`); };
    const model = await middles("karman", ".model-box"), sources = await middles("panache", ".el-mark");
    t.check("tactile : la maquette et les sources d’un préréglage sont à l’écran", model.length === 1 && sources.length === 2 && [...model, ...sources].every(x => x > 0 && x < m.vw), JSON.stringify({ model, sources }));
  } finally { await page.close(); }
};

// The cloth is solved in parallel: it must stay finite, held by its pole, and close to its real size.
scenarios.drapeau = async () => {
  const page = await launch({ width: 1280, height: 800 });
  try {
    await page.open(); await chooseLook(page, "silkflag"); await wait(3000);
    const m = await page.ev(`(async()=>{const n=await __sillage.solver.readRibbons(),L=(a,b)=>Math.hypot((a[0]-b[0])*1.6,a[1]-b[1]),e=[];
      let pole=0;for(let r=0;r<18;r++){pole=Math.max(pole,Math.abs(n[r*32][0]-n[0][0]));for(let c=0;c<31;c++)e.push(L(n[r*32+c],n[r*32+c+1])/(.6/31)-1)}
      e.sort((a,b)=>a-b);return{finite:n.flat().every(Number.isFinite),pole,p50:e[e.length>>1],p95:e[Math.floor(.95*e.length)]}})()`);
    t.check("drapeau : positions finies, bord tenu par le mât", m.finite && m.pole < 1e-4, JSON.stringify(m));
    t.check("drapeau : le tissu ne s’étire pas comme du caoutchouc", m.p50 < .1 && m.p95 < .2, `médiane ${(m.p50 * 100).toFixed(1)} %, p95 ${(m.p95 * 100).toFixed(1)} %`);
  } finally { await page.close(); }
};

// The path the roadmap promises, from a preset to a file reopened the next day in another profile.
scenarios.parcours = async () => {
  const setRange = (page, id, v) => page.ev(`${id}.value=${v};${id}.dispatchEvent(new Event("input"));${id}.dispatchEvent(new Event("change"))`);
  const light = page => page.ev("[__sillage.config.sunX,__sillage.config.sunY]");
  const lightKeys = page => page.ev(`(__sillageProject.data().timeline?.tracks.find(t=>t.key==="sunX")?.keys??[]).map(k=>[k.t,+k.v.toFixed(3)])`);
  let project = null, keysBefore = null;
  const page = await launch();
  try {
    await page.open(); await catchDownloads(page); await chooseLook(page, "panache");
    const from = await light(page);
    await page.ev(`document.querySelector("[data-tool=move]").click()`); await wait(150);
    const at = await page.ev(`(()=>{const b=primary.getBoundingClientRect();return [b.left+__sillage.config.sunX*b.width,b.top+__sillage.config.sunY*b.height,b.width,b.height]})()`);
    await page.mouse("mouseMoved", at[0], at[1]); await wait(100);
    await page.mouse("mousePressed", at[0], at[1]);
    for (let i = 1; i <= 8; i++) { await page.mouse("mouseMoved", at[0] - i * at[2] * .02, at[1] + i * at[3] * .01); await wait(30); }
    await page.mouse("mouseReleased", at[0] - .16 * at[2], at[1] + .08 * at[3]); await wait(150);
    const moved = await light(page);
    t.check("parcours : la lumière suit la souris", Math.abs(moved[0] - from[0] + .16) < .03 && Math.abs(moved[1] - from[1] - .08) < .03, JSON.stringify({ from, moved }));

    const look = () => page.ev(`JSON.stringify(["palette","phase","sunX","sunY","smokeDensity","smokeShadow","curl","drag"].map(k=>__sillage.config[k]))`);
    const original = await look(), tries = [];
    await page.ev(`presetButton.click();variationsToggle.click()`); await wait(300);
    for (const id of ["A", "B", "C"]) { await page.ev(`document.querySelector("[data-variation=${id}]").click()`); await wait(200); tries.push(await look()); }
    t.check("parcours : trois interprétations différentes", new Set([original, ...tries]).size === 4);
    await page.ev(`document.querySelector("[data-variation=C]").click()`); await wait(200);
    t.check("parcours : l’original revient", await look() === original);
    await page.key("Escape", { keyCode: 27 }); await wait(200);

    await page.ev(`timelineButton.click()`); await wait(300);
    await page.ev(`tlBookmarkSave.click()`); await wait(900);
    const kept = await page.ev(`({ready:!tlBookmarkLoad.disabled,label:tlBookmarkLoad.textContent})`);
    await page.ev(`tlBookmarkLoad.click()`); await wait(200);
    t.check("parcours : l’instant gardé se retrouve", kept.ready && /\d/.test(kept.label) && (await state(page)).failed === false, JSON.stringify(kept));

    for (const [time, x] of [[0, .2], [2, .5], [4, .8], [6, .2]]) {
      await setRange(page, "tlScrub", time); await setRange(page, "sunX", x); await wait(60);
      await page.ev(`tlAddKey.click()`); await wait(60);
    }
    keysBefore = await lightKeys(page);
    t.check("parcours : quatre clés de lumière sur 6 s", JSON.stringify(keysBefore) === "[[0,0.2],[2,0.5],[4,0.8],[6,0.2]]", JSON.stringify(keysBefore));

    await page.ev(`document.querySelector('[data-pref=loopDuration] [data-value="6"]').click();exportLoopGif.click()`);
    await downloaded(page, 60);
    const gif = await page.ev(`(async()=>{const b=window.__dl.at(-1)?.blob;if(!b)return null;
      const d=new ImageDecoder({data:await b.arrayBuffer(),type:"image/gif"});await d.tracks.ready;await d.completed;
      const n=d.tracks.selectedTrack.frameCount,light=[];let us=0,dark=0;
      const g=new OffscreenCanvas(96,60).getContext("2d",{willReadFrequently:true});
      for(let i=0;i<n;i++){const {image}=await d.decode({frameIndex:i});us+=image.duration;
        g.drawImage(image,0,0,96,60);image.close();
        const p=[...g.getImageData(0,0,96,60).data];if(!p.some((v,k)=>k%4<3&&v>40))dark++;
        if(i===0||i===Math.round(n/2))light.push(p);}
      return {n,dark,seconds:us/1e6,gap:light[0].reduce((s,v,i)=>s+Math.abs(v-light[1][i]),0)/light[0].length};})()`);
    t.check("parcours : la boucle décodée dure 6 s, sans image vide, et elle bouge", gif && Math.abs(gif.seconds - 6) < .02 && gif.n >= 100 && gif.dark === 0 && gif.gap > 1, JSON.stringify(gif));

    await page.ev(`window.__dl=[];saveProject.click()`); await downloaded(page, 15);
    const file = await page.ev(`(async()=>{const d=window.__dl.at(-1);return d&&{name:d.name,text:await d.blob.text()}})()`);
    project = file?.text;
    t.check("parcours : le projet s’enregistre", /\.json$/.test(file?.name ?? "") && JSON.parse(project).timeline.duration === 6, file?.name);
    t.check("parcours : aucune exception le premier jour", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }

  const next = await launch();
  try {
    await next.open(); await catchDownloads(next);
    await next.ev(`(()=>{const d=new DataTransfer();d.items.add(new File([${JSON.stringify(project)}],"panache.sillage.json",{type:"application/json"}));projectFile.files=d.files;projectFile.dispatchEvent(new Event("change"));})()`);
    await until(next, `__sillageProject.data().timeline?.duration===6`); await wait(500);
    const reopened = await next.ev(`({title:sceneTitle.textContent,sources:__sillage.config.elements.length})`);
    t.check("parcours : tout revient dans un profil neuf", reopened.title.startsWith("Panache") && reopened.sources === 2 && JSON.stringify(await lightKeys(next)) === JSON.stringify(keysBefore), JSON.stringify(reopened));
    await next.ev(`timelineButton.click()`); await wait(300);
    await setRange(next, "tlScrub", 2); await setRange(next, "sunX", .35); await wait(60);
    await next.ev(`tlAddKey.click()`); await wait(100);
    const edited = await lightKeys(next);
    t.check("parcours : seule la clé à 2 s change", JSON.stringify(edited) === "[[0,0.2],[2,0.35],[4,0.8],[6,0.2]]", JSON.stringify(edited));
    await setRange(next, "tlScrub", 1); await wait(100);
    const half = (await light(next))[0];
    t.check("parcours : la lumière passe par la nouvelle valeur", half > .2 && half < .35, String(half));
    await next.ev(`window.__dl=[];saveProject.click()`); await downloaded(next, 15);
    const again = await next.ev(`(async()=>JSON.parse(await window.__dl.at(-1).blob.text()).timeline.tracks.find(t=>t.key==="sunX").keys.find(k=>k.t===2).v)()`);
    t.check("parcours : la retouche est dans le nouveau fichier", Math.abs(again - .35) < 1e-6, String(again));
    t.check("parcours : aucune exception le lendemain", next.errors.length === 0 && !(await state(next)).failed, next.errors.slice(0, 2).join(" | "));
  } finally { await next.close(); }
};

// The same simulated time must give the same picture at 30, 60 and 120 Hz.
scenarios.cadence = async () => {
  const page = await launch({ width: 960, height: 600 });
  try {
    await page.open();
    await page.ev("pause.click()"); await wait(300);
    const rates = [60, 30, 120];
    const measure = async (look, seconds, press = false) => {
      await choose(page, look);
      await until(page, "__sillage.solver.isReady(__sillage.config)");
      await wait(500); // the paused studio seeds the scene once on its own
      return page.ev(`(async()=>{
        const s=__sillage.solver,cfg={...JSON.parse(JSON.stringify(__sillage.config)),quality:"standard"},W=primary.width,H=primary.height,shot={},out={};
        const g=new OffscreenCanvas(W,H).getContext("2d",{willReadFrequently:true});
        for(const hz of [${rates}]){
          s.frame(cfg,0,true);
          const n=Math.round(${seconds}*hz);
          for(let i=1;i<=n;i++){
            const held=${press}&&i/hz>.5&&i/hz<.6005;
            s.frame(held?{...cfg,drawing:true,brush:[.5,.5,0,0],brushStart:[.5,.5]}:cfg,1/hz,false,{render:i===n});
            if(i===n){g.drawImage(primary,0,0);shot[hz]=g.getImageData(0,0,W,H).data;}
            if(i%8===0)await s.ready();
          }
          const a=shot[hz],b=shot[60];let light=0,gap=0;
          for(let k=0;k<a.length;k+=4){light+=.21*a[k]+.72*a[k+1]+.07*a[k+2];gap+=Math.abs(a[k+1]-b[k+1]);}
          out[hz]={light:light/(W*H),gap:gap/(W*H)};
        }
        return out;
      })()`);
    };
    const drift = r => Math.max(...[30, 120].map(hz => Math.abs(r[hz].light / r[60].light - 1)));
    const show = r => rates.map(hz => `${hz} Hz ${r[hz].light.toFixed(2)} (écart ${r[hz].gap.toFixed(2)})`).join(" · ");
    for (const look of ["coral", "turingink"]) {
      const r = await measure(look, 3);
      t.check(`cadence : ${look} donne la même image à 30, 60 et 120 Hz`, r[60].light > 1 && r[30].gap < .1 && r[120].gap < .1, show(r));
    }
    const flow = await measure("lacquer", 12); // long enough for paint to come in by the top edge
    t.check("cadence : lacquer, la peinture entre de la même façon à 30, 60 et 120 Hz", flow[60].light > 1 && flow[30].gap < 1.5 && flow[120].gap < 1.5, show(flow));
    const pressed = await measure("coral", 1.5, true);
    t.check("cadence : coral, un appui de 0,1 s dépose la même dose", pressed[30].gap < .3 && pressed[120].gap < .3, show(pressed));
    for (const look of ["lacingneon", "swipeglitter", "gelchrome"]) {
      const r = await measure(look, 3);
      t.check(`cadence : ${look} garde sa luminance à 1,5 % près`, drift(r) < .015, show(r));
    }
    const pour = await measure("lacingneon", 1.5, true);
    t.check("cadence : lacingneon, un appui de 0,1 s garde la luminance", drift(pour) < .015, show(pour));
    // One velocity step per image used to leave 36 % less energy at 165 Hz than at 60 Hz.
    for (const look of ["panache", "silk"]) {
      await choose(page, look); await until(page, "__sillage.solver.isReady(__sillage.config)"); await wait(500);
      const energy = await page.ev(`(async()=>{
        const s=__sillage.solver,cfg={...JSON.parse(JSON.stringify(__sillage.config)),quality:"standard"},out=[];
        for(const hz of [60,30,165]){
          s.frame(cfg,0,true);
          for(let i=1;i<=3*hz;i++){
            const t=i/hz,x=u=>.3+u,held=t>.5&&t<.9001;
            s.frame(held?{...cfg,drawing:true,brush:[x(t-.5),.5,320,0],brushStart:[x(Math.max(0,t-.5-1/hz)),.5]}:cfg,1/hz,false,{render:false});
            if(i%8===0)await s.ready();
          }
          out.push((await s.inspect({})).meanKE);
        }
        return out;
      })()`);
      t.check(`cadence : ${look}, le fluide garde la même énergie à 30, 60 et 165 Hz`, energy[0] > 1 && energy.every(e => Math.abs(e / energy[0] - 1) < .12), energy.map(e => e.toFixed(0)).join(" / "));
    }
    t.check("cadence : aucune erreur", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

// Three scenes once shipped unreadable: a burnt flag, a burnt network, waves too faint to be seen.
scenarios.niveaux = async () => {
  const page = await launch({ width: 960, height: 600 });
  try {
    await page.open();
    const levels = async key => {
      await chooseLook(page, key, 3000);
      await page.ev(`document.head.insertAdjacentHTML("beforeend","<style id=bare>body *{visibility:hidden!important}canvas{visibility:visible!important}</style>")`); await wait(150);
      const shot = await page.send("Page.captureScreenshot", { format: "png" });
      await page.ev(`bare.remove()`);
      return page.ev(`(async()=>{const i=new Image();i.src="data:image/png;base64,${shot.data}";await i.decode();const c=new OffscreenCanvas(i.width,i.height),g=c.getContext("2d");g.drawImage(i,0,0);
        const d=g.getImageData(0,0,i.width,i.height).data,n=d.length/4;let burnt=0,lit=0;for(let k=0;k<d.length;k+=4){if(Math.min(d[k],d[k+1],d[k+2])>=235)burnt++;if(Math.max(d[k],d[k+1],d[k+2])>=40)lit++}return{burnt:100*burnt/n,lit:100*lit/n}})()`);
    };
    const show = m => `brûlé ${m.burnt.toFixed(1)} %, éclairé ${m.lit.toFixed(0)} %`;
    const flag = await levels("silkflag"), net = await levels("physarum"), waves = await levels("youngwaves");
    t.check("niveaux : la soie du drapeau n’est pas brûlée", flag.burnt < 3 && flag.lit > 8, show(flag));
    t.check("niveaux : le réseau Physarum n’est pas brûlé", net.burnt < 5 && net.lit > 8, show(net));
    t.check("niveaux : les ondes remplissent l’image", waves.lit > 40 && waves.burnt < 3, show(waves));
  } finally { await page.close(); }
};

// Engines compile on demand (web/engines.js). Slowed builds make the waits visible and countable.
const slowEngine = (maker, ms) => js => js.replace(new RegExp("export async function " + maker + "\\([^)]*\\) \\{"), m => `${m}\n  (window.__builds ??= []).push("${maker}");await new Promise(r => setTimeout(r, ${ms}));`);
// Waits for a condition instead of a fixed delay: compile times depend on what else the machine does.
const until = async (page, expression, limit = 12000) => {
  const end = Date.now() + limit;
  while (Date.now() < end) { if (await page.ev(expression).catch(() => false)) return true; await wait(100); }
  return false;
};
const choose = (page, look) => page.ev(`looks.value=${JSON.stringify(look)};looks.dispatchEvent(new Event("change"))`);
scenarios.moteurs = async () => {
  const page = await launch({ rewrite: { "mpm.js": slowEngine("makeMpm", 4500), "waves.js": slowEngine("makeWaves", 700), "particles.js": slowEngine("makeTracers", 700) } });
  const look = () => page.ev(`({states:__sillage.solver.engineStates(),ready:__sillage.solver.isReady(__sillage.config),failed:!failure.hidden,notice:engineNotice.hidden?null:engineNotice.textContent,clock:__sillage.simClock,title:sceneTitle.textContent})`);
  try {
    await page.open("", 100, 30000, { warm: false });
    let s = await look();
    t.check("moteurs : Soie s’anime avant que tout soit compilé", !s.failed && s.ready && s.states.mpm !== "ready" && await frameDiffers(page), JSON.stringify(s.states));
    await choose(page, "mpmjelly"); await wait(700);
    s = await look();
    t.check("moteurs : la scène choisie se prépare, l’ancienne bouge encore", !s.ready && s.states.mpm === "preparing" && /Préparation/.test(s.notice ?? "") && s.clock === 0 && await frameDiffers(page), `${s.notice} · horloge ${s.clock}`);
    await choose(page, "silk"); await wait(500);
    s = await look();
    t.check("moteurs : retour en arrière pendant la compilation", s.ready && !s.notice && s.clock > 0 && s.states.mpm === "preparing", `${s.title} · ${s.clock.toFixed(2)} s`);
    await page.ev(`__sillage.solver.prepare({...__sillage.config,mpmEnabled:true})`); await wait(400);
    s = await look();
    t.check("moteurs : le moteur arrivé trop tard ne change pas la scène", s.states.mpm === "ready" && !s.failed && s.clock > 1 && !(await page.ev(`__sillage.config.mpmEnabled`)));
    const keys = ["mpmjelly", "youngwaves", "silk", "swarm", "karman", "turingink", "mpmrayleigh", "chladni", "coral", "smoke"];
    const last = await page.ev(`(async()=>{const keys=${JSON.stringify(keys)}.filter(k=>[...looks.options].some(o=>o.value===k));for(let i=0;i<20;i++){looks.value=keys[(i*7+3)%keys.length];looks.dispatchEvent(new Event("change"));await new Promise(r=>setTimeout(r,i%3*25));}looks.value="chladni";looks.dispatchEvent(new Event("change"));return looks.value;})()`);
    await page.ev(`__sillage.solver.warmUp()`); await wait(900);
    s = await look();
    t.check("moteurs : vingt sélections rapides finissent sur la dernière scène", last === "chladni" && s.ready && !s.failed && !s.notice && s.clock > .2 && await frameDiffers(page), `${s.title} · ${s.clock.toFixed(2)} s`);
    const builds = await page.ev(`__builds`);
    t.check("moteurs : chaque moteur n’est compilé qu’une fois", builds.length === 3 && new Set(builds).size === 3, builds.join(", "));
    t.check("moteurs : tous prêts en arrière-plan, sans erreur", Object.values(s.states).every(v => v === "ready") && !page.errors.length, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

scenarios.moteurs_labo = async () => {
  const page = await launch({ rewrite: { "app.js": js => js.replace("if(!warmed)", "if(false)"), "mpm.js": slowEngine("makeMpm", 600) } });
  try {
    await page.open("", 300, 30000, { warm: false });
    await page.ev(`labToggle.click()`); await until(page, `__sillage.secondary.alive&&__sillage.simClock>.1`);
    let s = await page.ev(`({a:__sillage.solver.engineStates(),b:__sillage.secondary.solver?.engineStates(),ms:__sillage.secondary.openMs})`);
    t.check("moteurs, Labo : la seconde vue ne compile aucun moteur inutile", s.b && Object.values(s.b).every(v => v === "absent"), `ouverture ${s.ms.toFixed(0)} ms`);
    await page.ev(`labToggle.click()`); await wait(300);
    await choose(page, "mpmjelly"); await until(page, `__sillage.config.mpmEnabled&&__sillage.simClock>.1&&__sillage.solver.isReady(__sillage.config)`);
    await page.ev(`labButton.click();mineParam.value="curl";mineParam.dispatchEvent(new Event("change"));mineValue.selectedIndex=mineValue.options.length-1;mineStart.click()`); await wait(300);
    await until(page, `document.body.classList.contains("comparing")&&__sillage.secondary.solver?.engineStates().mpm==="ready"&&__sillage.simClock>.1`);
    s = await page.ev(`({a:__sillage.solver.engineStates(),b:__sillage.secondary.solver?.engineStates(),comparing:document.body.classList.contains("comparing"),clock:__sillage.simClock,failed:!failure.hidden})`);
    t.check("moteurs, Labo : les deux vues attendent leur matière et partent ensemble", s.comparing && !s.failed && s.a.mpm === "ready" && s.b.mpm === "ready" && s.b.swarm === "absent" && s.clock > 0, `horloge ${s.clock.toFixed(2)} s`);
    t.check("moteurs, Labo : aucune erreur", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

scenarios.moteurs_panne = async () => {
  // One shader that does not compile, one resource the device refuses: each engine answers for its own error.
  const page = await launch({ rewrite: { "waves.js": js => js.replace("export async function makeWaves(", "export async function makeWaves(device){device.createShaderModule({code:'fn non('});throw Error('ondes cassées');}\nasync function unusedWaves("),
    "rigids.js": js => js.replace(/export async function makeRigids\([^)]*\) \{/, m => m + "\n  device.createBuffer({ size: 64, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.STORAGE });") } });
  try {
    await page.open();
    const missing = await page.ev(`__sillage.solver.unavailable()`);
    t.check("moteurs en panne : les deux fautifs, et eux seuls", Object.keys(missing).sort().join() === "rigids,waves", JSON.stringify(missing).slice(0, 220));
    await choose(page, "youngwaves"); await wait(900);
    let s = await state(page);
    t.check("moteurs en panne : la scène l’explique sans rester en attente", !s.failed && /ondes/.test(s.notice ?? "") && await page.ev(`__sillage.simClock>0`), s.notice ?? "pas de message");
    await choose(page, "mpmjelly"); await until(page, `__sillage.simClock>.1&&__sillage.solver.isReady(__sillage.config)`);
    s = await state(page);
    const speed = await page.ev(`__sillage.solver.readMpm().then(d=>{let v=0;for(let i=0;i<d.length;i+=16)v+=Math.hypot(d[i+2],d[i+3]);return v*16/d.length})`);
    t.check("moteurs en panne : les autres scènes marchent", !s.failed && !s.notice && speed > .01, `${s.notice ?? "aucun message"} · vitesse moyenne ${speed.toFixed(3)}`);
  } finally { await page.close(); }
};

scenarios.moteurs_perte = async () => {
  const page = await launch({ rewrite: { "mpm.js": slowEngine("makeMpm", 1200), "solver.js": js => js.replace("const context = canvas.getContext(\"webgpu\");", "window.__device = device;\n  const context = canvas.getContext(\"webgpu\");") } });
  try {
    await page.open("", 100, 30000, { warm: false });
    await choose(page, "mpmjelly"); await wait(300);
    const during = await page.ev(`__sillage.solver.engineStates().mpm`);
    await page.ev(`__device.destroy()`); await wait(2500);
    const f = await page.ev(`({text:failure.hidden?"":failure.innerText.slice(0,120),missing:Object.keys(__sillage.solver.unavailable())})`);
    t.check("moteurs : perte de la carte pendant une compilation", during === "preparing" && /carte graphique/i.test(f.text) && !f.missing.length, f.text.replace(/\s+/g, " ") + " " + f.missing.join());
  } finally { await page.close(); }
};

scenarios.gi_et_moulin = async () => {
  const page = await launch();
  try {
    await page.open();
    const cold = await page.ev(`({alloc:__sillage.solver.isGiAllocated(),giMs:__sillage.solver.getGpuTiming().giMs})`);
    t.check("GI paresseuse : aucune allocation tant que désactivée", !cold.alloc && cold.giMs === 0, JSON.stringify(cold));

    await choose(page, "watermill");
    await until(page, `__sillage.config.watermillEnabled&&__sillage.config.giEnabled&&__sillage.solver.isReady(__sillage.config)&&__sillage.simClock>.15`);
    await wait(500);
    let s = await state(page);
    const wmGpu = await page.ev(`({alloc:__sillage.solver.isGiAllocated(),gpu:__sillage.solver.getGpuTiming()})`);
    t.check("Moulin à eau · GI : démarre et s’anime", !s.failed && !s.notice && wmGpu.alloc && await frameDiffers(page), s.notice ?? s.fps);
    t.check("GI : le temps GPU inclut le passe Radiance Sweeping", !wmGpu.gpu.supported || (wmGpu.gpu.giMs > 0.05 && wmGpu.gpu.postMs >= wmGpu.gpu.giMs * 0.9), `gi=${wmGpu.gpu.giMs.toFixed(2)} ms · post=${wmGpu.gpu.postMs.toFixed(2)} ms · total=${wmGpu.gpu.frameMs.toFixed(2)} ms`);

    await choose(page, "giatelier");
    await until(page, `__sillage.config.watermillEnabled&&__sillage.config.watermillMode===1&&__sillage.simClock>.15`);
    await wait(400);
    s = await state(page);
    t.check("Atelier lumière & fumée : démarre et s’anime", !s.failed && !s.notice && await frameDiffers(page), s.notice ?? s.fps);

    // Helper: capture clean canvas and return mean luma [0..255] inside a normalized UV box.
    const boxLuma = async (x0, y0, x1, y1) => {
      await page.ev(`document.head.insertAdjacentHTML("beforeend","<style id=bareGi>body *{visibility:hidden!important}canvas{visibility:visible!important}</style>")`);
      await wait(120);
      const shot = await page.send("Page.captureScreenshot", { format: "png" });
      await page.ev(`document.getElementById("bareGi")?.remove()`);
      return page.ev(`(async()=>{const img=new Image();img.src="data:image/png;base64,${shot.data}";await img.decode();
        const c=new OffscreenCanvas(img.width,img.height),g=c.getContext("2d");g.drawImage(img,0,0);
        const ax=Math.floor(img.width*${x0}),ay=Math.floor(img.height*${y0}),bx=Math.max(ax+1,Math.floor(img.width*${x1})),by=Math.max(ay+1,Math.floor(img.height*${y1}));
        const d=g.getImageData(ax,ay,bx-ax,by-ay).data;let sum=0;for(let i=0;i<d.length;i+=4)sum+=0.2126*d[i]+0.7152*d[i+1]+0.0722*d[i+2];
        return sum/(d.length/4);})()`);
    };

    // Contact shadow & anti-light-leak check: movable lamp on the left, solid cylinder in the center.
    await choose(page, "silk");
    await until(page, `!__sillage.config.watermillEnabled&&__sillage.solver.isReady(__sillage.config)`);
    await page.ev(`if(!__sillage.paused)pause.click()`); await wait(150);
    await page.ev(`(async()=>{const c=__sillage.config;Object.assign(c,{initial:2,auto:false,deposit:0,particles:0,mode:0,bloomEnabled:false,raysEnabled:false,
      obstacle:"cylinder",obstacleX:0.5,obstacleY:0.5,obstacleSize:0.26,obstacleShader:0,
      giEnabled:true,giLamps:3,sunX:0.22,sunY:0.5,giStrength:1.4,giBounce:0,giEmit:0,giDensity:1.0,giBackdrop:1.0});
      await __sillage.solver.prepare(c);__sillage.solver.frame(c,0,true);__sillage.solver.frame(c,1/60,false);await __sillage.solver.ready();})()`);
    const litLuma = await boxLuma(0.28, 0.44, 0.35, 0.56);
    const shadowLuma = await boxLuma(0.65, 0.44, 0.72, 0.56);
    t.check("GI : l’obstacle bloque la lumière sans fuite côté ombre", litLuma > shadowLuma * 1.5 && litLuma - shadowLuma > 35, `éclairé ${litLuma.toFixed(1)} · ombre ${shadowLuma.toFixed(1)}`);

    // Emissive particle injection check: zero ceiling lamps, verify sparse (2k) particles light GI without dropout or whiteout.
    await page.ev(`(async()=>{const c=__sillage.config;Object.assign(c,{obstacle:"none",giEnabled:true,giLamps:0,giStrength:1.3,giBounce:0.4,giEmit:1.0,giDensity:1.0,giBackdrop:1.0,
      particles:0,particleColor:1,particleSize:1.0,particleOpacity:1.0,particleInk:0});
      await __sillage.solver.prepare(c);__sillage.solver.frame(c,0,true);__sillage.solver.frame(c,1/60,false);await __sillage.solver.ready();})()`);
    const darkBase = await boxLuma(0.2, 0.2, 0.8, 0.8);
    await page.ev(`(async()=>{const c=__sillage.config;Object.assign(c,{particles:2000});
      await __sillage.solver.prepare(c);__sillage.solver.frame(c,0,true);for(let i=0;i<3;i++)__sillage.solver.frame(c,1/60,false);await __sillage.solver.ready();})()`);
    const withSparks = await boxLuma(0.2, 0.2, 0.8, 0.8);
    t.check("GI : des milliers de particules émissives éclairent le champ sans saturation", withSparks > darkBase + 20 && withSparks < 245, `sans grains ${darkBase.toFixed(1)} · 2k grains ${withSparks.toFixed(1)}`);
    t.check("GI et moulin : aucune erreur JavaScript ou WebGPU", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

// The workbench (/etabli) is a page of its own: every scene lives, and each tool does its work with a real mouse.
scenarios.etabli = async () => {
  const page = await launch({ width: 1600, height: 1000 }); // 100 px for one metre
  try {
    await page.open("etabli.html", 300);
    const mouse = (type, x, y) => page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    const drag = async (x0, y0, x1, y1, held = 0) => { await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x0, y: y0 }); await mouse("mousePressed", x0, y0); for (let i = 1; i <= 8; i++) { await mouse("mouseMoved", x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8); await wait(16); } await wait(held); await mouse("mouseReleased", x1, y1); await wait(60); };
    const click = (x, y, held) => drag(x, y, x, y, held);
    const lost = await page.ev(`(async()=>{const bad=[];for(const key of Object.keys(__etabli.scenes)){__etabli.open(key);const t=__etabli.world.time;await new Promise(r=>setTimeout(r,900));if(!(__etabli.world.time>t))bad.push(key)}return bad})()`);
    t.check("établi : toutes les scènes tournent", lost.length === 0, lost.join(", "));
    const read = what => page.ev(`(()=>{const w=__etabli.world;return ${what}})()`);
    await page.ev(`__etabli.open("vide");__etabli.choose("place");__etabli.pick("wood","box")`);
    await click(500, 800); await wait(1200);
    t.check("établi : Poser met un bloc, qui se pose au sol", await read(`w.bodies.length===1&&w.bodies[0].y>9.5&&w.bodies[0].y<9.8`), JSON.stringify(await read(`w.bodies.map(b=>[+b.x.toFixed(2),+b.y.toFixed(2)])`)));
    await page.ev(`__etabli.choose("hand")`);
    const y0 = 100 * await read(`w.bodies[0].y`);
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 500, y: y0 }); await mouse("mousePressed", 500, y0); for (let i = 1; i <= 20; i++) { await mouse("mouseMoved", 500 + 10 * i, y0 - 25 * i); await wait(16); } await wait(700);
    t.check("établi : Main porte le bloc", await read(`Math.hypot(w.bodies[0].x-7,w.bodies[0].y-(${y0 / 100}-5))<.6`), JSON.stringify(await read(`[w.bodies[0].x.toFixed(2),w.bodies[0].y.toFixed(2)]`)));
    await mouse("mouseReleased", 700, y0 - 500); await wait(1300);
    await read(`w.add({shape:"mirror",size:[.6,.045],material:"steel",x:3,y:4})`+`&&1`); await click(300, 400);
    const knob = await page.ev(`(()=>{const k=document.querySelector("#marks .knob");return k&&[+k.getAttribute("cx"),+k.getAttribute("cy")]})()`); if (knob) await drag(...knob, 300 + (400 - knob[1]), 400, 500);
    t.check("établi : la poignée ronde tourne un miroir d’un quart de tour", !!knob && await read(`Math.abs(w.bodies.at(-1).body.rotation()-Math.PI/2)<.05`), JSON.stringify(knob)); await read(`(w.remove(w.bodies.at(-1)),1)`);
    await page.ev(`__etabli.choose("place");__etabli.pick("plastic","gear")`); await click(1100, 500); await page.ev(`__etabli.choose("axle")`);
    const [gx, gy] = await read(`[w.bodies.at(-1).x*100,w.bodies.at(-1).y*100]`); await click(gx, gy); await wait(400);
    const held = await read(`Math.hypot(w.bodies.at(-1).vx,w.bodies.at(-1).vy)<.2&&w.links.length===1`), [hx, hy] = await read(`[w.bodies.at(-1).x*100,w.bodies.at(-1).y*100]`); await click(hx, hy); await wait(900);
    const spin = await read(`w.bodies.at(-1).spin`);
    t.check("établi : Axe tient l’engrenage, puis le fait tourner", held && Math.abs(spin - 1.6) < .2, `${spin.toFixed(2)} rad/s`);
    // Each choice of the bar, with its message. The locked axle also survives an undo, which loads the bench again.
    const ways = []; for (const key of ["left", "fixed", "right"]) { await page.ev(`document.querySelector('#axleBar [data-key=${key}]').click()`); await wait(700); ways.push([await read(`w.bodies.at(-1).spin.toFixed(1)`), await page.ev(`document.getElementById("hint").textContent`)]); }
    await page.ev(`document.getElementById("undo").click()`); await wait(400); ways.push([await read(`w.bodies.at(-1).spin.toFixed(1)`), await read(`w.links[0].locked`)]); await page.ev(`document.getElementById("redo").click()`); await wait(300);
    t.check("établi : l’axe tourne à l’envers, se fixe et repart", ways.map(w => Math.abs(w[0]).toFixed(1) === "0.0" ? "0" : w[0]).join() === "-1.6,0,1.6,0" && /antihoraire/.test(ways[0][1]) && /fixe/.test(ways[1][1]) && ways[3][1] === true, ways.map(w => w.join(" ")).join(" | "));
    const shine = async () => page.ev(`(async()=>{await new Promise(r=>requestAnimationFrame(r));const c=document.getElementById("canvas"),o=new OffscreenCanvas(160,100),g=o.getContext("2d");g.drawImage(c,0,0,160,100);const d=g.getImageData(0,0,160,100).data;let s=0;for(let i=0;i<d.length;i+=4)s+=d[i]+d[i+1]+d[i+2];return s/d.length})()`);
    await page.ev(`document.getElementById("light").value=0;document.getElementById("light").dispatchEvent(new Event("change"));__etabli.choose("lamp")`); await wait(200);
    const dark = await shine(); await click(hx, hy); await wait(200); const bright = await shine();
    t.check("établi : Lampe éclaire la scène", bright > dark * 1.3, `${dark.toFixed(0)} → ${bright.toFixed(0)}`);
    await page.ev(`__etabli.choose("chain")`); await drag(300, 250, 700, 300); await wait(900);
    const ends = () => read(`w.chains.list.map(c=>[0,1].map(i=>{const l=w.chains.line(c),p=i?l.at(-1):l[0];return p.map(v=>+v.toFixed(1))}).join(" → ")).join(" | ")`);
    t.check("établi : Chaîne tient à son départ et à son arrivée", await ends() === "3,2.5 → 7,3", await ends());
    await drag(700, 300, 900, 450, 500); await wait(600);
    t.check("établi : la pastille d’arrivée se déplace", await ends() === "3,2.5 → 9,4.5", await ends());
    const long = `w.chains.list[0].length`, was = await read(long);
    await page.ev(`(()=>{const i=document.getElementById("chainLength");i.value=9;i.dispatchEvent(new Event("input"));document.getElementById("chainStart").click()})()`); await wait(1500);
    t.check("établi : la barre règle la longueur et libère le départ", Math.abs(await read(long) - 9) < .06 && await read(`w.chains.list[0].ends[0].free&&w.chains.line(w.chains.list[0])[0][1]>4.6`), `${was.toFixed(1)} → ${(await read(long)).toFixed(1)} m`);
    await click(300, 500); await click(500, 650); await wait(300);
    t.check("établi : deux clics font aussi une chaîne", await read(`w.chains.list.length`) === 2, await ends());
    await page.ev(`__etabli.choose("place");__etabli.pick("water")`); await click(1450, 700, 700); const poured = await read(`w.water.count`);
    await wait(500); await page.ev(`__etabli.choose("erase")`); await drag(1250, 975, 1590, 975, 300); await drag(1590, 960, 1100, 960, 100);
    t.check("établi : l’eau se verse et la Gomme l’enlève", poured > 25 && await read(`w.water.count`) < poured * .5, `${poured} → ${await read(`w.water.count`)} gouttes`);
    const slide = (key, value) => page.ev(`(()=>{const i=document.getElementById("image-${key}");i.value=${value};i.dispatchEvent(new Event("input"))})()`);
    await click(hx, hy, 0); await page.ev(`document.getElementById("imageButton").click();document.getElementById("light").value=2;document.getElementById("light").dispatchEvent(new Event("change"))`); await wait(200);
    const usual = await shine(); await slide("light", 0); await wait(200); const dim = await shine(); await slide("light", 1); await page.ev(`document.getElementById("imageButton").click()`);
    t.check("établi : le panneau Image règle la lumière", dim < usual * .8, `${usual.toFixed(0)} → ${dim.toFixed(0)}`);
    await page.ev(`__etabli.open("vide");__etabli.choose("place");__etabli.pick("dye")`); await page.ev(`document.querySelector('#inks [data-key="3"]').click()`); await click(800, 780, 300); await page.ev(`__etabli.pick("oil")`); await click(1100, 780, 300);
    const inks = await read(`[w.water.oils,w.water.count,w.water.dye.map(d=>d.reduce((s,v)=>s+v,0)|0)]`); t.check("établi : Poser verse l’huile et le colorant choisi", inks[0] > 5 && inks[1] > inks[0] && inks[2][0] > inks[2][2], inks.join(" · "));
    await page.ev(`__etabli.open("vide");__etabli.choose("place");__etabli.pick("steel","burner")`); await click(500, 800); await wait(900);
    await page.ev(`__etabli.pick("steel","pan")`); await click(500, 750); await wait(700); await page.ev(`__etabli.pick("water")`); await click(500, 700, 900); await wait(500);
    const boiled = await read(`(()=>{while(w.time<25&&!w.heat.count)w.step();return w.heat.count})()`);
    await page.ev(`__etabli.choose("lamp")`); await click(424, 950); const off = await read(`w.bodies[0].fire`); await click(424, 950);
    t.check("établi : un feu et une gamelle posés à la souris font bouillir l’eau, et Lampe commande le feu", boiled > 0 && off === 0 && await read(`w.bodies[0].fire`) === 1, `${boiled} en vapeur, ${await read(`w.water.count`)} gouttes`);
    // Undo gives back what the last action took, and redo does it again.
    const press = id => page.ev(`document.getElementById("${id}").click()`), able = id => page.ev(`!document.getElementById("${id}").disabled`), keys = (key, shift) => page.key(key, { keyCode: key.toUpperCase().charCodeAt(0), code: "Key" + key.toUpperCase(), modifiers: 2 + (shift ? 8 : 0) }), size = () => read(`w.bodies.length`);
    await page.ev(`__etabli.open("vide");__etabli.choose("place");__etabli.pick("wood","box")`); await click(300, 700); await click(1350, 700); await wait(1300);
    await page.ev(`__etabli.pick("water")`); await click(800, 500, 500); const some = await read(`w.water.count`); await press("undo"); const none = await read(`w.water.count`);
    await page.ev(`__etabli.choose("erase")`); const waiting = await able("redo"); await click(300, 965, 120); const forgotten = !await able("redo"); const erased = await size(); await press("undo"); const back = await size();
    await keys("z"); const one = await size(); await keys("z", true); const two = await size();
    t.check("établi : Annuler et Rétablir, sur Poser, verser et la Gomme", some > 10 && none === 0 && waiting && forgotten && [erased, back, one, two].join() === "1,2,1,2", [some, none, erased, back, one, two].join(" · "));
    await page.ev(`__etabli.choose("hand")`); await drag(1350, 965, 1100, 500); const thrown = await read(`w.bodies.some(b=>Math.hypot(b.x-13.5,b.y-9.6)<.4)`); await press("undo"); const again = await read(`w.bodies.some(b=>Math.hypot(b.x-13.5,b.y-9.6)<.4)`);
    await press("reset"); const emptied = await size(); await press("undo"); const kept = await size();
    await page.ev(`(()=>{const s=document.getElementById("scene");s.value="bassin";s.dispatchEvent(new Event("change"))})()`); await wait(300); await press("undo"); const home = [await size(), await page.ev(`document.getElementById("scene").value`)];
    t.check("établi : Annuler, sur Main, Recommencer et le choix d’une scène", !thrown && again && emptied === 0 && kept === 2 && home.join() === "2,vide", [thrown, again, emptied, kept, ...home].join(" · "));
    await page.ev(`__etabli.open("loupe");__etabli.choose("hand")`); await wait(300); const [lx, ly] = await read(`(b=>[b.x*100,b.y*100])(w.bodies.find(b=>b.shape==="lens"))`), burning = `w.bodies.find(b=>b.shape==="burner").fire`;
    const early = await read(burning); await drag(lx, ly, lx - 70, ly, 3600);
    t.check("établi : la loupe, tirée à la souris jusqu’au foyer, allume le feu", !early && await read(burning) === 1, `${await read(`w.optics.count`)} segments de lumière`);
    // The name of the lens follows it, and finds the new lens that Undo makes.
    const apart = () => page.ev(`(()=>{const w=__etabli.world,b=w.bodies.find(b=>b.shape==="lens"),r=[...document.querySelectorAll("#labels span")].find(s=>s.textContent==="Loupe").getBoundingClientRect();return [Math.round((r.left+r.right)/2-100*b.x),Math.round(100*b.y-(r.top+r.bottom)/2),Math.round(100*b.x)]})()`);
    const pulled = await apart(); await press("undo"); await wait(200); const undone = await apart(); await press("redo"); await wait(200);
    t.check("établi : le nom suit la loupe, aussi après Annuler", [pulled, undone].every(a => Math.abs(a[0]) < 2 && a[1] > 40 && a[1] < 80) && undone[2] - pulled[2] > 50, [pulled, undone].join(" | "));
    await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: lx - 70, y: ly, deltaX: 0, deltaY: 100 }); await wait(200);
    t.check("établi : la molette incline la loupe", Math.abs(await read(`w.bodies.find(b=>b.shape==="lens").body.rotation()`) - .04) < .03);
    await page.ev(`__etabli.open("miroirs")`); await wait(400); const [mx, my] = await read(`(b=>[b.x*100,b.y*100])(w.bodies.find(b=>b.shape==="mirror"))`); await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mx, y: my });
    const dark_ = await read(burning); for (let i = 0; i < 11; i++) { await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: mx, y: my, deltaX: 0, deltaY: 100 }); await wait(30); } await wait(3600);
    t.check("établi : le miroir, tourné à la molette, envoie la lumière allumer le feu", !dark_ && await read(burning) === 1);
    const before = await read(`w.bodies.length`), until = async what => { for (let i = 0; i < 100 && !await page.ev(what).catch(() => false); i++) await wait(150); };
    await page.ev(`document.getElementById("sillage").click()`); await until(`!!window.__sillage`); const there = await page.ev(`!!window.__sillage`);
    await page.ev(`document.getElementById("etabliLink").click()`); await until(`!!window.__etabli`);
    t.check("établi : aller à Sillage et revenir garde la construction", there && await read(`w.bodies.length`) === before, `${before} objets`);
    // A WebGPU canvas empties as soon as the browser takes its image: the files must show the scene, not black.
    await catchDownloads(page); await page.ev(`__etabli.open("engrenages")`); await wait(600);
    const light = async (tag, from) => page.ev(`(async()=>{const {blob,name}=window.__dl.shift(),e=document.createElement("${tag}"),c=new OffscreenCanvas(32,20),x=c.getContext("2d");e.muted=true;e.src=URL.createObjectURL(blob);${from};x.drawImage(e,0,0,32,20);const d=x.getImageData(0,0,32,20).data;let s=0;for(let i=0;i<d.length;i+=4)s+=d[i]+d[i+1]+d[i+2];return {name,wide:e.naturalWidth||e.videoWidth,long:e.duration||0,light:s/1920}})()`);
    await page.key("p"); await downloaded(page); const shot = await light("img", "await e.decode()");
    await page.key("v"); await wait(2000); await page.key("v"); await downloaded(page); const film = await light("video", `await new Promise((r,j)=>{e.onloadeddata=r;e.onerror=()=>j(Error("vidéo illisible"))});await new Promise(r=>{e.requestVideoFrameCallback(r);e.play()})`);
    t.check("établi : garder une image et une vidéo de la scène", shot.wide === 3200 && shot.light > 20 && film.wide === 1600 && film.light > 20 && film.long > 1 && film.long < 6, `${shot.name} ${shot.wide} px, ${film.name} ${film.wide} px ${film.long.toFixed(1)} s, clarté ${shot.light.toFixed(0)} et ${film.light.toFixed(0)}`);
    t.check("établi : aucune erreur JavaScript ou WebGPU", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
};

const alone = ["soufflerie", "soufflerie_lente", "labo_memoire"];
if (only) {
  for (const [name, run] of Object.entries(scenarios)) {
    if (only.startsWith("=") ? name !== only.slice(1) : !name.includes(only)) continue;
    console.log(`\n— ${name}`);
    try { await run(); } catch (e) { t.check(name + " : exécution", false, e.message); }
  }
  t.done();
} else {
  let passed = 0, total = 0;
  const runOne = name => new Promise(resolve => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "=" + name]);
    let out = "", err = "";
    child.stdout.on("data", d => out += d); child.stderr.on("data", d => err += d);
    child.on("close", () => {
      const ok = (out.match(/^✔/gm) ?? []).length, ko = (out.match(/^✘/gm) ?? []).length;
      // A scenario that dies without a verdict is a failure, never a silent gap.
      const crashed = ok + ko === 0;
      passed += ok; total += ok + ko + (crashed ? 1 : 0);
      console.log(out.replace(/\n+\d+\/\d+ vérifications réussies\s*$/, "") + (crashed ? `\n✘ ${name} : aucun résultat — ${err.trim().split("\n").at(-1)}` : ""));
      resolve();
    });
  });
  const queue = Object.keys(scenarios).filter(name => !alone.includes(name));
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await runOne(queue.shift()); }));
  for (const name of alone) await runOne(name);
  console.log(`\n${passed}/${total} vérifications réussies`);
  process.exitCode = passed === total ? 0 : 1;
}

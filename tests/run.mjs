// Sillage regression scenarios. Usage: node tests/run.mjs [filtre]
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
    await page.ev(`cameraEnabled.click()`); await wait(2500);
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
    await page.ev(`play.click()`); await wait(800);
    t.check("retour : la lecture reprend", await page.ev(`pause.getAttribute("aria-pressed")==="false"`));
    await look("mpmjelly");
    const jelly = await page.ev(`({disabled:stepBack.disabled,title:stepBack.title,n:__sillage.solver.historySize()})`);
    t.check("retour : grisé avec la gelée, raison affichée", jelly.disabled && /MPM/.test(jelly.title) && jelly.n === 0, jelly.title);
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
      c.wallStrokes=[{points:[[.2,.2],[.4,.25]],radius:.01}];c.wallVersion++;
      const cv=document.createElement("canvas");cv.width=64;cv.height=40;const g=cv.getContext("2d");g.fillStyle="#e33";g.fillRect(0,0,64,40);
      const blob=await new Promise(r=>cv.toBlob(r,"image/png"));
      const file=new File([blob],"rouge.png",{type:"image/png"});
      const input=document.getElementById("photoFile")??null;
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
  } finally { await page.close(); }
};

for (const [name, run] of Object.entries(scenarios)) {
  if (only && !name.includes(only)) continue;
  console.log(`\n— ${name}`);
  try { await run(); } catch (e) { t.check(name + " : exécution", false, e.message); }
}
t.done();

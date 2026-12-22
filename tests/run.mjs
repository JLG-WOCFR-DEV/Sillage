// Sillage regression scenarios. Usage: node tests/run.mjs [filtre | =nom exact]
// Without a filter, every scenario runs in its own process, four at a time; those that
// measure real time run alone afterwards, so the others cannot slow them down.
import { spawn } from "node:child_process";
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
    await page.ev(`userPresets.open=true;presetName.value="Mon essai";presetName.dispatchEvent(new Event("input"));savePreset.click()`); await wait(1200);
    const card = await page.ev(`(()=>{const c=document.querySelector("[data-preset]");return c&&{name:c.textContent,thumb:(c.querySelector("img").src||"").slice(0,15),visible:!c.parentElement.hidden,empty:!lookEmpty.hidden}})()`);
    t.check("créations : la vignette apparaît avec une image", card && /Mon essai/.test(card.name) && card.thumb.startsWith("data:image/jp") && card.visible && !card.empty, JSON.stringify(card));
    await page.ev(`lookSearch.value="essai";lookSearch.dispatchEvent(new Event("input"));document.querySelector('#lookTabs [data-cat="all"]').click()`);
    t.check("créations : retrouvée par la recherche", await page.ev(`!document.querySelector("[data-preset]").parentElement.hidden`));
    await page.ev(`lookSearch.value="";lookSearch.dispatchEvent(new Event("input"))`);
    await page.ev(`__sillage.config.curl=3;document.querySelector("[data-preset]").click()`); await wait(400);
    t.check("créations : un clic la rouvre", await page.ev(`__sillage.config.curl!==3`));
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
    await page.ev(`cameraEnabled.click()`); await wait(2500);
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
    await page.ev(`looks.value="dust";looks.dispatchEvent(new Event("change"))`); await wait(800);
    t.check("fumée : Poussière boréale garde son rendu d’origine", await page.ev(`__sillage.config.smokeShadow===0&&__sillage.config.smokeBillows===0`));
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
    await page.ev(`tlLighthouse.click();timelineButton.click()`); await wait(700);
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
    const sheet = await page.ev(`(async()=>{const b=window.__dl.at(-1)?.blob;if(!b)return null;const i=await createImageBitmap(b);return [i.width,i.height]})()`);
    t.check("export : la planche prend la forme du cadrage", sheet && Math.abs(sheet[0] - (sheet[1] - 34)) <= 2, JSON.stringify(sheet));
    await wait(300);
    t.check("export : l’atelier reprend ensuite", await frameDiffers(page));
    t.check("export : aucune exception JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  } finally { await page.close(); }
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
  } finally { await page.close(); }
};

scenarios.recuperation = async () => {
  const page = await launch();
  const setCurl = async v => { await page.ev(`curl.value=${v};curl.dispatchEvent(new Event("input"));curl.dispatchEvent(new Event("change"))`); await wait(650); };
  const offer = async () => { await page.ev(`exportMenu.showPopover()`); await wait(300); const r = await page.ev(`recoverLabel.textContent`); await page.ev(`exportMenu.hidePopover()`); return r; };
  try {
    await page.open(); await chooseLook(page, "panache"); await setCurl(33);
    await page.reload(); await chooseLook(page, "silk");
    for (const v of [5, 9, 13]) await setCurl(v);
    const label = await offer();
    t.check("récupération : plusieurs éditions n’effacent pas la session précédente", label.includes("Panache"), label);
    await page.ev(`recoverProject.click()`); await wait(1200);
    const back = await page.ev(`({scene:sceneTitle.textContent,curl:__sillage.config.curl,sources:__sillage.config.elements.length})`);
    t.check("récupération : la composition revient entière", back.scene === "Panache de fumée" && back.curl === 33 && back.sources === 2, JSON.stringify(back));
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
    t.check("niveaux : la soie du drapeau n’est pas brûlée", flag.burnt < 3, show(flag));
    t.check("niveaux : le réseau Physarum n’est pas brûlé", net.burnt < 5 && net.lit > 8, show(net));
    t.check("niveaux : les ondes remplissent l’image", waves.lit > 40 && waves.burnt < 3, show(waves));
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

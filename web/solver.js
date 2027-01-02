import {makeTracers} from "./particles.js";
import {makeSwarm} from "./swarm.js";
import {makeObstacles, obstaclePlacement} from "./obstacles.js";
import {makePressureSolver} from "./pressure.js";
import {makeStrokeList, makeFlowClock, maxStrokes} from "./strokes.js";
import {makeReactionDiffusion} from "./reaction-diffusion.js";
import {makePhysarum} from "./physarum.js";
import {makeMpm} from "./mpm.js";
import {makePetals} from "./petals.js";
import {makePour} from "./pour.js";
import {makeRigids} from "./rigids.js";
import {makeRibbons} from "./ribbons.js";
import {makeWaves} from "./waves.js";
import {makeLightning} from "./lightning.js";
import {makeAurora} from "./aurora.js";
import {makeSatin} from "./satin.js";
import {makeNematic,drawsCrystal} from "./nematic.js";
import {makeFoam} from "./foam.js";
import {makeBomb} from "./bomb.js";
import {makeInkdrop} from "./inkdrop.js";
import {makeLava} from "./lava.js";
import {makeSumi} from "./sumi.js";
import {makeGlass} from "./glass.js";
import {makeFrost} from "./frost.js";
import {makeFireworks} from "./fireworks.js";
import {makeJellies} from "./jellies.js";
import {makeIcefield} from "./icefield.js";
import {makeLanterns} from "./lanterns.js";
import {makeRadiance} from "./radiance.js";
import {makeWatermill} from "./watermill.js";
import {makeCaustics} from "./caustics.js";
import {withErrorScope, computePercentiles} from "./contracts.js";
import {makeEngineRegistry, inertEngine} from "./engines.js";
import {classifyGpu} from "./bridge.js";

const opticsQuality={eco:{width:320,levels:4,samples:24},standard:{width:640,levels:5,samples:48},ultra:{width:960,levels:6,samples:64}};
export const qualityProfiles = {
  eco: { label:"Éco", ink:[640,400], grid:224, pressure:12, maxPixels:1280, dpr:1, history:48 },
  standard: { label:"Équilibrée", ink:[1280,800], grid:320, pressure:20, maxPixels:2048, dpr:1.5, history:160 },
  ultra: { label:"Ultra", ink:[2048,1280], grid:320, pressure:32, maxPixels:4096, dpr:2, history:320 }
};
export const palettes = {
  mineral:["#03061a","#0b26ad","#00b0f7","#82fcf0","#ffca45","#ff520b","#9e0721","#1a062e"],
  boreal:["#060319","#2b138c","#7d42e3","#61bfff","#57ffc9","#07b092","#06406b","#06143b"],
  ember:["#080212","#420531","#a6072b","#fa260e","#ff820e","#ffde66","#ff853d","#570e29"],
  orchid:["#140d29","#3a1980","#8b46b6","#ff82c0","#ffd8c1","#ffae72","#b84782","#401439"],
  graphite:["#08090d","#262b36","#4b5261","#8994a0","#e7e8e4","#c4bdab","#746e66","#34302d"],
  aero:["#040a18","#0b3b75","#00a3e8","#6cf5ff","#ffde73","#ff6b2b","#d11d53","#160a2e"],
  // The bath bomb colours (Twilight, Sex Bomb, Big Blue, Think Pink, Avobath, Buttercup).
  bathbomb:["#05040b","#3b1f5e","#d84778","#fb8d9b","#e8a5cf","#fdd967","#8cb766","#24afbe"],
  // Bottled inks, for a drop in clear water: night blue, crimson, petrol, violet, vermilion, emerald, magenta, ultramarine.
  inkwell:["#142a63","#b0123c","#07636e","#53249a","#d9481c","#0b7a4b","#b81a7c","#1d4fc4"],
  // Full-saturation hues on black, for the splat look.
  spectrum:["#000000","#3a00ff","#00b3ff","#00ffa8","#d4ff00","#ff9500","#ff0055","#c800ff"],
  // Ink drop: jade, lagoon, ultramarine, violet, magenta, copper and gold.
  orb:["#0f7a4c","#2fe0a0","#3fd6d0","#3a78e0","#6a3fd8","#d24ab8","#e8743a","#f2c46a"],
  tide:["#3fd8ff","#1f8cf0","#2f5ce0","#5a4fe0","#c04fd0","#ff6a5a","#ff9a3c","#ffd166"],
  // Crimson velvet volumetric swarm: obsidian-plum crevices, ruby midtones, peach-rose scatter, ivory highlights.
  crimson:["#12030d","#520724","#a61142","#e22f68","#ff6e94","#ffa17c","#ffd4c0","#fff4ee"],
  // Poured acrylic, red on black.
  lacquer:["#0b060a","#2b0d1b","#5a0c1c","#9c0f20","#cf141f","#f0261d","#ff6a4a","#3a1526"],
  // Metallic paints: slate, bronze, copper, then turquoise and lilac for the veins.
  patina:["#0f1116","#332c30","#62564a","#99684f","#d17e5c","#f0b394","#38829b","#a08ca9"],
  plasma:["#0a0416","#3d1a9c","#8457ff","#b9a2ff","#f6eeff","#ffa6e2","#ff66c8","#4c1470"],
  // Shot silk: blue warp, copper weft.
  silk:["#060814","#0c1a44","#123f86","#1f74b8","#c98a4e","#f0b07a","#c4506a","#2a1036"],
  // Rods between crossed filters: one direction, one colour, and the loop closes.
  crystal:["#070c34","#1530a6","#1583d8","#22c4cc","#7ce3bd","#ffb45e","#e0508a","#3c1468"],
  mercury:["#090b10","#222834","#525e73","#8f9db3","#cfd8e6","#eef3fa","#c2ccd9","#2e3645"],
  magma:["#060103","#2b0408","#7a0e0e","#d6320c","#ff7b14","#ffcf48","#fff3c4","#240709"],
  slime:["#030908","#092922","#12664f","#22b886","#6df2b0","#d8ff99","#f7ffe0","#0a221d"],
  cyanotype:["#04132c","#0a285c","#13428a","#2160b5","#4a89d6","#8bb8ea","#d2e6fa","#f7fbff"]
};
export const scenePalettes = ["mineral","boreal","ember","aero"];

const advectionSchemes = { euler: 0, rk2: 1, maccormack: 2 };

// Bindings match fluid.wgsl. Each entry point receives only resources it uses.
const kernels = {
  diffuseCells:[0,2,3,5],
  diffuseDye:[0,2,5,6,7],
  transferDye:[2,5,6],
  clearSolidVelocity:[0,1,5,7],
  clearSolidDye:[0,2,5,6,7],
  seedDye:[0,5,6,7],
  seedVelocity:[0,5,7],
  predictVelocity:[0,1,5,6,7],
  advectVelocity:[0,1,2,3,4,5,6,7,8],
  diffuseVelocity:[0,1,3,5,7],
  curlField:[0,1,5,7],
  confine:[0,1,3,5,7],
  predictDye:[0,1,2,5,6,7],
  advectDye:[0,1,2,3,4,5,6,7,8],
  predictColour:[0,1,2,4,5,6,7],
  advectColour:[0,1,2,3,4,5,6,7,8],
  seedColour:[0,3,5,6,7],
  cameraFlow:[0,2,3,5,6],
  seedLicNoise:[5],
  ferroHeight:[0,1,2,5,6,7,8],
  seedCombust:[0,5,6,7],
  advectReactCombust:[0,1,2,3,5,6,7,8],
  combustBuoyancy:[0,1,2,5,6,7],
  applyExternalForce:[0,1,5,6,7,9],
  addDust:[2,5,6,9],
  combustLight:[0,2,5,6,7],
  display:[0,1,2,3,4,6,7,9],
  prefilterBloom:[0,2,5,6],
  reduceBloom:[2,5,6],
  expandBloom:[0,2,3,5,6],
  lightMask:[0,2,3,5,6,7],
  scatterRays:[0,3,5,6],
  finishFrame:[0,1,2,3,4,6],
  finishFrameHDR:[0,1,2,3,4,6]
};
const renderTargets = {display:"rgba16float", finishFrame:null, finishFrameHDR:"rgba16float"};

// Renderings of the "display" shader that fit in a pipeline of their own (see fixedMode in fluid.wgsl):
// no overlay, no 2.5D volume.
const showsOverlay = config => !!(config.vectors || config.overlayCurl || config.overlayHeat || config.overlayPressure || config.overlayStreams || config.overlayEddies || config.overlayError);
const isSchlierenMono = config => config.mode===12 && ((config.palette ?? "scene")==="scene" || config.palette==="graphite");
// Views that read as paper or as a chart keep neither halo nor rays, unless an engine draws over them.
export const showsGlow = config => (![3,7,8,9,10].includes(config.mode) && !isSchlierenMono(config)) || !!config.swarm || !!config.rdEnabled || !!config.physarum || !!config.mpmEnabled || !!config.watermillEnabled || !!config.giEnabled || !!config.petalsEnabled || !!config.pourEnabled || !!config.rigidsEnabled || !!config.ribbonsEnabled || !!config.wavesEnabled || !!config.lightningEnabled;
// The swarm, the pour and the waves replace the picture of the fluid, unless something needs it.
export const showsFluid = config => (!config.swarm && !config.pourEnabled && !config.wavesEnabled) || showsOverlay(config)
  || !!config.tunnel || (config.obstacle ?? "none") !== "none" || !!config.wallStrokes?.length
  || !!(config.rdEnabled || config.physarum || config.mpmEnabled || config.watermillEnabled || config.rigidsEnabled || config.ribbonsEnabled || config.lightningEnabled);
// Marbling and thick paint: the comb stirs what lies there, only the brush lays a colour.
export const combsPour = config => !!config.pourEnabled && [1,3].includes(Number(config.pourMode)) && config.tool==="comb";
// Where the brush leaves threads of ink, and where its colour reaches the picture. Measured on every preset: the other
// scenes draw something else, or choose their colours themselves.
export const showsBrushHairs = config => config.mode<=6 && config.mode!==3 && (config.deposit??1)>0 && showsFluid(config)
  && !config.pourEnabled && !config.rdEnabled && !(config.mode===1 && config.neonCurtain) && !(config.mode===5 && config.filmFoam);
export const showsBrushColour = config => config.pourEnabled ? !combsPour(config)
  : showsFluid(config) && (config.mode===11 || (config.mode===10 && !config.paperPrint) || (config.mode===3 && !!config.paperInk) || (config.mode===5 && config.filmFoam===3));
// Ink alone on the canvas: the Couleur view shows the same drawing in the colour of the brush, without losing the scene.
export const canShowBrushColour = config => showsBrushHairs(config) && !config.mpmEnabled && !config.physarum && !config.filmFoam && !config.neonCurtain;
// Is the ink of the fluid on the picture? No when an engine covers it, when the view reads the speed alone, or when nothing pours any.
const showsInk = config => {
  const { mode } = config;
  // The stained glass keeps the ink: it is the dust in its light.
  return showsFluid(config) && !config.rdEnabled && !(drawsScenery(config) && !(mode === 14 && config.causticsSource === 4)) && !(config.lightningEnabled && Number(config.lightningMode) === 1)
    && !(mode === 3 && config.paperInk) && !(mode === 5 && config.filmFoam === 3) && !(mode === 13 && config.licTint >= 3) && !(mode === 16 && config.combLava)
    && poursInk(config);
};
const poursInk = config => (config.deposit ?? 1) > 0 || config.initial !== 2 || !!config.elements?.length || config.mode === 4;
const paintsThick = config => config.mode === 11 && config.impasto >= 1;
const readsAsPaper = config => [3,7,8,9,10].includes(config.mode) || isSchlierenMono(config) || (config.mode === 5 && config.filmFoam === 3);
const drawsBodies = config => !!(config.rdEnabled || config.physarum || config.mpmEnabled || config.watermillEnabled || config.petalsEnabled || config.ribbonsEnabled || config.lightningEnabled
  || (config.particles > 0 && config.particleColor === 0 && config.mode !== 16));
const stirs = config => showsOverlay(config) || !((config.mode === 3 && config.paperInk) || (config.mode === 14 && config.causticsSource === 5) || (config.mpmEnabled && !showsInk(config)));
const heats = config => showsOverlay(config) || showsInk(config) || (poursInk(config) && (!!config.rdEnabled || config.mode === 13 || (config.mode === 5 && config.filmFoam === 3)) && showsFluid(config));
// The jets that move by themselves belong to two openings: the currents of the scene, and the flames.
const hasSources = config => [0,5].includes(config.initial ?? 0) && !config.tunnel && stirs(config);
const only = (...keys) => rule => Object.fromEntries(keys.map(key => [key, rule]));
// When does a setting change the picture? One rule per setting that has no effect somewhere; the panel hides its row there.
// Measured on every preset, each slider pushed to both ends. When in doubt a setting stays.
export const settingRules = {
  phase: c => c.pourEnabled ? !(Number(c.pourMode ?? 0) === 0 && c.pourVariant >= 6 && c.pourVariant <= 10) : !showsFluid(c) || drawsBodies(c)
    || !(drawsScenery(c) || [3,10].includes(c.mode) || (c.mode === 16 && c.combLava !== 1) || paintsThick(c) || isSchlierenMono(c) || (c.mode === 5 && c.filmFoam === 3)),
  colorRate: c => showsInk(c) && !paintsThick(c) && ([0,6,11,14].includes(c.mode) || (c.mode === 1 && !c.neonCurtain) || (c.mode === 4 && c.smokeTint !== 0) || (c.mode === 5 && !c.filmFoam)
    || (c.mode === 13 && c.licTint < 2) || (c.mode === 15 && c.ferroPreset === 3)) && !(c.mode === 14 && c.causticsSource >= 4),
  shading: c => showsInk(c) && !paintsThick(c) && ((c.mode === 0 && !(c.tunnel && c.smokeLines)) || (c.mode === 5 && !c.filmFoam) || c.mode === 11),
  ...only("toneMap", "background")(c => !readsAsPaper(c)),
  film: c => c.filmFoam !== 3,
  filmThickness: c => c.filmFoam !== 3 && c.film > 0,
  ...only("bloom", "threshold", "bloomKnee", "bloomRadius")(c => !!c.bloomEnabled),
  ...only("rays", "rayLength", "rayFalloff", "rayOcclusion")(c => !!c.raysEnabled),
  ...only("giStrength", "giBounce", "giEmit", "giDensity", "giBackdrop")(c => !!c.giEnabled),
  ...only("watermillGravity", "watermillFlow", "watermillGlow", "watermillWheelGlow")(c => !!c.watermillEnabled),
  hdrPeak: c => !!c.hdr,
  ...only("wetness", "granulation")(c => c.mode === 10),
  edgeDarkening: c => c.mode === 10 && !c.paperPrint,
  refraction: c => c.mode === 11 && !paintsThick(c),
  impasto: c => c.mode === 11,
  colourPersistence: c => c.mode === 11 || (c.mode === 10 && !c.paperPrint),
  ...only("curl", "drag", "viscosity")(stirs),
  auto: hasSources,
  flow: c => (!!c.tunnel && showsInk(c)) || (!!c.auto && hasSources(c)),
  ...only("decay", "diffusion")(c => showsOverlay(c) || showsInk(c)),
  buoyancy: heats,
  cooling: c => heats(c) && (c.buoyancy !== 0 || !!c.lightningEnabled || (c.mode === 16 && !c.combLava)),
  inflow: c => !!c.tunnel,
  obstacleSize: c => (c.obstacle ?? "none") !== "none" || !!c.rigidsEnabled,
  obstacleAngle: c => !["none","cylinder"].includes(c.obstacle ?? "none"),
  ...only("particleSize", "trail", "particleOpacity")(c => c.particles > 0),
  particleInk: c => c.particles > 0 && c.particleColor !== 4 && !(c.mode === 16 && !c.combLava),
  swarmStarSize: c => c.swarmShape !== "text",
  swarmShapeParam: c => ["torus","knot","galaxy","rose"].includes(c.swarmShape),
  ...only("smokeShadow", "smokeDensity", "smokeBillows", "smokeTint")(c => c.smokeVolumetric !== false),
  ...only("pourSilicone", "pourTension")(c => Number(c.pourMode ?? 0) === 0),
  pourMica: c => [0,3].includes(Number(c.pourMode ?? 0)),
  pourBubbles: c => Number(c.pourMode ?? 0) >= 2,
  pourSpin: c => Number(c.pourMode ?? 0) <= 1,
  ...only("pourTiltX", "pourTiltY")(c => Number(c.pourMode ?? 0) !== 2),
  brushHairs: c => showsBrushHairs(c)
};
// The six scenes drawn by a view of the fluid (stained glass, frost, jellyfish, fireworks, lanterns, ice field).
export const drawsScenery = config => (config.mode===14 && config.causticsSource>=4) || (config.mode===16 && config.combLava>=2) || (config.mode===1 && config.neonCurtain===2);
const plainRendering = config => !showsOverlay(config) && !config.overlayWalls && !config.volume25d;

// config: the scene about to be shown; what it needs compiles first. onEngine(name, state): an optional engine changed state.
export async function makeSolver(canvas, onError, { config: opening = null, onEngine = () => {}, onLost = null } = {}) {
  if (!navigator.gpu) throw Error("WebGPU est indisponible. Ouvrez la démo sur localhost ou HTTPS avec un navigateur compatible.");
  // Loads while the graphics card answers. In a task of its own: Chrome aborts requests made in the same task
  // as the studio's setup (it fills dozens of pictures from data URLs). Asked once more below if that failed.
  const loadShader = () => fetch("./fluid.wgsl").then(response => response.ok ? response.text() : null).catch(() => null);
  const source = new Promise(resolve => setTimeout(resolve)).then(loadShader);
  const adapter = await navigator.gpu.requestAdapter({powerPreference: "high-performance"});
  if (!adapter) throw Error("Aucun adaptateur WebGPU disponible. Vérifiez l’accélération graphique du navigateur.");
  const adapterClass = classifyGpu({
    vendor: adapter.info?.vendor || "",
    architecture: adapter.info?.architecture || "",
    device: adapter.info?.device || "",
    description: adapter.info?.description || "",
    isFallback: !!adapter.isFallbackAdapter
  });
  const defaultQuality = ((canvas.clientWidth || canvas.width) < 600 || ["software", "integrated", "mobile"].includes(adapterClass.tier)) ? "eco" : "standard";
  const hasTimestamps = adapter.features.has("timestamp-query");
  const device = await adapter.requestDevice(hasTimestamps ? { requiredFeatures: ["timestamp-query"] } : undefined);
  // A solver released on purpose (the Lab's second view) must not look like a crash.
  let released = false, lost = false;
  device.addEventListener("uncapturederror", event => { if (!released && !lost) onError(event.error.message); });
  device.lost.then(info => {
    lost = true;
    if (released) return;
    const detail = info.message ? " " + info.message : "";
    const msg = "Périphérique graphique perdu." + detail;
    if (onLost) onLost({ reason: info.reason || "unknown", message: info.message || "", fullMessage: msg });
    else onError(msg);
  });
  const context = canvas.getContext("webgpu");
  const format = navigator.gpu.getPreferredCanvasFormat();
  // COPY_SRC lets readGround() look at a few output pixels without stalling the page.
  const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC;
  context.configure({device, format, usage, alphaMode:"premultiplied"});
  let outputHDR = false;
  // Extended range output: values above 1 reach HDR displays instead of clipping.
  function configureOutput(hdr) {
    if (hdr === outputHDR) return;
    try {
      context.configure(hdr ? {device, format:"rgba16float", usage, alphaMode:"premultiplied", toneMapping:{mode:"extended"}}
                            : {device, format, usage, alphaMode:"premultiplied"});
      outputHDR = hdr;
    } catch { context.configure({device, format, usage, alphaMode:"premultiplied"}); outputHDR = false; }
  }
  const code = await source ?? await loadShader();
  if (code === null) throw Error("Chargement du solveur impossible.");
  const shader = device.createShaderModule({code});
  const pipelines = {}, slots = {...kernels};
  // "display" alone or "display:<mode>" for a single rendering.
  const buildPipeline = async name => {
    const [entryPoint, mode] = name.split(":");
    slots[name] = kernels[entryPoint];
    pipelines[name] = entryPoint in renderTargets
      ? await device.createRenderPipelineAsync({label:name,layout:"auto",vertex:{module:shader,entryPoint:"vertex"},
          fragment:{module:shader,entryPoint:entryPoint==="finishFrameHDR"?"finishFrame":entryPoint,targets:[{format:renderTargets[entryPoint]??format}],
            ...(mode === undefined ? {} : {constants:{fixedMode:Number(mode)}})},primitive:{topology:"triangle-list"}})
      : await device.createComputePipelineAsync({label:name,layout:"auto",compute:{module:shader,entryPoint:name}});
  };
  const building = new Map();
  const pipelineReady = name => {
    if (!building.has(name)) building.set(name, buildPipeline(name));
    return building.get(name);
  };
  // The pipeline that draws this configuration today, or null while none is compiled.
  const displayFor = config => pipelines.display ? "display" : plainRendering(config) && pipelines["display:" + config.mode] ? "display:" + config.mode : null;
  // Asks for the quickest one: the single rendering when that is enough, the full shader otherwise.
  const prepareDisplay = config => displayFor(config) ? Promise.resolve() : pipelineReady(plainRendering(config) ? "display:" + config.mode : "display");

  // Optional engines, compiled on demand; until then, and for good if one fails, an inert stand-in.
  let tracers = inertEngine, swarm = inertEngine, rd = inertEngine, physarum = inertEngine, mpm = inertEngine, petals = inertEngine,
    pour = inertEngine, rigids = inertEngine, ribbons = inertEngine, waves = inertEngine, lightning = inertEngine, aurora = inertEngine, satin = inertEngine, nematic = inertEngine, foam = inertEngine, bomb = inertEngine, inkdrop = inertEngine, lava = inertEngine, sumi = inertEngine, glass = inertEngine, frost = inertEngine, fireworks = inertEngine, jellies = inertEngine, icefield = inertEngine, lanterns = inertEngine, radiance = inertEngine, watermill = inertEngine, caustics = inertEngine;
  const install = {
    tracers: e => tracers = e, swarm: e => swarm = e, rd: e => rd = e, physarum: e => physarum = e, mpm: e => mpm = e, petals: e => petals = e,
    pour: e => pour = e, rigids: e => rigids = e, ribbons: e => ribbons = e, waves: e => waves = e, lightning: e => lightning = e, aurora: e => aurora = e, satin: e => satin = e, nematic: e => nematic = e, foam: e => foam = e, bomb: e => bomb = e, inkdrop: e => inkdrop = e, lava: e => lava = e, sumi: e => sumi = e, glass: e => glass = e, frost: e => frost = e, fireworks: e => fireworks = e, jellies: e => jellies = e, icefield: e => icefield = e, lanterns: e => lanterns = e, radiance: e => radiance = e, watermill: e => watermill = e, caustics: e => caustics = e
  };
  const engines = makeEngineRegistry(device, {
    tracers: d => makeTracers(d,"rgba16float"),
    swarm: d => makeSwarm(d,"rgba16float"),
    rd: d => makeReactionDiffusion(d,"rgba16float"),
    physarum: d => makePhysarum(d,"rgba16float"),
    mpm: d => makeMpm(d,"rgba16float"),
    petals: d => makePetals(d,"rgba16float"),
    pour: d => makePour(d,"rgba16float"),
    rigids: d => makeRigids(d,"rgba16float"),
    ribbons: d => makeRibbons(d,"rgba16float"),
    waves: d => makeWaves(d,"rgba16float"),
    lightning: d => makeLightning(d,"rgba16float"),
    aurora: d => makeAurora(d,"rgba16float"),
    satin: d => makeSatin(d,"rgba16float"),
    nematic: d => makeNematic(d,"rgba16float"),
    foam: d => makeFoam(d,"rgba16float"),
    bomb: d => makeBomb(d),
    inkdrop: d => makeInkdrop(d,"rgba16float"),
    lava: d => makeLava(d,"rgba16float"),
    sumi: d => makeSumi(d,"rgba16float"),
    glass: d => makeGlass(d,"rgba16float"),
    frost: d => makeFrost(d,"rgba16float"),
    fireworks: d => makeFireworks(d,"rgba16float"),
    jellies: d => makeJellies(d,"rgba16float"),
    icefield: d => makeIcefield(d,"rgba16float"),
    lanterns: d => makeLanterns(d,"rgba16float"),
    radiance: d => makeRadiance(d),
    watermill: d => makeWatermill(d,"rgba16float"),
    caustics: d => makeCaustics(d)
  }, {
    install: (name, engine) => install[name](engine),
    isGone: () => released || lost,
    onChange(name, state, error) {
      if (state === "failed") console.warn("Sillage · " + name + " indisponible :", error);
      onEngine(name, state);
    }
  });
  const isReady = config => !!displayFor(config) && !engines.missing(config).length;
  const prepare = config => Promise.all([prepareDisplay(config), engines.prepare(config)]).then(() => {});
  // The rest, in the background, once the first image is out.
  // Passing { engines: false } skips pre-compiling the optional engines (compiled on demand instead).
  // Every caller waits for the same warm-up, also the one that comes while it runs.
  let enginesWarming = null;
  const warmUp = ({ engines: warmEngines = true } = {}) => {
    const tasks = [pipelineReady("display")];
    if (warmEngines) tasks.push(enginesWarming ??= engines.warmUp({ lazy: false }));
    return Promise.all(tasks).then(() => {}, error => { if (!released && !lost) onError(error.message); });
  };

  // The core compiles in parallel under one validation scope: nothing else uses the device yet, except
  // engines the opening scene asks for, whose own scopes open and close in between.
  if (opening) engines.prepare(opening);
  const core = await withErrorScope(device, "validation", () => Promise.all([
    makeObstacles(device), makePressureSolver(device),
    opening ? prepareDisplay(opening) : pipelineReady("display"),
    ...Object.keys(kernels).filter(name => name !== "display").map(pipelineReady)
  ]));
  if (core.error) {
    const messages = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
    throw messages.length ? Error(messages.map(m => m.lineNum + " · " + m.message).join("\n")) : Error(core.error.message || String(core.error));
  }
  const [obstacles, pressureSolver] = core.value;

  // Hardware GPU timestamp-query instrumentation (6 timestamps: pre-pressure, pressure, post-pressure/dye).
  let querySet = null, resolveBuf = null, readBuf = null, readPending = false;
  // Six measured ranges: pre-pressure, pressure, post-pressure (simulation), scene render,
  // 2D global illumination (when active), and post-processing (halo, rays, final pass).
  // totalMs keeps its meaning (simulation incl. pressure); postMs includes GI, halo, rays and finish;
  // frameMs adds rendering so the readout covers every GPU pass of a frame.
  const gpuTiming = { supported: hasTimestamps, simMs: 0, pressureMs: 0, totalMs: 0, renderMs: 0, giMs: 0, postMs: 0, frameMs: 0, samples: 0, droppedQueries: 0 };
  const rawGpuRing = [];
  const MAX_RAW_GPU = 240;
  if (hasTimestamps) {
    querySet = device.createQuerySet({ type: "timestamp", count: 14 });
    resolveBuf = device.createBuffer({ size: 14 * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    readBuf = device.createBuffer({ size: 14 * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  }

  const resources = {
    settings:{buffer:device.createBuffer({size:640, usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})},
    strokes:{buffer:device.createBuffer({label:"gestes et éléments",size:maxStrokes*64, usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST})},
    // The same two for the velocity, whose steps are not those of the image (see makeFlowClock).
    flowSettings:{buffer:device.createBuffer({size:640, usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})},
    flowStrokes:{buffer:device.createBuffer({label:"gestes pour la vitesse",size:maxStrokes*64, usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST})},
    sampler:device.createSampler({minFilter:"linear",magFilter:"linear"})
  };
  const textures = {};
  function allocate(name,size) {
    textures[name]=device.createTexture({label:name,size,format:"rgba16float",
      usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST});
    resources[name]=textures[name].createView();
  }
  let grid;
  allocate("empty",[1,1]);
  const groups = new Map();
  function bindings(kernel, fields) {
    const ids = [fields.flow?"flowSettings":"settings",fields.v,fields.d,fields.a,fields.p,fields.out,"sampler","solid",fields.flow?"flowStrokes":"strokes",fields.x ?? "empty"];
    const key = kernel + "/" + slots[kernel].map(i=>ids[i]).join("/");
    if (!groups.has(key)) {
      groups.set(key,device.createBindGroup({layout:pipelines[kernel].getBindGroupLayout(0),
        entries:slots[kernel].map(binding=>({binding,resource:resources[ids[binding]]}))}));
    }
    return groups.get(key);
  }
  const uniform = new Float32Array(160);
  const strokeList = makeStrokeList(), flowStrokes = makeStrokeList(), flowUniform = new Float32Array(160);
  let flowClock = makeFlowClock();
  // Transported colour (c0/c1), an optional photo and the camera flow live beside the ink.
  let colourIdx = 0, colourReady = false, photoPending = false, photoSource = null;
  let cameraFrame = null, cameraIdx = 0, cameraFresh = false;
  let licReady = false;
  let combIdx = 0, combReady = false;
  const camSize = [320,200];
  function ensureColour(size) {
    if (colourReady && textures.c0.width === size[0] && textures.c0.height === size[1]) return false;
    for (const name of ["c0","c1"]) { textures[name]?.destroy(); allocate(name,size); }
    groups.clear(); colourReady = true; colourIdx = 0;
    return true;
  }
  function ensureCombustion(size) {
    if (combReady && textures.comb0.width === size[0] && textures.comb0.height === size[1]) return false;
    for (const name of ["comb0","comb1"]) { textures[name]?.destroy(); allocate(name,size); }
    if (!textures.combShadow) allocate("combShadow",[320,200]);
    groups.clear(); combReady = true; combIdx = 0;
    return true;
  }
  function setPhoto(source) {
    photoSource = source;
    if (!source) { photoPending = false; return; }
    // Crop to the 16:10 domain so the picture is not stretched.
    const crop = document.createElement("canvas"); crop.width = 1280; crop.height = 800;
    const w = source.width || source.videoWidth, h = source.height || source.videoHeight;
    const scale = Math.max(1280 / w, 800 / h);
    crop.getContext("2d").drawImage(source, (1280 - w * scale) / 2, (800 - h * scale) / 2, w * scale, h * scale);
    if (!textures.photo) { allocate("photo",[1280,800]); groups.clear(); }
    device.queue.copyExternalImageToTexture({source:crop}, {texture:textures.photo}, [1280,800]);
    photoPending = true;
  }
  function setCamera(frame) {
    cameraFrame = frame;
    if (!frame) { cameraFresh = false; return; }
    for (const name of ["cam0","cam1","camFlow"]) if (!textures[name]) { allocate(name,camSize); groups.clear(); }
    cameraIdx = 1 - cameraIdx;
    device.queue.copyExternalImageToTexture({source:frame}, {texture:textures["cam"+cameraIdx]}, camSize);
    cameraFresh = true;
  }
  let profile, inkWidth, lastColors, lastTunnel = false, lastInflow = 70, lastSolidActive = false;
  function fitTexture(name,size){
    const previous=textures[name];
    if(previous?.width===size[0] && previous.height===size[1])return;
    if(previous){previous.destroy();groups.clear();}
    allocate(name,size);
  }
  function writePalette(colors) {
    if(colors===lastColors) return;
    colors.forEach((hex,i)=>{
      const rgb=parseInt(hex.slice(1),16);
      uniform.set([(rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255,0],24+i*4);
    });
    lastColors=colors;
  }
  let ink = 0, time = 0, diffusionClock=0, currentVelocity="v0", projectedDt=0;
  // True while ink, velocity and pressure are exactly zero everywhere: the scene started empty and nothing
  // has touched the fluid since. Solving it would write the same zeros again, so frame() skips the work.
  let fluidStill = false;

  // Step back: GPU copies of the whole state (ink, colour, velocity, pressure and what each engine in use
  // hands over) taken before simulated steps, as many as fit in the budget.
  const history=[], historyPool=[];
  // MiB of copies per profile, halved on phones and small-memory machines
  // where the same GPU memory is shared with the system.
  const lightDevice=(navigator.deviceMemory??8)<=4 || matchMedia("(pointer: coarse)").matches;
  const historyBudget=()=>(profile?.history??160)*2**20*(lightDevice?.5:1);
  function historyFields(){
    const fields={ink:"d"+ink,velocity:currentVelocity,pressure:"p0"};
    if(colourReady)fields.colour="c"+colourIdx;
    if(combReady)fields.comb="comb"+combIdx;
    return fields;
  }
  // An engine in use answers keep() with {gpu, memo}: its buffers ([buffer, bytes] for the part in use) and
  // textures, then the numbers that recall(memo) puts back. An idle or absent one answers null.
  const enginesKept=()=>Object.entries({tracers,swarm,rd,physarum,mpm,watermill,petals,pour,rigids,ribbons,waves,lightning,aurora,satin,nematic,foam,bomb,inkdrop,lava,sumi,glass,frost,fireworks,jellies,icefield,lanterns})
    .map(([name,engine])=>({name,engine,kept:engine.keep()})).filter(({kept})=>kept);
  // Everything to copy, as {name, source, bytes}: a missing texture means that there is nothing to keep yet.
  const keepState=(running=enginesKept())=>[
    ...Object.entries(historyFields()).map(([name,field])=>[name,textures[field]]),
    ...running.flatMap(({name,kept})=>kept.gpu.map((part,i)=>[name+i,...[part].flat()]))
  ].map(([name,source,bytes])=>({name,source,bytes:bytes??source?.size??(source?source.width*source.height*source.depthOrArrayLayers*(source.format==="r32float"?4:8):0)}));
  const keyOf=state=>state.map(({name,source,bytes})=>name+(source.width?source.width+"x"+source.height:bytes)).join("|");
  const canKeep=()=>!!profile&&!!grid&&Object.values(historyFields()).every(name=>textures[name]);
  const presentKey=()=>canKeep()?keyOf(keepState()):null;
  const entryBytes=state=>state.reduce((sum,{bytes})=>sum+bytes,pressureSolver.guess()?.size??0);
  function dropEntry(entry){for(const copy of Object.values(entry.copies))copy.destroy();entry.guess?.destroy();}
  const transfer=(encoder,source,target,bytes)=>source.width
    ?encoder.copyTextureToTexture({texture:source},{texture:target},[source.width,source.height,source.depthOrArrayLayers])
    :encoder.copyBufferToBuffer(source,0,target,0,bytes);
  const spareBuffer=(label,size)=>device.createBuffer({label,size,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
  // Copies the present state into entry. The pressure solver starts from its last answer: that belongs to the state too.
  function fill(entry,meta,running=enginesKept()){
    const encoder=device.createCommandEncoder(),guess=pressureSolver.guess(),state=keepState(running);
    for(const {name,source,bytes} of state){
      entry.copies[name]??=source.width
        ?device.createTexture({label:"copie "+name,size:[source.width,source.height,source.depthOrArrayLayers],dimension:source.dimension,format:source.format,usage:GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST})
        :spareBuffer("copie "+name,bytes);
      transfer(encoder,source,entry.copies[name],bytes);
    }
    if(guess)transfer(encoder,guess,entry.guess??=spareBuffer("copie pression",guess.size),guess.size);
    device.queue.submit([encoder.finish()]);
    Object.assign(entry,{time,diffusionClock,flow:flowClock.left(),memos:running.map(({kept})=>kept.memo),meta,bytes:entryBytes(state)});
  }
  function putBack(entry){
    const encoder=device.createCommandEncoder(),running=enginesKept();
    for(const {name,source,bytes} of keepState(running))transfer(encoder,entry.copies[name],source,bytes);
    if(entry.guess)transfer(encoder,entry.guess,pressureSolver.guess(),entry.guess.size);
    device.queue.submit([encoder.finish()]);
    running.forEach(({engine},i)=>engine.recall(entry.memos[i]));
    time=entry.time;diffusionClock=entry.diffusionClock;fluidStill=false;flowClock.reset(entry.flow);
    return entry.meta;
  }
  function clearHistory(){for(const entry of [...history,...historyPool])dropEntry(entry);history.length=0;historyPool.length=0;}
  function snapshot(meta={},{force=false}={}){
    if(!canKeep())return false;
    const running=enginesKept();
    // Skip automatic snapshots when the fluid is at rest and no optional engine is running.
    if(!force && fluidStill && !running.length)return false;
    const state=keepState(running),key=keyOf(state);
    if(history.length && history.at(-1).key!==key)clearHistory();
    // History and its spare entries share one budget; a frame too large for it is not kept at all.
    const capacity=Math.min(90,Math.floor(historyBudget()/entryBytes(state)));
    if(capacity<1){clearHistory();return false;}
    while(history.length+historyPool.length>capacity){const spare=historyPool.pop()??history.shift();dropEntry(spare);}
    let entry=history.length>=capacity?history.shift():historyPool.pop();
    if(entry && entry.key!==key){dropEntry(entry);entry=null;}
    fill(entry??={key,copies:{}},meta,running);
    history.push(entry);
    return true;
  }
  // Puts back the most recent copy and returns its metadata, or null.
  function stepBack(){
    const entry=history.pop();
    if(!entry)return null;
    if(presentKey()!==entry.key){clearHistory();dropEntry(entry);return null;}
    historyPool.push(entry);
    return putBack(entry);
  }

  // Named copies of the same state: "bookmark" for the timeline, "trial" and "scene" for aside().
  const copies={};
  function clearBookmark(slot="bookmark"){if(copies[slot]){dropEntry(copies[slot]);delete copies[slot];}}
  // A copy only fits the engines and sizes it was taken with. It waits for them to come back.
  const fits=entry=>!!entry&&entry.key===presentKey();
  function saveBookmark(meta={},slot="bookmark"){
    if(!canKeep())return false;
    const key=presentKey();
    if(copies[slot]?.key!==key)clearBookmark(slot);
    fill(copies[slot]??={key,copies:{}},meta);
    return true;
  }
  function restoreBookmark(slot="bookmark"){
    return fits(copies[slot])?putBack(copies[slot]):null;
  }
  // Runs work(), which may draw and, with moves, simulate other settings: the scene is then as it was.
  // The caller draws the scene again before the browser shows the image, and clears the "scene" copy when done.
  function aside(work,moves=false){
    if(moves&&!saveBookmark({},"scene"))return;
    const kept={flowClock,projectedDt,fluidStill,cameraFresh,groundAsk};
    flowClock=makeFlowClock();cameraFresh=false;groundAsk=null;
    try{work();}
    finally{
      if(moves)restoreBookmark("scene");
      ({flowClock,projectedDt,fluidStill,cameraFresh,groundAsk}=kept);
    }
  }

  // render:false advances the simulation without drawing (extra catch-up steps of the wind tunnel).
  // A configuration that is not ready (see isReady) is drawn without its missing engines, which start compiling.
  function frame(config, dt, reset, { render = true, playEffect } = {}) {
    if (released || lost) return;
    if (!isReady(config)) prepare(config).catch(error => { if (!released && !lost) onError(error.message); });
    const quality=config.quality ?? defaultQuality;
    const nextProfile=qualityProfiles[quality];
    const optical=opticsQuality[quality];
    const schlierenMono=isSchlierenMono(config);
    const artistic=showsGlow(config);
    configureOutput(!!config.hdr);
    const colourActive=config.mode===10 || config.mode===11;
    const bloom=artistic && config.bloomEnabled!==false ? config.bloom??1 : 0;
    const rays=artistic && !config.swarm && config.raysEnabled!==false ? config.rays??0 : 0;
    const inkSize=config.inkSize ?? nextProfile.ink;
    let replaced=[];
    const copyInk=!!profile && inkWidth!==inkSize[0] && !reset;
    if(inkWidth!==inkSize[0]) {
      if(profile) {
        replaced=[textures.d0,textures.d1,textures.predict];
        resources.previousInk=resources["d"+ink];
        if(colourReady){
          // Keep the colour textures alive until the transfer below has run.
          textures.keepC0=textures.c0;textures.keepC1=textures.c1;delete textures.c0;delete textures.c1;
          replaced.push(textures.keepC0,textures.keepC1);
          resources.previousColour=resources["c"+colourIdx];colourReady=false;
        }
      }
      for(const name of ["d0","d1","predict"]) allocate(name,inkSize);
      groups.clear();
      inkWidth=inkSize[0];
    }
    profile=nextProfile;
    const gridWidth=config.grid || nextProfile.grid || 320;
    const gridChanged=grid?.[0]!==gridWidth;
    const copyVelocity=gridChanged && !!grid && !reset;
    if(gridChanged){
      if(copyVelocity)resources.previousVelocity=resources[currentVelocity];
      grid=[gridWidth,gridWidth*5/8];
      for(const name of ["v0","v1","v2","v3","p0","curl"]){
        if(textures[name])replaced.push(textures[name]);
        allocate(name,grid);
      }
      groups.clear();
      pressureSolver.invalidateCache();
    }

    // Sync solid SDF texture (cylinder / airfoil / text / painted walls).
    const solidInfo = obstacles.sync(grid, config);
    if (resources.solid !== solidInfo.view) {
      resources.solid = solidInfo.view;
      groups.clear();
    }
    const solidActive = solidInfo.active;
    const solidChanged = solidInfo.changed;
    const tunnel = !!config.tunnel;
    const inflow = config.inflow ?? 70;
    const viscosity = config.viscosity ?? 0;
    const schemeId = advectionSchemes[config.advectionScheme ?? "euler"] ?? 0;
    const place = obstaclePlacement(config);
    const obsType = place.id, obsX = place.cx, obsY = place.cy, obsSize = place.size, obsAngleRad = place.angle;
    const smokeRake = config.smokeRake === false ? 0 : 1 + (config.smokeLines ?? 0);
    const solverMode = config.pressureSolver ?? "jacobi";
    const retention = config.retention ?? 1;
    lastTunnel = tunnel; lastInflow = inflow; lastSolidActive = solidActive;
    if (solidChanged) solidVersion++;

    pressureSolver.prepareFrame(grid, tunnel, inflow, retention, solverMode, solidChanged);

    time = reset ? 0 : time + dt;
    uniform.set([dt,time,config.curl,config.radius/100,...config.brush,config.scene,config.mode,+config.auto,+config.drawing]);
    uniform.set(config.brushStart ?? config.brush.slice(0,2),12);
    uniform[14]=(config.phase ?? 0)/360;
    uniform[15]=canvas.width/canvas.height;
    uniform.set([config.saturation??1,config.exposure??1,bloom,Number((config.palette ?? "scene")!=="scene")],16);
    uniform.set([config.decay??0.065,config.flow??1,config.force??1,config.deposit??1],20);
    const colors=config.colors ?? palettes[scenePalettes[config.scene] ?? "mineral"];
    writePalette(colors);
    uniform.set([config.initial??0,config.diffusion??0,config.buoyancy??(config.scene===2?37:0),config.cooling??.65],56);
    uniform.set([config.drag??.15,retention,rays,config.shading===false?0:1],60);
    const bg=parseInt((config.background??"#020308").slice(1),16);
    uniform.set([(bg>>16)/255,((bg>>8)&255)/255,(bg&255)/255,config.transparent?1:0],64);
    const seedAngle=(config.seedAngle??0)*Math.PI/180;
    uniform.set([Math.cos(seedAngle),Math.sin(seedAngle),config.impasto??0,config.brushHairs??1],68);
    uniform.set([(config.vectors?1:0)|(config.overlayWalls?2:0)|(config.overlayCurl?4:0)|(config.overlayHeat?8:0)|(config.overlayPressure?16:0)|(config.overlayStreams?32:0)|(config.overlayEddies?64:0)|(config.overlayError?128:0),config.transport===false?0:1,config.threshold??.50,config.colorRate??0],100);
    uniform.set([config.cellDiffusion??.4,config.implicit?1:0,config.film??0,config.filmThickness??480],104);
    uniform.set([config.phaseR??.31,config.phaseG??.52,config.phaseB??.57,config.selfAdvection===false?0:1],108);
    uniform.set([config.bloomKnee??.55,config.bloomRadius??.78,config.rayLength??.72,config.rayFalloff??1.25],112);
    uniform.set([config.sunX??.50,config.sunY??.27,config.rayOcclusion??1,optical.samples],116);
    uniform.set([tunnel?1:0, inflow, viscosity, schemeId], 120);
    uniform.set([obsType, obsX, obsY, obsSize], 124);
    let causticsTex = "empty";
    let causticsIsCam = false;
    if (config.mode === 14) {
      const cSrc = config.causticsSource ?? 0;
      const hasPhoto = !!photoSource && !!textures.photo;
      const hasCam = !!cameraFrame && !!textures["cam" + cameraIdx];
      if (cSrc === 0) {
        if (hasPhoto) causticsTex = "photo";
        else if (hasCam) { causticsTex = "cam" + cameraIdx; causticsIsCam = true; }
      } else if (cSrc === 1 && hasPhoto) {
        causticsTex = "photo";
      } else if (cSrc === 2 && hasCam) {
        causticsTex = "cam" + cameraIdx; causticsIsCam = true;
      }
    }
    let extraFlag = 0;
    if (config.mode === 12 && (config.schlierenSource ?? 0) >= 1) extraFlag |= 1;
    if (config.mode === 14 && causticsIsCam) extraFlag |= 2;
    const burning = config.mode === 16 && !config.combLava; // lava.js, fireworks.js and lanterns.js do not need the flames
    if (burning) extraFlag |= 4;
    if (schlierenMono) extraFlag |= 8;
    if (config.mode === 13 && config.licAnimate !== false) extraFlag |= 16;
    if (config.mode === 14 && causticsTex !== "empty") extraFlag |= 32;
    if (tunnel || config.mpmEnabled) extraFlag |= 64;
    extraFlag |= ((Math.trunc(config.obstacleShader ?? 0) & 7) << 7);
    extraFlag |= ((Math.trunc(config.wallPhysics ?? 0) & 7) << 10);
    const smokeVol = config.mode === 4 && (config.smokeVolumetric ?? ((config.smokeShadow ?? 1) > 0 || (config.smokeBillows ?? .6) > 0));
    if (smokeVol) extraFlag |= 8192;
    uniform.set([obsAngleRad, solidActive?1:0, smokeRake, extraFlag], 128);
    const strokeCount=strokeList.build(config,time,config.pourEnabled ? uniform.subarray(24,56) : null);
    device.queue.writeBuffer(resources.strokes.buffer,0,strokeList.data,0,Math.max(1,strokeCount)*16);
    const camera=cameraFrame && config.camera ? (config.cameraGain??1) : 0;
    uniform.set([strokeCount,colourActive?1:0,config.refraction??.8,config.granulation??.6],132);
    uniform.set([config.toneMap==="agx"?1:0,config.fringe??0,config.hdr&&outputHDR?(config.hdrPeak??2.5):1,camera],136);
    uniform.set([config.wetness??.18,config.edgeDarkening??.7,config.colourPersistence??.25,30*(config.cameraScale??1)],140);
    const schlierenAngleRad=((config.schlierenAngle??0)*Math.PI)/180;
    const licLength=quality==="eco"?Math.min(12,config.licSteps??16):(config.licSteps??16);
    uniform.set([schlierenAngleRad,config.schlierenGain??1.4,licLength,config.licContrast??1.5],144);
    const matVariant=config.mode===12?(config.schlierenSource??0):config.mode===13?(config.licTint??0):config.mode===14?(config.causticsSource??0):config.mode===15?(config.ferroPreset??0):0;
    if(config.mode===14){
      uniform.set([matVariant,config.causticIor??1.33,config.causticDispersion??.65,config.causticGain??1.2],148);
    }else if(config.mode===10){
      uniform.set([config.paperPrint??0,config.printSun??1,config.printSway??1,0],148);
    }else if(config.mode===1){
      uniform.set([config.neonCurtain??0,0,0,0],148);
    }else if(config.mode===5){
      uniform.set([config.filmFoam??0,0,0,0],148);
    }else if(config.mode===3){
      uniform.set([config.paperInk??0,0,0,0],148);
    }else if(config.mode===16){
      uniform.set([config.combLava??0,0,0,0],148);
    }else if(config.mode===4){
      uniform.set([config.smokeShadow??1,config.smokeDensity??1,config.smokeBillows??.6,config.smokeTint??.65],148);
    }else{
      uniform.set([matVariant,config.ferroMag??1.2,config.ferroFreq??42,config.ferroRoughness??.14],148);
    }
    uniform.set([config.combIgnition??.35,config.combBurnRate??2.2,config.combTempScale??1.2,config.combSoot??1.1],152);
    const volOn = !!config.volume25d;
    const volDepth = volOn ? Math.max(0.2, Math.min(2.4, config.volumeDepth ?? 1.0)) : 0;
    const camYaw = volOn ? ((config._camYaw ?? (config.volumeTiltX ?? 0)) * Math.PI) / 180 : 0;
    const camPitch = volOn ? ((config._camPitch ?? (config.volumeTiltY ?? 0)) * Math.PI) / 180 : 0;
    uniform.set([volOn ? 1 : 0, volDepth, camYaw, camPitch], 156);
    device.queue.writeBuffer(resources.settings.buffer,0,uniform);

    let needLicSeed = false;
    if (config.mode === 13 && !licReady) {
      allocate("licNoise", [512, 512]);
      groups.clear();
      licReady = true;
      needLicSeed = true;
    }
    const ferroSize = quality === "eco" ? [320, 200] : [640, 400];
    if (config.mode === 15) {
      fitTexture("ferroMap", ferroSize);
    }
    const bendsLight = config.mode === 14 && !drawsScenery(config);
    const combSize = [Math.min(inkSize[0], 960), Math.min(inkSize[1], 600)];
    let combAllocated = false;
    if (burning) {
      combAllocated = ensureCombustion(combSize);
    }
    const dustView = (config.mpmEnabled && !reset ? mpm.getDustView?.() : null) || (config.watermillEnabled && !reset ? watermill.getDustView?.() : null);
    // Whatever can move or colour the fluid ends the rest, until the next empty start (see fluidStill).
    // Walls keep a still fluid still, except heated ones.
    const leftAlone = config.initial === 2 && !tunnel && !config.auto && strokeCount === 0 && !(camera > 0) && !colourActive && !photoSource
      && !burning && (config.wallPhysics ?? 0) !== 3
      && !dustView && !config.physarum && !config.pourEnabled && !config.rigidsEnabled && !config.lightningEnabled && !config.watermillEnabled && !(config.mode === 5 && config.filmFoam === 2) && !drawsCrystal(config);
    fluidStill = leftAlone && (fluidStill || !!reset);
    // The velocity takes its own steps, near 1/60 s: none on some images of a fast display, two on a slow one.
    const movesFluid = dt > 0 && config.initial !== 6 && !fluidStill;
    if (reset || fluidStill) flowClock.reset();
    const flow = movesFluid ? flowClock.advance(config, dt, solidChanged || gridChanged) : null;
    if (flow) {
      flowUniform.set(uniform); flowUniform[0] = flow.dt;
      const count = flowStrokes.build(flow.config, time);
      flowUniform[132] = count;
      device.queue.writeBuffer(resources.flowSettings.buffer, 0, flowUniform);
      device.queue.writeBuffer(resources.flowStrokes.buffer, 0, flowStrokes.data, 0, Math.max(1, count) * 16);
    }
    // The aerodynamic loads divide the pressure by the step that produced it.
    if (dt <= 0) projectedDt = 0;
    else if (flow) projectedDt = config.projection !== false ? flow.dt : 0;
    const encoder=device.createCommandEncoder();
    const recordTs = hasTimestamps && !readPending && dt > 0 && render;
    if (hasTimestamps && readPending && dt > 0 && render) gpuTiming.droppedQueries++;
    if (reset || gridChanged) {
      // The rotation field too: the final pass reads it, and a still fluid does not rewrite it.
      for (const name of ["p0","curl"]) encoder.beginRenderPass({colorAttachments:[{view:resources[name],clearValue:[0,0,0,0],loadOp:"clear",storeOp:"store"}]}).end();
    }
    if ((reset && combReady) || combAllocated) {
      combIdx = 0;
      for (const name of ["comb0","comb1","combShadow"]) {
        encoder.beginRenderPass({colorAttachments:[{view:resources[name],clearValue:[0,0,0,0],loadOp:"clear",storeOp:"store"}]}).end();
      }
    }
    if (reset && colourReady && !colourActive && !photoSource) {
      colourIdx = 0;
      for (const name of ["c0", "c1"]) {
        encoder.beginRenderPass({colorAttachments:[{view:resources[name],clearValue:[0,0,0,0],loadOp:"clear",storeOp:"store"}]}).end();
      }
    }

    // Pass 1: Pre-pressure simulation (seeding, velocity advection, viscosity, curl/confinement)
    let compute = encoder.beginComputePass(recordTs ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined);
    function run(kernel, fields, size=grid) {
      compute.setPipeline(pipelines[kernel]);
      compute.setBindGroup(0,bindings(kernel,fields));
      compute.dispatchWorkgroups(Math.ceil(size[0]/8),Math.ceil(size[1]/8));
    }
    if(copyVelocity){
      currentVelocity="v0";
      run("transferDye",{d:"previousVelocity",out:currentVelocity},grid);
    }
    if(copyInk) {
      ink=0;
      run("transferDye",{d:"previousInk",out:"d0"},inkSize);
    }
    if (reset) {
      ink=0;diffusionClock=0;
      currentVelocity="v0";
      run("seedVelocity",{out:"v0"});
      run("seedDye",{out:"d0"},inkSize);
    }
    if (burning && combReady && (reset || combAllocated)) {
      run("seedCombust", { out: "comb" + combIdx }, combSize);
    }
    if(colourActive || photoSource){
      const resized=ensureColour(inkSize);
      if(resized && resources.previousColour && !reset && !photoPending){
        run("transferDye",{d:"previousColour",out:"c0"},inkSize);
      }else if(resized || reset || photoPending){
        colourIdx=0;
        if(photoSource){run("seedColour",{a:"photo",out:"c0"},inkSize);photoPending=false;}
        else{
          compute.end();
          encoder.beginRenderPass({colorAttachments:[{view:resources.c0,clearValue:[0,0,0,0],loadOp:"clear",storeOp:"store"}]}).end();
          compute=encoder.beginComputePass();
        }
      }
    }
    const frameCameraFresh = cameraFresh;
    cameraFresh = false;
    const flowField=camera>0 && textures.camFlow ? "camFlow" : "empty";
    if(camera>0 && frameCameraFresh){
      run("cameraFlow",{a:"cam"+cameraIdx,d:"cam"+(1-cameraIdx),out:"camFlow"},camSize);
    }
    const cellLab=config.initial===6;
    // A texture that belongs to an engine: the bindings made with the former one are void.
    const borrow = (name, view) => { if (resources[name] !== view) { resources[name] = view; groups.clear(); } };
    const advanceVelocity = () => {
      const next = currentVelocity === "v0" ? "v1" : "v0";
      if (schemeId === 2) {
        run("predictVelocity",{flow:true,v: currentVelocity, out: "v2"});
      }
      run("advectVelocity",{flow:true,v:currentVelocity,d:"d"+ink,a:"v2",p:flowField,out:next});
      let velAfterAdv = next;
      // Physical kinematic viscosity (implicit Jacobi with no-slip obstacle walls)
      if (viscosity > 0) {
        // velAfterAdv holds RHS fixed; ping-pong v2 <-> v3 for 8 implicit iterations.
        const visIters = 8;
        let guess = velAfterAdv;
        let dst = "v2";
        for (let vi = 0; vi < visIters; vi++) {
          dst = vi % 2 === 0 ? "v2" : "v3";
          run("diffuseVelocity",{flow:true,v: velAfterAdv, a: guess, out: dst});
          guess = dst;
        }
        velAfterAdv = dst;
      }
      run("curlField",{flow:true,v:velAfterAdv,out:"curl"});
      run("confine",{flow:true,v:velAfterAdv,a:"curl",out:currentVelocity});
      if (burning && combReady) {
        const nextVel = currentVelocity === "v0" ? "v1" : "v0";
        run("combustBuoyancy",{flow:true,v: currentVelocity, d: "comb" + combIdx, out: nextVel});
        currentVelocity = nextVel;
      }
      // Engines that push the fluid.
      for (const [name, view] of [
        ["physarumForce", !reset && config.physarum && physarum.isActive() && (config.physarumAgentToFluid ?? 0) > 0 && physarum.getForceView()],
        ["pourForce", !reset && config.pourEnabled && pour.isActive() && pour.getForceView()],
        ["rigidsForce", !reset && config.rigidsEnabled && rigids.isActive() && rigids.getForceView()],
        ["lightningForce", !reset && config.lightningEnabled && lightning.isActive() && lightning.getForceView()],
        ["bombForce", !reset && config.mode === 5 && config.filmFoam === 2 && bomb.isActive() && bomb.getForceView()],
        ["crystalForce", !reset && drawsCrystal(config) && nematic.isActive() && nematic.getForceView()],
        ["mpmDust", dustView]
      ]) {
        if (!view) continue;
        borrow(name, view);
        const nextVel = currentVelocity === "v0" ? "v1" : "v0";
        run("applyExternalForce",{flow:true,v: currentVelocity, x: name, out: nextVel});
        currentVelocity = nextVel;
      }
    };
    const project = first => {
      const next = currentVelocity === "v0" ? "v1" : "v0";
      const iterations = config.iterations || profile.pressure;
      pressureSolver.solveAndProject(
        compute,
        resources[currentVelocity], currentVelocity,
        resources.solid,
        resources[next], next,
        resources.p0, "p0",
        {
          solverMode,
          iterations,
          mgCycles: config.mgCycles,
          retention,
          clearPressure: first && (reset || gridChanged),
          solidChanged: first && solidChanged
        }
      );
      currentVelocity = next;
    };
    const runProjection = !!flow && config.projection !== false;
    // Steps before the last run here; the last one keeps its own timed pressure pass.
    for (let i = 1; i < (flow?.steps ?? 0); i++) { advanceVelocity(); if (runProjection) project(i === 1); }
    if (flow) advanceVelocity();
    compute.end();

    // Pass 2: Pressure Poisson solve & MAC velocity projection
    compute = encoder.beginComputePass(recordTs ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 2, endOfPassWriteIndex: 3 } } : undefined);
    if (reset || gridChanged) {
      pressureSolver.resetPressure(compute);
    }
    if (runProjection) project(flow.steps === 1);
    compute.end();

    // Pass 3: Dye advection/diffusion, solid containment & Lagrangian tracers
    compute = encoder.beginComputePass(recordTs ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 4, endOfPassWriteIndex: 5 } } : undefined);
    if(cellLab && dt>0){
      diffusionClock+=dt;
      if(config.singleStep || diffusionClock>=.18){
        diffusionClock=0;
        const src="d"+ink,dst="d"+(1-ink);
        let guess=src;
        for(let i=0;i<(config.implicit?13:1);i++){
          const out=i%2===0?dst:"predict";
          run("diffuseCells",{d:src,a:guess,out},inkSize);
          guess=out;
        }
        ink=1-ink;
      }
    }else if(dt>0 && !fluidStill){
      const src="d"+ink, dst="d"+(1-ink);
      run("predictDye",{v:currentVelocity,d:src,out:"predict"},inkSize);
      run("advectDye",{v:currentVelocity,d:src,a:"predict",p:flowField,out:dst},inkSize);
      if(uniform[57]>0){
        run("diffuseDye",{d:dst,out:src},inkSize);
      }else{
        ink=1-ink;
      }
      if(dustView){
        borrow("mpmDust",dustView);
        run("addDust",{d:"d"+ink,x:"mpmDust",out:"d"+(1-ink)},inkSize);
        ink=1-ink;
      }
      if(colourActive){
        // The fresh ink is the water that lets watercolour pigment move.
        const from="c"+colourIdx,to="c"+(1-colourIdx);
        run("predictColour",{v:currentVelocity,d:from,p:"d"+ink,out:"predict"},inkSize);
        run("advectColour",{v:currentVelocity,d:from,a:"predict",p:"d"+ink,out:to},inkSize);
        colourIdx=1-colourIdx;
      }
      if(burning && combReady){
        const combSrc="comb"+combIdx, combDst="comb"+(1-combIdx);
        run("advectReactCombust",{v:currentVelocity,d:combSrc,a:"d"+ink,out:combDst},combSize);
        combIdx=1-combIdx;
      }
    }else if(dt<=0 && solidChanged && solidActive){
      // Immediately enforce zero normal velocity and clear pigment inside freshly painted obstacles even while paused.
      const vNext = currentVelocity === "v0" ? "v1" : "v0";
      run("clearSolidVelocity", {v: currentVelocity, out: vNext});
      currentVelocity = vNext;
      const src="d"+ink, dst="d"+(1-ink);
      run("clearSolidDye",{d:src,out:dst},inkSize);
      ink=1-ink;
      if(burning && combReady){
        const combSrc="comb"+combIdx, combDst="comb"+(1-combIdx);
        run("clearSolidDye",{d:combSrc,out:combDst},combSize);
        combIdx=1-combIdx;
      }
    }
    if(needLicSeed){
      run("seedLicNoise",{out:"licNoise"},[512,512]);
    }
    if(config.mode===15){
      run("ferroHeight",{v:currentVelocity,d:"d"+ink,out:"ferroMap"},ferroSize);
    }
    if(burning && combReady){
      run("combustLight",{d:"comb"+combIdx,out:"combShadow"},[320,200]);
    }
    const paletteSlice = uniform.subarray(24,56);
    const fire = burning && combReady;
    icefield.update(compute,resources[currentVelocity],resources.solid,config,dt,reset,canvas,paletteSlice,solidActive);
    lanterns.update(compute,resources[currentVelocity],resources.solid,config,dt,reset,canvas,paletteSlice,solidActive);
    jellies.update(compute,resources[currentVelocity],resources.solid,config,dt,reset,canvas,paletteSlice,solidActive);
    fireworks.update(compute,resources[currentVelocity],resources.solid,config,dt,reset,canvas,paletteSlice,solidActive,playEffect);
    frost.update(compute,resources.solid,config,dt,reset,canvas,solidActive);
    caustics.update(compute,resources["d"+ink],resources.p0,config,time);
    glass.update(compute,resources["d"+ink],resources.solid,config,dt,reset,canvas,paletteSlice,solidActive);
    sumi.update(compute,resources.solid,config,dt,time,reset,canvas,solidActive);
    lava.update(compute,resources[currentVelocity],resources.solid,config,dt,time,reset,canvas,paletteSlice,solidActive);
    satin.update(compute,resources[currentVelocity],resources.solid,resources.p0,config,dt,time,reset,canvas,paletteSlice,solidActive);
    nematic.update(compute,resources[currentVelocity],resources.solid,config,dt,time,reset,canvas,paletteSlice,solidActive);
    inkdrop.update(compute,resources[currentVelocity],resources.solid,config,dt,reset,canvas,paletteSlice,solidActive);
    bomb.update(compute,resources[currentVelocity],resources["d"+ink],resources.solid,config,dt,time,reset,canvas,paletteSlice,solidActive);
    foam.update(compute,resources[currentVelocity],resources["d"+ink],resources.solid,bomb.getGuests(),config,dt,time,reset,canvas,paletteSlice,solidActive);
    aurora.update(compute,resources[currentVelocity],resources["d"+ink],resources.solid,config,dt,time,reset,canvas,paletteSlice,solidActive);
    tracers.update(compute,resources[currentVelocity],resources[fire ? "comb"+combIdx : "d"+ink],resources.solid,config,dt,time,reset,canvas,paletteSlice,solidActive,solidChanged,fire,aurora.getLight());
    swarm.update(compute,resources[currentVelocity],config,dt,time,reset,canvas,paletteSlice,cameraFrame ? resources["cam"+cameraIdx] : null,frameCameraFresh);
    const turingBridge = !!config.pourEnabled && (config.pourMode ?? 0) === 2;
    const rdCfg = turingBridge ? { ...config, rdEnabled: true } : config;
    rd.update(compute,resources[currentVelocity],resources.solid,resources.strokes.buffer,strokeCount,rdCfg,dt,time,reset,canvas,paletteSlice,solidActive);
    physarum.update(compute,resources[currentVelocity],resources.solid,resources.strokes.buffer,strokeCount,config,dt,time,reset,canvas,paletteSlice,solidActive);
    mpm.update(compute,resources[currentVelocity],resources.solid,resources.strokes.buffer,strokeCount,config,dt,time,reset,canvas,paletteSlice,solidActive);
    watermill.update(compute,resources[currentVelocity],resources.solid,resources.strokes.buffer,strokeCount,config,dt,time,reset,canvas,paletteSlice,solidActive);
    petals.update(compute,resources[currentVelocity],resources.curl,resources.solid,config,dt,time,reset,canvas,paletteSlice,solidActive);
    pour.update(compute,resources[currentVelocity],resources.solid,resources.strokes.buffer,strokeCount,rd.getOutputView(),config,dt,time,reset,canvas,paletteSlice,solidActive);
    rigids.update(compute,resources[currentVelocity],resources.solid,resources.strokes.buffer,strokeCount,config,dt,time,reset,canvas,paletteSlice,solidActive);
    ribbons.update(compute,resources[currentVelocity],resources.solid,resources.strokes.buffer,strokeCount,config,dt,time,reset,canvas,paletteSlice,solidActive);
    waves.update(compute,resources[currentVelocity],resources.solid,resources.strokes.buffer,strokeCount,config,dt,time,reset,canvas,paletteSlice,solidActive);
    lightning.update(compute,resources[currentVelocity],resources["d"+ink],resources.solid,resources.strokes.buffer,strokeCount,config,dt,time,reset,canvas,paletteSlice,solidActive);
    compute.end();

    let halo="empty",shafts="empty",opticsTimed=false,giTimed=false,finishGround=null;
    if (render) {
    fitTexture("sceneHDR",[canvas.width,canvas.height]);
    const overlays = showsOverlay(config), display = displayFor(config);
    const fluidShown = (!swarm.isActive() && !pour.isActive() && !waves.isActive()) || overlays || solidActive || rd.isActive() || physarum.isActive() || mpm.isActive() || watermill.isActive() || rigids.isActive() || ribbons.isActive() || lightning.isActive();
    // These renderings draw a still fluid as plain black: clearing does the same.
    const blackFluid = fluidStill && !overlays && !solidActive && !config.volume25d && [0,1,2,5,6].includes(config.mode);
    const size = [canvas.width, canvas.height], starts = recordTs ? { querySet, beginningOfPassWriteIndex: 6 } : undefined;
    sumi.prepareDraw(encoder);
    frost.prepareDraw(encoder);
    fireworks.prepareDraw(encoder);
    jellies.prepareDraw(encoder);
    icefield.prepareDraw(encoder);
    lanterns.prepareDraw(encoder);
    const inked = inkdrop.prepareDraw(encoder, starts), bathed = bomb.prepareDraw(encoder, size, inked ? undefined : starts) || inked;
    const foamed = foam.prepareDraw(encoder, size, bathed ? undefined : starts) || bathed;
    const prepared = mpm.prepareDraw(encoder, size, foamed ? undefined : starts) || foamed;
    const pass=encoder.beginRenderPass({colorAttachments:[{view:resources.sceneHDR,
      clearValue:[0,0,0,fluidShown && blackFluid && !config.transparent ? 1 : 0],loadOp:"clear",storeOp:"store"}],
      ...(recordTs ? { timestampWrites: { querySet, ...(prepared ? {} : { beginningOfPassWriteIndex: 6 }), endOfPassWriteIndex: 7 } } : {})});
    if(fluidShown && !blackFluid && display){
      let displayAux = colourReady ? "c" + colourIdx : "empty";
      let displayExtra = "empty";
      if (config.mode === 13 && licReady) displayExtra = "licNoise";
      else if (bendsLight) { displayExtra = causticsTex; const map = caustics.getMap(); displayAux = map ? "causticMap" : "empty"; if (map) borrow("causticMap", map); }
      else if (config.mode === 15 && textures.ferroMap) displayExtra = "ferroMap";
      else if (burning && combReady) {
        displayAux = "comb" + combIdx;
        displayExtra = "combShadow";
      }
      pass.setPipeline(pipelines[display]);
      pass.setBindGroup(0,bindings(display,{v:currentVelocity,d:"d"+ink,a:displayAux,p:"p0",x:displayExtra}));
      pass.draw(3);
    }
    aurora.draw(pass);
    satin.draw(pass);
    nematic.draw(pass);
    foam.draw(pass,bomb.getBath());
    inkdrop.draw(pass);
    lava.draw(pass);
    sumi.draw(pass);
    glass.draw(pass);
    frost.draw(pass);
    fireworks.draw(pass);
    jellies.draw(pass);
    icefield.draw(pass);
    lanterns.draw(pass);
    if (!turingBridge) rd.draw(pass);
    pour.draw(pass);
    waves.draw(pass);
    physarum.draw(pass);
    mpm.draw(pass,resources["d"+ink]);
    watermill.draw(pass);
    swarm.draw(pass);
    tracers.draw(pass);
    ribbons.draw(pass);
    rigids.draw(pass);
    petals.draw(pass);
    lightning.draw(pass);
    pass.end();

    let litScene = "sceneHDR";
    if (config.giEnabled) {
      const giTs = recordTs ? { querySet, beginningOfPassWriteIndex: 12, endOfPassWriteIndex: 13 } : undefined;
      const giOut = radiance.apply(encoder, {
        sceneView: resources.sceneHDR,
        dyeView: resources["d" + ink],
        solidView: resources.solid,
        wmMediumView: watermill.getMediumView?.(),
        canvasW: canvas.width,
        canvasH: canvas.height,
        config,
        solidActive,
        time,
        quality,
        compose: watermill.getComposer?.(),
        timestampWrites: giTs
      });
      if (giOut) {
        giTimed = !!giTs;
        borrow("sceneGI", giOut);
        litScene = "sceneGI";
      }
    }

    if(bloom>0 || rays>0){
      const scale=Math.min(.5,optical.width/Math.max(canvas.width,canvas.height));
      const size=[Math.max(1,Math.round(canvas.width*scale)),Math.max(1,Math.round(canvas.height*scale))];
      compute=encoder.beginComputePass(recordTs ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 8, endOfPassWriteIndex: 9 } } : undefined);
      opticsTimed=recordTs;
      if(bloom>0){
        const pyramid=[size];
        for(let level=1;level<optical.levels && Math.min(...pyramid[level-1])>2;level++){
          pyramid.push(pyramid[level-1].map(n=>Math.ceil(n/2)));
        }
        fitTexture("bloom0",size);
        run("prefilterBloom",{d:litScene,out:"bloom0"},size);
        halo="bloom0";
        for(let i=1;i<pyramid.length;i++){
          const smaller="bloom"+i;
          fitTexture(smaller,pyramid[i]);
          run("reduceBloom",{d:halo,out:smaller},pyramid[i]);
          halo=smaller;
        }
        for(let i=pyramid.length-2;i>=0;i--){
          const wider="halo"+i;
          fitTexture(wider,pyramid[i]);
          run("expandBloom",{d:"bloom"+i,a:halo,out:wider},pyramid[i]);
          halo=wider;
        }
      }
      if(rays>0){
        const raySize=size.map(n=>Math.max(1,Math.ceil(n/2)));
        fitTexture("rayMask",raySize);
        fitTexture("shafts",raySize);
        run("lightMask",{d:"d"+ink,a:litScene,out:"rayMask"},raySize);
        run("scatterRays",{a:"rayMask",out:"shafts"},raySize);
        shafts="shafts";
      }
      compute.end();
    }
    const shown=context.getCurrentTexture();
    const output=encoder.beginRenderPass({colorAttachments:[{view:shown.createView(),
      clearValue:[0,0,0,0],loadOp:"clear",storeOp:"store"}],
      ...(recordTs ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 10, endOfPassWriteIndex: 11 } } : {})});
    const finish=outputHDR?"finishFrameHDR":"finishFrame";
    output.setPipeline(pipelines[finish]);
    output.setBindGroup(0,bindings(finish,{d:litScene,a:halo,v:shafts,p:"curl"}));
    output.draw(3);
    output.end();
    if (groundAsk && !groundAsk.taken) finishGround = copyGround(encoder, shown);
    }
    if (recordTs) {
      encoder.resolveQuerySet(querySet, 0, 14, resolveBuf, 0);
      encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 14 * 8);
    }
    device.queue.submit([encoder.finish()]);
    finishGround?.();

    if (recordTs) {
      readPending = true;
      const timedOptics = opticsTimed;
      const timedGi = giTimed;
      readBuf.mapAsync(GPUMapMode.READ).then(() => {
        const ts = new BigInt64Array(readBuf.getMappedRange());
        const preMs = Number(ts[1] - ts[0]) / 1e6;
        const pMs = Number(ts[3] - ts[2]) / 1e6;
        const postMs = Number(ts[5] - ts[4]) / 1e6;
        const renderMs = Number(ts[7] - ts[6]) / 1e6;
        const giMs = timedGi ? Number(ts[13] - ts[12]) / 1e6 : 0;
        const effectsMs = giMs + (timedOptics ? Number(ts[9] - ts[8]) / 1e6 : 0) + Number(ts[11] - ts[10]) / 1e6;
        readBuf.unmap();
        readPending = false;
        const tot = preMs + pMs + postMs;
        if (tot >= 0 && tot < 500 && renderMs >= 0 && giMs >= 0 && effectsMs >= 0 && renderMs + effectsMs < 500) {
          const alpha = gpuTiming.samples < 8 ? 1 / (gpuTiming.samples + 1) : 0.12;
          const ease = (old, v) => gpuTiming.samples ? old * (1 - alpha) + v * alpha : v;
          gpuTiming.simMs = ease(gpuTiming.simMs, preMs + postMs);
          gpuTiming.pressureMs = ease(gpuTiming.pressureMs, pMs);
          gpuTiming.renderMs = ease(gpuTiming.renderMs, renderMs);
          gpuTiming.giMs = ease(gpuTiming.giMs, giMs);
          gpuTiming.postMs = ease(gpuTiming.postMs, effectsMs);
          gpuTiming.totalMs = gpuTiming.simMs + gpuTiming.pressureMs;
          gpuTiming.frameMs = gpuTiming.totalMs + gpuTiming.renderMs + gpuTiming.postMs;
          gpuTiming.samples++;
          const rawSim = preMs + postMs;
          rawGpuRing.push({ simMs: rawSim, pressureMs: pMs, renderMs, giMs, postMs: effectsMs, frameMs: rawSim + pMs + renderMs + effectsMs });
          if (rawGpuRing.length > MAX_RAW_GPU) rawGpuRing.shift();
        }
      }).catch(() => { readPending = false; });
    }

    if(replaced.length){
      for(const texture of replaced) texture.destroy();
      delete resources.previousInk;
      delete resources.previousVelocity;
      delete resources.previousColour;
      delete textures.keepC0;delete textures.keepC1;
    }
  }

  // Aerodynamic loads on the solids of the wind tunnel, from the pressure the
  // last projection solved. The projection subtracts the raw difference of p
  // between faces, so the kinematic pressure is P/rho = p*h/dt (velocities in
  // reference cells per second, h the cell size in reference cells). The force
  // on the body sums P*h over every fluid face that touches a solid. Viscous
  // friction is left out: these are pressure coefficients.
  let solidVersion = 0, aeroSolid = null, aeroSolidVersion = -1, aeroBusy = false;
  function aero() {
    if (aeroBusy || !lastTunnel || !lastSolidActive || !(projectedDt > 0) || !textures.p0) return null;
    aeroBusy = true;
    const dt = projectedDt, inflow = lastInflow;
    // Both copies are queued now, right after the frame that produced them.
    const pressureRead = readTextureRGBA16(textures.p0);
    const solidRead = aeroSolidVersion === solidVersion && aeroSolid ? Promise.resolve(aeroSolid) : readTextureRGBA16(obstacles.getTexture());
    const version = solidVersion;
    return Promise.all([pressureRead, solidRead]).then(([pressure, solid]) => {
      aeroSolid = solid; aeroSolidVersion = version;
      const { w, h, strideHalf: sp, raw: pr } = pressure;
      if (solid.w !== w || solid.h !== h) return null;
      const { strideHalf: ss, raw: sr } = solid;
      const cell = 200 / h;
      const solidAt = (x, y) => x >= 0 && y >= 0 && x < w && y < h && sr[y * ss + x * 4] > 0.5;
      let fx = 0, fy = 0, rowsHit = 0, x0 = w, x1 = -1;
      const rows = new Uint8Array(h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (solidAt(x, y)) { rows[y] = 1; if (x < x0) x0 = x; if (x > x1) x1 = x; continue; }
          const load = pr[y * sp + x * 4] * cell / dt * cell;
          if (solidAt(x + 1, y)) fx += load;
          if (solidAt(x - 1, y)) fx -= load;
          if (solidAt(x, y + 1)) fy += load;
          if (solidAt(x, y - 1)) fy -= load;
        }
      }
      for (let y = 0; y < h; y++) rowsHit += rows[y];
      const dynamic = .5 * inflow * inflow;
      return { fx, fy, height: rowsHit * cell, length: Math.max(0, x1 - x0 + 1) * cell, dynamic, inflow, grid: [w, h] };
    }).catch(() => null).finally(() => { aeroBusy = false; });
  }

  // Quantitative GPU field readback for CFD verification & telemetry.
  async function readTextureRGBA16(tex) {
    const w = tex.width, h = tex.height;
    const stride = Math.ceil((w * 8) / 256) * 256;
    const buf = device.createBuffer({ size: stride * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: stride }, [w, h]);
    device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const raw = new Float16Array(buf.getMappedRange().slice(0));
    buf.unmap();
    buf.destroy();
    return { w, h, strideHalf: stride / 2, raw };
  }

  // Share (0 to 1) of the image behind part of the interface where dark ink reads better than light ink,
  // read from the next frame drawn. A share, not an average: a few highlights must not decide for a dark scene.
  let groundAsk = null, groundBuf = null;
  function readGround(area) {
    if (groundAsk?.taken) return Promise.resolve(null);
    if (groundAsk) groundAsk.done(null);
    return new Promise(done => { groundAsk = { area, done }; });
  }
  function copyGround(encoder, texture) {
    groundAsk.taken = true;
    const { area, done } = groundAsk, rows = 4, bytes = texture.format === "rgba16float" ? 8 : 4;
    const x = Math.max(0, Math.min(texture.width - 1, Math.floor(area.x * texture.width)));
    const w = Math.max(1, Math.min(texture.width - x, Math.ceil(area.w * texture.width), 1024));
    const stride = Math.ceil(w * bytes / 256) * 256;
    groundBuf ??= device.createBuffer({ label: "fond", size: 8192 * rows, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    for (let r = 0; r < rows; r++) {
      const y = Math.max(0, Math.min(texture.height - 1, Math.floor((area.y + area.h * (r + .5) / rows) * texture.height)));
      encoder.copyTextureToBuffer({ texture, origin: [x, y] }, { buffer: groundBuf, offset: r * stride, bytesPerRow: stride }, [w, 1]);
    }
    return () => groundBuf.mapAsync(GPUMapMode.READ).then(() => {
      const raw = bytes === 8 ? new Float16Array(groundBuf.getMappedRange()) : new Uint8Array(groundBuf.getMappedRange());
      const linear = v => { const c = bytes === 8 ? Math.min(1, Math.max(0, v)) : v / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; };
      const [red, blue] = texture.format.startsWith("bgra") ? [2, 0] : [0, 2];
      let sum = 0, n = 0;
      for (let r = 0; r < rows; r++) for (let i = 0; i < w; i += 6) {
        const at = r * stride / raw.BYTES_PER_ELEMENT + i * 4;
        const luminance = .2126 * linear(raw[at + red]) + .7152 * linear(raw[at + 1]) + .0722 * linear(raw[at + blue]);
        if (luminance > .18) sum++;
        n++;
      }
      groundBuf.unmap(); done(sum / n);
    }).catch(() => done(null)).finally(() => { groundAsk = null; });
  }

  // One-texel readback under the cursor: velocity, pressure, ink and heat.
  let probeBuf=null, probeBusy=false;
  async function probe(uv) {
    if (probeBusy || !profile) return null;
    probeBusy = true;
    try {
      probeBuf ??= device.createBuffer({ size: 768, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const enc = device.createCommandEncoder();
      const fields = [textures[currentVelocity], textures.p0, textures["d" + ink]];
      fields.forEach((tex, i) => {
        const x = Math.max(0, Math.min(tex.width - 1, Math.floor(uv[0] * tex.width)));
        const y = Math.max(0, Math.min(tex.height - 1, Math.floor(uv[1] * tex.height)));
        enc.copyTextureToBuffer({ texture: tex, origin: [x, y] }, { buffer: probeBuf, offset: i * 256, bytesPerRow: 256 }, [1, 1]);
      });
      device.queue.submit([enc.finish()]);
      await probeBuf.mapAsync(GPUMapMode.READ);
      const raw = new Float16Array(probeBuf.getMappedRange().slice(0));
      probeBuf.unmap();
      return { vx: raw[0], vy: raw[1], pressure: raw[128] * .045, ink: raw[256], heat: raw[259] };
    } catch { return null; } finally { probeBusy = false; }
  }

  async function inspect(opts = {}) {
    await device.queue.onSubmittedWorkDone();
    const velData = await readTextureRGBA16(textures[currentVelocity]);
    const solidData = await readTextureRGBA16(obstacles.getTexture());
    const { w, h, strideHalf: sv, raw: vr } = velData;
    const { strideHalf: ss, raw: sr } = solidData;
    const isSolid = (x, y) => lastSolidActive && sr[y * ss + x * 4] > 0.5;
    const uAt = (x, y) => vr[y * sv + x * 4];
    const vAt = (x, y) => vr[y * sv + x * 4 + 1];

    let sumSqDiv = 0, maxDiv = 0, fluidCells = 0, solidCells = 0;
    let maxSolidNormalVel = 0, inletFlux = 0, outletFlux = 0, totalKE = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const sHere = isSolid(x, y);
        const u = uAt(x, y), v = vAt(x, y);
        if (sHere) {
          solidCells++;
          maxSolidNormalVel = Math.max(maxSolidNormalVel, Math.abs(u), Math.abs(v));
          continue;
        }
        fluidCells++;
        const sR = (x + 1 < w && isSolid(x + 1, y)) || (x + 1 === w && !lastTunnel);
        const sB = (y + 1 < h && isSolid(x, y + 1)) || (y + 1 === h);
        if (sR) maxSolidNormalVel = Math.max(maxSolidNormalVel, Math.abs(u));
        if (sB) maxSolidNormalVel = Math.max(maxSolidNormalVel, Math.abs(v));

        const uR = sR ? 0 : u;
        const uL = x === 0 ? (lastTunnel ? lastInflow : 0) : (isSolid(x - 1, y) ? 0 : uAt(x - 1, y));
        const vB = sB ? 0 : v;
        const vT = y === 0 ? 0 : (isSolid(x, y - 1) ? 0 : vAt(x, y - 1));
        if (x === 0) inletFlux += uL;
        if (x === w - 1) outletFlux += uR;
        const div = (uR - uL) + (vB - vT);
        sumSqDiv += div * div;
        maxDiv = Math.max(maxDiv, Math.abs(div));
        const uc = 0.5 * (uR + uL), vc = 0.5 * (vB + vT);
        totalKE += 0.5 * (uc * uc + vc * vc);
      }
    }

    const result = {
      grid: [w, h],
      fluidCells,
      solidCells,
      rmsDiv: Math.sqrt(sumSqDiv / Math.max(1, fluidCells)),
      maxDiv,
      maxSolidNormalVel,
      inletFlux,
      outletFlux,
      fluxBalanceError: lastTunnel ? Math.abs(outletFlux - inletFlux) / Math.max(1e-6, Math.abs(inletFlux)) : Math.abs(outletFlux - inletFlux),
      meanKE: totalKE / Math.max(1, fluidCells),
      gpuTiming: { ...gpuTiming }
    };

    if (opts.probe) {
      const px = Math.max(1, Math.min(w - 2, Math.floor(opts.probe[0] * w)));
      const py = Math.max(1, Math.min(h - 2, Math.floor(opts.probe[1] * h)));
      const uC = 0.5 * (uAt(px, py) + uAt(px - 1, py));
      const vC = 0.5 * (vAt(px, py) + vAt(px, py - 1));
      const dvdx = 0.5 * ((vAt(px + 1, py) + vAt(px + 1, py - 1)) - (vAt(px - 1, py) + vAt(px - 1, py - 1))) * 0.5;
      const dudy = 0.5 * ((uAt(px, py + 1) + uAt(px - 1, py + 1)) - (uAt(px, py - 1) + uAt(px - 1, py - 1))) * 0.5;
      result.probe = { x: px, y: py, u: uC, v: vC, curl: dvdx - dudy };
    }

    if (opts.checkDye) {
      const dyeData = await readTextureRGBA16(textures["d" + ink]);
      const dw = dyeData.w, dh = dyeData.h, sd = dyeData.strideHalf, dr = dyeData.raw;
      let solidDyeMax = 0, solidDyeSum = 0, checkedSolidTexels = 0;
      const eps = 1.5 / h; // strictly interior to solid SDF
      for (let y = 0; y < dh; y++) {
        const gy = Math.min(h - 1, Math.floor(((y + 0.5) / dh) * h));
        for (let x = 0; x < dw; x++) {
          const gx = Math.min(w - 1, Math.floor(((x + 0.5) / dw) * w));
          const sdf = sr[gy * ss + gx * 4 + 1];
          if (lastSolidActive && sdf < -eps) {
            const dVal = dr[y * sd + x * 4];
            checkedSolidTexels++;
            solidDyeMax = Math.max(solidDyeMax, dVal);
            solidDyeSum += dVal;
          }
        }
      }
      result.dyeContainment = { checkedSolidTexels, solidDyeMax, solidDyeSum };
    }

    if (opts.checkParticles) {
      const pCount = tracers.getCount();
      const pBuf = tracers.getBuffer();
      let insideSolid = 0;
      if (pCount > 0 && pBuf && lastSolidActive) {
        const bytes = pCount * 56;
        const stage = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const enc = device.createCommandEncoder();
        enc.copyBufferToBuffer(pBuf, 0, stage, 0, bytes);
        device.queue.submit([enc.finish()]);
        await stage.mapAsync(GPUMapMode.READ);
        const f = new Float32Array(stage.getMappedRange());
        for (let i = 0; i < pCount; i++) {
          const px = f[i * 14], py = f[i * 14 + 1];
          const gx = Math.max(0, Math.min(w - 1, Math.floor(px * w)));
          const gy = Math.max(0, Math.min(h - 1, Math.floor(py * h)));
          const sdf = sr[gy * ss + gx * 4 + 1];
          if (sdf < -1.0 / h) insideSolid++;
        }
        stage.unmap();
        stage.destroy();
      }
      result.particleContainment = { count: pCount, insideSolid };
    }

    return result;
  }

  return {
    // Frees the device and every texture on it; the solver is unusable afterwards.
    release() {
      if (released) return;
      released = true;
      try { context.unconfigure(); } catch {}
      device.destroy();
    },
    frame,
    snapshot,
    stepBack,
    clearHistory,
    historySize: () => fits(history.at(-1)) ? history.length : 0,
    // Oldest simulated time still restorable, and the GPU memory history holds (copies and spares).
    historyOldest: () => history[0]?.meta?.simClock ?? null,
    historyBytes: () => [...history, ...historyPool, ...Object.values(copies)].reduce((sum, e) => sum + (e.bytes ?? 0), 0),
    saveBookmark,
    restoreBookmark,
    clearBookmark,
    // Kept at all, and usable with the engines and sizes on screen.
    bookmarkSaved: () => !!copies.bookmark,
    hasBookmark: () => fits(copies.bookmark),
    aside,
    // Optional engines and renderings compile on demand: isReady(config) tells whether a scene can be shown,
    // prepare(config) compiles what it misses, warmUp() everything else.
    isReady,
    prepare,
    warmUp,
    engineStates: engines.states,
    unavailable: engines.failures,
    inspect,
    probe,
    aero,
    setPhoto,
    setCamera,
    dropMpmWave: (x, y) => engines.use("mpm", engine => engine.dropWave(x, y)),
    setSwarmLogo: (source, maskMode) => engines.use("swarm", engine => engine.setLogo(source, maskMode)),
    setSwarmObj: (objText) => engines.use("swarm", engine => engine.setObj(objText)),
    resetPour: () => engines.use("pour", engine => engine.resetPour()),
    hdrCapable: () => typeof matchMedia === "function" && matchMedia("(dynamic-range: high)").matches,
    getGpuTiming: () => ({ ...gpuTiming }),
    // Starts a fresh measuring window, so one scene's samples never mix with the previous one's.
    clearGpuStats: () => { rawGpuRing.length = 0; gpuTiming.droppedQueries = 0; },
    readRibbons: () => ribbons.readNodes(),
    // The body under a point of the domain, the front one first: null, or {key (its switch in the settings), at, radius,
    // index, place}. `place` is what a drag moves; without it, the body at `index` is held on its own.
    async pickBody([x, y]) {
      const found = await Promise.all(Object.entries({ petalsEnabled: petals, rigidsEnabled: rigids, ribbonsEnabled: ribbons }).map(async ([key, engine]) => {
        const bodies = await engine.readBodies() ?? [];
        // reach: 0 at the centre of a body, 1 at its edge.
        return bodies.map(([bx, by, radius], index) => ({ key, index, at: [bx, by], radius, place: engine.getPlace?.() ?? null, reach: Math.hypot((bx - x) * 1.6, by - y) / radius }))
          .reduce((best, item) => item.reach <= (best?.reach ?? 1) ? item : best, null);
      }));
      return found.find(Boolean) ?? null;
    },
    readMpm: () => mpm.readParticles(),
    readGround,
    getGpuStats: () => ({
      supported: hasTimestamps,
      samples: gpuTiming.samples,
      droppedQueries: gpuTiming.droppedQueries,
      window: rawGpuRing.length,
      frame: computePercentiles(rawGpuRing.map(r => r.frameMs)),
      sim: computePercentiles(rawGpuRing.map(r => r.simMs)),
      pressure: computePercentiles(rawGpuRing.map(r => r.pressureMs)),
      render: computePercentiles(rawGpuRing.map(r => r.renderMs)),
      gi: computePercentiles(rawGpuRing.map(r => r.giMs)),
      post: computePercentiles(rawGpuRing.map(r => r.postMs))
    }),
    isGiAllocated: () => !!radiance.isAllocated?.(),
    getStrokeStats: () => strokeList.stats(),
    isFluidStill: () => fluidStill,
    ready: () => device.queue.onSubmittedWorkDone(),
    adapter: adapter.info?.description || adapter.info?.vendor || "WebGPU",
    gpuInfo: {
      vendor: adapter.info?.vendor || "",
      architecture: adapter.info?.architecture || "",
      device: adapter.info?.device || "",
      description: adapter.info?.description || "",
      isFallback: !!adapter.isFallbackAdapter,
      timestampQuery: hasTimestamps,
      shaderF16: adapter.features.has("shader-f16"),
      subgroups: adapter.features.has("subgroups"),
      maxTexture2D: adapter.limits.maxTextureDimension2D,
      maxStorageBuffer: adapter.limits.maxStorageBufferBindingSize,
      maxWorkgroupInvocations: adapter.limits.maxComputeInvocationsPerWorkgroup
    }
  };
}

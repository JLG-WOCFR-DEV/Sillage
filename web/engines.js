// Registry of the optional engines (grains, matter, waves…). Each one compiles the first time a scene asks
// for it, or in the background once the first image is out; two requests for the same engine share one build.
// An engine that fails stays inert and says why, the others keep working.
import { guardedDevice } from "./contracts.js";

// Which engines a configuration uses. Encre Turing (Coulée, mode 2) reads the reaction-diffusion field.
export const engineNeeds = {
  tracers: c => Number(c.particles ?? 0) > 0,
  swarm: c => !!c.swarm,
  rd: c => !!c.rdEnabled || (!!c.pourEnabled && Number(c.pourMode ?? 0) === 2),
  physarum: c => !!c.physarum,
  mpm: c => !!c.mpmEnabled,
  petals: c => !!c.petalsEnabled,
  pour: c => !!c.pourEnabled,
  rigids: c => !!c.rigidsEnabled,
  ribbons: c => !!c.ribbonsEnabled,
  waves: c => !!c.wavesEnabled,
  lightning: c => !!c.lightningEnabled,
  aurora: c => c.mode === 1 && c.neonCurtain === 1,
  satin: c => c.mode === 13 && (c.licTint === 3 || c.licTint === 4),
  nematic: c => c.mode === 13 && c.licTint === 5,
  foam: c => c.mode === 5 && (c.filmFoam === 1 || c.filmFoam === 2),
  bomb: c => c.mode === 5 && c.filmFoam === 2,
  inkdrop: c => c.mode === 5 && c.filmFoam === 3,
  lava: c => c.mode === 16 && c.combLava === 1,
  sumi: c => c.mode === 3 && c.paperInk >= 1,
  glass: c => c.mode === 14 && c.causticsSource === 4,
  caustics: c => c.mode === 14 && !(c.causticsSource >= 4),
  frost: c => c.mode === 14 && c.causticsSource === 5,
  fireworks: c => c.mode === 16 && c.combLava === 2,
  jellies: c => c.mode === 14 && c.causticsSource === 6,
  icefield: c => c.mode === 1 && c.neonCurtain === 2,
  lanterns: c => c.mode === 16 && c.combLava === 3,
  radiance: c => !!c.giEnabled,
  watermill: c => !!c.watermillEnabled
};

// Stands in for an engine that is not there: every method exists and returns null.
// "then" stays undefined so awaiting it does not hang on a fake thenable.
export const inertEngine = new Proxy({}, { get: (_, key) => key === "then" ? undefined : () => null });

/**
 * makers: { name: device => Promise<engine> }. install(name, engine) runs once per engine that is ready.
 * onChange(name, state, error) follows every change: "preparing", "ready" or "failed".
 * isGone(): the device was released or lost; whatever finishes afterwards is dropped.
 */
export function makeEngineRegistry(device, makers, { install = () => {}, onChange = () => {}, isGone = () => false } = {}) {
  const entries = new Map(Object.keys(makers).map(name => [name, { state: "absent", engine: inertEngine, error: null, promise: null }]));

  async function build(name, entry) {
    const guard = guardedDevice(device);
    let engine = null, error = null;
    try { engine = await makers[name](guard.device); } catch (err) { error = err; }
    error = (await guard.settle()) ?? error;
    if (isGone()) return;
    if (error) {
      entry.state = "failed";
      entry.error = error.message || String(error);
    } else {
      entry.state = "ready";
      entry.engine = engine;
      install(name, engine);
    }
    onChange(name, entry.state, entry.error);
  }

  // Never rejects: read state() or failures() afterwards.
  function request(name) {
    const entry = entries.get(name);
    if (!entry) return Promise.resolve();
    if (!entry.promise) {
      entry.state = "preparing";
      entry.promise = build(name, entry);
      onChange(name, entry.state, null);
    }
    return entry.promise;
  }

  const settled = name => { const { state } = entries.get(name); return state === "ready" || state === "failed"; };
  const missing = config => [...entries.keys()].filter(name => !settled(name) && engineNeeds[name]?.(config));

  return {
    request,
    missing,
    state: name => entries.get(name)?.state ?? "absent",
    states: () => Object.fromEntries([...entries].map(([name, e]) => [name, e.state])),
    failures: () => Object.fromEntries([...entries].filter(([, e]) => e.state === "failed").map(([name, e]) => [name, e.error])),
    prepare: config => Promise.all(missing(config).map(request)),
    // Runs fn(engine) now if the engine is there, otherwise once it is; resolves to its result, null on failure.
    async use(name, fn) {
      await request(name);
      const entry = entries.get(name);
      return entry?.state === "ready" ? fn(entry.engine) : null;
    },
    // One after the other: a scene chosen meanwhile gets its engine without queueing behind the rest.
    // When lazy is true (eco profile or light hardware), optional engines compile only on demand.
    async warmUp({ lazy = false } = {}) {
      if (lazy) return;
      for (const name of entries.keys()) { if (isGone()) return; await request(name); }
    }
  };
}

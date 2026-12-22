// A1: Pure, fail-closed project serialization & validation (.sillage.json).
// Extracted from web/app.js so project I/O is testable without a browser.
import { validateTimeline, pickRecoverySnapshot, rotateRecovery } from "./contracts.js";

export const projectFormat = "sillage-projet";

export function cloneElements(list) {
  return Array.isArray(list)
    ? list.map(e => ({ ...e, pos: [...e.pos], axis: [...(e.axis ?? [1, 0])], tint: [...(e.tint ?? [1, 1, 1])] }))
    : [];
}

// The sources of a preset, brought closer to the middle when a narrow screen (span: visible share of the
// domain's width) would cut some of them off. Their order and symmetry stay.
export function elementsInView(list, span) {
  const reach = Math.max(0, ...list.map(e => Math.abs(e.pos[0] - .5)));
  const scale = Math.min(1, Math.max(.02, span / 2 - .05) / Math.max(reach, 1e-6));
  return scale < 1 ? list.map(e => ({ ...e, pos: [.5 + (e.pos[0] - .5) * scale, e.pos[1]] })) : list;
}

export function buildProjectPayload({ name, scene, look, lab, mine, timeline, values, elements, walls, photo }) {
  return {
    format: projectFormat,
    version: 1,
    savedAt: new Date().toISOString(),
    name,
    scene,
    look: look || null,
    lab: lab || null,
    ...(mine ? { mine } : {}),
    ...(timeline ? { timeline } : {}),
    values,
    elements: cloneElements(elements),
    walls,
    photo: photo ?? null
  };
}

export function validateProjectData(p, { looks, experiments, elementLabels, maxElements, mineChoices }) {
  const finite = v => typeof v === "number" && Number.isFinite(v);
  const point = v => Array.isArray(v) && v.length >= 2 && finite(v[0]) && finite(v[1]);
  if (!p || typeof p !== "object") return "ce n’est pas un fichier de projet.";
  if (p.format !== projectFormat) return "ce fichier ne vient pas de Sillage.";
  if (p.version !== 1) return `version ${p.version} non prise en charge par cette version de Sillage.`;
  if (![0, 1, 2, 3].includes(p.scene)) return "scène inconnue.";
  if (p.look !== null && !Object.hasOwn(looks, p.look)) return `préréglage « ${p.look} » absent de cette version.`;
  if (p.lab === "mine") {
    if (!p.mine || typeof p.mine !== "object" || !Object.hasOwn(mineChoices, p.mine.param) || p.mine.valueA === undefined || p.mine.valueB === undefined) {
      return "comparaison personnelle incomplète.";
    }
  } else if (p.lab !== null && !Object.hasOwn(experiments, p.lab)) {
    return `expérience « ${p.lab} » absente de cette version.`;
  }
  if (!p.values || typeof p.values !== "object" || Array.isArray(p.values)) return "réglages illisibles.";
  if (!Array.isArray(p.elements) || p.elements.length > maxElements) return "liste d’éléments illisible.";
  for (const e of p.elements) {
    if (!e || !Object.hasOwn(elementLabels, e.kind) || !point(e.pos) || !point(e.axis) || !Array.isArray(e.tint) || e.tint.length < 3 || !e.tint.slice(0, 3).every(finite) || !finite(e.radius)) {
      return "un élément est incomplet.";
    }
    for (const key of ["strength", "spin", "hue", "load"]) {
      if (e[key] !== undefined && !finite(e[key])) return "un élément est incomplet.";
    }
  }
  if (!Array.isArray(p.walls) || p.walls.length > 20000) return "murs illisibles.";
  for (const w of p.walls) {
    if (!w || !point(w.start) || !point(w.end) || !finite(w.radius) || !finite(w.mode)) return "un tracé de mur est illisible.";
  }
  if (p.photo !== null && p.photo !== undefined && !(typeof p.photo === "string" && p.photo.startsWith("data:image/"))) {
    return "image jointe illisible.";
  }
  const tlErr = validateTimeline(p.timeline);
  if (tlErr) return tlErr;
  return null;
}

// C1: Local recovery store in IndexedDB: this session's work and the previous session's
// (written only on committed edits, never per frame).
const RECOVERY_DB = "sillage-recovery-v1";
const RECOVERY_STORE = "snapshots";

function openRecoveryDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { resolve(null); return; }
    const req = indexedDB.open(RECOVERY_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(RECOVERY_STORE)) db.createObjectStore(RECOVERY_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveRecoverySnapshot(payload) {
  try {
    const db = await openRecoveryDb();
    if (!db) return false;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(RECOVERY_STORE, "readwrite");
      const store = tx.objectStore(RECOVERY_STORE);
      const latest = store.get("latest"), previous = store.get("previous");
      // Requests of one transaction complete in order: both results are ready here.
      previous.onsuccess = () => {
        const next = rotateRecovery(latest.result, previous.result, payload);
        if (next.previous) store.put(next.previous, "previous");
        store.put(next.latest, "latest");
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
    return true;
  } catch {
    return false;
  }
}

export async function loadRecoverySnapshot(session) {
  try {
    const db = await openRecoveryDb();
    if (!db) return null;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(RECOVERY_STORE, "readonly");
      const store = tx.objectStore(RECOVERY_STORE);
      const latest = store.get("latest"), previous = store.get("previous");
      tx.oncomplete = () => { db.close(); resolve(pickRecoverySnapshot(latest.result, previous.result, session)); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  } catch {
    return null;
  }
}

export async function clearRecoverySnapshots() {
  try {
    const db = await openRecoveryDb();
    if (!db) return;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(RECOVERY_STORE, "readwrite");
      tx.objectStore(RECOVERY_STORE).clear();
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  } catch {}
}

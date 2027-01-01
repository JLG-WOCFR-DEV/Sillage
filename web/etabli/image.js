// Choices about the picture (lights, shadows, materials, water, tone), kept in the browser. render.js reads `image` at every frame.
const KEY = "etabli.image.v1";
// Quality: grid of the light, and most pixels drawn for one point of the page.
export const qualities = [["eco", "Léger", 1], ["standard", "Normal", 1.5], ["ultra", "Ultra", 2]];
const groups = [
  ["Lumières", [["light", "Éclairage", 0, 2, 1, "Force de toute la lumière qui voyage dans la scène"], ["lamps", "Objets lumineux", 0, 2, 1, "Force des lampes et des objets allumés"], ["bounce", "Rebonds", 0, 1.5, .7, "Lumière renvoyée par les murs et les objets"]]],
  ["Ombres", [["shadow", "Opacité", 0, 1, 1, "À zéro, la lumière traverse les objets"], ["wall", "Ombre au mur", 0, 1, .6, "Ombre douce des objets sur le fond"]]],
  ["Matières", [["detail", "Détail", 0, 1, 1, "Dessin des matières : veines, grains, joints"], ["relief", "Relief", 0, 2, 1, "Arrondi des bords, creux et reflets"]]],
  ["Eau", [["clear", "Transparence", 0, 1, .25, "Laisse voir le fond et passer la lumière"], ["shine", "Reflets", 0, 2, 1, "Éclat de la surface et lumière dansante"]]],
  ["Fumée", [["smoke", "Durée", 0, 1, .75, "À zéro, la fumée s’efface vite. Au maximum, elle remplit la pièce et y reste"]]],
  ["Image", [["exposure", "Exposition", .5, 1.8, 1], ["contrast", "Contraste", .6, 1.5, 1], ["colour", "Couleurs", 0, 1.6, 1], ["corners", "Coins sombres", 0, 1, .45]]]
];
const rows = groups.flatMap(([, list]) => list), usual = () => ({ quality: innerWidth < 760 ? "standard" : "ultra", ...Object.fromEntries(rows.map(r => [r[0], r[4]])) });
export const image = usual();
try {
  const saved = JSON.parse(localStorage.getItem(KEY)) ?? {};
  if (qualities.some(q => q[0] === saved.quality)) image.quality = saved.quality;
  for (const [key, , low, high] of rows) if (Number.isFinite(saved[key])) image[key] = Math.min(high, Math.max(low, saved[key]));
} catch {}

// Fills the panel. `resized` is called when the number of pixels changes.
export function buildPanel(panel, resized) {
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(image)); } catch {} }, show = [];
  const make = (tag, props = {}, ...inside) => { const e = Object.assign(document.createElement(tag), props); e.append(...inside); return e; };
  const quality = make("div", { className: "choice" }); quality.setAttribute("role", "group"); quality.setAttribute("aria-label", "Qualité");
  for (const [key, name] of qualities) { const b = make("button", { type: "button", textContent: name, onclick: () => { image.quality = key; refresh(); save(); resized(); } }); quality.append(b); show.push(() => b.setAttribute("aria-pressed", String(image.quality === key))); }
  const reset = make("button", { type: "button", className: "reset", textContent: "Tout remettre", onclick: () => { Object.assign(image, usual()); refresh(); save(); resized(); } });
  panel.append(make("div", { className: "row head" }, make("b", { textContent: "Image" }), reset), quality);
  for (const [title, list] of groups) panel.append(make("fieldset", {}, make("legend", { textContent: title }), ...list.map(([key, name, low, high, , title_ = ""]) => {
    const input = make("input", { type: "range", min: low, max: high, step: .01, id: "image-" + key, oninput: () => { image[key] = Number(input.value); refresh(); save(); } }), out = make("output");
    show.push(() => { input.value = image[key]; out.textContent = Math.round(100 * image[key]) + " %"; });
    return make("label", { className: "row", title: title_ }, make("span", { textContent: name }), input, out);
  })));
  const refresh = () => show.forEach(f => f());
  refresh();
}

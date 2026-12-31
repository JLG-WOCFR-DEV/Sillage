// Names and advice over the scene. A label has a place (`x`, `y`), or follows the body of a given name (`on`, see `named` in world.js): never keep
// the body itself, Undo and files make new ones. `side`: the first place to try around the body. `until(world)`: the advice has been followed.
const SIDES = ["above", "below", "right", "left"], GAP = 6, THUMB = 34;

export function makeLabels(box, nameOf) {
  const phone = matchMedia("(max-width:760px)"), tag = document.createElement("span"); tag.className = "held";
  let list = [], walls = [], looked = -1e9;
  const hits = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  function show(labels = []) {
    list = labels.map(l => { const node = document.createElement("span"); node.textContent = l.text; return { ...l, node, at: null, drawn: "" }; });
    box.replaceChildren(...list.map(l => l.node), tag); looked = -1e9;
  }
  // x: middle of the text, y: its top.
  const put = (node, x, y) => { const to = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; if (node.style.transform !== to) node.style.transform = to; node.style.visibility = ""; };
  const hide = node => { node.style.visibility = "hidden"; };
  const around = (item, eye, w, h, more = 0) => {
    const x = (item.x - eye.x) / eye.css, y = (item.y - eye.y) / eye.css, r = item.reach / eye.css + GAP + more;
    return { above: [x, y - r - h], below: [x, y + r], right: [x + r + w / 2, y - h / 2], left: [x - r - w / 2, y - h / 2] };
  };
  function step(world, eye, now) {
    const held = world.held?.item, body = held?.soft ?? held;
    // A phone has no room for all the names: only that of the body in the hand, above the thumb.
    if (phone.matches) {
      if (!body) { hide(tag); return; }
      const text = list.find(l => l.on && l.on === body.spec?.name)?.text ?? nameOf(held); if (tag.textContent !== text) tag.textContent = text;
      const w = tag.offsetWidth, [x, y] = around(body, eye, w, tag.offsetHeight, THUMB).above; put(tag, Math.max(w / 2 + GAP, Math.min(innerWidth - w / 2 - GAP, x)), Math.max(GAP, y)); return;
    }
    // Sizes and bars change rarely: reading them at every picture would cost a layout.
    if (now - looked > 250) { looked = now; walls = [...document.querySelectorAll(".bar,#image")].map(e => e.getBoundingClientRect()).filter(r => r.width).map(r => [r.left, r.top, r.right, r.bottom]); for (const l of list) { l.w = l.node.offsetWidth; l.h = l.node.offsetHeight; } }
    const taken = [...walls], area = (l, [x, y]) => [x - l.w / 2, y, x + l.w / 2, y + l.h], moving = [];
    for (const l of list) {
      if (l.until?.(world)) { hide(l.node); continue; }
      if (l.on) { const item = world.named(l.on); if (item) moving.push([l, item]); else hide(l.node); continue; }
      const at = [(l.x - eye.x) / eye.css, (l.y - eye.y) / eye.css]; put(l.node, ...at); taken.push(area(l, at));
    }
    // The body in the hand chooses first. A label keeps its side as long as it is free: it must not jump.
    for (const [l, item] of moving.sort((a, b) => (b[1] === held) - (a[1] === held))) {
      const spots = around(item, eye, l.w, l.h), free = side => { const a = area(l, spots[side]); return a[0] > 0 && a[1] > 0 && a[2] < innerWidth && a[3] < innerHeight && !taken.some(t => hits(a, t)); };
      l.at = [l.at, l.side, ...SIDES].find(side => side && free(side)) ?? null;
      if (!l.at) { hide(l.node); continue; }
      put(l.node, ...spots[l.at]); taken.push(area(l, spots[l.at]));
    }
  }
  return { show, step };
}

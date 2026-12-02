// Overlay drawn on the camera monitor: what the optical flow sees and how it
// pushes the fluid. The analysis runs on the CPU on the same mirrored 320×200
// frame the solver uploads. It uses Lucas–Kanade on an 80×50 grey image,
// pooled into 16×10 cells. Divergence of that field stands for pressure:
// converging motion compresses the fluid, diverging motion opens it.
const GW = 80, GH = 50, CW = 16, CH = 10, CELL = 5;

export const hudLayers = ["vectors", "pressure", "shapes", "fluid", "hud"];

export function makeCameraHud() {
  const overlay = document.createElement("canvas");
  overlay.className = "camera-hud";
  const ctx = overlay.getContext("2d");
  const grey = new Float32Array(GW * GH), prev = new Float32Array(GW * GH);
  const u = new Float32Array(CW * CH), v = new Float32Array(CW * CH), pressure = new Float32Array(CW * CH);
  let hasPrev = false, lastTime = 0, fps = 30, shapes = [], stats = { speed: 0, angle: 0, push: 0, centroid: null, pressure: 0 };

  function sampleGrey(frame) {
    const data = frame.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, frame.width, frame.height).data;
    const sx = frame.width / GW, sy = frame.height / GH;
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      let sum = 0;
      for (let j = 0; j < sy; j += 2) for (let i = 0; i < sx; i += 2) {
        const o = ((Math.floor(y * sy + j)) * frame.width + Math.floor(x * sx + i)) * 4;
        sum += .299 * data[o] + .587 * data[o + 1] + .114 * data[o + 2];
      }
      grey[y * GW + x] = sum / (Math.ceil(sx / 2) * Math.ceil(sy / 2)) / 255;
    }
  }

  // Lucas–Kanade per cell with a window one cell wider on each side.
  function solveFlow() {
    for (let cy = 0; cy < CH; cy++) for (let cx = 0; cx < CW; cx++) {
      let a = 0, b = 0, c = 0, d = 0, e = 0;
      for (let y = Math.max(1, cy * CELL - 2); y < Math.min(GH - 1, cy * CELL + CELL + 2); y++) {
        for (let x = Math.max(1, cx * CELL - 2); x < Math.min(GW - 1, cx * CELL + CELL + 2); x++) {
          const i = y * GW + x;
          const ix = (grey[i + 1] - grey[i - 1] + prev[i + 1] - prev[i - 1]) * .25;
          const iy = (grey[i + GW] - grey[i - GW] + prev[i + GW] - prev[i - GW]) * .25;
          const it = grey[i] - prev[i];
          a += ix * ix; b += ix * iy; c += iy * iy; d += ix * it; e += iy * it;
        }
      }
      const det = a * c - b * b, k = cy * CW + cx;
      let fu = 0, fv = 0;
      if (det > 1e-5 && a + c > .01) { fu = (-c * d + b * e) / det; fv = (b * d - a * e) / det; }
      const m = Math.hypot(fu, fv);
      if (m > 3) { fu *= 3 / m; fv *= 3 / m; }
      u[k] += (fu - u[k]) * .55; v[k] += (fv - v[k]) * .55;
    }
  }

  function analysePressure() {
    let total = 0;
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
      const k = y * CW + x;
      const du = (u[y * CW + Math.min(CW - 1, x + 1)] - u[y * CW + Math.max(0, x - 1)]) * .5;
      const dv = (v[Math.min(CH - 1, y + 1) * CW + x] - v[Math.max(0, y - 1) * CW + x]) * .5;
      pressure[k] += (-(du + dv) - pressure[k]) * .5;
      total += Math.abs(pressure[k]);
    }
    return total / (CW * CH);
  }

  // Connected regions of moving cells, largest first.
  function findShapes(threshold) {
    const seen = new Uint8Array(CW * CH), found = [];
    for (let start = 0; start < CW * CH; start++) {
      if (seen[start] || Math.hypot(u[start], v[start]) < threshold) continue;
      const stack = [start]; seen[start] = 1;
      let x0 = CW, y0 = CH, x1 = 0, y1 = 0, su = 0, sv = 0, n = 0, wx = 0, wy = 0, w = 0;
      while (stack.length) {
        const k = stack.pop(), x = k % CW, y = (k / CW) | 0, m = Math.hypot(u[k], v[k]);
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        su += u[k]; sv += v[k]; n++; wx += (x + .5) * m; wy += (y + .5) * m; w += m;
        for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
          if (nx < 0 || ny < 0 || nx >= CW || ny >= CH) continue;
          const nk = ny * CW + nx;
          if (!seen[nk] && Math.hypot(u[nk], v[nk]) >= threshold) { seen[nk] = 1; stack.push(nk); }
        }
      }
      if (n >= 2) found.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, u: su / n, v: sv / n, cells: n, cx: wx / w, cy: wy / w, energy: w });
    }
    return found.sort((a, b) => b.energy - a.energy).slice(0, 4);
  }

  function analyse(frame) {
    const now = performance.now();
    if (lastTime) fps += (1000 / Math.max(1, now - lastTime) - fps) * .2;
    lastTime = now;
    sampleGrey(frame);
    if (hasPrev) solveFlow();
    prev.set(grey); hasPrev = true;
    const meanPressure = analysePressure();
    let su = 0, sv = 0, sm = 0, wx = 0, wy = 0;
    for (let k = 0; k < CW * CH; k++) {
      const m = Math.hypot(u[k], v[k]);
      su += u[k]; sv += v[k]; sm += m; wx += (k % CW + .5) * m; wy += (((k / CW) | 0) + .5) * m;
    }
    // Speed in reference cells per second: 80 grey pixels span 320 cells.
    const speed = sm / (CW * CH) * 4 * fps;
    stats = { speed, angle: Math.atan2(sv, su), push: Math.min(1, sm / (CW * CH) / .6), pressure: meanPressure,
      centroid: sm > .8 ? [wx / sm, wy / sm] : null };
    shapes = findShapes(.28);
  }

  function arrow(x, y, dx, dy, head, colour, width) {
    const len = Math.hypot(dx, dy);
    if (len < .5) return;
    const ux = dx / len, uy = dy / len, ex = x + dx, ey = y + dy;
    ctx.strokeStyle = ctx.fillStyle = colour; ctx.lineWidth = width;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(ex, ey); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(ex, ey);
    ctx.lineTo(ex - ux * head - uy * head * .55, ey - uy * head + ux * head * .55);
    ctx.lineTo(ex - ux * head + uy * head * .55, ey - uy * head - ux * head * .55);
    ctx.fill();
  }
  function brackets(x0, y0, x1, y1, size, colour, width) {
    ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.beginPath();
    for (const [x, y, sx, sy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
      ctx.moveTo(x + sx * size, y); ctx.lineTo(x, y); ctx.lineTo(x, y + sy * size);
    }
    ctx.stroke();
  }
  function tag(text, x, y, colour, s) {
    ctx.font = `600 ${9 * s}px Consolas, monospace`;
    const w = ctx.measureText(text).width + 8 * s, h = 13 * s;
    ctx.fillStyle = colour; ctx.fillRect(x, y - h, w, h);
    ctx.fillStyle = "#0b0c10"; ctx.fillText(text, x + 4 * s, y - 3.5 * s);
  }
  function label(text, x, y, s, align = "left", colour = "#eef0e6") {
    ctx.font = `${9.5 * s}px Consolas, monospace`; ctx.textAlign = align;
    ctx.fillStyle = "#000a"; ctx.fillText(text, x + s, y + s);
    ctx.fillStyle = colour; ctx.fillText(text, x, y); ctx.textAlign = "left";
  }

  // `layers` is a Set of enabled layer names; `fluid` the WebGPU canvas or null.
  function draw(layers, fluid, gain = 1) {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const W = Math.round(overlay.clientWidth * dpr), H = Math.round(overlay.clientHeight * dpr);
    if (!W || !H) return;
    if (overlay.width !== W || overlay.height !== H) { overlay.width = W; overlay.height = H; }
    ctx.clearRect(0, 0, W, H);
    // Text and strokes grow a little with the card, not proportionally.
    const s = dpr * Math.max(.85, Math.min(1.25, overlay.clientWidth / 260)), cw = W / CW, ch = H / CH;
    if (layers.has("fluid") && fluid) {
      ctx.save(); ctx.globalAlpha = .5; ctx.globalCompositeOperation = "screen";
      ctx.drawImage(fluid, 0, 0, W, H); ctx.restore();
    }
    if (layers.has("pressure")) {
      for (let k = 0; k < CW * CH; k++) {
        const p = pressure[k], a = Math.min(.5, Math.abs(p) * 2.2);
        if (a < .03) continue;
        ctx.fillStyle = p > 0 ? `rgba(255,86,72,${a})` : `rgba(64,150,255,${a})`;
        ctx.fillRect((k % CW) * cw, ((k / CW) | 0) * ch, cw + .5, ch + .5);
      }
    }
    if (layers.has("vectors")) {
      for (let k = 0; k < CW * CH; k++) {
        const m = Math.hypot(u[k], v[k]);
        if (m < .08) continue;
        const t = Math.min(1, m / 1.6), hue = 188 + 130 * t;
        arrow((k % CW + .5) * cw, (((k / CW) | 0) + .5) * ch, u[k] * cw * 1.1, v[k] * ch * 1.1, 3.6 * s, `hsla(${hue},95%,${62 + 25 * t}%,${.55 + .45 * t})`, 1.5 * s);
      }
    }
    if (layers.has("shapes")) {
      shapes.forEach((shape, i) => {
        const x0 = shape.x0 * cw, y0 = shape.y0 * ch, x1 = shape.x1 * cw, y1 = shape.y1 * ch;
        const colour = ["#ffe066", "#7cf5ff", "#ff8fd8", "#a8ff8f"][i];
        brackets(x0, y0, x1, y1, Math.min(10 * s, (x1 - x0) / 3), colour, 1.4 * s);
        ctx.setLineDash([2 * s, 3 * s]); ctx.strokeStyle = colour + "66"; ctx.lineWidth = s; ctx.strokeRect(x0, y0, x1 - x0, y1 - y0); ctx.setLineDash([]);
        const speed = Math.round(Math.hypot(shape.u, shape.v) * 4 * fps);
        tag(`F${i + 1} · ${speed}`, x0, Math.max(14 * s, y0 - 2 * s), colour, s);
        arrow(shape.cx * cw, shape.cy * ch, shape.u * cw * 2.4, shape.v * ch * 2.4, 5 * s, colour, 2 * s);
      });
    }
    if (layers.has("hud")) {
      const m = 6 * s;
      brackets(m, m, W - m, H - m, 12 * s, "#ffffffb0", 1.2 * s);
      if (stats.centroid) {
        const [x, y] = [stats.centroid[0] * cw, stats.centroid[1] * ch];
        ctx.strokeStyle = "#ffffffcc"; ctx.lineWidth = s; ctx.beginPath();
        ctx.arc(x, y, 6 * s, 0, Math.PI * 2);
        ctx.moveTo(x - 11 * s, y); ctx.lineTo(x - 3 * s, y); ctx.moveTo(x + 3 * s, y); ctx.lineTo(x + 11 * s, y);
        ctx.moveTo(x, y - 11 * s); ctx.lineTo(x, y - 3 * s); ctx.moveTo(x, y + 3 * s); ctx.lineTo(x, y + 11 * s);
        ctx.stroke();
      }
      const blink = (performance.now() / 600 | 0) % 2;
      ctx.fillStyle = blink ? "#ff4d4d" : "#ff4d4d55"; ctx.beginPath(); ctx.arc(m + 8 * s, m + 10 * s, 3 * s, 0, Math.PI * 2); ctx.fill();
      label(`LIVE ${Math.round(fps)} i/s`, m + 15 * s, m + 13.5 * s, s);
      label(`FLUX ${Math.round(stats.speed)} c/s`, W - m - 6 * s, m + 13.5 * s, s, "right");
      const sign = stats.pressure >= 0 ? "+" : "−";
      label(`PRESSION ${sign}${(Math.abs(stats.pressure) * 10).toFixed(2)}`, m + 6 * s, H - m - 16 * s, s);
      // Push gauge: mean motion times the camera coupling.
      const gx = m + 6 * s, gy = H - m - 9 * s, gw = W * .42, push = Math.min(1, stats.push * gain);
      ctx.fillStyle = "#ffffff26"; ctx.fillRect(gx, gy, gw, 3 * s);
      const grad = ctx.createLinearGradient(gx, 0, gx + gw, 0); grad.addColorStop(0, "#7cf5ff"); grad.addColorStop(1, "#ff5fd2");
      ctx.fillStyle = grad; ctx.fillRect(gx, gy, gw * push, 3 * s);
      for (let i = 1; i < 5; i++) { ctx.fillStyle = "#000a"; ctx.fillRect(gx + gw * i / 5, gy, s, 3 * s); }
      label("POUSSÉE", gx + gw + 5 * s, gy + 3.5 * s, s, "left", "#cfd2c8");
      // Compass: dominant direction of the whole frame.
      const r = 11 * s, ox = W - m - r - 4 * s, oy = H - m - r - 4 * s;
      ctx.strokeStyle = "#ffffff70"; ctx.lineWidth = s; ctx.beginPath(); ctx.arc(ox, oy, r, 0, Math.PI * 2); ctx.stroke();
      if (stats.push > .04) arrow(ox, oy, Math.cos(stats.angle) * r * .9, Math.sin(stats.angle) * r * .9, 4 * s, "#ffe066", 1.6 * s);
    }
  }

  function reset() { hasPrev = false; u.fill(0); v.fill(0); pressure.fill(0); shapes = []; lastTime = 0; }
  return { canvas: overlay, analyse, draw, reset, get stats() { return stats; }, get shapes() { return shapes; } };
}

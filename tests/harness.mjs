// Minimal headless-Chrome harness for Sillage regression scenarios.
// Serves web/ itself (optionally rewriting files to inject faults) and drives the page over CDP.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = join(repo, "web");
const types = { html: "text/html", js: "text/javascript", css: "text/css", wgsl: "text/plain", webp: "image/webp", png: "image/png", jpg: "image/jpeg" };
const chromeCandidates = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome"
].filter(Boolean);

export { wait };

// Scripts and shaders of web/ as they were at a git revision, in a temporary folder, to compare with the working copy.
export function exportRevision(revision, { prefix = "" } = {}) {
  const git = (...a) => execFileSync("git", a, { cwd: repo, maxBuffer: 1 << 28 });
  const dir = mkdtempSync(join(tmpdir(), "sillage-rev-"));
  for (const path of git("ls-tree", "--name-only", revision, "web/").toString().split("\n").filter(p => /\.(js|wgsl|html|css)$/.test(p))) {
    let data = git("show", `${revision}:${path}`);
    if (prefix && path === "web/solver.js") data = data.toString().replace('"./fluid.wgsl"', `"/${prefix}/fluid.wgsl"`);
    writeFileSync(join(dir, path.slice(4)), data);
  }
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

export async function launch({ width = 1280, height = 800, mobile = false, touch = false, rewrite = {}, chromeArgs = [], root = webRoot, mounts = {}, origin = null } = {}) {
  const server = createServer((req, res) => {
    let file = decodeURIComponent(req.url.split("?")[0].slice(1)) || "index.html";
    if (file === "output") file = "output.html";
    if (!/^[\w./-]+$/.test(file) || file.includes("..")) { res.writeHead(404).end(); return; }
    try {
      const mount = Object.keys(mounts).find(name => file.startsWith(name + "/"));
      const path = mount ? join(mounts[mount], file.slice(mount.length + 1)) : join(root, file);
      // An exported revision holds no pictures: those come from the working copy.
      let data = readFileSync(existsSync(path) ? path : join(webRoot, file));
      if (rewrite[file]) data = rewrite[file](data.toString());
      res.writeHead(200, { "Content-Type": types[extname(file).slice(1)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(data);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  // origin: pages of a server started elsewhere, the real serve.mjs for instance.
  const url = origin ?? `http://127.0.0.1:${server.address().port}/`;
  const profile = mkdtempSync(join(tmpdir(), "sillage-test-"));
  const chromePath = chromeCandidates.find(p => existsSync(p));
  if (!chromePath) throw Error("Chrome introuvable : définissez CHROME.");
  const chrome = spawn(chromePath, ["--headless=new", "--no-first-run", "--enable-unsafe-webgpu", "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream", "--remote-debugging-port=0", `--user-data-dir=${profile}`, ...chromeArgs, "about:blank"], { stdio: "ignore" });
  let port;
  for (let i = 0; i < 100 && !port; i++) { await wait(100); try { port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch {} }
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(tabs.find(t => t.type === "page").webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map(); const errors = []; const warnings = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); return; }
    // Extensions installed for the whole machine join every new profile. One that opens its welcome tab hides the
    // tested page, which then gets no animation frame: such a tab is closed at once.
    const tab = /^Target\.target(Created|InfoChanged)$/.test(m.method) && m.params.targetInfo;
    if (tab && tab.type === "page" && /^https?:/.test(tab.url) && !tab.url.startsWith(url)) send("Target.closeTarget", { targetId: tab.targetId }).then(() => send("Page.bringToFront")).catch(() => {});
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type))
      (m.params.type === "error" ? errors : warnings).push(m.params.args.map(a => a.value ?? a.description).join(" "));
  };
  const send = (method, params = {}) => new Promise((r, j) => {
    pending.set(++id, m => m.error ? j(Error(method + ": " + m.error.message)) : r(m.result));
    ws.send(JSON.stringify({ id, method, params }));
  });
  const ev = async expression => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  await send("Runtime.enable"); await send("Page.enable"); await send("Target.setDiscoverTargets", { discover: true });
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  // Touch emulation makes (pointer: coarse) and (hover: none) match, like a phone.
  if (touch) await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  // A headless page stays "hidden" (no animation frames) until it is brought to the front, sometimes more than once
  // when several browsers start together.
  const show = async () => {
    for (let i = 0; i < 40; i++) {
      await send("Page.bringToFront");
      if (await ev("document.visibilityState").catch(() => "") === "visible") return;
      await wait(100);
    }
  };
  const page = {
    url, send, ev, errors, warnings,
    // Waits until the studio is live (or has failed), then lets a few frames run.
    // Optional engines compile in the background after the first image: unless warm is false, wait for them,
    // so a scenario that calls the solver directly right after choosing a scene finds its engine.
    async open(path = "", settle = 1200, timeout = 30000, { warm = true } = {}) {
      await send("Page.bringToFront"); await send("Page.navigate", { url: url + path });
      const start = Date.now();
      while (Date.now() - start < timeout) {
        await wait(150);
        const ready = await page.ev(`!!window.__sillage || !!window.__etabli || document.getElementById("failure")?.hidden === false`).catch(() => false);
        if (ready) break;
      }
      await show();
      if (warm) await page.ev(`window.__sillage?.solver?.warmUp?.()`).catch(() => {});
      await wait(settle);
      await show();
    },
    // Reloads and waits for the new page's studio, however long this machine takes.
    async reload(settle = 900) {
      await page.ev(`window.__beforeReload=true`);
      await send("Page.reload");
      for (let i = 0; i < 200; i++) {
        await wait(150);
        if (await page.ev(`!window.__beforeReload && (!!window.__sillage || document.getElementById("failure")?.hidden === false)`).catch(() => false)) break;
      }
      await show();
      await page.ev(`window.__sillage?.solver?.warmUp?.()`).catch(() => {});
      await wait(settle);
      await show();
    },
    async key(key, { code = key, keyCode = 0, modifiers = 0 } = {}) {
      const text = key.length === 1 ? key : key === "Enter" ? "\r" : undefined;
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, modifiers, text });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, modifiers });
    },
    async mouse(type, x, y, button = "left") { await send("Input.dispatchMouseEvent", { type, x, y, button, clickCount: 1 }); },
    async close() { try { ws.close(); } catch {} chrome.kill(); server.close(); await wait(300);
      // Chrome's helpers hold the profile a little longer than Chrome itself: without retries it stays in the temp folder.
      try { rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch {} }
  };
  return page;
}

// Tiny assertion collector so one run reports every scenario.
export function suite() {
  const results = [];
  return {
    check(name, ok, detail = "") { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "✔" : "✘"} ${name}${detail ? " — " + detail : ""}`); },
    done() { const failed = results.filter(r => !r.ok); console.log(`\n${results.length - failed.length}/${results.length} vérifications réussies`); process.exitCode = failed.length ? 1 : 0; return failed; }
  };
}

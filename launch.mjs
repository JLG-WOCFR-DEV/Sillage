#!/usr/bin/env node
// Lanceur multiplateforme de Sillage.
//
//   node launch.mjs web [--no-open]   serveur local + navigateur
//   node launch.mjs native            serveur local + fenêtre nsh (Windows, macOS, Linux)
//
// Le serveur démarré ici s’arrête avec le lanceur. S’il tourne déjà, il est réutilisé.
// nsh 0.7.2 est téléchargé une fois dans .runtime/, empreintes SHA-256 vérifiées.
// NSH=/chemin/vers/nsh utilise un nsh déjà installé ; SILLAGE_NSH_TARGET change l’hôte (gpui par défaut).
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { chmod, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const base = "http://127.0.0.1:8731";
const args = process.argv.slice(2);
const mode = args.find(a => !a.startsWith("-")) ?? "web";

const release = "https://github.com/longbridge/nsh/releases/download/v0.7.2/";
const packages = {
  "windows-x86_64": { cli: ["nsh-windows-x86_64.zip", "f22684757c75e744a3ede334ee0f3c395970f81e975349f33295d61734b7d640"], gpui: ["nsh-gpui-windows-x86_64.tar.gz", "401ffbcd43ec1cea29db983c0714931b893b69720d31310a6757a85392359e42"] },
  "windows-arm64": { cli: ["nsh-windows-arm64.zip", "bc31a0682a0906929f5e8420cb955cd976384e606a8ce1629208431dd0458c30"], gpui: ["nsh-gpui-windows-arm64.tar.gz", "68a9e50b41d8151064971175245d7b8d3c771fbeff5f957c8ce09f8ae3109727"] },
  "macos-arm64": { cli: ["nsh-macos-arm64.tar.gz", "cac434767b137f0ba98e4bf609bcffa3daaa87f858c0036235a4be4a36986a42"], gpui: ["nsh-gpui-macos-arm64.tar.gz", "88bbb8bec4c74f235e79a53ad9093009865ea66c33c7db82ac387294342d9d89"] },
  "macos-x86_64": { cli: ["nsh-macos-x86_64.tar.gz", "b90c0d60e28cf48576b0bd39f0273755288ab3b30dde7373bfa373247534796b"], gpui: ["nsh-gpui-macos-x86_64.tar.gz", "b92ec9c7eeddd5e3414d2f1cc7a8905606a62ff20a9aebda69c4269e90be83db"] },
  "linux-x86_64": { cli: ["nsh-linux-x86_64.tar.gz", "cb087e1e6afeb4ce4c2e70d8f803ccffe376b0a73d48605e492ec50fbbd45bec"], gpui: ["nsh-gpui-linux-x86_64.tar.gz", "3ec4ebca8ee61ec7348ef0f67edd2d924977d0f92e715a614f6cc71c9356afcd"] },
  "linux-arm64": { cli: ["nsh-linux-arm64.tar.gz", "8ac73c12fb0936707eb2216f66b63c2b359bcb9d4b553c2cca13e6add5af84b0"], gpui: ["nsh-gpui-linux-arm64.tar.gz", "2e40eb4edbd05d38e03b3d2892495125a651d25eb02dec73fb068f1165f8441a"] },
};

let server = null;
const children = new Set();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stopAll(130));
if (!["web", "native"].includes(mode)) fail(`mode inconnu : ${mode}. Utiliser web ou native.`);

function fail(message) {
  console.error(`Sillage : ${message}`);
  stopAll(1);
}

function stopAll(code) {
  for (const child of children) if (child.exitCode === null) child.kill();
  process.exit(code);
}

function run(command, commandArgs, options = {}) {
  const child = spawn(command, commandArgs, { cwd: root, stdio: "inherit", ...options });
  children.add(child);
  child.on("exit", () => children.delete(child));
  return child;
}

async function healthy() {
  try {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1500) });
    return (await res.text()) === "sillage-webgpu-v1";
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await healthy()) {
    console.log(`Sillage · serveur déjà actif sur ${base}/`);
    return;
  }
  server = run(process.execPath, ["serve.mjs"]);
  let exited = false;
  server.once("exit", () => { exited = true; });
  for (let i = 0; i < 40 && !(await healthy()); i++) {
    if (exited) fail("le serveur ne peut pas ouvrir le port 8731.");
    await new Promise(r => setTimeout(r, 150));
  }
  if (!(await healthy())) fail("serveur indisponible sur le port 8731.");
}

function openBrowser(url) {
  const [command, commandArgs] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] :
    process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  spawn(command, commandArgs, { stdio: "ignore", detached: true }).on("error", () =>
    console.log(`Ouvrir ${url} dans un navigateur compatible WebGPU.`)).unref();
}

function platformKey() {
  const os = { win32: "windows", darwin: "macos", linux: "linux" }[process.platform];
  let arch = { x64: "x86_64", arm64: "arm64" }[process.arch];
  // Un Node x64 sous Rosetta sur Apple Silicon : prendre la version native.
  if (os === "macos" && arch === "x86_64") {
    try { if (execFileSync("sysctl", ["-n", "sysctl.proc_translated"]).toString().trim() === "1") arch = "arm64"; } catch {}
  }
  const key = `${os}-${arch}`;
  if (!packages[key]) fail(`aucun nsh précompilé pour ${process.platform} ${process.arch}.`);
  return key;
}

async function download(name, sha256, into) {
  const archive = join(root, ".runtime", name);
  console.log(`Téléchargement de ${name}…`);
  const res = await fetch(release + name);
  if (!res.ok) fail(`téléchargement impossible pour ${name} (${res.status}).`);
  const hash = createHash("sha256");
  const body = Readable.fromWeb(res.body);
  body.on("data", chunk => hash.update(chunk));
  await pipeline(body, createWriteStream(archive));
  if (hash.digest("hex") !== sha256) { await rm(archive, { force: true }); fail(`empreinte invalide pour ${name}.`); }
  const tar = spawn("tar", ["-xf", archive, "-C", into], { stdio: "inherit" });
  const code = await new Promise(r => tar.on("exit", r).on("error", () => r(-1)));
  if (code !== 0) fail(`extraction impossible pour ${name} (tar requis).`);
}

async function ensureNsh(target) {
  if (process.env.NSH) return process.env.NSH;
  const key = platformKey();
  const windows = key.startsWith("windows");
  // Le dossier historique .runtime/nsh reste celui de Windows x86_64 (launch.ps1).
  const runtime = join(root, ".runtime", key === "windows-x86_64" ? "nsh" : `nsh-${key}`);
  const exe = windows ? ".exe" : "";
  const cli = join(runtime, "nsh", "bin", `nsh${exe}`);
  const host = join(runtime, "nsh", "runtime", "gpui", `nsh-gpui-host${exe}`);
  await mkdir(runtime, { recursive: true });
  if (!existsSync(cli)) await download(...packages[key].cli, runtime);
  if (target === "gpui" && !existsSync(host)) await download(...packages[key].gpui, runtime);
  if (!windows) await chmod(cli, 0o755).catch(() => {});
  return cli;
}

await ensureServer();
if (mode === "web") {
  console.log(`Sillage · ${base}/`);
  if (!args.includes("--no-open")) openBrowser(`${base}/`);
  if (!server) process.exit(0);
  server.on("exit", code => process.exit(code ?? 0));
} else {
  const target = process.env.SILLAGE_NSH_TARGET || "gpui";
  const cli = await ensureNsh(target);
  if (process.platform === "linux") console.log("Linux : l’hôte natif demande GTK 4.14 ou plus récent (Ubuntu 24.04 et suivantes).");
  const app = run(cli, ["run", "native", "--target", target, "--window-size", "1280x900"]);
  app.on("error", error => fail(`nsh introuvable (${error.message}).`));
  app.on("exit", code => stopAll(code ?? 0));
}

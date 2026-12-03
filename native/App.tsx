import os from "os";
import process from "process";
import { mkdir, writeFile } from "fs/promises";
import {
  appInfo,
  Clipboard,
  effect,
  mount,
  platform,
  reduceMotion,
  Share,
  signal,
  Text,
  View,
  WebView,
  type WebViewRef
} from "nsh";
import { TitleBar } from "nsh/base";
import {
  isAvailable as desktopAvailable,
  Menu,
  Window,
  type Backdrop,
  type Display,
  type WindowMode,
  type WindowRef
} from "nsh/desktop";
import {
  Haptics,
  isAvailable as mobileAvailable,
  type HapticImpact
} from "nsh/mobile";

const PROTOCOL = "sillage.bridge.v1";

interface BridgeMessage {
  protocol?: string;
  type?: string;
  id?: number;
  action?: string;
  args?: Record<string, unknown>;
  payload?: Record<string, unknown>;
}

function safeArch(): string {
  try {
    return os.arch();
  } catch {
    return "";
  }
}

function serializeDisplay(display: Display | null | undefined) {
  if (!display) return null;
  return {
    name: display.name || "",
    scaleFactor: display.scaleFactor,
    refreshRate: display.refreshRate ?? null,
    bounds: display.bounds,
    cutouts: display.cutouts ?? []
  };
}

// The system title bar is hidden on desktop: Sillage draws its own dark bar,
// hosts the WebGPU WebView, and exposes a capability-gated native bridge.
function App() {
  let webViewRef: WebViewRef | null = null;
  let winRef: WindowRef | null = null;

  const sceneName = signal("Sillage");
  const paused = signal(false);
  const recording = signal(false);
  const windowMode = signal<WindowMode>("normal");
  const alwaysOnTop = signal(false);
  const backdrop = signal<Backdrop>("none");
  const activeDisplay = signal<Display | null>(null);
  const nativeShareAvailable = signal(false);

  Share.available()
    .then(ok => {
      nativeShareAvailable.set(ok);
      pushCapabilities();
    })
    .catch(() => nativeShareAvailable.set(false));

  function postToWeb(msg: Record<string, unknown>) {
    if (!webViewRef) return;
    try {
      webViewRef.postMessage(JSON.stringify({ protocol: PROTOCOL, ...msg }));
    } catch {}
  }

  function buildCapabilities() {
    const state = winRef?.state() ?? null;
    const disp = activeDisplay() ?? state?.display ?? null;
    const info = appInfo();
    const currentOs = platform.os;
    return {
      os: currentOs,
      osVersion: platform.version,
      arch: safeArch(),
      idiom: platform.idiom,
      desktop: desktopAvailable,
      mobile: mobileAvailable,
      app: {
        id: info.id,
        name: info.name,
        version: info.version,
        development: info.development
      },
      display: serializeDisplay(disp),
      window: {
        mode: state?.mode ?? windowMode(),
        focused: state?.focused ?? true,
        alwaysOnTop: alwaysOnTop(),
        backdrop: backdrop()
      },
      features: {
        customTitleBar: desktopAvailable,
        fullscreen: desktopAvailable,
        alwaysOnTop: desktopAvailable,
        backdrop: desktopAvailable && (currentOs === "windows" || currentOs === "macos"),
        nativeMenu: desktopAvailable,
        taskbarProgress: desktopAvailable && (currentOs === "windows" || currentOs === "macos"),
        haptics: mobileAvailable,
        nativeShare: nativeShareAvailable(),
        clipboardImage: currentOs !== "android",
        // The system share sheet takes files on macOS (AirDrop, Messages, Photos);
        // Windows has no share sheet in this runtime.
        shareImage: currentOs === "macos" && nativeShareAvailable() && !!process.dataDir,
        reduceMotion: reduceMotion(),
        // Reserved native acceleration hooks (reported honestly until a platform module is linked).
        neuralEngine: false,
        hardwareUpscaling: false
      }
    };
  }

  function pushCapabilities() {
    postToWeb({ type: "host:capabilities", payload: buildCapabilities() });
  }

  function sendAction(action: string, payload: Record<string, unknown> = {}) {
    postToWeb({ type: "host:action", action, payload });
  }

  function reply(id: number | undefined, ok: boolean, result?: unknown, error?: string) {
    if (!id) return;
    postToWeb({ type: "host:reply", id, ok, result, error });
  }

  async function handleCall(id: number | undefined, action: string, args: Record<string, unknown>) {
    try {
      switch (action) {
        case "window.setFullscreen": {
          if (!desktopAvailable || !winRef) throw new Error("Plein écran natif indisponible");
          const nextMode: WindowMode = args.enabled ? "fullScreen" : "normal";
          winRef.setMode(nextMode);
          windowMode.set(nextMode);
          pushCapabilities();
          reply(id, true, { mode: nextMode });
          return;
        }
        case "window.setAlwaysOnTop": {
          if (!desktopAvailable || !winRef) throw new Error("Mode premier plan indisponible");
          const enabled = !!args.enabled;
          winRef.set({ level: enabled ? "floating" : "normal" });
          alwaysOnTop.set(enabled);
          pushCapabilities();
          reply(id, true, { alwaysOnTop: enabled });
          return;
        }
        case "window.setBackdrop": {
          if (!desktopAvailable || !winRef) throw new Error("Matériau de fenêtre indisponible");
          const next = (args.backdrop === "window" || args.backdrop === "hud" ? args.backdrop : "none") as Backdrop;
          winRef.set({ backdrop: next });
          backdrop.set(next);
          pushCapabilities();
          reply(id, true, { backdrop: next });
          return;
        }
        case "share.image": {
          const dataUrl = typeof args.dataUrl === "string" ? args.dataUrl : "";
          if (!dataUrl.startsWith("data:image/png;base64,")) throw new Error("Image invalide");
          const dir = process.dataDir;
          if (!dir) throw new Error("Dossier de données indisponible");
          await mkdir(dir, { recursive: true });
          const binary = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          const path = `${dir}/Sillage.png`;
          await writeFile(path, bytes);
          const result = await Share.show({ title: typeof args.title === "string" ? args.title : "Sillage", files: [path] });
          reply(id, true, result);
          return;
        }
        case "clipboard.writeText": {
          const text = typeof args.text === "string" ? args.text : "";
          const status = await Clipboard.writeText(text);
          reply(id, true, { status });
          return;
        }
        case "clipboard.writeImage": {
          const dataUrl = typeof args.dataUrl === "string" ? args.dataUrl : "";
          if (!dataUrl.startsWith("data:image/")) throw new Error("Image invalide");
          await Clipboard.writeImage(dataUrl);
          reply(id, true, { copied: true });
          return;
        }
        case "share.show": {
          const result = await Share.show({
            title: typeof args.title === "string" ? args.title : "Sillage",
            text: typeof args.text === "string" ? args.text : undefined,
            url: typeof args.url === "string" ? args.url : undefined
          });
          reply(id, true, result);
          return;
        }
        case "haptics.selection": {
          if (mobileAvailable) Haptics.selection();
          reply(id, true, { ok: mobileAvailable });
          return;
        }
        case "haptics.impact": {
          if (mobileAvailable) {
            const style = (args.style as HapticImpact) || "light";
            Haptics.impact(style);
          }
          reply(id, true, { ok: mobileAvailable });
          return;
        }
        default:
          reply(id, false, undefined, `Action inconnue : ${action}`);
      }
    } catch (err) {
      reply(id, false, undefined, err instanceof Error ? err.message : String(err));
    }
  }

  function handleMessage(event: { data: string }) {
    const raw = event.data;
    if (!raw) return;
    if (raw === "En pause" || raw === "En direct") {
      paused.set(raw === "En pause");
      return;
    }
    let msg: BridgeMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "web:hello") {
      pushCapabilities();
    } else if (msg.type === "web:state" && msg.payload) {
      if (typeof msg.payload.sceneName === "string") sceneName.set(msg.payload.sceneName);
      if (typeof msg.payload.paused === "boolean") paused.set(msg.payload.paused);
      if (typeof msg.payload.recording === "boolean") {
        const isRec = msg.payload.recording;
        if (isRec !== recording()) {
          recording.set(isRec);
          if (desktopAvailable && winRef) {
            winRef.set({ progress: isRec ? { state: "indeterminate" } : null });
          }
        }
      }
    } else if (msg.type === "web:call" && typeof msg.action === "string") {
      void handleCall(msg.id, msg.action, msg.args ?? {});
    }
  }

  // Native desktop menu (macOS menu bar + desktop keyboard shortcuts).
  if (desktopAvailable) {
    effect(() => {
      const isTop = alwaysOnTop();
      Menu.setApplicationMenu([
        {
          label: "Sillage",
          submenu: [
            { role: "about" },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "showAll" },
            { type: "separator" },
            { role: "quit" }
          ]
        },
        {
          label: "Fichier",
          submenu: [
            { label: "Enregistrer l’image PNG", shortcut: "mod+s", onSelect: () => sendAction("capture") },
            { label: "Copier l’image", shortcut: "mod+shift+c", onSelect: () => sendAction("copyImage") },
            ...(platform.os === "macos" && nativeShareAvailable()
              ? [{ label: "Partager l’image…", shortcut: "mod+shift+s", onSelect: () => sendAction("shareImage") }]
              : []),
            { type: "separator" as const },
            { label: "Démarrer ou arrêter l’enregistrement vidéo", shortcut: "mod+shift+r", onSelect: () => sendAction("record") }
          ]
        },
        {
          // Ctrl/⌘ + Z stays with the page, so that text fields keep their own undo.
          label: "Édition",
          submenu: [
            { label: "Annuler", onSelect: () => sendAction("undo") },
            { label: "Rétablir", onSelect: () => sendAction("redo") },
            { type: "separator" as const },
            { label: "Supprimer l’élément choisi", onSelect: () => sendAction("removeElement") }
          ]
        },
        {
          label: "Atelier",
          submenu: [
            { label: paused() ? "Reprendre" : "Mettre en pause", shortcut: "mod+p", onSelect: () => sendAction("toggle") },
            { label: "Brasser le fluide", shortcut: "mod+b", onSelect: () => sendAction("stir") },
            { label: "Recommencer la scène", shortcut: "mod+r", onSelect: () => sendAction("reset") },
            { label: "Avancer d’une image", onSelect: () => sendAction("step") },
            { label: "Reculer d’une image", onSelect: () => sendAction("stepBack") },
            { label: "Ralentir le temps", onSelect: () => sendAction("slower") },
            { label: "Accélérer le temps", onSelect: () => sendAction("faster") },
            { label: "Flèches de direction", onSelect: () => sendAction("vectors") },
            { label: "Réinitialiser…", onSelect: () => sendAction("resetMenu") },
            { label: "Outil Déplacer", onSelect: () => sendAction("moveTool") },
            { type: "separator" },
            { label: "Préréglages…", onSelect: () => sendAction("presets") },
            { label: "Laboratoire comparatif…", onSelect: () => sendAction("lab") },
            { type: "separator" },
            { label: "Réglages créatifs", onSelect: () => sendAction("settings") },
            { label: "Effets", onSelect: () => sendAction("renderPanel") },
            { label: "Calcul et performances…", onSelect: () => sendAction("perfMenu") },
            { label: "Appareil et interface…", onSelect: () => sendAction("deviceMenu") },
            { label: "Son et caméra…", onSelect: () => sendAction("mediaPanel") },
            { type: "separator" },
            { label: "Mode Zen", shortcut: "mod+shift+h", onSelect: () => sendAction("zen") }
          ]
        },
        {
          label: "Fenêtre",
          submenu: [
            // The system's own full-screen command: F11 on Windows and Linux, ⌃⌘F on macOS.
            { label: "Plein écran", role: "toggleFullScreen", shortcut: platform.os === "macos" ? "ctrl+cmd+f" : "f11" },
            {
              label: "Toujours au premier plan",
              checked: isTop,
              onSelect: () => void handleCall(undefined, "window.setAlwaysOnTop", { enabled: !isTop })
            },
            ...(platform.os === "windows" || platform.os === "macos"
              ? [{
                  label: platform.os === "macos" ? "Barre de titre en vibrance" : "Barre de titre en Mica",
                  checked: backdrop() !== "none",
                  onSelect: () => void handleCall(undefined, "window.setBackdrop", { backdrop: backdrop() === "none" ? "window" : "none" })
                }]
              : []),
            { type: "separator" },
            { role: "minimize" },
            { role: "close" }
          ]
        }
      ]);
    });
  }

  return (
    <Window
      id="main"
      title="Sillage · Laboratoire de fluides"
      titleBar={{ style: "hidden", height: 34 }}
      defaultSize={{ width: 1280, height: 900 }}
      restoreBounds
      ref={node => {
        winRef = node;
        if (node?.state()?.display) activeDisplay.set(node.state()!.display);
      }}
      onModeChange={e => {
        windowMode.set(e.mode);
        pushCapabilities();
      }}
      onDisplayChange={e => {
        activeDisplay.set(e.display);
        pushCapabilities();
      }}
    >
      <View style={{ flex: 1 }}>
        {() => (backdrop() === "none" ? <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: "#06080c" }} /> : null)}
        {desktopAvailable && (
          <TitleBar
            style={{
              borderBottomWidth: 1,
              borderColor: "#ffffff1c",
              alignItems: "center",
              gap: 9,
              paddingLeft: 14
            }}
          >
            {/* Opaque unless Mica (Windows 11) or vibrancy (macOS) should show through. */}
            {() => (
              <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: backdrop() === "none" ? "#0b0d12" : "#0b0d1238" }} />
            )}
            <Text style={{ color: "#e7e8d8", fontSize: 15 }}>∿</Text>
            <Text style={{ color: "#f7f5f0", fontSize: 13, fontWeight: "600" }}>Sillage</Text>
            <Text style={{ color: "#8f9196", fontSize: 12 }}>
              {() =>
                recording()
                  ? `${sceneName()} · ● Enregistrement`
                  : `${sceneName()} · ${paused() ? "En pause" : "WebGPU"}`
              }
            </Text>
          </TitleBar>
        )}
        <WebView
          ref={node => {
            webViewRef = node;
          }}
          src="http://127.0.0.1:8731/"
          style={{ flex: 1 }}
          onLoad={() => pushCapabilities()}
          onMessage={handleMessage}
        />
      </View>
    </Window>
  );
}

mount(App);

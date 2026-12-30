// Bidirectional Native Shell (NSH) bridge + unified device/GPU capability probe.
// Works identically inside Native Shell (Windows/macOS/Linux/iOS/Android) and standalone browsers.

const PROTOCOL = "sillage.bridge.v1";

function detectBrowserPlatform() {
  const ua = navigator.userAgent || "";
  const plat = (navigator.userAgentData?.platform || navigator.platform || "").toLowerCase();
  let os = "web";
  if (/iphone|ipad|ipod/i.test(ua) || (plat.includes("mac") && navigator.maxTouchPoints > 1)) os = "ios";
  else if (/android/i.test(ua)) os = "android";
  else if (plat.includes("win") || /windows/i.test(ua)) os = "windows";
  else if (plat.includes("mac") || /mac os x/i.test(ua)) os = "macos";
  else if (plat.includes("linux") || /linux/i.test(ua)) os = "linux";

  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const idiom = os === "ios" || os === "android"
    ? (Math.min(screen.width, screen.height) >= 700 ? "pad" : "phone")
    : (coarse && innerWidth < 900 ? "pad" : "desktop");

  return { os, idiom, desktop: idiom === "desktop", mobile: idiom === "phone" || idiom === "pad" };
}

export function classifyGpu(gpu) {
  if (!gpu) return { vendorKey: "unknown", tier: "unknown", label: "WebGPU" };
  const hay = `${gpu.vendor} ${gpu.architecture} ${gpu.device} ${gpu.description}`.toLowerCase();
  let vendorKey = "unknown";
  if (hay.includes("nvidia") || hay.includes("geforce") || hay.includes("rtx") || hay.includes("gtx")) vendorKey = "nvidia";
  else if (hay.includes("apple")) vendorKey = "apple";
  else if (hay.includes("amd") || hay.includes("radeon")) vendorKey = "amd";
  else if (hay.includes("intel")) vendorKey = "intel";
  else if (hay.includes("qualcomm") || hay.includes("adreno")) vendorKey = "qualcomm";
  else if (hay.includes("arm") || hay.includes("mali")) vendorKey = "arm";

  const amdIntegrated = vendorKey === "amd" && (
    hay.includes("integrated") ||
    hay.includes("apu") ||
    /\bradeon(\(tm\))?\s+graphics\b/.test(hay) ||
    /\bvega\s*[3-9]\b|\bvega\s*1[01]\b/.test(hay) ||
    /\b(610|660|680|740|760|780|840|860|880|890)m\b/.test(hay) ||
    /\b(renoir|cezanne|rembrandt|phoenix|lucienne|picasso|raven|barcelo|mendocino|vangogh)\b/.test(hay)
  );

  let tier = "standard";
  if (gpu.isFallback || hay.includes("swiftshader") || hay.includes("llvmpipe") || hay.includes("warp") || hay.includes("microsoft basic render")) tier = "software";
  else if (amdIntegrated) tier = "integrated";
  else if (vendorKey === "nvidia" || vendorKey === "amd") tier = "discrete";
  else if (vendorKey === "apple") tier = "apple-silicon";
  else if (vendorKey === "qualcomm" || vendorKey === "arm") tier = "mobile";
  else if (vendorKey === "intel") tier = "integrated";

  const rawLabel = gpu.description || [gpu.vendor, gpu.architecture].filter(Boolean).join(" · ") || "WebGPU";
  return { vendorKey, tier, label: rawLabel };
}

function osDisplayName(os) {
  return { windows: "Windows", macos: "macOS", linux: "Linux", ios: "iOS", android: "Android", web: "Web" }[os] || os;
}

export function createBridge({ onAction, onCapabilities } = {}) {
  const browser = detectBrowserPlatform();
  const isNative = typeof window !== "undefined" && !!window.nsh?.postMessage;
  let nextId = 1;
  const pending = new Map();
  let lastStateJson = "";

  let hostInfo = null;
  let gpuInfo = null;
  let mediaInfo = { hardwareVideo: null, systemAudio: false };

  function buildSnapshot() {
    const os = hostInfo?.os || browser.os;
    const idiom = hostInfo?.idiom || browser.idiom;
    const desktop = hostInfo ? !!hostInfo.desktop : browser.desktop;
    const mobile = hostInfo ? !!hostInfo.mobile : browser.mobile;
    const gpuClass = classifyGpu(gpuInfo);

    const hdr = typeof matchMedia === "function" && matchMedia("(dynamic-range: high)").matches;
    const p3 = typeof matchMedia === "function" && matchMedia("(color-gamut: p3)").matches;
    const reducedMotion = hostInfo?.features?.reduceMotion ?? (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
    const maxTouchPoints = navigator.maxTouchPoints || 0;
    const finePointer = typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;
    const hasMediaRecorder = typeof window.MediaRecorder !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function";
    const hasMediaDevices = !!navigator.mediaDevices?.getUserMedia;
    const hasWebClipboardImage = typeof navigator.clipboard?.write === "function" && typeof window.ClipboardItem !== "undefined";
    const hasWebFullscreen = typeof document.documentElement?.requestFullscreen === "function" && document.fullscreenEnabled !== false;

    const nativeFeatures = hostInfo?.features || {};
    const features = {
      nativeShell: isNative && !!hostInfo,
      customTitleBar: !!nativeFeatures.customTitleBar,
      fullscreen: !!(nativeFeatures.fullscreen || hasWebFullscreen),
      nativeFullscreen: !!nativeFeatures.fullscreen,
      alwaysOnTop: !!nativeFeatures.alwaysOnTop,
      backdrop: !!nativeFeatures.backdrop,
      nativeMenu: !!nativeFeatures.nativeMenu,
      taskbarProgress: !!nativeFeatures.taskbarProgress,
      haptics: !!nativeFeatures.haptics,
      nativeShare: !!nativeFeatures.nativeShare,
      share: !!(nativeFeatures.nativeShare || typeof navigator.share === "function"),
      clipboardImage: !!(nativeFeatures.clipboardImage || hasWebClipboardImage),
      shareImage: !!nativeFeatures.shareImage,
      hdr,
      p3Gamut: p3,
      timestampQuery: !!gpuInfo?.timestampQuery,
      shaderF16: !!gpuInfo?.shaderF16,
      subgroups: !!gpuInfo?.subgroups,
      mediaRecorder: hasMediaRecorder,
      audioInput: hasMediaDevices,
      cameraInput: hasMediaDevices,
      stylusPressure: typeof PointerEvent !== "undefined",
      touch: maxTouchPoints > 0,
      reducedMotion,
      // Explicitly reported native acceleration hooks (not fabricated; ready for OS plugins).
      neuralEngine: !!nativeFeatures.neuralEngine,
      hardwareUpscaling: !!nativeFeatures.hardwareUpscaling
    };

    let recommendedQuality = "standard";
    const narrowViewport = typeof innerWidth === "number" && innerWidth < 600;
    if (
      gpuClass.tier === "software" ||
      gpuClass.tier === "integrated" ||
      gpuClass.tier === "mobile" ||
      mobile ||
      narrowViewport ||
      (navigator.deviceMemory && navigator.deviceMemory <= 4)
    ) {
      recommendedQuality = "eco";
    } else if (gpuClass.tier === "discrete" || gpuClass.tier === "apple-silicon") {
      recommendedQuality = "standard";
    }

    const display = {
      name: hostInfo?.display?.name || "",
      dpr: hostInfo?.display?.scaleFactor || window.devicePixelRatio || 1,
      refreshRate: hostInfo?.display?.refreshRate || null,
      hdr,
      p3Gamut: p3,
      cutouts: hostInfo?.display?.cutouts || []
    };

    return {
      protocol: PROTOCOL,
      runtime: isNative ? (hostInfo ? "nsh" : "nsh-connecting") : "browser",
      runtimeLabel: isNative
        ? `Natif · ${osDisplayName(os)}${hostInfo?.arch ? ` (${hostInfo.arch})` : ""}`
        : `Navigateur · ${osDisplayName(os)}`,
      os,
      osLabel: osDisplayName(os),
      osVersion: hostInfo?.osVersion || "",
      arch: hostInfo?.arch || "",
      idiom,
      desktop,
      mobile,
      cores: navigator.hardwareConcurrency || null,
      memoryGB: navigator.deviceMemory || null,
      maxTouchPoints,
      finePointer,
      app: hostInfo?.app || null,
      window: hostInfo?.window || { mode: document.fullscreenElement ? "fullScreen" : "normal", alwaysOnTop: false, backdrop: "none", focused: document.hasFocus() },
      display,
      gpu: gpuInfo ? { ...gpuInfo, ...gpuClass } : { ...gpuClass },
      features,
      media: { ...mediaInfo },
      recommendedQuality
    };
  }

  function emitCapabilities() {
    onCapabilities?.(buildSnapshot());
  }

  function postRaw(msg) {
    if (!isNative) return false;
    try {
      window.nsh.postMessage(JSON.stringify({ protocol: PROTOCOL, ...msg }));
      return true;
    } catch {
      return false;
    }
  }

  function call(action, args = {}, timeoutMs = 4000) {
    if (!isNative) return Promise.reject(new Error("Pont natif indisponible"));
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Délai dépassé pour " + action));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      if (!postRaw({ type: "web:call", id, action, args })) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error("Envoi impossible vers le pont natif"));
      }
    });
  }

  function sendState(state) {
    if (!isNative) return;
    const json = JSON.stringify(state);
    if (json === lastStateJson) return;
    lastStateJson = json;
    postRaw({ type: "web:state", payload: state });
  }

  window.addEventListener("message", event => {
    const raw = event.data;
    // Legacy string commands from older host versions.
    if (typeof raw === "string" && (raw === "toggle" || raw === "reset" || raw === "stir")) {
      onAction?.(raw, {});
      return;
    }
    let msg = raw;
    if (typeof raw === "string") {
      try { msg = JSON.parse(raw); } catch { return; }
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "host:capabilities" && msg.payload) {
      hostInfo = msg.payload;
      emitCapabilities();
    } else if (msg.type === "host:action" && typeof msg.action === "string") {
      onAction?.(msg.action, msg.payload || {});
    } else if (msg.type === "host:reply" && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      clearTimeout(entry.timer);
      pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || "Erreur hôte natif"));
    }
  });

  if (typeof document !== "undefined") {
    document.addEventListener("fullscreenchange", emitCapabilities);
  }
  if (typeof matchMedia === "function") {
    try {
      matchMedia("(dynamic-range: high)").addEventListener?.("change", emitCapabilities);
      matchMedia("(color-gamut: p3)").addEventListener?.("change", emitCapabilities);
      matchMedia("(prefers-reduced-motion: reduce)").addEventListener?.("change", emitCapabilities);
    } catch {}
  }

  if (isNative) {
    postRaw({ type: "web:hello" });
  }

  async function setFullscreen(enabled) {
    const caps = buildSnapshot();
    if (caps.features.nativeFullscreen) {
      return await call("window.setFullscreen", { enabled: !!enabled });
    }
    if (enabled && !document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    } else if (!enabled && document.fullscreenElement) {
      await document.exitFullscreen();
    }
    emitCapabilities();
    return { mode: enabled ? "fullScreen" : "normal" };
  }

  async function setAlwaysOnTop(enabled) {
    const caps = buildSnapshot();
    if (!caps.features.alwaysOnTop) throw new Error("Option réservée à l’application de bureau");
    return await call("window.setAlwaysOnTop", { enabled: !!enabled });
  }

  async function copyText(text) {
    if (isNative && hostInfo) {
      try {
        const res = await call("clipboard.writeText", { text });
        if (res?.status !== "failed") return true;
      } catch {}
    }
    await navigator.clipboard.writeText(text);
    return true;
  }

  async function copyImage(canvasEl) {
    const caps = buildSnapshot();
    if (isNative && hostInfo && caps.features.clipboardImage) {
      const dataUrl = canvasEl.toDataURL("image/png");
      await call("clipboard.writeImage", { dataUrl });
      return true;
    }
    if (navigator.clipboard?.write && typeof window.ClipboardItem !== "undefined") {
      const blob = await new Promise(res => canvasEl.toBlob(res, "image/png"));
      if (!blob) throw new Error("Capture impossible");
      await navigator.clipboard.write([new window.ClipboardItem({ "image/png": blob })]);
      return true;
    }
    throw new Error("Copie d’image indisponible sur cet appareil");
  }

  async function shareLink({ title, text, url }) {
    const caps = buildSnapshot();
    if (caps.features.nativeShare) {
      return await call("share.show", { title, text, url });
    }
    if (typeof navigator.share === "function") {
      await navigator.share({ title, text, url });
      return { action: "shared" };
    }
    await copyText(url);
    return { action: "copied" };
  }

  async function setBackdrop(backdrop) {
    if (!buildSnapshot().features.backdrop) throw new Error("Matériau système indisponible");
    return await call("window.setBackdrop", { backdrop });
  }

  // macOS share sheet (AirDrop, Messages, Photos…) with the PNG as a file.
  async function shareImage(canvasEl, title) {
    if (!buildSnapshot().features.shareImage) throw new Error("Partage d’image indisponible");
    return await call("share.image", { dataUrl: canvasEl.toDataURL("image/png"), title }, 60000);
  }

  function haptic(kind = "selection", style = "light") {
    if (!isNative || !hostInfo?.features?.haptics) return;
    postRaw({ type: "web:call", id: 0, action: kind === "impact" ? "haptics.impact" : "haptics.selection", args: { style } });
  }

  return {
    isNative,
    getCapabilities: buildSnapshot,
    setGpuCapabilities(info) { gpuInfo = info; emitCapabilities(); },
    setMediaCapabilities(info) { mediaInfo = { ...mediaInfo, ...info }; emitCapabilities(); },
    setBackdrop,
    shareImage,
    sendState,
    call,
    setFullscreen,
    setAlwaysOnTop,
    copyText,
    copyImage,
    shareLink,
    haptic,
    requestCapabilities() { if (isNative) postRaw({ type: "web:hello" }); else emitCapabilities(); }
  };
}

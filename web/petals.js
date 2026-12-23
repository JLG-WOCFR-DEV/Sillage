import { readFloats } from "./contracts.js";

export const maxPetals = 4096;

const shaderCode = `
struct PetalParams {
  simCfg: vec4f,    // dt, simTime, bodyCount, initFrom
  viewCfg: vec4f,   // canvasW, canvasH, sizePxScaled, shapeMode
  physCfg: vec4f,   // spinGain, dragRate, gravityY, phaseShift
  boundsCfg: vec4f, // tunnel (0/1), solidEnabled (0/1), inflow, sunX
  lightCfg: vec4f,  // sunY, opacity, pad0, pad1
  colors: array<vec4f, 8>,
}

struct RigidBody {
  pos: vec2f,
  vel: vec2f,
  yaw: f32,
  yawVel: f32,
  pitch: f32,
  pitchVel: f32,
  sizePx: f32,
  shapeKind: f32,
  hue: f32,
  life: f32,
}

@group(0) @binding(0) var<uniform> cfg: PetalParams;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var curlTex: texture_2d<f32>;
@group(0) @binding(3) var solidTex: texture_2d<f32>;
@group(0) @binding(4) var linearSampler: sampler;
@group(0) @binding(5) var<storage, read_write> bodies: array<RigidBody>;
@group(0) @binding(6) var<storage, read> drawnBodies: array<RigidBody>;

const TAU: f32 = 6.28318530718;

fn hash(i: u32) -> f32 {
  var x = i;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return f32(x ^ (x >> 16u)) / 4294967296.0;
}

fn sampleSolid(p: vec2f) -> vec4f {
  return textureSampleLevel(solidTex, linearSampler, clamp(p, vec2f(0.0), vec2f(1.0)), 0.0);
}

fn sampleVelocity(p: vec2f) -> vec2f {
  if (cfg.boundsCfg.x > 0.5 && p.x <= 0.0) {
    return vec2f(cfg.boundsCfg.z / 320.0, 0.0);
  }
  if (cfg.boundsCfg.y > 0.5 && sampleSolid(p).g <= 0.0) {
    return vec2f(0.0);
  }
  let halfCell = 0.5 / vec2f(textureDimensions(velocityTex));
  let q = clamp(p, vec2f(0.0), vec2f(1.0));
  return vec2f(
    textureSampleLevel(velocityTex, linearSampler, q - vec2f(halfCell.x, 0.0), 0.0).x,
    textureSampleLevel(velocityTex, linearSampler, q - vec2f(0.0, halfCell.y), 0.0).y
  ) / vec2f(320.0, 200.0);
}

fn sampleCurl(p: vec2f) -> f32 {
  return textureSampleLevel(curlTex, linearSampler, clamp(p, vec2f(0.0), vec2f(1.0)), 0.0).x;
}

fn spawnFluidPos(seed: u32, atInlet: bool, atTop: bool) -> vec2f {
  let margin = 0.008;
  for (var attempt = 0u; attempt < 12u; attempt++) {
    let s = seed + attempt * 1597u;
    let px = select(0.01 + 0.98 * hash(s * 2u), 0.005 + 0.012 * hash(s * 2u), atInlet);
    let py = select(0.02 + 0.96 * hash(s * 2u + 1u), 0.008 + 0.015 * hash(s * 2u + 1u), atTop);
    let p = vec2f(px, py);
    if (cfg.boundsCfg.y < 0.5 || sampleSolid(p).g > margin) {
      return p;
    }
  }
  return vec2f(select(0.015, 0.005, atInlet), 0.06 + 0.88 * hash(seed + 991u));
}

fn wrapAngle(a: f32) -> f32 {
  return a - TAU * floor(a / TAU);
}

@compute @workgroup_size(64)
fn advancePetals(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  let total = u32(cfg.simCfg.z);
  if (idx >= total) {
    return;
  }

  var b = bodies[idx];
  let dt = cfg.simCfg.x;
  let simTime = cfg.simCfg.y;
  let initFrom = u32(cfg.simCfg.w);
  let tunnel = cfg.boundsCfg.x > 0.5;
  let hasSolid = cfg.boundsCfg.y > 0.5;
  let spinGain = cfg.physCfg.x;
  let dragRate = cfg.physCfg.y;
  let gravityY = cfg.physCfg.z;
  let margin = 0.006;

  let seed = idx * 733u + u32(simTime * 997.0) * 7477u + 19u;
  let sizeScale = 0.65 + 0.70 * hash(idx * 17u + 3u);
  let needsInit = idx >= initFrom || b.life <= 0.0;

  if (needsInit) {
    let atInlet = tunnel && idx < initFrom;
    b.pos = spawnFluidPos(seed, atInlet, false);
    b.vel = sampleVelocity(b.pos);
    b.yaw = hash(seed + 101u) * TAU;
    b.yawVel = (hash(seed + 103u) - 0.5) * 1.8;
    b.pitch = hash(seed + 107u) * TAU;
    b.pitchVel = (hash(seed + 109u) - 0.5) * 2.4;
    b.hue = hash(idx * 29u + 7u);
    b.life = select(16.0 + 20.0 * hash(seed + 113u), 1e6, tunnel);
  } else if (dt > 0.0) {
    let uFlow = sampleVelocity(b.pos);
    let omega = sampleCurl(b.pos);

    // Inertial aerodynamic drag toward local fluid velocity (flat-on catches more air).
    let flatFactor = 0.72 + 0.28 * abs(cos(b.pitch));
    let dragAlpha = 1.0 - exp(-dt * dragRate * flatFactor);
    let relVel = uFlow - b.vel;
    b.vel += relVel * dragAlpha;

    // Gentle aerodynamic flutter lift + gravity drift.
    let flutterDir = vec2f(cos(b.yaw), sin(b.yaw));
    let flutterAmp = 0.022 * sin(b.pitch) * (0.4 + 0.6 * hash(idx * 41u + 11u));
    b.vel += (flutterDir * flutterAmp + vec2f(0.0, gravityY)) * dt;

    b.pos += b.vel * dt;

    // Vorticity torque drives yaw angular velocity (dramatic in von Karman wakes).
    let yawDrift = sin(simTime * 1.6 + b.hue * TAU) * 0.45;
    let yawGoal = clamp(omega * 0.65 * spinGain + yawDrift, -14.0, 14.0);
    b.yawVel = mix(b.yawVel, yawGoal, 1.0 - exp(-dt * 5.5));
    b.yaw = wrapAngle(b.yaw + b.yawVel * dt);

    // Aerodynamic tumbling oscillator drives 3D pitch flipping.
    let spd = length(b.vel * vec2f(1.6, 1.0));
    let slip = length(relVel * vec2f(1.6, 1.0));
    let flipSign = select(1.0, -1.0, b.hue > 0.5);
    let pitchTorque = (abs(omega) * 0.45 + spd * 5.5 + slip * 11.0) * spinGain * flipSign
      - 1.8 * sin(2.0 * b.pitch);
    b.pitchVel = clamp(b.pitchVel * exp(-dt * 2.4) + pitchTorque * dt, -10.0, 10.0);
    b.pitch = wrapAngle(b.pitch + b.pitchVel * dt);

    if (!tunnel) {
      b.life -= dt;
    }

    // Domain boundaries: wind tunnel wraps right -> left inlet; closed box bounces/wraps softly.
    if (tunnel) {
      if (b.pos.x > 1.02 || b.pos.x < -0.02) {
        b.pos = spawnFluidPos(seed + 517u, true, false);
        b.vel = sampleVelocity(b.pos);
        b.yaw = hash(seed + 521u) * TAU;
        b.pitch = hash(seed + 523u) * TAU;
      }
      if (b.pos.y < 0.005) {
        b.pos.y = 0.005;
        b.vel.y = abs(b.vel.y) * 0.5;
      } else if (b.pos.y > 0.995) {
        b.pos.y = 0.995;
        b.vel.y = -abs(b.vel.y) * 0.5;
      }
    } else {
      if (b.pos.x < 0.005) {
        b.pos.x = 0.005;
        b.vel.x = abs(b.vel.x) * 0.6;
      } else if (b.pos.x > 0.995) {
        b.pos.x = 0.995;
        b.vel.x = -abs(b.vel.x) * 0.6;
      }
      if (b.pos.y < 0.005) {
        b.pos.y = 0.005;
        b.vel.y = abs(b.vel.y) * 0.6;
      } else if (b.pos.y > 1.015) {
        b.pos = spawnFluidPos(seed + 613u, false, true);
        b.vel = sampleVelocity(b.pos);
      }
    }
  }

  // Solid SDF collision & elastic bounce.
  if (hasSolid) {
    let s = sampleSolid(b.pos);
    if (s.g <= margin) {
      let nRaw = s.ba;
      let nLen = length(nRaw);
      var pushed = b.pos;
      if (nLen > 1e-4) {
        let nDir = nRaw / nLen;
        pushed = clamp(
          b.pos + nDir * (margin - s.g + 0.0025) / vec2f(1.6, 1.0),
          vec2f(0.002),
          vec2f(0.998)
        );
        let vAspect = b.vel * vec2f(1.6, 1.0);
        let vn = dot(vAspect, nDir);
        if (vn < 0.0) {
          let reflected = vAspect - 1.55 * vn * nDir;
          b.vel = reflected / vec2f(1.6, 1.0);
          b.yawVel += (hash(seed + 419u) - 0.5) * 4.0;
          b.pitchVel += (hash(seed + 421u) - 0.5) * 4.0;
        }
      }
      if (sampleSolid(pushed).g > margin * 0.4) {
        b.pos = pushed;
      } else {
        b.pos = spawnFluidPos(seed + 2311u, tunnel, false);
        b.vel = sampleVelocity(b.pos);
      }
    }
  }

  b.sizePx = cfg.viewCfg.z * sizeScale;
  b.shapeKind = cfg.viewCfg.w;
  bodies[idx] = b;
}

struct PetalVert {
  @builtin(position) clipPos: vec4f,
  @location(0) uv: vec2f,
  @location(1) baseColor: vec4f,
  @location(2) bodyInfo: vec4f,
  @location(3) worldPos: vec2f,
}

@vertex
fn spritePetal(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) iIdx: u32) -> PetalVert {
  let b = drawnBodies[iIdx];
  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let corner = corners[vIdx % 6u];

  let aspect = cfg.viewCfg.x / cfg.viewCfg.y;
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));

  let radius = max(b.sizePx, 2.0);
  let foreshorten = max(abs(cos(b.pitch)), 0.14);
  let local = vec2f(corner.x * radius, corner.y * radius * foreshorten);
  let cy = cos(b.yaw);
  let sy = sin(b.yaw);
  let rotatedPx = vec2f(local.x * cy - local.y * sy, local.x * sy + local.y * cy);

  let px = b.pos + rotatedPx * scale / cfg.viewCfg.xy;
  let shift = vec2f(0.0, select(0.0, (1.0 - scale.y) * 0.5, cfg.boundsCfg.x > 0.5));
  let ndc = (px - 0.5 - shift) * vec2f(2.0, -2.0) / scale;

  // Palette sampling with subtle per-body hue variation.
  let palU = fract(b.hue + cfg.physCfg.w) * 8.0;
  let palIdx = u32(palU);
  var col = mix(cfg.colors[palIdx].rgb, cfg.colors[(palIdx + 1u) % 8u].rgb, fract(palU));
  let shapeId = u32(round(b.shapeKind));
  if (shapeId == 3u) {
    // Snowflakes: crystalline ice tinted gently by active palette.
    col = mix(col, vec3f(0.86, 0.94, 1.0), 0.72);
  } else {
    // Lift very dark palette stops slightly so floating bodies read crisply over the fluid.
    col = mix(col, max(col, vec3f(0.18, 0.16, 0.22)) * 1.18, 0.35);
  }

  let lifeFade = clamp(b.life * 2.5, 0.0, 1.0);
  let alpha = cfg.lightCfg.y * lifeFade;

  return PetalVert(
    vec4f(ndc, 0.0, 1.0),
    corner,
    vec4f(col, alpha),
    vec4f(b.shapeKind, b.yaw, b.pitch, radius),
    b.pos
  );
}

fn sdSeg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

fn sdPetal(p: vec2f) -> f32 {
  let q = vec2f(p.x - 0.05 * sin(p.y * 2.5), p.y);
  let pinch = mix(1.85, 0.88, smoothstep(-0.85, 0.55, q.y));
  let cleft = 0.11 * exp(-q.x * q.x * 16.0) * smoothstep(0.15, 0.85, q.y);
  let e = vec2f(q.x * pinch, (q.y + 0.04 + cleft) * 0.96);
  return (length(e) - 0.76) / max(pinch, 1.0);
}

fn sdConfetti(p: vec2f) -> f32 {
  let halfSize = vec2f(0.74, 0.42);
  let r = 0.07;
  let q = abs(p) - halfSize + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

fn sdLeaf(p: vec2f) -> f32 {
  let q = vec2f(abs(p.x - 0.04 * p.y * p.y), abs(p.y));
  let r = 1.05;
  let d = 0.62;
  let b = 0.8474078; // sqrt(r*r - d*d)
  if ((q.y - b) * d > q.x * b) {
    return length(q - vec2f(0.0, b));
  }
  return length(q - vec2f(-d, 0.0)) - r;
}

fn sdSnowflake(p: vec2f) -> f32 {
  let angle = atan2(p.y, p.x);
  let sector = 1.04719755; // pi / 3
  let folded = abs(angle - sector * round(angle / sector));
  let rad = length(p);
  let q = vec2f(cos(folded), sin(folded)) * rad;
  var d = sdSeg(q, vec2f(0.0, 0.0), vec2f(0.84, 0.0)) - 0.055;
  d = min(d, sdSeg(q, vec2f(0.32, 0.0), vec2f(0.50, 0.24)) - 0.042);
  d = min(d, sdSeg(q, vec2f(0.56, 0.0), vec2f(0.70, 0.17)) - 0.036);
  let hexCore = max(q.x * 0.8660254 + q.y * 0.5, q.y) - 0.20;
  return min(d, hexCore);
}

@fragment
fn paintPetal(s: PetalVert) -> @location(0) vec4f {
  let uv = s.uv;
  let shapeId = u32(round(s.bodyInfo.x));
  let yaw = s.bodyInfo.y;
  let pitch = s.bodyInfo.z;

  var dist = 0.0;
  var veinHighlight = 0.0;
  if (shapeId == 0u) {
    dist = sdPetal(uv);
  } else if (shapeId == 1u) {
    dist = sdConfetti(uv);
  } else if (shapeId == 2u) {
    dist = sdLeaf(uv);
    let spine = abs(uv.x - 0.04 * uv.y * uv.y);
    let mainVein = exp(-spine * 30.0) * smoothstep(0.82, 0.1, abs(uv.y));
    let sideVein = pow(max(0.0, cos((uv.y - spine * 1.5) * 20.0)), 6.0) * exp(-spine * 4.0) * 0.35;
    veinHighlight = mainVein + sideVein;
  } else {
    dist = sdSnowflake(uv);
  }

  let aa = max(fwidth(dist), 0.025);
  let coverage = 1.0 - smoothstep(-aa, aa, dist);
  if (coverage <= 0.002) {
    discard;
  }

  // Front/back face shading contrast + gentle 3D curved normal.
  let cp = cos(pitch);
  let sp = sin(pitch);
  let isBack = step(cp, 0.0);
  let faceShade = mix(1.04, 0.72, isBack);

  let cy = cos(yaw);
  let sy = sin(yaw);
  let domeX = uv.x * select(0.28, 0.12, shapeId == 1u);
  let domeY = uv.y * select(0.26, 0.10, shapeId == 1u);
  let localN = normalize(vec3f(domeX, domeY + sp * 0.82, abs(cp) + 0.28));
  let worldN = normalize(vec3f(localN.x * cy - localN.y * sy, localN.x * sy + localN.y * cy, localN.z));

  let sunPos = vec2f(cfg.boundsCfg.w, cfg.lightCfg.x);
  let toSun = (sunPos - s.worldPos) * vec2f(1.6, 1.0);
  let lightDir = normalize(vec3f(toSun, 0.55));
  let halfVec = normalize(lightDir + vec3f(0.0, 0.0, 1.0));

  let ndl = max(dot(worldN, lightDir), 0.0);
  let specPow = select(26.0, 48.0, shapeId == 1u || shapeId == 3u);
  let specGain = select(0.55, 0.95, shapeId == 1u || shapeId == 3u);
  let spec = pow(max(dot(worldN, halfVec), 0.0), specPow) * specGain;

  var albedo = s.baseColor.rgb;
  if (shapeId == 0u) {
    // Subtle translucent center-to-tip gradient on organic petals.
    let grad = smoothstep(-0.75, 0.75, uv.y);
    albedo *= mix(0.84, 1.14, grad);
  } else if (shapeId == 2u) {
    // Brighter rib along leaf center vein.
    albedo = mix(albedo, albedo * 1.32 + vec3f(0.06, 0.08, 0.03), clamp(veinHighlight * 0.55, 0.0, 0.65));
  }

  let warmGlint = select(vec3f(1.0, 0.93, 0.80), vec3f(0.88, 0.96, 1.0), shapeId == 3u);
  let rim = smoothstep(-0.18, 0.0, dist) * 0.14;
  let lit = albedo * faceShade * (0.48 + 0.68 * ndl) + warmGlint * (spec + rim * (0.4 + 0.6 * ndl));

  return vec4f(lit, s.baseColor.a * coverage);
}
`;

export async function makePetals(device, format) {
  const shader = device.createShaderModule({ label: "Corps flottants rigides", code: shaderCode });
  const diag = await shader.getCompilationInfo();
  const errs = diag.messages.filter(m => m.type === "error");
  if (errs.length) {
    throw Error("petals.wgsl: " + errs.map(e => e.lineNum + " " + e.message).join("\n"));
  }

  const blend = {
    color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }
  };

  const [computePipeline, renderPipeline] = await Promise.all([
    device.createComputePipelineAsync({
      label: "advancePetals",
      layout: "auto",
      compute: { module: shader, entryPoint: "advancePetals" }
    }),
    device.createRenderPipelineAsync({
      label: "drawPetals",
      layout: "auto",
      vertex: { module: shader, entryPoint: "spritePetal" },
      fragment: { module: shader, entryPoint: "paintPetal", targets: [{ format, blend }] }
    })
  ]);

  const paramsBuffer = device.createBuffer({
    label: "petalsParams",
    size: 208,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
  });
  const sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const data = new Float32Array(52);

  let bodyBuffer = null;
  let renderGroup = null;
  let computeGroups = new WeakMap();
  let lastSolid = null;
  let activeCount = 0;
  let lastShape = -1;
  let lastSize = -1, lastHeight = 1;

  function update(pass, velocityView, curlView, solidView, config, dt, time, reset, canvas, colors, solidActive) {
    if (!config || !config.petalsEnabled) {
      activeCount = 0;
      return;
    }

    const previous = activeCount;
    const requested = Math.min(maxPetals, Math.max(0, Math.floor(config.petalCount ?? 1024)));
    activeCount = requested;
    if (!activeCount) return;

    let initFrom = reset ? 0 : previous;
    if (!bodyBuffer) {
      initFrom = 0;
      bodyBuffer = device.createBuffer({
        label: "petalsBodies",
        size: maxPetals * 48,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
      });
      renderGroup = device.createBindGroup({
        layout: renderPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 6, resource: { buffer: bodyBuffer } }
        ]
      });
      computeGroups = new WeakMap();
    }

    if (solidView !== lastSolid) {
      computeGroups = new WeakMap();
      lastSolid = solidView;
    }

    const dpr = canvas.width / (canvas.clientWidth || canvas.width || 1);
    const sizePx = (config.petalSize ?? 12) * dpr;
    const shapeMode = Math.max(0, Math.min(3, Math.floor(config.petalShape ?? 0)));
    const spinGain = config.petalSpin ?? 1.2;
    const tunnel = config.tunnel ? 1 : 0;
    const dragRate = tunnel ? 5.2 : 4.2;
    const gravityY = tunnel ? 0.004 : 0.018;
    const phaseShift = (config.phase ?? 0) / 360;
    const inflow = config.inflow ?? 70;
    const sunX = config.sunX ?? 0.50;
    const sunY = config.sunY ?? 0.27;
    const opacity = config.petalOpacity ?? 0.95;

    data.set([
      dt, time, activeCount, initFrom,
      canvas.width, canvas.height, sizePx, shapeMode,
      spinGain, dragRate, gravityY, phaseShift,
      tunnel, solidActive ? 1 : 0, inflow, sunX,
      sunY, opacity, 0, 0
    ], 0);
    if (colors && colors.length >= 32) {
      data.set(colors.subarray ? colors.subarray(0, 32) : colors.slice(0, 32), 20);
    }
    device.queue.writeBuffer(paramsBuffer, 0, data);

    lastHeight = canvas.height;
    const visualChanged = shapeMode !== lastShape || sizePx !== lastSize;
    lastShape = shapeMode;
    lastSize = sizePx;

    if (dt === 0 && !reset && !visualChanged && activeCount <= previous && previous > 0) {
      return;
    }

    let curlMap = computeGroups.get(velocityView);
    if (!curlMap) {
      curlMap = new WeakMap();
      computeGroups.set(velocityView, curlMap);
    }
    let group = curlMap.get(curlView);
    if (!group) {
      group = device.createBindGroup({
        layout: computePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 1, resource: velocityView },
          { binding: 2, resource: curlView },
          { binding: 3, resource: solidView },
          { binding: 4, resource: sampler },
          { binding: 5, resource: { buffer: bodyBuffer } }
        ]
      });
      curlMap.set(curlView, group);
    }

    pass.setPipeline(computePipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(activeCount / 64));
  }

  function draw(pass) {
    if (!activeCount || !bodyBuffer || !renderGroup) return;
    pass.setPipeline(renderPipeline);
    pass.setBindGroup(0, renderGroup);
    pass.draw(6, activeCount);
  }

  function isActive() {
    return activeCount > 0;
  }

  // What can be picked on the canvas: [x, y, radius], radius in heights of the domain (never too small to aim at).
  async function readBodies() {
    if (!isActive() || !bodyBuffer) return null;
    const height = lastHeight, count = activeCount, raw = await readFloats(device, bodyBuffer, count * 48);
    return Array.from({ length: count }, (_, i) => [raw[i * 12], raw[i * 12 + 1], Math.max(.018, raw[i * 12 + 8] / height)]);
  }

  // What a kept instant needs from this engine (see keepState in solver.js).
  const keep = () => activeCount ? { gpu: [[bodyBuffer, activeCount * 48]], memo: { activeCount } } : null;
  function recall(memo) { ({ activeCount } = memo); }

  return { update, draw, isActive, readBodies, keep, recall };
}

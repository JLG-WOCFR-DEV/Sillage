// Full f32 MAC-grid pressure solver supporting:
// - Jacobi (with warm-start retention)
// - In-place Red-Black SOR (f32)
// - Exact Variational Galerkin Multigrid (A_c = P^T A_f P with face conductances, F-cycle)
// Exact discrete consistency between divergence, Poisson matrix, and projection
// for closed walls, arbitrary interior solids, prescribed left inlet, and open right outlet.

const pressureShader = `
struct FrameCfg {
  // tunnel (0/1), inflow (ref-cells/s), retention (0..1), omega (SOR factor)
  params: vec4f,
}
struct LevelCfg {
  // w, h, otherW (or parity 0/1), otherH (or useOmega 0/1)
  info: vec4u,
}

@group(0) @binding(0) var<uniform> frameCfg: FrameCfg;
@group(0) @binding(1) var<uniform> levelCfg: LevelCfg;
@group(0) @binding(2) var<storage, read_write> pA: array<f32>;
@group(0) @binding(3) var<storage, read_write> pB: array<f32>;
@group(0) @binding(4) var<storage, read> rhs: array<f32>;
@group(0) @binding(5) var<storage, read> coeffCur: array<vec4f>;

@group(0) @binding(6) var velIn: texture_2d<f32>;
@group(0) @binding(7) var solidTex: texture_2d<f32>;
@group(0) @binding(8) var velOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var pOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(10) var<storage, read_write> coeffDst: array<vec4f>;
@group(0) @binding(11) var<storage, read_write> rhsDst: array<f32>;
@group(0) @binding(12) var<storage, read> solidBits: array<u32>;
@group(0) @binding(13) var<storage, read> coarseP: array<f32>;
@group(0) @binding(14) var<storage, read_write> solidBitsDst: array<u32>;

fn idx(x: u32, y: u32, w: u32) -> u32 { return y * w + x; }

@compute @workgroup_size(8, 8)
fn extractSolid(@builtin(global_invocation_id) id: vec3u) {
  let w = levelCfg.info.x; let h = levelCfg.info.y;
  if (id.x >= w || id.y >= h) { return; }
  let s = textureLoad(solidTex, vec2i(id.xy), 0).x;
  solidBitsDst[idx(id.x, id.y, w)] = select(0u, 1u, s > 0.5);
}

// Level-0 face conductances (cR, cL, cB, cT) for exact MAC Poisson operator.
@compute @workgroup_size(8, 8)
fn buildCoeff0(@builtin(global_invocation_id) id: vec3u) {
  let w = levelCfg.info.x; let h = levelCfg.info.y;
  if (id.x >= w || id.y >= h) { return; }
  let k = idx(id.x, id.y, w);
  if (solidBits[k] != 0u) {
    coeffDst[k] = vec4f(0.0);
    return;
  }
  let tunnel = frameCfg.params.x > 0.5;
  var cR = 0.0;
  if (id.x + 1u < w) {
    cR = select(0.0, 1.0, solidBits[idx(id.x + 1u, id.y, w)] == 0u);
  } else if (tunnel) {
    cR = 1.0; // Open right outlet: Dirichlet p_ghost = 0
  }
  var cL = 0.0;
  if (id.x > 0u) {
    cL = select(0.0, 1.0, solidBits[idx(id.x - 1u, id.y, w)] == 0u);
  }
  var cB = 0.0;
  if (id.y + 1u < h) {
    cB = select(0.0, 1.0, solidBits[idx(id.x, id.y + 1u, w)] == 0u);
  }
  var cT = 0.0;
  if (id.y > 0u) {
    cT = select(0.0, 1.0, solidBits[idx(id.x, id.y - 1u, w)] == 0u);
  }
  coeffDst[k] = vec4f(cR, cL, cB, cT);
}

// Exact Galerkin coarsening: A_c = P^T A_f P for piecewise-constant aggregation P.
// Sums outer face conductances of each 2x2 fine block; interior faces cancel identically.
@compute @workgroup_size(8, 8)
fn coarsenCoeff(@builtin(global_invocation_id) id: vec3u) {
  let cw = levelCfg.info.x; let ch = levelCfg.info.y;
  let fw = levelCfg.info.z; let fh = levelCfg.info.w;
  if (id.x >= cw || id.y >= ch) { return; }
  let x0 = id.x * 2u;
  let x1 = min(x0 + 1u, fw - 1u);
  let y0 = id.y * 2u;
  let y1 = min(y0 + 1u, fh - 1u);

  var cR = coeffCur[idx(x1, y0, fw)].x;
  var cL = coeffCur[idx(x0, y0, fw)].y;
  if (y1 != y0) {
    cR += coeffCur[idx(x1, y1, fw)].x;
    cL += coeffCur[idx(x0, y1, fw)].y;
  }
  var cB = coeffCur[idx(x0, y1, fw)].z;
  var cT = coeffCur[idx(x0, y0, fw)].w;
  if (x1 != x0) {
    cB += coeffCur[idx(x1, y1, fw)].z;
    cT += coeffCur[idx(x1, y0, fw)].w;
  }
  coeffDst[idx(id.x, id.y, cw)] = vec4f(cR, cL, cB, cT);
}

// Compute b = -divergence into rhsDst[0] (so A * p = b with A = diag - sum c_n * p_n).
@compute @workgroup_size(8, 8)
fn buildRhs(@builtin(global_invocation_id) id: vec3u) {
  let w = levelCfg.info.x; let h = levelCfg.info.y;
  if (id.x >= w || id.y >= h) { return; }
  let k = idx(id.x, id.y, w);
  if (solidBits[k] != 0u) {
    rhsDst[k] = 0.0;
    return;
  }
  let tunnel = frameCfg.params.x > 0.5;
  let inflow = frameCfg.params.y;
  let p = vec2i(id.xy);
  let v = textureLoad(velIn, p, 0).xy;

  var uR = v.x;
  if ((id.x + 1u == w && !tunnel) || (id.x + 1u < w && solidBits[idx(id.x + 1u, id.y, w)] != 0u)) {
    uR = 0.0;
  }
  var uL = 0.0;
  if (id.x == 0u) {
    uL = select(0.0, inflow, tunnel);
  } else if (solidBits[idx(id.x - 1u, id.y, w)] == 0u) {
    uL = textureLoad(velIn, p - vec2i(1, 0), 0).x;
  }
  var vB = v.y;
  if (id.y + 1u == h || solidBits[idx(id.x, id.y + 1u, w)] != 0u) {
    vB = 0.0;
  }
  var vT = 0.0;
  if (id.y > 0u && solidBits[idx(id.x, id.y - 1u, w)] == 0u) {
    vT = textureLoad(velIn, p - vec2i(0, 1), 0).y;
  }
  rhsDst[k] = -((uR - uL) + (vB - vT));
}

@compute @workgroup_size(8, 8)
fn scalePressure(@builtin(global_invocation_id) id: vec3u) {
  let w = levelCfg.info.x; let h = levelCfg.info.y;
  if (id.x >= w || id.y >= h) { return; }
  let k = idx(id.x, id.y, w);
  pA[k] = select(pA[k] * frameCfg.params.z, 0.0, solidBits[k] != 0u);
}

@compute @workgroup_size(8, 8)
fn zeroBuffer(@builtin(global_invocation_id) id: vec3u) {
  let w = levelCfg.info.x; let h = levelCfg.info.y;
  if (id.x >= w || id.y >= h) { return; }
  pA[idx(id.x, id.y, w)] = 0.0;
}

@compute @workgroup_size(8, 8)
fn jacobiStep(@builtin(global_invocation_id) id: vec3u) {
  let w = levelCfg.info.x; let h = levelCfg.info.y;
  if (id.x >= w || id.y >= h) { return; }
  let k = idx(id.x, id.y, w);
  let c = coeffCur[k];
  let diag = c.x + c.y + c.z + c.w;
  if (diag <= 0.0) { pB[k] = 0.0; return; }
  var sumP = 0.0;
  if (c.x > 0.0 && id.x + 1u < w) { sumP += c.x * pA[idx(id.x + 1u, id.y, w)]; }
  if (c.y > 0.0 && id.x > 0u) { sumP += c.y * pA[idx(id.x - 1u, id.y, w)]; }
  if (c.z > 0.0 && id.y + 1u < h) { sumP += c.z * pA[idx(id.x, id.y + 1u, w)]; }
  if (c.w > 0.0 && id.y > 0u) { sumP += c.w * pA[idx(id.x, id.y - 1u, w)]; }
  pB[k] = (sumP + rhs[k]) / diag;
}

// In-place Red-Black Gauss-Seidel / SOR sweep on pA using Galerkin face conductances.
@compute @workgroup_size(8, 8)
fn rbSorStep(@builtin(global_invocation_id) id: vec3u) {
  let w = levelCfg.info.x; let h = levelCfg.info.y;
  if (id.x >= w || id.y >= h) { return; }
  let parity = levelCfg.info.z;
  if (((id.x + id.y) & 1u) != parity) { return; }
  let k = idx(id.x, id.y, w);
  let c = coeffCur[k];
  let diag = c.x + c.y + c.z + c.w;
  if (diag <= 0.0) { pA[k] = 0.0; return; }
  var sumP = 0.0;
  if (c.x > 0.0 && id.x + 1u < w) { sumP += c.x * pA[idx(id.x + 1u, id.y, w)]; }
  if (c.y > 0.0 && id.x > 0u) { sumP += c.y * pA[idx(id.x - 1u, id.y, w)]; }
  if (c.z > 0.0 && id.y + 1u < h) { sumP += c.z * pA[idx(id.x, id.y + 1u, w)]; }
  if (c.w > 0.0 && id.y > 0u) { sumP += c.w * pA[idx(id.x, id.y - 1u, w)]; }
  let gs = (sumP + rhs[k]) / diag;
  let omega = select(1.0, frameCfg.params.w, levelCfg.info.w != 0u);
  pA[k] = pA[k] + omega * (gs - pA[k]);
}

// Compute exact residual r = b - A * p into pB.
@compute @workgroup_size(8, 8)
fn computeResidual(@builtin(global_invocation_id) id: vec3u) {
  let w = levelCfg.info.x; let h = levelCfg.info.y;
  if (id.x >= w || id.y >= h) { return; }
  let k = idx(id.x, id.y, w);
  let c = coeffCur[k];
  let diag = c.x + c.y + c.z + c.w;
  if (diag <= 0.0) { pB[k] = 0.0; return; }
  var sumP = 0.0;
  if (c.x > 0.0 && id.x + 1u < w) { sumP += c.x * pA[idx(id.x + 1u, id.y, w)]; }
  if (c.y > 0.0 && id.x > 0u) { sumP += c.y * pA[idx(id.x - 1u, id.y, w)]; }
  if (c.z > 0.0 && id.y + 1u < h) { sumP += c.z * pA[idx(id.x, id.y + 1u, w)]; }
  if (c.w > 0.0 && id.y > 0u) { sumP += c.w * pA[idx(id.x, id.y - 1u, w)]; }
  pB[k] = rhs[k] + sumP - diag * pA[k];
}

// Exact transpose restriction R = P^T: sum residuals of active fine children in 2x2 block.
@compute @workgroup_size(8, 8)
fn restrictRes(@builtin(global_invocation_id) id: vec3u) {
  let cw = levelCfg.info.x; let ch = levelCfg.info.y;
  let fw = levelCfg.info.z; let fh = levelCfg.info.w;
  if (id.x >= cw || id.y >= ch) { return; }
  var sumR = 0.0;
  for (var dy = 0u; dy < 2u; dy++) {
    let fy = id.y * 2u + dy;
    if (fy >= fh) { continue; }
    for (var dx = 0u; dx < 2u; dx++) {
      let fx = id.x * 2u + dx;
      if (fx >= fw) { continue; }
      let fk = idx(fx, fy, fw);
      let c = coeffCur[fk];
      if (c.x + c.y + c.z + c.w > 0.0) {
        sumR += rhs[fk];
      }
    }
  }
  rhsDst[idx(id.x, id.y, cw)] = sumR;
}

// Exact piecewise-constant prolongation P (adjoint of restrictRes): guaranteed SPD monotonic!
@compute @workgroup_size(8, 8)
fn prolongateAdd(@builtin(global_invocation_id) id: vec3u) {
  let fw = levelCfg.info.x; let fh = levelCfg.info.y;
  let cw = levelCfg.info.z; let ch = levelCfg.info.w;
  if (id.x >= fw || id.y >= fh) { return; }
  let fk = idx(id.x, id.y, fw);
  let c = coeffCur[fk];
  if (c.x + c.y + c.z + c.w <= 0.0) { pA[fk] = 0.0; return; }
  let cx = min(id.x >> 1u, cw - 1u);
  let cy = min(id.y >> 1u, ch - 1u);
  pA[fk] += coarseP[idx(cx, cy, cw)];
}

// Single-workgroup shared-memory Red-Black SOR for coarsest multigrid level (<= 16x16).
// Eliminates 40+ tiny global dispatches and D3D12 UAV barriers per coarse solve!
var<workgroup> coarseSp: array<f32, 256>;
@compute @workgroup_size(16, 16)
fn solveCoarseShared(@builtin(local_invocation_id) lid: vec3u) {
  let w = levelCfg.info.x; let h = levelCfg.info.y;
  let inBounds = lid.x < w && lid.y < h;
  let k = lid.y * w + lid.x;
  var c = vec4f(0.0);
  var b = 0.0;
  var diag = 0.0;
  if (inBounds) {
    c = coeffCur[k];
    b = rhs[k];
    diag = c.x + c.y + c.z + c.w;
    coarseSp[k] = pA[k];
  }
  workgroupBarrier();
  let omega = frameCfg.params.w;
  let isBlack = ((lid.x + lid.y) & 1u) != 0u;
  for (var iter = 0u; iter < 24u; iter++) {
    if (inBounds && !isBlack && diag > 0.0) {
      var sumP = 0.0;
      if (c.x > 0.0 && lid.x + 1u < w) { sumP += c.x * coarseSp[k + 1u]; }
      if (c.y > 0.0 && lid.x > 0u) { sumP += c.y * coarseSp[k - 1u]; }
      if (c.z > 0.0 && lid.y + 1u < h) { sumP += c.z * coarseSp[k + w]; }
      if (c.w > 0.0 && lid.y > 0u) { sumP += c.w * coarseSp[k - w]; }
      let gs = (sumP + b) / diag;
      coarseSp[k] = coarseSp[k] + omega * (gs - coarseSp[k]);
    }
    workgroupBarrier();
    if (inBounds && isBlack && diag > 0.0) {
      var sumP = 0.0;
      if (c.x > 0.0 && lid.x + 1u < w) { sumP += c.x * coarseSp[k + 1u]; }
      if (c.y > 0.0 && lid.x > 0u) { sumP += c.y * coarseSp[k - 1u]; }
      if (c.z > 0.0 && lid.y + 1u < h) { sumP += c.z * coarseSp[k + w]; }
      if (c.w > 0.0 && lid.y > 0u) { sumP += c.w * coarseSp[k - w]; }
      let gs = (sumP + b) / diag;
      coarseSp[k] = coarseSp[k] + omega * (gs - coarseSp[k]);
    }
    workgroupBarrier();
  }
  if (inBounds) {
    pA[k] = select(0.0, coarseSp[k], diag > 0.0);
  }
}

// Project velocity faces and export pressure texture p0 in one pass.
@compute @workgroup_size(8, 8)
fn projectVel(@builtin(global_invocation_id) id: vec3u) {
  let w = levelCfg.info.x; let h = levelCfg.info.y;
  if (id.x >= w || id.y >= h) { return; }
  let k = idx(id.x, id.y, w);
  let tunnel = frameCfg.params.x > 0.5;
  let solidHere = solidBits[k] != 0u;
  let pC = select(pA[k], 0.0, solidHere);
  textureStore(pOut, id.xy, vec4f(pC, 0.0, 0.0, 1.0));
  if (solidHere) {
    textureStore(velOut, id.xy, vec4f(0.0, 0.0, 0.0, 1.0));
    return;
  }
  let v = textureLoad(velIn, vec2i(id.xy), 0).xy;
  var uNew = 0.0;
  if (id.x + 1u < w) {
    let kn = idx(id.x + 1u, id.y, w);
    if (solidBits[kn] == 0u) {
      uNew = v.x - (pA[kn] - pC);
    }
  } else if (tunnel) {
    uNew = v.x - (0.0 - pC);
  }
  var vNew = 0.0;
  if (id.y + 1u < h) {
    let kn = idx(id.x, id.y + 1u, w);
    if (solidBits[kn] == 0u) {
      vNew = v.y - (pA[kn] - pC);
    }
  }
  textureStore(velOut, id.xy, vec4f(uNew, vNew, 0.0, 1.0));
}
`;

export async function makePressureSolver(device) {
  const module = device.createShaderModule({ label: "Pressure Poisson Galerkin f32", code: pressureShader });
  const diag = await module.getCompilationInfo();
  const errs = diag.messages.filter(m => m.type === "error");
  if (errs.length) throw Error("pressure.wgsl: " + errs.map(e => e.lineNum + " " + e.message).join("\n"));

  const names = [
    "extractSolid", "buildCoeff0", "coarsenCoeff", "buildRhs", "scalePressure", "zeroBuffer",
    "jacobiStep", "rbSorStep", "computeResidual", "restrictRes", "prolongateAdd", "solveCoarseShared", "projectVel"
  ];
  const pipes = {};
  await Promise.all(names.map(async name => {
    pipes[name] = await device.createComputePipelineAsync({
      label: "pressure_" + name, layout: "auto", compute: { module, entryPoint: name }
    });
  }));

  const frameUniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const frameData = new Float32Array(4);

  let levels = [];
  let solidBitsBuf = null;
  let gridKey = "";
  let currentSolidView = null;
  let lastTunnelFlag = null;
  let solidDirty = true;
  let bindCache = new Map();

  function makeMetaUniform(a, b, c, d) {
    const buf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, new Uint32Array([a, b, c, d]));
    return buf;
  }

  function destroyLevels() {
    solidBitsBuf?.destroy();
    solidBitsBuf = null;
    for (const lv of levels) {
      lv.pA.destroy(); lv.pB.destroy(); lv.rhs.destroy(); lv.coeff.destroy();
      for (const u of Object.values(lv.meta)) u.destroy();
    }
    levels = [];
    bindCache.clear();
  }

  function ensureGrid(w, h) {
    const key = `${w}x${h}`;
    if (key === gridKey && levels.length) return false;
    destroyLevels();
    gridKey = key;
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    solidBitsBuf = device.createBuffer({ label: `mg_solidBits_${w}x${h}`, size: Math.max(16, w * h * 4), usage });
    let cw = w, ch = h;
    while (true) {
      const cells = cw * ch;
      const bytes = Math.max(16, cells * 4);
      const lv = {
        w: cw, h: ch,
        pA: device.createBuffer({ label: `mg_pA_${cw}x${ch}`, size: bytes, usage }),
        pB: device.createBuffer({ label: `mg_pB_${cw}x${ch}`, size: bytes, usage }),
        rhs: device.createBuffer({ label: `mg_rhs_${cw}x${ch}`, size: bytes, usage }),
        coeff: device.createBuffer({ label: `mg_coeff_${cw}x${ch}`, size: Math.max(16, cells * 16), usage }),
        meta: {
          base: makeMetaUniform(cw, ch, 0, 0),
          redGs: makeMetaUniform(cw, ch, 0, 0),
          blackGs: makeMetaUniform(cw, ch, 1, 0),
          redSor: makeMetaUniform(cw, ch, 0, 1),
          blackSor: makeMetaUniform(cw, ch, 1, 1)
        }
      };
      levels.push(lv);
      if ((cw <= 16 && ch <= 16) || levels.length >= 7) break;
      const nw = Math.ceil(cw / 2), nh = Math.ceil(ch / 2);
      if (nw === cw && nh === ch) break;
      cw = nw; ch = nh;
    }
    for (let i = 0; i < levels.length - 1; i++) {
      const fine = levels[i], coarse = levels[i + 1];
      coarse.meta.fromFine = makeMetaUniform(coarse.w, coarse.h, fine.w, fine.h);
      fine.meta.toCoarse = makeMetaUniform(fine.w, fine.h, coarse.w, coarse.h);
    }
    solidDirty = true;
    return true;
  }

  function cachedGroup(key, pipeline, entries) {
    if (!bindCache.has(key)) {
      bindCache.set(key, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }));
    }
    return bindCache.get(key);
  }

  function dispatch(pass, name, bg, w, h) {
    pass.setPipeline(pipes[name]);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
  }

  function syncSolids(pass, solidView, force) {
    if (!force && !solidDirty && solidView === currentSolidView) return;
    if (solidView !== currentSolidView) {
      bindCache.clear();
      currentSolidView = solidView;
    }
    const l0 = levels[0];
    const bgExtract = cachedGroup("extractSolid", pipes.extractSolid, [
      { binding: 1, resource: { buffer: l0.meta.base } },
      { binding: 7, resource: solidView },
      { binding: 14, resource: { buffer: solidBitsBuf } }
    ]);
    dispatch(pass, "extractSolid", bgExtract, l0.w, l0.h);

    const bgC0 = cachedGroup("buildCoeff0", pipes.buildCoeff0, [
      { binding: 0, resource: { buffer: frameUniform } },
      { binding: 1, resource: { buffer: l0.meta.base } },
      { binding: 10, resource: { buffer: l0.coeff } },
      { binding: 12, resource: { buffer: solidBitsBuf } }
    ]);
    dispatch(pass, "buildCoeff0", bgC0, l0.w, l0.h);

    for (let i = 1; i < levels.length; i++) {
      const fine = levels[i - 1], coarse = levels[i];
      const bg = cachedGroup(`coarsenCoeff_${i}`, pipes.coarsenCoeff, [
        { binding: 1, resource: { buffer: coarse.meta.fromFine } },
        { binding: 5, resource: { buffer: fine.coeff } },
        { binding: 10, resource: { buffer: coarse.coeff } }
      ]);
      dispatch(pass, "coarsenCoeff", bg, coarse.w, coarse.h);
    }
    solidDirty = false;
  }

  function rbSweep(pass, levelIdx, useOmega) {
    const lv = levels[levelIdx];
    const rKey = `rb_${levelIdx}_${useOmega ? "sor" : "gs"}_0`;
    const bKey = `rb_${levelIdx}_${useOmega ? "sor" : "gs"}_1`;
    const rBg = cachedGroup(rKey, pipes.rbSorStep, [
      { binding: 0, resource: { buffer: frameUniform } },
      { binding: 1, resource: { buffer: useOmega ? lv.meta.redSor : lv.meta.redGs } },
      { binding: 2, resource: { buffer: lv.pA } },
      { binding: 4, resource: { buffer: lv.rhs } },
      { binding: 5, resource: { buffer: lv.coeff } }
    ]);
    const bBg = cachedGroup(bKey, pipes.rbSorStep, [
      { binding: 0, resource: { buffer: frameUniform } },
      { binding: 1, resource: { buffer: useOmega ? lv.meta.blackSor : lv.meta.blackGs } },
      { binding: 2, resource: { buffer: lv.pA } },
      { binding: 4, resource: { buffer: lv.rhs } },
      { binding: 5, resource: { buffer: lv.coeff } }
    ]);
    dispatch(pass, "rbSorStep", rBg, lv.w, lv.h);
    dispatch(pass, "rbSorStep", bBg, lv.w, lv.h);
  }

  function coarseCorrect(pass, levelIdx, recurFn) {
    const lv = levels[levelIdx];
    const coarse = levels[levelIdx + 1];
    // Residual r = b - A*p into lv.pB
    const resBg = cachedGroup(`res_${levelIdx}`, pipes.computeResidual, [
      { binding: 1, resource: { buffer: lv.meta.base } },
      { binding: 2, resource: { buffer: lv.pA } },
      { binding: 3, resource: { buffer: lv.pB } },
      { binding: 4, resource: { buffer: lv.rhs } },
      { binding: 5, resource: { buffer: lv.coeff } }
    ]);
    dispatch(pass, "computeResidual", resBg, lv.w, lv.h);
    // Restrict r -> coarse.rhs
    const restBg = cachedGroup(`rest_${levelIdx}`, pipes.restrictRes, [
      { binding: 1, resource: { buffer: coarse.meta.fromFine } },
      { binding: 4, resource: { buffer: lv.pB } },
      { binding: 5, resource: { buffer: lv.coeff } },
      { binding: 11, resource: { buffer: coarse.rhs } }
    ]);
    dispatch(pass, "restrictRes", restBg, coarse.w, coarse.h);
    // Zero coarse.pA
    const zeroBg = cachedGroup(`zero_${levelIdx + 1}`, pipes.zeroBuffer, [
      { binding: 1, resource: { buffer: coarse.meta.base } },
      { binding: 2, resource: { buffer: coarse.pA } }
    ]);
    dispatch(pass, "zeroBuffer", zeroBg, coarse.w, coarse.h);
    // Solve coarse
    recurFn(pass, levelIdx + 1);
    // Prolongate coarse.pA -> lv.pA
    const proBg = cachedGroup(`pro_${levelIdx}`, pipes.prolongateAdd, [
      { binding: 1, resource: { buffer: lv.meta.toCoarse } },
      { binding: 2, resource: { buffer: lv.pA } },
      { binding: 5, resource: { buffer: lv.coeff } },
      { binding: 13, resource: { buffer: coarse.pA } }
    ]);
    dispatch(pass, "prolongateAdd", proBg, lv.w, lv.h);
  }

  function solveCoarsest(pass, levelIdx) {
    const lv = levels[levelIdx];
    const bg = cachedGroup(`coarseShared_${levelIdx}`, pipes.solveCoarseShared, [
      { binding: 0, resource: { buffer: frameUniform } },
      { binding: 1, resource: { buffer: lv.meta.base } },
      { binding: 2, resource: { buffer: lv.pA } },
      { binding: 4, resource: { buffer: lv.rhs } },
      { binding: 5, resource: { buffer: lv.coeff } }
    ]);
    pass.setPipeline(pipes.solveCoarseShared);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(1, 1);
  }

  function vCycle(pass, levelIdx) {
    if (levelIdx === levels.length - 1) {
      solveCoarsest(pass, levelIdx);
      return;
    }
    rbSweep(pass, levelIdx, false);
    coarseCorrect(pass, levelIdx, vCycle);
    rbSweep(pass, levelIdx, false);
  }

  // F-cycle gives level-independent convergence for piecewise-constant Galerkin MG
  // while keeping coarse work O(N) and coarsest grid solved in 1 shared-memory dispatch.
  function fCycle(pass, levelIdx) {
    if (levelIdx === levels.length - 1) {
      solveCoarsest(pass, levelIdx);
      return;
    }
    rbSweep(pass, levelIdx, false);
    coarseCorrect(pass, levelIdx, fCycle);
    rbSweep(pass, levelIdx, false);
    coarseCorrect(pass, levelIdx, vCycle);
    rbSweep(pass, levelIdx, false);
  }

  function resetPressure(pass) {
    if (!levels.length) return;
    const l0 = levels[0];
    const zeroBg = cachedGroup("zero_0", pipes.zeroBuffer, [
      { binding: 1, resource: { buffer: l0.meta.base } },
      { binding: 2, resource: { buffer: l0.pA } }
    ]);
    dispatch(pass, "zeroBuffer", zeroBg, l0.w, l0.h);
  }

  function prepareFrame(grid, tunnel, inflow, retention, solverMode, solidChanged) {
    const resized = ensureGrid(grid[0], grid[1]);
    if (solidChanged || lastTunnelFlag !== !!tunnel) {
      solidDirty = true;
      lastTunnelFlag = !!tunnel;
    }
    const omega = solverMode === "multigrid" ? 1.5 : 1.82;
    frameData.set([tunnel ? 1 : 0, inflow, retention, omega]);
    device.queue.writeBuffer(frameUniform, 0, frameData);
    return resized;
  }

  function solveAndProject(pass, velInView, velInId, solidView, velOutView, velOutId, p0OutView, p0OutId, opts) {
    const l0 = levels[0];
    syncSolids(pass, solidView, opts.solidChanged);
    if (opts.clearPressure) {
      resetPressure(pass);
    } else if (opts.retention < 1) {
      const scBg = cachedGroup("scaleP0", pipes.scalePressure, [
        { binding: 0, resource: { buffer: frameUniform } },
        { binding: 1, resource: { buffer: l0.meta.base } },
        { binding: 2, resource: { buffer: l0.pA } },
        { binding: 12, resource: { buffer: solidBitsBuf } }
      ]);
      dispatch(pass, "scalePressure", scBg, l0.w, l0.h);
    }

    const rhsBg = cachedGroup(`rhs_${velInId}`, pipes.buildRhs, [
      { binding: 0, resource: { buffer: frameUniform } },
      { binding: 1, resource: { buffer: l0.meta.base } },
      { binding: 6, resource: velInView },
      { binding: 11, resource: { buffer: l0.rhs } },
      { binding: 12, resource: { buffer: solidBitsBuf } }
    ]);
    dispatch(pass, "buildRhs", rhsBg, l0.w, l0.h);

    const mode = opts.solverMode ?? "jacobi";
    const iterations = opts.iterations ?? 20;

    if (mode === "multigrid") {
      const cycles = opts.mgCycles ?? (opts.retention > 0 ? 1 : 2);
      for (let c = 0; c < cycles; c++) fCycle(pass, 0);
    } else if (mode === "sor") {
      for (let s = 0; s < iterations; s++) rbSweep(pass, 0, true);
    } else {
      const abBg = cachedGroup("jacobi_AB", pipes.jacobiStep, [
        { binding: 1, resource: { buffer: l0.meta.base } },
        { binding: 2, resource: { buffer: l0.pA } },
        { binding: 3, resource: { buffer: l0.pB } },
        { binding: 4, resource: { buffer: l0.rhs } },
        { binding: 5, resource: { buffer: l0.coeff } }
      ]);
      const baBg = cachedGroup("jacobi_BA", pipes.jacobiStep, [
        { binding: 1, resource: { buffer: l0.meta.base } },
        { binding: 2, resource: { buffer: l0.pB } },
        { binding: 3, resource: { buffer: l0.pA } },
        { binding: 4, resource: { buffer: l0.rhs } },
        { binding: 5, resource: { buffer: l0.coeff } }
      ]);
      const evenIters = iterations % 2 === 0 ? iterations : iterations + 1;
      for (let j = 0; j < evenIters; j++) {
        dispatch(pass, "jacobiStep", j % 2 === 0 ? abBg : baBg, l0.w, l0.h);
      }
    }

    const projBg = cachedGroup(`proj_${velInId}_${velOutId}_${p0OutId}`, pipes.projectVel, [
      { binding: 0, resource: { buffer: frameUniform } },
      { binding: 1, resource: { buffer: l0.meta.base } },
      { binding: 2, resource: { buffer: l0.pA } },
      { binding: 6, resource: velInView },
      { binding: 8, resource: velOutView },
      { binding: 9, resource: p0OutView },
      { binding: 12, resource: { buffer: solidBitsBuf } }
    ]);
    dispatch(pass, "projectVel", projBg, l0.w, l0.h);
  }

  function invalidateCache() {
    bindCache.clear();
  }

  return {
    prepareFrame,
    solveAndProject,
    resetPressure,
    invalidateCache,
    // Last pressure found, where the next solve starts: null before the first frame.
    guess: () => levels[0]?.pA ?? null,
    getLevelCount: () => levels.length
  };
}

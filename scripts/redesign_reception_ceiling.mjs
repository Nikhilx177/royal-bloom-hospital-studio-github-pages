import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const CEILINGS_GLB = path.join(ROOT, 'models/construction/ceilings.glb');
const LIGHTING_GLB = path.join(ROOT, 'models/attachments/lighting/lighting_fixtures.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// Exact reception area ceiling footprint snapped cleanly to existing T-grid lines & walls:
// - minX = 0.010  (flush against East corridor wall interior face x = 0.010)
// - maxX = 3.543  (flush against inner edge of T-grid runner.022 at x = 3.5425)
// - minZ = -8.818 (flush against inner edge of T-grid cross tee.023 at z = -8.8175, aligned with column .007)
// - maxZ = -5.095 (flush against front face of Reception rear wall at z = -5.095 — zero white strip behind ROYAL BLOOM)
const REC = {
  minX: 0.010,
  maxX: 3.543,
  minZ: -8.818,
  maxZ: -5.095,
  // Elevations (Lower corridor ceiling slab spans y = 3.190 .. 3.310, Reception Cove LED Top ends at y = 3.111)
  backingBottomY: 3.176,
  backingTopY: 3.189,
  slatBottomY: 3.116, // 5 mm clear above Reception Cove LED Top (3.111)
  slatTopY: 3.176,    // 60 mm deep 3D slats with dark recessed backing directly behind
  trimThick: 0.028,
  trimTopY: 3.189,    // Sealed flush up to slab bottom so no gap shows at perimeter
  slatCount: 35,
  slatWidth: 0.038,
  // 2 symmetrical rows of 4 recessed warm-3000K micro-spotlights centered in gaps between slats
  spotlightGapIndices: [4, 13, 22, 31], // Even 9-pitch rhythm, mirrored around centerline x = 1.7765
  spotlightRowsZ: [-6.05, -7.65],
  spotBezelRadius: 0.028, // 56 mm OD inside 59.6 mm clear channel between slats
  spotLensRadius: 0.020,
  spotTopY: 3.176,
  spotBottomY: 3.128,     // Anti-glare recessed 12 mm above slat bottom (3.116)
};

// Derived exact slat geometry
const innerMinX = REC.minX + REC.trimThick; // 0.038
const innerMaxX = REC.maxX - REC.trimThick; // 3.515
const innerMinZ = REC.minZ + REC.trimThick; // -8.790
const innerMaxZ = REC.maxZ - REC.trimThick; // -5.123
const innerSpanX = innerMaxX - innerMinX;   // 3.477
const gapCount = REC.slatCount + 1;         // 36
const slatGap = (innerSpanX - REC.slatCount * REC.slatWidth) / gapCount; // ~0.059639 m
const slatPitch = REC.slatWidth + slatGap;                               // ~0.097639 m

// T-grid removal filter (reception interior x[0.01,3.55] z[-8.826,-5.224])
const REMOVED_CROSS_TEES = new Set([
  'Ceiling exposed T-grid cross tee.017',
  'Ceiling exposed T-grid cross tee.018',
  'Ceiling exposed T-grid cross tee.019',
  'Ceiling exposed T-grid cross tee.020',
  'Ceiling exposed T-grid cross tee.021',
  'Ceiling exposed T-grid cross tee.022',
]);
const REMOVED_RUNNERS = new Set([
  'Ceiling exposed T-grid runner.016',
  'Ceiling exposed T-grid runner.017',
  'Ceiling exposed T-grid runner.018',
  'Ceiling exposed T-grid runner.019',
  'Ceiling exposed T-grid runner.020',
  'Ceiling exposed T-grid runner.021',
]);

// Lighting fixture nodes strictly inside reception ceiling footprint (2 square LED panels)
const REMOVED_LIGHTING_NODES = new Set([
  'Ceiling LED panel aluminium surround.009',
  'Ceiling recessed LED diffuser.009',
  'Ceiling LED panel aluminium surround.010',
  'Ceiling recessed LED diffuser.010',
]);

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`Invalid GLB magic: ${filePath}`);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  const binHeader = 20 + jsonLen;
  const binLen = buf.readUInt32LE(binHeader);
  const bin = Buffer.from(buf.subarray(binHeader + 8, binHeader + 8 + binLen));
  return { gltf, bin };
}

function writeGlb(filePath, gltf, bin) {
  let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (bin.length % 4)) % 4;
  const paddedBin = binPad ? Buffer.concat([bin, Buffer.alloc(binPad, 0)]) : bin;
  const totalLen = 12 + 8 + jsonBuf.length + 8 + paddedBin.length;
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBuf.copy(out, 20);
  const binOff = 20 + jsonBuf.length;
  out.writeUInt32LE(paddedBin.length, binOff);
  out.writeUInt32LE(0x004e4942, binOff + 4);
  paddedBin.copy(out, binOff + 8);
  fs.writeFileSync(filePath, out);
  return out;
}

function mat4Mul(a, b) {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
  return out;
}

function nodeMat(n) {
  if (n.matrix) return Float64Array.from(n.matrix);
  const [tx, ty, tz] = n.translation || [0, 0, 0];
  const [qx, qy, qz, qw] = n.rotation || [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale || [1, 1, 1];
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;
  return Float64Array.from([
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ]);
}

function xformBox(m, mn, mx) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const ix of [0, 1]) {
    for (const iy of [0, 1]) {
      for (const iz of [0, 1]) {
        const x = ix ? mx[0] : mn[0];
        const y = iy ? mx[1] : mn[1];
        const z = iz ? mx[2] : mn[2];
        const rx = m[0] * x + m[4] * y + m[8] * z + m[12];
        const ry = m[1] * x + m[5] * y + m[9] * z + m[13];
        const rz = m[2] * x + m[6] * y + m[10] * z + m[14];
        lo[0] = Math.min(lo[0], rx); lo[1] = Math.min(lo[1], ry); lo[2] = Math.min(lo[2], rz);
        hi[0] = Math.max(hi[0], rx); hi[1] = Math.max(hi[1], ry); hi[2] = Math.max(hi[2], rz);
      }
    }
  }
  return { lo, hi };
}

function collectWorldBounds(gltf) {
  const map = new Map();
  const scene = gltf.scenes[gltf.scene || 0];
  const id = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  function walk(idx, pm) {
    const n = gltf.nodes[idx];
    const m = mat4Mul(pm, nodeMat(n));
    if (n.mesh !== undefined) {
      const mesh = gltf.meshes[n.mesh];
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      let hasBounds = false;
      for (const pr of mesh.primitives || []) {
        const acc = gltf.accessors?.[pr.attributes?.POSITION];
        if (acc?.min && acc?.max) {
          const b = xformBox(m, acc.min, acc.max);
          for (let i = 0; i < 3; i++) {
            lo[i] = Math.min(lo[i], b.lo[i]);
            hi[i] = Math.max(hi[i], b.hi[i]);
          }
          hasBounds = true;
        }
      }
      if (hasBounds) map.set(idx, { lo, hi });
    }
    if (n.children) for (const c of n.children) walk(c, m);
  }
  for (const r of scene.nodes || []) walk(r, id);
  return map;
}

function removeNodeIndices(gltf, removeIndices) {
  if (removeIndices.size === 0) return;
  for (const scene of gltf.scenes || []) {
    if (Array.isArray(scene.nodes)) {
      scene.nodes = scene.nodes.filter((idx) => !removeIndices.has(idx));
    }
  }
  for (const node of gltf.nodes || []) {
    if (Array.isArray(node.children)) {
      node.children = node.children.filter((idx) => !removeIndices.has(idx));
    }
  }
  for (const idx of removeIndices) {
    delete gltf.nodes[idx].mesh;
    delete gltf.nodes[idx].children;
  }
}

// Geometry builder (CCW outward winding verified per face)
function createGeometryBuilder() {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  function pushQuad(v0, v1, v2, v3, n, uv0, uv1, uv2, uv3) {
    const base = positions.length / 3;
    positions.push(...v0, ...v1, ...v2, ...v3);
    normals.push(...n, ...n, ...n, ...n);
    uvs.push(...uv0, ...uv1, ...uv2, ...uv3);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  // Axis-aligned box with directional wood UVs along Z (or X when grainAlongX = true)
  function addBox(x0, y0, z0, x1, y1, z1, grainAlongX = false, uvScaleU = 0.65, uvScaleV = 1.6) {
    const uZ = (z) => z * uvScaleU;
    const uX = (x) => x * uvScaleU;
    const vX = (x) => x * uvScaleV;
    const vY = (y) => y * uvScaleV;
    const vZ = (z) => z * uvScaleV;

    // -Y bottom (outward normal 0, -1, 0): viewed from below looking +Y, +X right, -Z up
    if (grainAlongX) {
      pushQuad(
        [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1],
        [0, -1, 0],
        [uX(x0), vZ(z0)], [uX(x1), vZ(z0)], [uX(x1), vZ(z1)], [uX(x0), vZ(z1)],
      );
    } else {
      pushQuad(
        [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1],
        [0, -1, 0],
        [uZ(z0), vX(x0)], [uZ(z0), vX(x1)], [uZ(z1), vX(x1)], [uZ(z1), vX(x0)],
      );
    }
    // +Y top (0, +1, 0)
    pushQuad(
      [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0],
      [0, 1, 0],
      [uZ(z1), vX(x0)], [uZ(z1), vX(x1)], [uZ(z0), vX(x1)], [uZ(z0), vX(x0)],
    );
    // -X face (-1, 0, 0): cross((0,0,1),(0,1,0)) = (-1,0,0)
    pushQuad(
      [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0],
      [-1, 0, 0],
      [uZ(z0), vY(y0)], [uZ(z1), vY(y0)], [uZ(z1), vY(y1)], [uZ(z0), vY(y1)],
    );
    // +X face (+1, 0, 0)
    pushQuad(
      [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1],
      [1, 0, 0],
      [uZ(z1), vY(y0)], [uZ(z0), vY(y0)], [uZ(z0), vY(y1)], [uZ(z1), vY(y1)],
    );
    // -Z face (0, 0, -1)
    pushQuad(
      [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0],
      [0, 0, -1],
      [uX(x1), vY(y0)], [uX(x0), vY(y0)], [uX(x0), vY(y1)], [uX(x1), vY(y1)],
    );
    // +Z face (0, 0, +1)
    pushQuad(
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
      [0, 0, 1],
      [uX(x0), vY(y0)], [uX(x1), vY(y0)], [uX(x1), vY(y1)], [uX(x0), vY(y1)],
    );
  }

  // Hollow cylindrical bezel housing facing straight down (-Y)
  function addSpotlightBezel(cx, cz, yBottom, yTop, outerR, innerR, segs = 24) {
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const u0 = i / segs, u1 = (i + 1) / segs;

      // Outer barrel wall (outward radial normal)
      const oB0 = [cx + outerR * c0, yBottom, cz + outerR * s0];
      const oB1 = [cx + outerR * c1, yBottom, cz + outerR * s1];
      const oT1 = [cx + outerR * c1, yTop, cz + outerR * s1];
      const oT0 = [cx + outerR * c0, yTop, cz + outerR * s0];
      const baseO = positions.length / 3;
      positions.push(...oB0, ...oB1, ...oT1, ...oT0);
      normals.push(c0, 0, s0, c1, 0, s1, c1, 0, s1, c0, 0, s0);
      uvs.push(u0, 0, u1, 0, u1, 1, u0, 1);
      // Verify outward: (oB1-oB0)x(oT0-oB0) = (-s,0,c)x(0,1,0) = (-c,0,-s) -> reverse winding!
      indices.push(baseO, baseO + 2, baseO + 1, baseO, baseO + 3, baseO + 2);

      // Inner baffle wall (inward radial normal)
      const iB0 = [cx + innerR * c0, yBottom, cz + innerR * s0];
      const iB1 = [cx + innerR * c1, yBottom, cz + innerR * s1];
      const iT1 = [cx + innerR * c1, yBottom + 0.012, cz + innerR * s1];
      const iT0 = [cx + innerR * c0, yBottom + 0.012, cz + innerR * s0];
      const baseI = positions.length / 3;
      positions.push(...iB0, ...iB1, ...iT1, ...iT0);
      normals.push(-c0, 0, -s0, -c1, 0, -s1, -c1, 0, -s1, -c0, 0, -s0);
      uvs.push(u0, 0, u1, 0, u1, 1, u0, 1);
      indices.push(baseI, baseI + 1, baseI + 2, baseI, baseI + 2, baseI + 3);

      // Bottom trim ring (normal 0, -1, 0)
      const baseR = positions.length / 3;
      positions.push(...oB0, ...oB1, ...iB1, ...iB0);
      normals.push(0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0);
      uvs.push(u0, 0, u1, 0, u1, 1, u0, 1);
      indices.push(baseR, baseR + 1, baseR + 2, baseR, baseR + 2, baseR + 3);
    }
  }

  // Flat circular lens disc facing straight down (-Y)
  function addDownDisc(cx, y, cz, radius, segs = 24) {
    const centerIdx = positions.length / 3;
    positions.push(cx, y, cz);
    normals.push(0, -1, 0);
    uvs.push(0.5, 0.5);
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      positions.push(cx + radius * c, y, cz + radius * s);
      normals.push(0, -1, 0);
      uvs.push(0.5 + 0.5 * c, 0.5 + 0.5 * s);
    }
    // (cos(a0),0,sin(a0)) x (cos(a1),0,sin(a1)) = (0, -sin(da), 0) => (center, i, i+1) faces -Y
    for (let i = 0; i < segs; i++) {
      indices.push(centerIdx, centerIdx + 1 + i, centerIdx + 2 + i);
    }
  }

  return { positions, normals, uvs, indices, addBox, addSpotlightBezel, addDownDisc };
}

function appendGeometryMesh(gltf, binChunks, currentBinLen, builder, name, materialIndex) {
  const posArr = new Float32Array(builder.positions);
  const nrmArr = new Float32Array(builder.normals);
  const uvArr = new Float32Array(builder.uvs);
  const idxArr = posArr.length / 3 > 65535
    ? new Uint32Array(builder.indices)
    : new Uint16Array(builder.indices);

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < posArr.length; i += 3) {
    min[0] = Math.min(min[0], posArr[i]);
    min[1] = Math.min(min[1], posArr[i + 1]);
    min[2] = Math.min(min[2], posArr[i + 2]);
    max[0] = Math.max(max[0], posArr[i]);
    max[1] = Math.max(max[1], posArr[i + 1]);
    max[2] = Math.max(max[2], posArr[i + 2]);
  }

  function pushBuf(typed, target) {
    const raw = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (currentBinLen % 4)) % 4;
    if (pad) {
      binChunks.push(Buffer.alloc(pad, 0));
      currentBinLen += pad;
    }
    const bvIdx = gltf.bufferViews.length;
    gltf.bufferViews.push({
      buffer: 0,
      byteOffset: currentBinLen,
      byteLength: raw.length,
      target,
    });
    binChunks.push(raw);
    currentBinLen += raw.length;
    return bvIdx;
  }

  const posBv = pushBuf(posArr, 34962);
  const nrmBv = pushBuf(nrmArr, 34962);
  const uvBv = pushBuf(uvArr, 34962);
  const idxBv = pushBuf(idxArr, 34963);

  const vertCount = posArr.length / 3;
  const posAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: posBv, componentType: 5126, count: vertCount, type: 'VEC3', min, max });
  const nrmAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: nrmBv, componentType: 5126, count: vertCount, type: 'VEC3' });
  const uvAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: uvBv, componentType: 5126, count: vertCount, type: 'VEC2' });
  const idxAcc = gltf.accessors.length;
  gltf.accessors.push({
    bufferView: idxBv,
    componentType: idxArr instanceof Uint32Array ? 5125 : 5123,
    count: idxArr.length,
    type: 'SCALAR',
  });

  const meshIdx = gltf.meshes.length;
  gltf.meshes.push({
    name,
    primitives: [{
      attributes: { POSITION: posAcc, NORMAL: nrmAcc, TEXCOORD_0: uvAcc },
      indices: idxAcc,
      material: materialIndex,
    }],
  });

  const nodeIdx = gltf.nodes.length;
  gltf.nodes.push({ name, mesh: meshIdx });
  gltf.scenes[gltf.scene || 0].nodes.push(nodeIdx);
  return { nodeIdx, currentBinLen, triCount: idxArr.length / 3 };
}

function ensureMaterial(gltf, name, matDef) {
  let idx = gltf.materials.findIndex((m) => m?.name === name);
  if (idx >= 0) return idx;
  idx = gltf.materials.length;
  gltf.materials.push({ name, ...matDef });
  return idx;
}

function applyReceptionCeilingToGlb(filePath, isMono) {
  const { gltf, bin } = readGlb(filePath);
  const worldBounds = collectWorldBounds(gltf);

  // 1. Collect exact nodes to remove inside reception ceiling zone
  const removeIndices = new Set();
  const preservedCrossTees = [];
  const preservedRunners = [];
  let removedTiles = 0;
  let removedLighting = 0;
  let tgridMatIdx = gltf.materials.findIndex((m) => m?.name === 'White powder coated T-grid');

  for (let i = 0; i < (gltf.nodes || []).length; i++) {
    const n = gltf.nodes[i];
    const nm = n?.name || '';
    if (n.mesh === undefined) continue;

    // 34 perforated acoustic tiles strictly inside x[0.05, 3.55], z[-8.826, -5.224]
    if (/Ceiling perforated 600 mm acoustic tile/i.test(nm)) {
      const b = worldBounds.get(i);
      if (b) {
        const cx = (b.lo[0] + b.hi[0]) * 0.5;
        const cz = (b.lo[2] + b.hi[2]) * 0.5;
        if (cx > 0.05 && cx < 3.55 && cz > -8.826 && cz < -5.224) {
          removeIndices.add(i);
          removedTiles++;
        }
      }
      continue;
    }

    // 6 T-grid cross tees running across reception (save their outside corridor segment x[3.550, 7.620])
    if (REMOVED_CROSS_TEES.has(nm)) {
      const b = worldBounds.get(i);
      if (b) {
        preservedCrossTees.push({ name: `${nm} outside corridor`, lo: b.lo, hi: b.hi });
      }
      removeIndices.add(i);
      continue;
    }

    // 6 T-grid runners running across reception (save front & rear outside segments)
    if (REMOVED_RUNNERS.has(nm)) {
      const b = worldBounds.get(i);
      if (b) {
        preservedRunners.push({ name: nm, lo: b.lo, hi: b.hi });
      }
      removeIndices.add(i);
      continue;
    }

    // In mono GLB, also remove the 2 square LED panels inside the reception ceiling
    if (isMono && REMOVED_LIGHTING_NODES.has(nm)) {
      removeIndices.add(i);
      removedLighting++;
    }
  }

  removeNodeIndices(gltf, removeIndices);

  if (tgridMatIdx < 0) {
    throw new Error(`Missing 'White powder coated T-grid' material in ${filePath}`);
  }

  // 2. Ensure PBR materials for the new 3D reception slatted ceiling
  const walnutMatIdx = ensureMaterial(gltf, 'Reception walnut ceiling slat', {
    pbrMetallicRoughness: {
      baseColorFactor: [0.165, 0.105, 0.068, 1.0],
      metallicFactor: 0.0,
      roughnessFactor: 0.58,
    },
    doubleSided: false,
  });

  const backingMatIdx = ensureMaterial(gltf, 'Reception dark acoustic backing', {
    pbrMetallicRoughness: {
      baseColorFactor: [0.015, 0.014, 0.013, 1.0],
      metallicFactor: 0.0,
      roughnessFactor: 0.94,
    },
    doubleSided: false,
  });

  const bezelMatIdx = ensureMaterial(gltf, 'Reception spotlight black bezel', {
    pbrMetallicRoughness: {
      baseColorFactor: [0.025, 0.026, 0.028, 1.0],
      metallicFactor: 0.72,
      roughnessFactor: 0.34,
    },
    doubleSided: true,
  });

  const lensMatIdx = ensureMaterial(gltf, 'Reception spotlight warm lens', {
    pbrMetallicRoughness: {
      baseColorFactor: [1.0, 0.95, 0.85, 1.0],
      metallicFactor: 0.0,
      roughnessFactor: 0.2,
    },
    emissiveFactor: [1.0, 0.86, 0.62],
    extensions: {
      KHR_materials_emissive_strength: { emissiveStrength: 2.8 },
    },
    doubleSided: false,
  });
  gltf.extensionsUsed = gltf.extensionsUsed || [];
  if (!gltf.extensionsUsed.includes('KHR_materials_emissive_strength')) {
    gltf.extensionsUsed.push('KHR_materials_emissive_strength');
  }

  const binChunks = [bin];
  let curLen = bin.length;

  // 3. Re-add preserved outside-reception white T-grid segments cleanly so surrounding ceiling is 100% seamless
  const tgridBuilder = createGeometryBuilder();
  for (const ct of preservedCrossTees) {
    if (ct.hi[0] > 3.550) {
      tgridBuilder.addBox(3.550, ct.lo[1], ct.lo[2], ct.hi[0], ct.hi[1], ct.hi[2], true);
    }
  }
  for (const rn of preservedRunners) {
    // Front lobby-side segment (-11.00 .. -8.825)
    if (rn.lo[2] < -8.825) {
      tgridBuilder.addBox(rn.lo[0], rn.lo[1], rn.lo[2], rn.hi[0], rn.hi[1], -8.825, false);
    }
    // Rear corridor-side segment (-5.225 .. -3.65)
    if (rn.hi[2] > -5.225) {
      tgridBuilder.addBox(rn.lo[0], rn.lo[1], -5.225, rn.hi[0], rn.hi[1], rn.hi[2], false);
    }
  }
  const tgridRes = appendGeometryMesh(
    gltf, binChunks, curLen, tgridBuilder,
    'Ceiling exposed T-grid outside reception', tgridMatIdx,
  );
  curLen = tgridRes.currentBinLen;

  // 4. Dark recessed acoustic backing panel (flush 1 mm beneath Lower corridor ceiling slab)
  const backingBuilder = createGeometryBuilder();
  backingBuilder.addBox(
    REC.minX, REC.backingBottomY, REC.minZ,
    REC.maxX, REC.backingTopY, REC.maxZ,
    false, 1.0, 1.0,
  );
  const backingRes = appendGeometryMesh(
    gltf, binChunks, curLen, backingBuilder,
    'Reception ceiling dark acoustic backing', backingMatIdx,
  );
  curLen = backingRes.currentBinLen;

  // 5. Perimeter walnut trim frame wrapping all 4 edges cleanly against the surrounding white T-grid
  const trimBuilder = createGeometryBuilder();
  // West edge (against East corridor wall x=0.01)
  trimBuilder.addBox(REC.minX, REC.slatBottomY, REC.minZ, innerMinX, REC.trimTopY, REC.maxZ, false);
  // East edge (against corridor T-grid runner.022 at x=3.543)
  trimBuilder.addBox(innerMaxX, REC.slatBottomY, REC.minZ, REC.maxX, REC.trimTopY, REC.maxZ, false);
  // Front edge (against T-grid cross tee.023 at z=-8.818)
  trimBuilder.addBox(innerMinX, REC.slatBottomY, REC.minZ, innerMaxX, REC.trimTopY, innerMinZ, true);
  // Back edge (against Reception rear wall at z=-5.095)
  trimBuilder.addBox(innerMinX, REC.slatBottomY, innerMaxZ, innerMaxX, REC.trimTopY, REC.maxZ, true);
  const trimRes = appendGeometryMesh(
    gltf, binChunks, curLen, trimBuilder,
    'Reception ceiling walnut perimeter trim', walnutMatIdx,
  );
  curLen = trimRes.currentBinLen;

  // 6. 35 parallel slim 3D coffee-brown walnut slats running straight along Z toward ROYAL BLOOM wall
  const slatBuilder = createGeometryBuilder();
  for (let i = 0; i < REC.slatCount; i++) {
    const sx0 = innerMinX + slatGap + i * slatPitch;
    const sx1 = sx0 + REC.slatWidth;
    slatBuilder.addBox(sx0, REC.slatBottomY, innerMinZ, sx1, REC.slatTopY, innerMaxZ, false, 0.58, 1.5);
  }
  const slatRes = appendGeometryMesh(
    gltf, binChunks, curLen, slatBuilder,
    'Reception ceiling walnut slats', walnutMatIdx,
  );
  curLen = slatRes.currentBinLen;

  // 7. 8 evenly spaced recessed warm-3000K architectural spotlights centered strictly inside slat channels
  const bezelBuilder = createGeometryBuilder();
  const lensBuilder = createGeometryBuilder();
  const spotlightCoords = [];
  for (const rz of REC.spotlightRowsZ) {
    for (const g of REC.spotlightGapIndices) {
      const gx = innerMinX + g * slatPitch + slatGap * 0.5;
      spotlightCoords.push([+gx.toFixed(4), +rz.toFixed(4)]);
      bezelBuilder.addSpotlightBezel(
        gx, rz, REC.spotBottomY, REC.spotTopY,
        REC.spotBezelRadius, REC.spotLensRadius, 24,
      );
      lensBuilder.addDownDisc(gx, REC.spotBottomY + 0.008, rz, REC.spotLensRadius - 0.001, 24);
    }
  }
  const bezelRes = appendGeometryMesh(
    gltf, binChunks, curLen, bezelBuilder,
    'Reception ceiling recessed spotlight housings', bezelMatIdx,
  );
  curLen = bezelRes.currentBinLen;

  const lensRes = appendGeometryMesh(
    gltf, binChunks, curLen, lensBuilder,
    'Reception ceiling recessed spotlight lenses', lensMatIdx,
  );
  curLen = lensRes.currentBinLen;

  const finalBin = Buffer.concat(binChunks);
  gltf.buffers[0].byteLength = finalBin.length;
  const out = writeGlb(filePath, gltf, finalBin);

  return {
    file: path.relative(ROOT, filePath),
    bytes: out.length,
    sha256: sha256Short(out),
    removedTiles,
    removedCrossTees: preservedCrossTees.length,
    removedRunners: preservedRunners.length,
    removedLighting,
    slatCount: REC.slatCount,
    slatWidthMm: +(REC.slatWidth * 1000).toFixed(1),
    slatGapMm: +(slatGap * 1000).toFixed(1),
    slatPitchMm: +(slatPitch * 1000).toFixed(1),
    slatTris: slatRes.triCount,
    spotlights: spotlightCoords,
    totalNewTris: tgridRes.triCount + backingRes.triCount + trimRes.triCount + slatRes.triCount + bezelRes.triCount + lensRes.triCount,
  };
}

function removeReceptionPanelsFromLightingGlb(filePath) {
  const { gltf, bin } = readGlb(filePath);
  const removeIndices = new Set();
  const removedNames = [];
  for (let i = 0; i < (gltf.nodes || []).length; i++) {
    const nm = gltf.nodes[i]?.name || '';
    if (REMOVED_LIGHTING_NODES.has(nm)) {
      removeIndices.add(i);
      removedNames.push(nm);
    }
  }
  removeNodeIndices(gltf, removeIndices);
  const out = writeGlb(filePath, gltf, bin);
  return {
    file: path.relative(ROOT, filePath),
    bytes: out.length,
    sha256: sha256Short(out),
    removedCount: removedNames.length,
    removedNames,
  };
}

const ceilStats = applyReceptionCeilingToGlb(CEILINGS_GLB, false);
const lightStats = removeReceptionPanelsFromLightingGlb(LIGHTING_GLB);
const monoStats = applyReceptionCeilingToGlb(MONO_GLB, true);

touchAsset('construction_ceilings');
touchAsset('lighting_fixtures');

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
let totalBytes = 0;
for (const obj of manifest.objects || []) {
  const p = path.join(ROOT, 'models', obj.path);
  if (fs.existsSync(p)) totalBytes += fs.statSync(p).size;
}
manifest.stats = manifest.stats || {};
manifest.stats.totalModularGlbBytes = totalBytes;
fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);

const validation = validateScene();
console.log(JSON.stringify({ ceilStats, lightStats, monoStats, totalModularGlbBytes: totalBytes, validation }, null, 2));
if (!validation.ok) process.exit(1);

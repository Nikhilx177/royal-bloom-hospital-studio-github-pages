import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const MODELS_DIR = path.join(ROOT, 'models');
const Y_SPLIT = 0.9144; // EXACTLY 3 feet = 914.4 mm above finished floor (y = 0.000)
const EPS = 1e-5;

const TARGET_FILES = [
  { assetId: 'door_lounge', relPath: 'attachments/doors/door_lounge.glb' },
  { assetId: 'door_room_01', relPath: 'attachments/doors/door_room_01.glb' },
  { assetId: 'door_room_02', relPath: 'attachments/doors/door_room_02.glb' },
  { assetId: 'door_room_03', relPath: 'attachments/doors/door_room_03.glb' },
  { assetId: 'door_room_04', relPath: 'attachments/doors/door_room_04.glb' },
  { assetId: 'door_room_05', relPath: 'attachments/doors/door_room_05.glb' },
  { assetId: 'door_room_06', relPath: 'attachments/doors/door_room_06.glb' },
  { assetId: 'door_room_07', relPath: 'attachments/doors/door_room_07.glb' },
  { assetId: 'door_room_08', relPath: 'attachments/doors/door_room_08.glb' },
  { assetId: 'windows_curtain_wall', relPath: 'attachments/windows/windows_curtain_wall.glb' },
  { assetId: null, relPath: 'Royal Bloom Hospital - Studio.glb' },
];

const FROSTED_MAT_NAME = 'Satin frosted glass 3ft';

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// Only target true architectural glass panels & doors (skip monitor glass, picture frame glass, silicone seams)
function isTargetGlass(nodeName, matName) {
  if (matName === FROSTED_MAT_NAME) return false;
  const both = `${nodeName} ${matName}`.toLowerCase();
  if (/monitor|waiting wall|lamp|bulb|mirror|ceramic|silicone/i.test(both)) return false;
  return /clear glazing|cool gray architectural glass|frosted vision glazing/i.test(matName);
}

// ---------- 4x4 column-major matrix math ----------
function mulMat(a, b) {
  const r = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let row = 0; row < 4; row++) {
      for (let k = 0; k < 4; k++) r[c * 4 + row] += a[k * 4 + row] * b[c * 4 + k];
    }
  }
  return r;
}

function trsMat(n) {
  if (n.matrix) return n.matrix;
  const t = n.translation || [0, 0, 0];
  const s = n.scale || [1, 1, 1];
  const q = n.rotation || [0, 0, 0, 1];
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return [
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

function xformPoint(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

// ---------- GLB I/O ----------
function parseGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`Invalid GLB: ${filePath}`);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binOff = 20 + jsonLen;
  const binLen = buf.readUInt32LE(binOff);
  const bin = buf.subarray(binOff + 8, binOff + 8 + binLen);
  return { json, bin };
}

function writeGlb(filePath, json, binChunks) {
  const totalBin = binChunks.reduce((s, b) => s + b.length, 0);
  const binPad = (4 - (totalBin % 4)) % 4;
  const binBuf = Buffer.concat([...binChunks, Buffer.alloc(binPad)]);
  json.buffers[0].byteLength = binBuf.length;

  const jsonRaw = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonBuf = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);

  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + binBuf.length, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonBuf.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4);

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binBuf.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4);

  const out = Buffer.concat([header, jsonHdr, jsonBuf, binHdr, binBuf]);
  fs.writeFileSync(filePath, out);
  return out;
}

function readAccessor(json, bin, idx) {
  const acc = json.accessors[idx];
  const bv = json.bufferViews[acc.bufferView];
  const start = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const compCount = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[acc.type];
  const n = acc.count * compCount;
  const stride = bv.byteStride || 0;

  let Typed;
  if (acc.componentType === 5126) Typed = Float32Array;
  else if (acc.componentType === 5125) Typed = Uint32Array;
  else if (acc.componentType === 5123) Typed = Uint16Array;
  else if (acc.componentType === 5121) Typed = Uint8Array;
  else throw new Error(`Unsupported componentType ${acc.componentType}`);

  const elemSize = Typed.BYTES_PER_ELEMENT;
  if (!stride || stride === compCount * elemSize) {
    // Copy to avoid alignment hazards with Uint32/Float32 views
    const copy = Buffer.from(bin.subarray(start, start + n * elemSize));
    return { arr: new Typed(copy.buffer, copy.byteOffset, n), count: acc.count, compCount };
  }
  const out = new Typed(n);
  for (let i = 0; i < acc.count; i++) {
    for (let c = 0; c < compCount; c++) {
      const off = start + i * stride + c * elemSize;
      const copy = Buffer.from(bin.subarray(off, off + elemSize));
      out[i * compCount + c] = new Typed(copy.buffer, copy.byteOffset, 1)[0];
    }
  }
  return { arr: out, count: acc.count, compCount };
}

// ---------- Exact Sutherland-Hodgman polygon clip against world Y half-space ----------
function lerpVert(a, b, t) {
  const nx = a.n ? a.n[0] + (b.n[0] - a.n[0]) * t : 0;
  const ny = a.n ? a.n[1] + (b.n[1] - a.n[1]) * t : 0;
  const nz = a.n ? a.n[2] + (b.n[2] - a.n[2]) * t : 0;
  const nl = a.n ? Math.hypot(nx, ny, nz) || 1 : 1;
  return {
    p: [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t, a.p[2] + (b.p[2] - a.p[2]) * t],
    n: a.n ? [nx / nl, ny / nl, nz / nl] : null,
    uv: a.uv ? [a.uv[0] + (b.uv[0] - a.uv[0]) * t, a.uv[1] + (b.uv[1] - a.uv[1]) * t] : null,
    wy: a.wy + (b.wy - a.wy) * t,
  };
}

function clipPolygon(poly, keepLower) {
  if (!poly.length) return [];
  const inside = (v) => (keepLower ? v.wy <= Y_SPLIT + EPS : v.wy >= Y_SPLIT - EPS);
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ia = inside(a);
    const ib = inside(b);
    if (ia && ib) {
      out.push(b);
    } else if (ia && !ib) {
      const denom = b.wy - a.wy;
      const t = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, (Y_SPLIT - a.wy) / denom)) : 0;
      out.push(lerpVert(a, b, t));
    } else if (!ia && ib) {
      const denom = b.wy - a.wy;
      const t = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, (Y_SPLIT - a.wy) / denom)) : 0;
      out.push(lerpVert(a, b, t));
      out.push(b);
    }
  }
  return out;
}

function createBucket(hasN, hasUv) {
  return { pos: [], nrm: hasN ? [] : null, uv: hasUv ? [] : null, idx: [] };
}

function pushTri(bucket, a, b, c) {
  // Skip zero-area degenerate slivers created right on boundary edges
  const ux = b.p[0] - a.p[0], uy = b.p[1] - a.p[1], uz = b.p[2] - a.p[2];
  const vx = c.p[0] - a.p[0], vy = c.p[1] - a.p[1], vz = c.p[2] - a.p[2];
  const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  if (area2 < 1e-10) return;

  const base = bucket.pos.length / 3;
  for (const v of [a, b, c]) {
    bucket.pos.push(v.p[0], v.p[1], v.p[2]);
    if (bucket.nrm) bucket.nrm.push(v.n[0], v.n[1], v.n[2]);
    if (bucket.uv) bucket.uv.push(v.uv[0], v.uv[1]);
  }
  bucket.idx.push(base, base + 1, base + 2);
}

function pushPoly(bucket, poly) {
  for (let i = 1; i < poly.length - 1; i++) {
    pushTri(bucket, poly[0], poly[i], poly[i + 1]);
  }
}

function processGlb(entry) {
  const fullPath = path.join(MODELS_DIR, entry.relPath);
  const { json, bin } = parseGlb(fullPath);
  const chunks = [Buffer.from(bin)];
  let offset = bin.length;

  const pushBuf = (buf) => {
    const pad = (4 - (offset % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      offset += pad;
    }
    const start = offset;
    chunks.push(buf);
    offset += buf.length;
    return start;
  };

  const addAccessor = (typedArr, type, componentType, target) => {
    const raw = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
    const byteOffset = pushBuf(raw);
    const bvIdx = json.bufferViews.push({ buffer: 0, byteOffset, byteLength: raw.length, target }) - 1;
    const compCount = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    const count = typedArr.length / compCount;
    const acc = { bufferView: bvIdx, componentType, count, type };
    if (type === 'VEC3' && target === 34962) {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < 3; k++) {
          const v = typedArr[i * 3 + k];
          if (v < min[k]) min[k] = v;
          if (v > max[k]) max[k] = v;
        }
      }
      acc.min = min;
      acc.max = max;
    }
    return json.accessors.push(acc) - 1;
  };

  const emitPrim = (bucket, matIdx) => {
    const attributes = {
      POSITION: addAccessor(new Float32Array(bucket.pos), 'VEC3', 5126, 34962),
    };
    if (bucket.nrm) attributes.NORMAL = addAccessor(new Float32Array(bucket.nrm), 'VEC3', 5126, 34962);
    if (bucket.uv) attributes.TEXCOORD_0 = addAccessor(new Float32Array(bucket.uv), 'VEC2', 5126, 34962);
    const indices = addAccessor(new Uint32Array(bucket.idx), 'SCALAR', 5125, 34963);
    return { attributes, indices, material: matIdx, mode: 4 };
  };

  // Ensure shared satin-frosted 3ft material exists
  let frostedMatIdx = json.materials.findIndex((m) => m.name === FROSTED_MAT_NAME);
  if (frostedMatIdx < 0) {
    frostedMatIdx = json.materials.push({
      name: FROSTED_MAT_NAME,
      alphaMode: 'BLEND',
      doubleSided: true,
      pbrMetallicRoughness: {
        baseColorFactor: [0.94, 0.96, 0.97, 0.56],
        metallicFactor: 0.0,
        roughnessFactor: 0.44,
      },
    }) - 1;
  }

  // Track world transforms of every mesh node (avoid double-splitting shared meshes)
  const scene = json.scenes[json.scene ?? 0];
  const meshWorldMat = new Map();
  const meshNodeName = new Map();
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  function walk(ni, pm) {
    const n = json.nodes[ni];
    const wm = mulMat(pm, trsMat(n));
    if (n.mesh !== undefined && !meshWorldMat.has(n.mesh)) {
      meshWorldMat.set(n.mesh, wm);
      meshNodeName.set(n.mesh, n.name || '');
    }
    for (const c of n.children || []) walk(c, wm);
  }
  for (const r of scene.nodes || []) walk(r, I);

  let splitCount = 0;
  let fullFrostedCount = 0;
  let keptClearCount = 0;
  let skippedDracoCount = 0;

  for (const [meshIdx, wm] of meshWorldMat.entries()) {
    const mesh = json.meshes[meshIdx];
    const nname = meshNodeName.get(meshIdx) || mesh.name || '';
    const alreadyFrosted = mesh.primitives.some((p) => json.materials[p.material]?.name === FROSTED_MAT_NAME);
    if (alreadyFrosted) continue;

    const newPrims = [];
    let modified = false;

    for (const prim of mesh.primitives) {
      const mname = json.materials?.[prim.material]?.name || '';
      if (!isTargetGlass(nname, mname)) {
        newPrims.push(prim);
        continue;
      }
      if (prim.extensions?.KHR_draco_mesh_compression) {
        skippedDracoCount++;
        newPrims.push(prim);
        continue;
      }

      const pos = readAccessor(json, bin, prim.attributes.POSITION);
      const nrm = prim.attributes.NORMAL !== undefined ? readAccessor(json, bin, prim.attributes.NORMAL) : null;
      const uv = prim.attributes.TEXCOORD_0 !== undefined ? readAccessor(json, bin, prim.attributes.TEXCOORD_0) : null;
      const idx = prim.indices !== undefined ? readAccessor(json, bin, prim.indices) : null;

      // Compute exact world Y range
      let minWY = Infinity, maxWY = -Infinity;
      const verts = [];
      for (let i = 0; i < pos.count; i++) {
        const p = [pos.arr[i * 3], pos.arr[i * 3 + 1], pos.arr[i * 3 + 2]];
        const wy = xformPoint(wm, p)[1];
        if (wy < minWY) minWY = wy;
        if (wy > maxWY) maxWY = wy;
        verts.push({
          p,
          wy,
          n: nrm ? [nrm.arr[i * 3], nrm.arr[i * 3 + 1], nrm.arr[i * 3 + 2]] : null,
          uv: uv ? [uv.arr[i * 2], uv.arr[i * 2 + 1]] : null,
        });
      }

      // Entirely above 3 ft (e.g., transoms, upper curtain wall panes) -> keep 100% clear
      if (minWY >= Y_SPLIT - EPS) {
        keptClearCount++;
        newPrims.push(prim);
        continue;
      }

      // Entirely below 3 ft -> assign frosted material directly
      if (maxWY <= Y_SPLIT + EPS) {
        fullFrostedCount++;
        modified = true;
        newPrims.push({ ...prim, material: frostedMatIdx });
        continue;
      }

      // Crosses exact 3 ft boundary -> clip every triangle cleanly at world Y = 0.9144 m
      const lower = createBucket(!!nrm, !!uv);
      const upper = createBucket(!!nrm, !!uv);
      const triCount = (idx ? idx.count : pos.count) / 3;
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.arr[t * 3] : t * 3;
        const i1 = idx ? idx.arr[t * 3 + 1] : t * 3 + 1;
        const i2 = idx ? idx.arr[t * 3 + 2] : t * 3 + 2;
        const tri = [verts[i0], verts[i1], verts[i2]];
        const allLow = tri.every((v) => v.wy <= Y_SPLIT + EPS);
        const allHigh = tri.every((v) => v.wy >= Y_SPLIT - EPS);
        if (allLow) {
          pushTri(lower, tri[0], tri[1], tri[2]);
        } else if (allHigh) {
          pushTri(upper, tri[0], tri[1], tri[2]);
        } else {
          const lp = clipPolygon(tri, true);
          const up = clipPolygon(tri, false);
          if (lp.length >= 3) pushPoly(lower, lp);
          if (up.length >= 3) pushPoly(upper, up);
        }
      }

      if (lower.idx.length && upper.idx.length) {
        newPrims.push(emitPrim(lower, frostedMatIdx));
        newPrims.push(emitPrim(upper, prim.material));
        splitCount++;
        modified = true;
      } else {
        newPrims.push(prim);
      }
    }

    if (modified) {
      mesh.primitives = newPrims;
    }
  }

  if (splitCount > 0 || fullFrostedCount > 0) {
    const out = writeGlb(fullPath, json, chunks);
    if (entry.assetId) touchAsset(entry.assetId);
    return {
      file: entry.relPath,
      bytes: out.length,
      sha256: sha256Short(out),
      splitCount,
      fullFrostedCount,
      keptClearCount,
      skippedDracoCount,
    };
  }
  return {
    file: entry.relPath,
    unchanged: true,
    splitCount,
    fullFrostedCount,
    keptClearCount,
    skippedDracoCount,
  };
}

const results = TARGET_FILES.map(processGlb);
const validation = validateScene();
console.log(JSON.stringify({ ySplitMeters: Y_SPLIT, ySplitMm: Y_SPLIT * 1000, results, validation }, null, 2));

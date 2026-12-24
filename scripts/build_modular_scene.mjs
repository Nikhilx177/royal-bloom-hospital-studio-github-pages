import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const BACKUP_GLB = path.join(ROOT, 'backups/Royal Bloom Hospital - Studio.pre-modular.glb');
const MODELS_DIR = path.join(ROOT, 'models');
const DOOR_POLICY = JSON.parse(fs.readFileSync(path.join(ROOT, 'blender/door_policy.json'), 'utf8'));
const REMOVED_POLICY = JSON.parse(fs.readFileSync(path.join(ROOT, 'blender/removed_assets_policy.json'), 'utf8'));

if (!fs.existsSync(BACKUP_GLB)) {
  throw new Error(`Backup GLB not found: ${BACKUP_GLB}`);
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const shortHash = (buf) => sha256(buf).slice(0, 12);
const slugify = (str) =>
  String(str || 'unnamed')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'unnamed';

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('Invalid GLB magic');
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  const binChunkHeader = 20 + jsonLen;
  const binLen = buf.readUInt32LE(binChunkHeader);
  const bin = buf.subarray(binChunkHeader + 8, binChunkHeader + 8 + binLen);
  return { gltf, bin, buf };
}

function writeGlb(filePath, gltf, bin) {
  ensureDir(path.dirname(filePath));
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

const { gltf: src, bin: srcBin, buf: srcBuf } = readGlb(BACKUP_GLB);
const srcHash = sha256(srcBuf);

// Compute world-space centers for accurate room assignment
function nodeWorldPos(ni) {
  const n = src.nodes[ni];
  if (n.matrix) return [n.matrix[12], n.matrix[13], n.matrix[14]];
  if (n.translation) return n.translation;
  const m = n.mesh !== undefined ? src.meshes[n.mesh] : null;
  if (m && m.primitives?.[0]?.attributes?.POSITION !== undefined) {
    const a = src.accessors[m.primitives[0].attributes.POSITION];
    if (a?.min && a?.max) return [0, 1, 2].map((k) => (a.min[k] + a.max[k]) * 0.5);
  }
  return [0, 0, 0];
}

function collectSubtree(rootIdx, out = []) {
  out.push(rootIdx);
  const ch = src.nodes[rootIdx].children || [];
  for (const c of ch) collectSubtree(c, out);
  return out;
}

function nodeSubtreeCenter(ni) {
  const n = src.nodes[ni];
  if (n.translation) return n.translation;
  if (n.matrix) return [n.matrix[12], n.matrix[13], n.matrix[14]];
  const all = collectSubtree(ni);
  let sx = 0, sy = 0, sz = 0, cnt = 0;
  for (const idx of all) {
    const nd = src.nodes[idx];
    if (nd.mesh === undefined) continue;
    const p = nodeWorldPos(idx);
    sx += p[0]; sy += p[1]; sz += p[2]; cnt++;
  }
  return cnt ? [sx / cnt, sy / cnt, sz / cnt] : [0, 0, 0];
}

function inferConsultRoomByPos([x, , z]) {
  if (x >= 3.84 && x <= 7.82 && z >= -3.65 && z <= 0.6) return 'room_01';
  if (x >= -0.05 && x < 3.84 && z >= -3.65 && z <= 0.6) return 'room_02';
  if (x > 7.82 && x <= 13.0 && z >= -4.85 && z <= 0.6) return 'room_03';
  if (x > 7.82 && x <= 13.0 && z >= -8.8 && z < -4.85) return 'room_04';
  if (x > 7.82 && x <= 13.0 && z >= -14.35 && z < -10.5) return 'room_05';
  if (x > 7.82 && x <= 13.0 && z >= -18.5 && z < -14.35) return 'room_06';
  if (x >= -5.2 && x < -0.05 && z >= -14.35 && z < -10.5) return 'room_07';
  if (x >= -5.2 && x < -0.05 && z >= -18.5 && z < -14.35) return 'room_08';
  if (x >= -5.2 && x < 0.0 && z >= -5.0 && z <= 0.6) return 'lounge';
  if (x >= -5.2 && x < 0.0 && z >= -8.8 && z < -5.0) return 'store';
  return null;
}

function inferGeneralRoomByPos([x, , z]) {
  const c = inferConsultRoomByPos([x, 0, z]);
  if (c) return c;
  if (z < -17.3) return 'exterior';
  if (x >= 0.0 && x <= 3.6 && z >= -8.2 && z <= -4.9) return 'reception';
  if (x > 7.6 && z >= -11.2 && z < -8.2) return 'corridor_west';
  if (x < 0.0 && z >= -11.2 && z < -8.2) return 'corridor_east';
  if (z >= -11.2 && z <= -3.5) return 'corridor_central';
  return 'lobby';
}

// Compute canonical structural signature for deduplicating identical reusable assets (benches)
function subtreeSignature(rootIdx) {
  const parts = [];
  const walk = (ni) => {
    const n = src.nodes[ni];
    parts.push(
      `m:${n.mesh ?? 'x'}|t:${(n.translation || []).map((v) => v.toFixed(4)).join(',')}|r:${(n.rotation || []).map((v) => v.toFixed(4)).join(',')}|s:${(n.scale || []).map((v) => v.toFixed(4)).join(',')}`,
    );
    for (const c of n.children || []) walk(c);
  };
  for (const c of src.nodes[rootIdx].children || []) walk(c);
  return sha256(parts.join(';')).slice(0, 16);
}

// Exact GLB subset extractor (lossless! preserves Draco, WebP, extensions, samplers)
// Uses shared relative URIs to models/textures/* so textures are downloaded and cached ONCE.
function extractGlbFromRoots(rootIndices, { zeroRootTransform = false, name = 'Asset', targetRelPath = '' } = {}) {
  const nodeMap = new Map();
  const meshMap = new Map();
  const matMap = new Map();
  const texMap = new Map();
  const imgMap = new Map();
  const sampMap = new Map();
  const accMap = new Map();
  const bvMap = new Map();

  const usedExt = new Set();
  const reqExt = new Set();

  const outBvs = [];
  const binChunks = [];
  let binOffset = 0;
  const relDir = targetRelPath ? path.posix.dirname(targetRelPath) : '';

  function addBv(srcBvIdx) {
    if (bvMap.has(srcBvIdx)) return bvMap.get(srcBvIdx);
    const sbv = src.bufferViews[srcBvIdx];
    const start = sbv.byteOffset || 0;
    const raw = srcBin.subarray(start, start + sbv.byteLength);
    const pad = (4 - (binOffset % 4)) % 4;
    if (pad) {
      binChunks.push(Buffer.alloc(pad, 0));
      binOffset += pad;
    }
    const newBvIdx = outBvs.length;
    const nbv = { buffer: 0, byteOffset: binOffset, byteLength: sbv.byteLength };
    if (sbv.byteStride !== undefined) nbv.byteStride = sbv.byteStride;
    if (sbv.target !== undefined) nbv.target = sbv.target;
    if (sbv.name) nbv.name = sbv.name;
    outBvs.push(nbv);
    binChunks.push(Buffer.from(raw));
    binOffset += sbv.byteLength;
    bvMap.set(srcBvIdx, newBvIdx);
    return newBvIdx;
  }

  function addAccessor(srcAccIdx) {
    if (accMap.has(srcAccIdx)) return accMap.get(srcAccIdx);
    const sa = JSON.parse(JSON.stringify(src.accessors[srcAccIdx]));
    if (sa.bufferView !== undefined) sa.bufferView = addBv(sa.bufferView);
    if (sa.sparse) {
      if (sa.sparse.indices?.bufferView !== undefined) {
        sa.sparse.indices.bufferView = addBv(sa.sparse.indices.bufferView);
      }
      if (sa.sparse.values?.bufferView !== undefined) {
        sa.sparse.values.bufferView = addBv(sa.sparse.values.bufferView);
      }
    }
    const idx = outAccs.length;
    outAccs.push(sa);
    accMap.set(srcAccIdx, idx);
    return idx;
  }

  function addSampler(srcSampIdx) {
    if (sampMap.has(srcSampIdx)) return sampMap.get(srcSampIdx);
    const idx = outSamps.length;
    outSamps.push(JSON.parse(JSON.stringify(src.samplers[srcSampIdx])));
    sampMap.set(srcSampIdx, idx);
    return idx;
  }

  function addImage(srcImgIdx) {
    if (imgMap.has(srcImgIdx)) return imgMap.get(srcImgIdx);
    const imgRec = imageFiles[srcImgIdx];
    const sim = JSON.parse(JSON.stringify(src.images[srcImgIdx]));
    if (imgRec && targetRelPath) {
      delete sim.bufferView;
      const relUri = path.posix.relative(relDir, imgRec.path);
      sim.uri = `${relUri}?h=${imgRec.hash}`;
      sim.mimeType = imgRec.mimeType;
    } else if (sim.bufferView !== undefined) {
      sim.bufferView = addBv(sim.bufferView);
    }
    const idx = outImgs.length;
    outImgs.push(sim);
    imgMap.set(srcImgIdx, idx);
    return idx;
  }

  function addTexture(srcTexIdx) {
    if (texMap.has(srcTexIdx)) return texMap.get(srcTexIdx);
    const st = JSON.parse(JSON.stringify(src.textures[srcTexIdx]));
    if (st.source !== undefined) st.source = addImage(st.source);
    if (st.sampler !== undefined) st.sampler = addSampler(st.sampler);
    if (st.extensions?.EXT_texture_webp?.source !== undefined) {
      st.extensions.EXT_texture_webp.source = addImage(st.extensions.EXT_texture_webp.source);
      usedExt.add('EXT_texture_webp');
      reqExt.add('EXT_texture_webp');
    }
    const idx = outTexs.length;
    outTexs.push(st);
    texMap.set(srcTexIdx, idx);
    return idx;
  }

  function remapTexRefs(obj) {
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === 'object') {
        if (typeof v.index === 'number' && /Texture$/i.test(k)) {
          v.index = addTexture(v.index);
        } else {
          remapTexRefs(v);
        }
      }
    }
  }

  function addMaterial(srcMatIdx) {
    if (matMap.has(srcMatIdx)) return matMap.get(srcMatIdx);
    const sm = JSON.parse(JSON.stringify(src.materials[srcMatIdx]));
    remapTexRefs(sm);
    if (sm.extensions) {
      for (const ek of Object.keys(sm.extensions)) {
        usedExt.add(ek);
      }
    }
    const idx = outMats.length;
    outMats.push(sm);
    matMap.set(srcMatIdx, idx);
    return idx;
  }

  function addMesh(srcMeshIdx) {
    if (meshMap.has(srcMeshIdx)) return meshMap.get(srcMeshIdx);
    const sm = JSON.parse(JSON.stringify(src.meshes[srcMeshIdx]));
    for (const prim of sm.primitives) {
      if (prim.attributes) {
        for (const [k, ai] of Object.entries(prim.attributes)) {
          prim.attributes[k] = addAccessor(ai);
        }
      }
      if (prim.indices !== undefined) prim.indices = addAccessor(prim.indices);
      if (prim.material !== undefined) prim.material = addMaterial(prim.material);
      if (prim.extensions?.KHR_draco_mesh_compression) {
        const dr = prim.extensions.KHR_draco_mesh_compression;
        dr.bufferView = addBv(dr.bufferView);
        usedExt.add('KHR_draco_mesh_compression');
        reqExt.add('KHR_draco_mesh_compression');
      }
      if (prim.targets) {
        for (const tgt of prim.targets) {
          for (const [k, ai] of Object.entries(tgt)) tgt[k] = addAccessor(ai);
        }
      }
    }
    const idx = outMeshes.length;
    outMeshes.push(sm);
    meshMap.set(srcMeshIdx, idx);
    return idx;
  }

  const outNodes = [];
  const outMeshes = [];
  const outMats = [];
  const outTexs = [];
  const outImgs = [];
  const outSamps = [];
  const outAccs = [];

  function addNode(srcNodeIdx, isZeroedRoot = false) {
    if (nodeMap.has(srcNodeIdx)) return nodeMap.get(srcNodeIdx);
    const sn = src.nodes[srcNodeIdx];
    const nn = {};
    if (sn.name) nn.name = sn.name;
    if (!isZeroedRoot) {
      if (sn.matrix) nn.matrix = [...sn.matrix];
      if (sn.translation) nn.translation = [...sn.translation];
      if (sn.rotation) nn.rotation = [...sn.rotation];
      if (sn.scale) nn.scale = [...sn.scale];
    }
    if (sn.extras) nn.extras = JSON.parse(JSON.stringify(sn.extras));
    const idx = outNodes.length;
    outNodes.push(nn);
    nodeMap.set(srcNodeIdx, idx);

    if (sn.mesh !== undefined) nn.mesh = addMesh(sn.mesh);
    if (sn.children?.length) nn.children = sn.children.map((c) => addNode(c, false));
    return idx;
  }

  const sceneNodes = rootIndices.map((ri) => addNode(ri, zeroRootTransform));
  const outBin = Buffer.concat(binChunks);

  const outGltf = {
    asset: { version: '2.0', generator: 'Royal Bloom Modular Scene Builder v1.0' },
    scene: 0,
    scenes: [{ name, nodes: sceneNodes }],
    nodes: outNodes,
  };
  if (outMeshes.length) outGltf.meshes = outMeshes;
  if (outMats.length) outGltf.materials = outMats;
  if (outTexs.length) outGltf.textures = outTexs;
  if (outImgs.length) outGltf.images = outImgs;
  if (outSamps.length) outGltf.samplers = outSamps;
  if (outAccs.length) outGltf.accessors = outAccs;
  if (outBvs.length) outGltf.bufferViews = outBvs;
  if (outBin.length) outGltf.buffers = [{ byteLength: outBin.length }];
  if (usedExt.size) outGltf.extensionsUsed = [...usedExt].sort();
  if (reqExt.size) outGltf.extensionsRequired = [...reqExt].sort();

  const materialIds = [...matMap.keys()].map((mi) => materialIdByIndex[mi]);
  const triCount = outMeshes.reduce((acc, m) => {
    return (
      acc +
      m.primitives.reduce((pa, p) => {
        if (p.indices !== undefined && outAccs[p.indices]) return pa + outAccs[p.indices].count / 3;
        const pos = p.attributes?.POSITION;
        return pa + (pos !== undefined && outAccs[pos] ? outAccs[pos].count / 3 : 0);
      }, 0)
    );
  }, 0);

  return { gltf: outGltf, bin: outBin, materialIds, triCount: Math.round(triCount), nodeCount: outNodes.length };
}

// ---------------------------------------------------------------------------
// 1. Export Reusable Texture & Material Libraries
// ---------------------------------------------------------------------------
ensureDir(path.join(MODELS_DIR, 'textures'));
ensureDir(path.join(MODELS_DIR, 'materials'));
ensureDir(path.join(MODELS_DIR, 'attachments/curtains'));
fs.writeFileSync(
  path.join(MODELS_DIR, 'attachments/curtains/.gitkeep'),
  'Curtains permanently removed per blender/removed_assets_policy.json\n',
);

const textureIdByIndex = [];
const texturesLib = {
  schemaVersion: '1.0.0',
  library: 'royal_bloom_textures',
  sourceHash: srcHash,
  textures: [],
};

// Map image index -> extracted file
const imageFiles = [];
for (let i = 0; i < (src.images || []).length; i++) {
  const im = src.images[i];
  const bv = src.bufferViews[im.bufferView];
  const raw = srcBin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
  const ext = im.mimeType === 'image/png' ? 'png' : im.mimeType === 'image/jpeg' ? 'jpg' : 'webp';
  const baseSlug = im.name ? slugify(im.name) : `img_${String(i).padStart(2, '0')}`;
  const fname = `tex_${String(i).padStart(2, '0')}_${baseSlug}.${ext}`;
  const fullPath = path.join(MODELS_DIR, 'textures', fname);
  fs.writeFileSync(fullPath, raw);
  imageFiles.push({
    id: `img_${String(i).padStart(2, '0')}`,
    name: im.name || baseSlug,
    file: fname,
    path: `textures/${fname}`,
    mimeType: im.mimeType || 'image/webp',
    byteLength: raw.length,
    hash: shortHash(raw),
  });
}

for (let i = 0; i < (src.textures || []).length; i++) {
  const tx = src.textures[i];
  const srcImgIdx = tx.extensions?.EXT_texture_webp?.source ?? tx.source;
  const imgRec = imageFiles[srcImgIdx];
  const samp = src.samplers?.[tx.sampler] || null;
  const tid = `tex_${String(i).padStart(2, '0')}`;
  textureIdByIndex.push(tid);
  texturesLib.textures.push({
    id: tid,
    name: imgRec?.name || tid,
    file: imgRec?.file || null,
    path: imgRec?.path || null,
    mimeType: imgRec?.mimeType || null,
    byteLength: imgRec?.byteLength || 0,
    hash: imgRec?.hash || null,
    sampler: samp,
  });
}
fs.writeFileSync(path.join(MODELS_DIR, 'textures/textures.json'), JSON.stringify(texturesLib, null, 2));

const materialIdByIndex = [];
const usedMatIds = new Set();
const materialsLib = {
  schemaVersion: '1.0.0',
  library: 'royal_bloom_materials',
  sourceHash: srcHash,
  materials: [],
};

for (let i = 0; i < (src.materials || []).length; i++) {
  const m = src.materials[i];
  let mid = `mat_${slugify(m.name || `material_${i}`)}`;
  if (usedMatIds.has(mid)) mid = `${mid}_${i}`;
  usedMatIds.add(mid);
  materialIdByIndex.push(mid);

  const pbr = m.pbrMetallicRoughness || {};
  const texRef = (info) => (info && typeof info.index === 'number' ? textureIdByIndex[info.index] : null);
  materialsLib.materials.push({
    id: mid,
    name: m.name || `Material ${i}`,
    baseColorFactor: pbr.baseColorFactor || [1, 1, 1, 1],
    metallicFactor: pbr.metallicFactor ?? 1,
    roughnessFactor: pbr.roughnessFactor ?? 1,
    emissiveFactor: m.emissiveFactor || [0, 0, 0],
    alphaMode: m.alphaMode || 'OPAQUE',
    doubleSided: Boolean(m.doubleSided),
    textures: {
      baseColor: texRef(pbr.baseColorTexture),
      metallicRoughness: texRef(pbr.metallicRoughnessTexture),
      normal: texRef(m.normalTexture),
      occlusion: texRef(m.occlusionTexture),
      emissive: texRef(m.emissiveTexture),
    },
    extensions: m.extensions || {},
  });
}
fs.writeFileSync(path.join(MODELS_DIR, 'materials/materials.json'), JSON.stringify(materialsLib, null, 2));

// ---------------------------------------------------------------------------
// 2. Classify 100% of Root Nodes into Construction & Attachment Buckets
// ---------------------------------------------------------------------------
const buckets = new Map();
function addToBucket(key, meta, rootIdx) {
  if (!buckets.has(key)) buckets.set(key, { ...meta, roots: [] });
  buckets.get(key).roots.push(rootIdx);
}

// Reusable shared-bench instance buckets
const sharedInstances = [];
const sharedAssets = new Map();

function closestRoomDoorByPos(pos, maxDist = 0.75) {
  const candidates = [
    ['door_room_01', [4.344, 1.18, -3.55]],
    ['door_room_02', [3.354, 1.18, -3.55]],
    ['door_room_03', [7.745, 1.18, -4.96]],
    ['door_room_04', [7.745, 1.18, -5.55]],
    ['door_room_05', [12.454, 1.18, -13.855]],
    ['door_room_06', [12.454, 1.18, -14.845]],
    ['door_room_07', [-4.721, 1.18, -13.855]],
    ['door_room_08', [-4.721, 1.18, -14.845]],
    ['door_lounge', [-0.05, 1.18, -4.05]],
    ['door_store', [-3.74, 1.18, -8.213]],
  ];
  let best = null;
  let bestD = Infinity;
  for (const [id, c] of candidates) {
    const d = Math.hypot(pos[0] - c[0], pos[2] - c[2]);
    if (d < bestD && d <= maxDist) {
      bestD = d;
      best = id;
    }
  }
  return best;
}

const roomForDoorId = {
  door_room_01: 'room_01',
  door_room_02: 'room_02',
  door_room_03: 'room_03',
  door_room_04: 'room_04',
  door_room_05: 'room_05',
  door_room_06: 'room_06',
  door_room_07: 'room_07',
  door_room_08: 'room_08',
  door_lounge: 'lounge',
  door_store: 'store',
};

const bench3SigMap = new Map();
const bench4SigMap = new Map();

const sceneRootIndices = src.scenes[0].nodes || [];
let assignedCount = 0;

for (const ni of sceneRootIndices) {
  const n = src.nodes[ni];
  const nm = n.name || '';
  const ln = nm.toLowerCase();
  const pos = nodeSubtreeCenter(ni);

  // ---- DOORS (per-room standalone editable GLBs) ----
  const exactDoorMap = {
    'Doctor door hinge 1': 'door_room_01',
    'Doctor door hinge 2': 'door_room_02',
    'Expanded door hinge 03': 'door_room_03',
    'Expanded door hinge 04': 'door_room_04',
    'Expanded door hinge 05': 'door_room_05',
    'Expanded door hinge 06': 'door_room_06',
    'Expanded door hinge 07': 'door_room_07',
    'Expanded door hinge 08': 'door_room_08',
    'Expanded door hinge Lounge': 'door_lounge',
    'Expanded door hinge Store': 'door_store',
  };
  if (exactDoorMap[nm]) {
    const id = exactDoorMap[nm];
    addToBucket(
      id,
      {
        id,
        name: nm,
        category: 'doors',
        roomId: roomForDoorId[id],
        path: `attachments/doors/${id}.glb`,
        parent: 'construction_walls',
        attachmentPoint: 'jamb_right_hinge',
        constraints: {
          hingeSide: 'right_jamb_from_outside_looking_in',
          swingDirection: 'inward_right',
          topClearanceM: DOOR_POLICY.door_leaf_alignment_rule.top_clearance_m,
          bottomClearanceM: DOOR_POLICY.door_leaf_alignment_rule.bottom_clearance_m,
        },
        dependencies: ['construction_walls', 'construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }
  if (/^(door head|oak doctor jamb|expanded doctor door header|expanded doctor door jamb)/i.test(nm)) {
    // Match exact door frame jamb/header to its door GLB
    let id = null;
    if (/^door head$|^oak doctor jamb$|^oak doctor jamb\.001$/i.test(nm)) id = 'door_room_01';
    else if (/^door head\.001$|^oak doctor jamb\.002$|^oak doctor jamb\.003$/i.test(nm)) id = 'door_room_02';
    else id = closestRoomDoorByPos(pos, 1.0);
    if (!id) throw new Error(`Could not pair door frame node: ${nm} @ ${pos}`);
    addToBucket(
      id,
      {
        id,
        name: id.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        category: 'doors',
        roomId: roomForDoorId[id],
        path: `attachments/doors/${id}.glb`,
        parent: 'construction_walls',
        attachmentPoint: 'jamb_right_hinge',
        dependencies: ['construction_walls', 'construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }
  if (/^(main entrance hinge|inner recessed granite entrance door)/i.test(nm)) {
    addToBucket(
      'door_main_entrance',
      {
        id: 'door_main_entrance',
        name: 'Main Entrance Double Doors & Granite Frame',
        category: 'doors',
        roomId: 'entrance',
        path: 'attachments/doors/door_main_entrance.glb',
        parent: 'construction_walls',
        attachmentPoint: 'entrance_threshold',
        constraints: { lifeSafetyEgressException: true },
        dependencies: ['construction_walls', 'construction_floors', 'construction_pillars'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- SIGNAGE BOARDS (per-room consultation boards + wayfinding/branding) ----
  const signMatch = nm.match(/^Consultation Signage Board - Room (\d{2})$/i);
  if (signMatch) {
    const rNum = signMatch[1];
    const id = `sign_room_${rNum}`;
    const policyBoard = DOOR_POLICY.consultation_signage_rule.boards.find((b) => b.room === rNum);
    addToBucket(
      id,
      {
        id,
        name: nm,
        category: 'signage',
        roomId: `room_${rNum}`,
        path: `attachments/signage/${id}.glb`,
        parent: 'construction_walls',
        attachmentPoint: `corridor_${policyBoard?.side || 'left'}_wall_1500mm`,
        collidable: false,
        constraints: {
          boardSizeM: DOOR_POLICY.consultation_signage_rule.board_size_m,
          mountCenterYM: DOOR_POLICY.consultation_signage_rule.mount_center_y_m,
          sideFromCorridor: policyBoard?.side || 'left',
          doctorName: policyBoard?.doctor_name || 'Dr. [Consultant Name]',
        },
        dependencies: ['construction_walls', `door_room_${rNum}`],
      },
      ni,
    );
    assignedCount++;
    continue;
  }
  if (
    /^(wayfinding plaque|expanded room label|expanded room plaque|consultation \d+|consultation room|doctor consultation|reception$|appointments|royal bloom|h o s p i t a l|exterior raised lettering|opd • token|outpatient care|patient assistance)/i.test(
      nm,
    )
  ) {
    addToBucket(
      'sign_wayfinding',
      {
        id: 'sign_wayfinding',
        name: 'Hospital Branding & Wayfinding Signage',
        category: 'signage',
        roomId: 'lobby',
        path: 'attachments/signage/sign_wayfinding.glb',
        parent: 'construction_walls',
        attachmentPoint: 'wall_mounted',
        collidable: false,
        dependencies: ['construction_walls'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- PILLARS (Construction) ----
  if (/^(cad structural column|monumental portal (left|right) continuous structural pillar|monumental portal thick structural top beam)/i.test(nm)) {
    addToBucket(
      'construction_pillars',
      {
        id: 'construction_pillars',
        name: 'Structural Columns & Monumental Portal Pillars',
        category: 'construction',
        subCategory: 'pillars',
        roomId: 'building_structure',
        path: 'construction/pillars.glb',
        parent: 'scene_root',
        attachmentPoint: 'foundation_origin',
        dependencies: ['construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- SHARED WAITING BENCHES (true zero-duplication instancing!) ----
  if (/^Linked stainless steel waiting bench 3 seats/i.test(nm)) {
    const sig = subtreeSignature(ni);
    if (!bench3SigMap.has(sig)) {
      const idx = bench3SigMap.size;
      const suffix = idx === 0 ? 'a' : idx === 1 ? 'b' : String(idx + 1);
      const assetId = `asset_waiting_bench_3_seat_${suffix}`;
      bench3SigMap.set(sig, { assetId, path: `attachments/furniture/waiting_bench_3_seat_${suffix}.glb`, firstNodeIdx: ni });
    }
    const tpl = bench3SigMap.get(sig);
    const num = String(sharedInstances.filter((x) => x.assetId.startsWith('asset_waiting_bench_3')).length + 1).padStart(2, '0');
    sharedInstances.push({
      id: `bench_3_seat_${num}`,
      name: nm,
      category: 'furniture',
      roomId: inferGeneralRoomByPos(pos),
      assetId: tpl.assetId,
      path: tpl.path,
      rootIdx: ni,
      position: n.translation || [0, 0, 0],
      rotation: n.rotation || [0, 0, 0, 1],
      scale: n.scale || [1, 1, 1],
      parent: 'construction_floors',
      attachmentPoint: 'floor_flush',
      dependencies: ['construction_floors'],
    });
    assignedCount++;
    continue;
  }
  if (/^Linked stainless steel waiting bench 4 seats/i.test(nm)) {
    const sig = subtreeSignature(ni);
    if (!bench4SigMap.has(sig)) {
      const idx = bench4SigMap.size;
      const suffix = idx === 0 ? '' : `_${idx + 1}`;
      const assetId = `asset_waiting_bench_4_seat${suffix}`;
      bench4SigMap.set(sig, { assetId, path: `attachments/furniture/waiting_bench_4_seat${suffix}.glb`, firstNodeIdx: ni });
    }
    const tpl = bench4SigMap.get(sig);
    const num = String(sharedInstances.filter((x) => x.assetId.startsWith('asset_waiting_bench_4')).length + 1).padStart(2, '0');
    sharedInstances.push({
      id: `bench_4_seat_${num}`,
      name: nm,
      category: 'furniture',
      roomId: inferGeneralRoomByPos(pos),
      assetId: tpl.assetId,
      path: tpl.path,
      rootIdx: ni,
      position: n.translation || [0, 0, 0],
      rotation: n.rotation || [0, 0, 0, 1],
      scale: n.scale || [1, 1, 1],
      parent: 'construction_floors',
      attachmentPoint: 'floor_flush',
      dependencies: ['construction_floors'],
    });
    assignedCount++;
    continue;
  }
  if (/^Stainless steel patient beam seat/i.test(nm)) {
    addToBucket(
      'waiting_seats_beam',
      {
        id: 'waiting_seats_beam',
        name: 'Patient Waiting Beam Seats (44 Shells)',
        category: 'furniture',
        roomId: 'lobby',
        path: 'attachments/furniture/waiting_seats_beam.glb',
        parent: 'construction_floors',
        attachmentPoint: 'bench_beam_mounted',
        dependencies: ['construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- COUNTERS (Reception & service counters) ----
  if (
    /^(reception (continuous|curved|recessed|timber fluting|rear)|accessible (desk|reception|side)|staff lower worktop|floating toe kick|rear storage)/i.test(
      nm,
    )
  ) {
    addToBucket(
      'counter_reception',
      {
        id: 'counter_reception',
        name: 'Main Reception Counter & Accessible Desk',
        category: 'counters',
        roomId: 'reception',
        path: 'attachments/counters/counter_reception.glb',
        parent: 'construction_floors',
        attachmentPoint: 'floor_flush',
        dependencies: ['construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- WINDOWS & CURTAIN WALLS ----
  if (/^(full-height curtain wall|curtain wall slim|expanded facade glazing|expanded facade vertical mullion|handrail wall bracket|continuous corridor support handrail)/i.test(nm)) {
    addToBucket(
      'windows_curtain_wall',
      {
        id: 'windows_curtain_wall',
        name: 'Front Curtain Wall, Glazing & Mullions',
        category: 'windows',
        roomId: 'entrance',
        path: 'attachments/windows/windows_curtain_wall.glb',
        parent: 'construction_walls',
        attachmentPoint: 'facade_opening',
        dependencies: ['construction_walls', 'construction_pillars'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- LIGHTING FIXTURES ----
  if (
    /^(ceiling led panel|ceiling recessed led|expanded ceiling recessed led|expanded corridor ceiling led|canopy recessed (graphite spotlight|opal led)|waiting indirect wall profile|integrated brand luminous)/i.test(
      nm,
    )
  ) {
    addToBucket(
      'lighting_fixtures',
      {
        id: 'lighting_fixtures',
        name: 'Recessed LED Panels, Diffusers & Architectural Profiles',
        category: 'lighting',
        roomId: 'building_wide',
        path: 'attachments/lighting/lighting_fixtures.glb',
        parent: 'construction_ceilings',
        attachmentPoint: 'ceiling_grid_recessed',
        collidable: false,
        dependencies: ['construction_ceilings'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- SKIRTING & DADO TRIMS ----
  if (/^(coved graphite skirting|expanded coved skirting|fine brass dado reveal)/i.test(nm)) {
    addToBucket(
      'skirting',
      {
        id: 'skirting',
        name: 'Coved Skirting & Brass Dado Reveals',
        category: 'skirting',
        roomId: 'building_wide',
        path: 'attachments/skirting/skirting.glb',
        parent: 'construction_walls',
        attachmentPoint: 'wall_floor_junction',
        constraints: { terminateAtDoorFrameBoundaries: true },
        dependencies: ['construction_walls', 'construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- WALL PANELS & ARTWORK ----
  if (
    /^(waiting vertical timber feature|waiting textured mineral wall|sage cleanable wall cladding|expanded washable wall protection|consultation wood laminate upper wall|consultation inset accent panel|consultation ceiling timber profile|stone panel fine joint|portal stone slab horizontal fine joint|branding curved timber panel|branding sealed fluted timber|reception peach stone backdrop|framed acoustic art|matte art backing)/i.test(
      nm,
    )
  ) {
    addToBucket(
      'wall_panels',
      {
        id: 'wall_panels',
        name: 'Wall Panels, Feature Cladding & Acoustic Artwork',
        category: 'wall_panels',
        roomId: 'building_wide',
        path: 'attachments/wall_panels/wall_panels.glb',
        parent: 'construction_walls',
        attachmentPoint: 'wall_surface_cladding',
        dependencies: ['construction_walls'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- DECORATIVE ----
  if (/^(natural floor planter|reception succulent)/i.test(nm)) {
    addToBucket(
      'decorative',
      {
        id: 'decorative',
        name: 'Planters & Decorative Accents',
        category: 'decorative',
        roomId: 'lobby',
        path: 'attachments/decorative/decorative.glb',
        parent: 'construction_floors',
        attachmentPoint: 'floor_or_counter_top',
        dependencies: ['construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- MEDICAL EQUIPMENT (per room!) ----
  if (
    /^(expanded )?(adjustable examination|anti-slip examination|basin bowl|clean disposable head|clinical examination steel|clinical hygiene dispenser|clinical paper towel|clinical splashback|examination couch|faucet spout|faucet stem|flat sealed clinical splashback|handwash basin vanity|polished wall mirror|sage examination cushion|solid-surface basin top)/i.test(
      nm,
    )
  ) {
    const rid = inferConsultRoomByPos(pos) || 'room_01';
    const id = `medical_${rid}`;
    addToBucket(
      id,
      {
        id,
        name: `Medical Equipment (${rid.replace('_', ' ').toUpperCase()})`,
        category: 'medical_equipment',
        roomId: rid,
        path: `attachments/medical_equipment/${id}.glb`,
        parent: 'construction_floors',
        attachmentPoint: 'floor_or_wall_flush',
        dependencies: ['construction_floors', 'construction_walls'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }
  if (/^Patient mobility wheelchair/i.test(nm)) {
    addToBucket(
      'wheelchair',
      {
        id: 'wheelchair',
        name: 'Patient Mobility Wheelchair',
        category: 'medical_equipment',
        roomId: 'lobby',
        path: 'attachments/medical_equipment/wheelchair.glb',
        parent: 'construction_floors',
        attachmentPoint: 'floor_flush',
        dependencies: ['construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }
  if (/^Medical supply sealed carton|^Medical store /i.test(nm)) {
    addToBucket(
      'furniture_store',
      {
        id: 'furniture_store',
        name: 'Medical Store Shelving, Counter & Cartons',
        category: 'furniture',
        roomId: 'store',
        path: 'attachments/furniture/furniture_store.glb',
        parent: 'construction_floors',
        attachmentPoint: 'floor_flush',
        dependencies: ['construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- FURNITURE (per room + lounge + reception desk chairs/PCs) ----
  if (/^Doctor lounge /i.test(nm)) {
    addToBucket(
      'furniture_lounge',
      {
        id: 'furniture_lounge',
        name: 'Doctor Lounge Furniture',
        category: 'furniture',
        roomId: 'lounge',
        path: 'attachments/furniture/furniture_lounge.glb',
        parent: 'construction_floors',
        attachmentPoint: 'floor_flush',
        dependencies: ['construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }
  if (
    /^(expanded )?(consultation desk|consultation sealed fine desk ribs|consultation visitor|desk modesty panel|desk support|drawer pedestal|drawer pull|staff ergonomic task chair|storage cabinet door|computer monitor|keyboard|monitor base|monitor support|mouse)/i.test(
      nm,
    )
  ) {
    const rid = inferGeneralRoomByPos(pos);
    const id = rid === 'reception' ? 'counter_reception' : `furniture_${rid}`;
    addToBucket(
      id,
      {
        id,
        name:
          id === 'counter_reception'
            ? 'Main Reception Counter & Accessible Desk'
            : `Consultation Furniture (${rid.replace('_', ' ').toUpperCase()})`,
        category: id === 'counter_reception' ? 'counters' : 'furniture',
        roomId: rid,
        path: id === 'counter_reception' ? 'attachments/counters/counter_reception.glb' : `attachments/furniture/${id}.glb`,
        parent: 'construction_floors',
        attachmentPoint: 'floor_flush',
        dependencies: ['construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- CEILINGS & ROOF (Construction) ----
  if (
    /^(ceiling |lower corridor ceiling|consultation ceiling|double-height (roof|transition bulkhead)|entrance canopy (continuous|dark|solid)|expanded ceiling (perforated|t-grid|slab)|expanded corridor ceiling (acoustic|slab))/i.test(
      nm,
    )
  ) {
    addToBucket(
      'construction_ceilings',
      {
        id: 'construction_ceilings',
        name: 'Roof, Ceilings, T-Grids, Acoustic Tiles & Bulkheads',
        category: 'construction',
        subCategory: 'ceilings',
        roomId: 'building_structure',
        path: 'construction/ceilings.glb',
        parent: 'construction_walls',
        attachmentPoint: 'slab_soffit',
        collidable: false,
        dependencies: ['construction_walls', 'construction_pillars'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- FLOORS (Construction) ----
  if (
    /^(ground-floor slab|continuous marble tiled floor|clinical resilient sheet finish|entrance (continuous granite tread|exterior forecourt|inset anti slip nosing|lower grade approach|solid granite step|top landing nosing|wide stone platform)|expanded floor slab|expanded (east|west) (lower|upper) wing floor|expanded (east|west) outer access continuation|expanded transverse (east|west) corridor floor|expanded exterior patterned forecourt|portal raised granite side platform|flush terrazzo wayfinding inlay)/i.test(
      nm,
    )
  ) {
    addToBucket(
      'construction_floors',
      {
        id: 'construction_floors',
        name: 'Ground-Floor Slabs, Tiled Floors & Exterior Apron',
        category: 'construction',
        subCategory: 'floors',
        roomId: 'building_structure',
        path: 'construction/floors.glb',
        parent: 'scene_root',
        attachmentPoint: 'datum_y_0',
        collidable: false,
        dependencies: [],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- WALLS (Construction) ----
  if (
    /^(wall above door frame|doctor1 |doctor2 |central jamb|central partition|double-height (east|west)|east corridor|west corridor|north consulting wall|oak (architectural lintel|portal header|portal jamb)|entrance porch (narrow|red-brown)|expanded wall |expanded facade upper wall|exterior red-brown (upper spandrel|vertical pilaster))/i.test(
      nm,
    )
  ) {
    addToBucket(
      'construction_walls',
      {
        id: 'construction_walls',
        name: 'Permanent Walls, Partitions, Facades & Header Lintels',
        category: 'construction',
        subCategory: 'walls',
        roomId: 'building_structure',
        path: 'construction/walls.glb',
        parent: 'scene_root',
        attachmentPoint: 'foundation_origin',
        dependencies: ['construction_floors'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // ---- ENTRANCE RECESSED SIGNAGE BACKING ----
  if (/^entrance recessed sign/i.test(nm)) {
    addToBucket(
      'sign_wayfinding',
      {
        id: 'sign_wayfinding',
        name: 'Hospital Branding & Wayfinding Signage',
        category: 'signage',
        roomId: 'lobby',
        path: 'attachments/signage/sign_wayfinding.glb',
        parent: 'construction_walls',
        attachmentPoint: 'wall_mounted',
        collidable: false,
        dependencies: ['construction_walls'],
      },
      ni,
    );
    assignedCount++;
    continue;
  }

  // Anything else? Fail loudly so ZERO nodes are ever silently dropped!
  throw new Error(`UNCLASSIFIED ROOT NODE [${ni}]: "${nm}" at ${JSON.stringify(pos.map((v) => +v.toFixed(2)))}`);
}

if (assignedCount !== sceneRootIndices.length) {
  throw new Error(`Conservation mismatch: assigned=${assignedCount} expected=${sceneRootIndices.length}`);
}

// ---------------------------------------------------------------------------
// 3. Emit All Modular GLB Files & Build Master scene.json
// ---------------------------------------------------------------------------
const assetsDict = {};
const objectsList = [];

// Emit shared bench assets ONCE (zeroed local root transform)
for (const [, tpl] of [...bench3SigMap.entries(), ...bench4SigMap.entries()]) {
  const { gltf, bin, materialIds, triCount, nodeCount } = extractGlbFromRoots([tpl.firstNodeIdx], {
    zeroRootTransform: true,
    name: tpl.assetId,
    targetRelPath: tpl.path,
  });
  const outBuf = writeGlb(path.join(MODELS_DIR, tpl.path), gltf, bin);
  assetsDict[tpl.assetId] = {
    id: tpl.assetId,
    path: tpl.path,
    version: 1,
    hash: shortHash(outBuf),
    byteSize: outBuf.length,
    triangleCount: triCount,
    nodeCount,
    materials: materialIds,
    reusable: true,
    instanceCount: sharedInstances.filter((x) => x.assetId === tpl.assetId).length,
  };
}

// Add shared bench instances to objectsList
for (const inst of sharedInstances) {
  const a = assetsDict[inst.assetId];
  objectsList.push({
    id: inst.id,
    name: inst.name,
    category: inst.category,
    roomId: inst.roomId,
    assetId: inst.assetId,
    path: inst.path,
    version: a.version,
    hash: a.hash,
    position: inst.position.map((v) => +v.toFixed(6)),
    rotation: inst.rotation.map((v) => +v.toFixed(6)),
    scale: inst.scale.map((v) => +v.toFixed(6)),
    parent: inst.parent,
    attachmentPoint: inst.attachmentPoint,
    visible: true,
    collidable: true,
    materials: a.materials,
    materialOverrides: {},
    constraints: {},
    dependencies: inst.dependencies,
  });
}

// Emit each unique module GLB
const orderedKeys = [...buckets.keys()].sort((a, b) => a.localeCompare(b));
for (const key of orderedKeys) {
  const b = buckets.get(key);
  const { gltf, bin, materialIds, triCount, nodeCount } = extractGlbFromRoots(b.roots, {
    name: b.id,
    targetRelPath: b.path,
  });
  const outBuf = writeGlb(path.join(MODELS_DIR, b.path), gltf, bin);
  const hash = shortHash(outBuf);

  assetsDict[b.id] = {
    id: b.id,
    path: b.path,
    version: 1,
    hash,
    byteSize: outBuf.length,
    triangleCount: triCount,
    nodeCount,
    rootNodeCount: b.roots.length,
    materials: materialIds,
    reusable: false,
    instanceCount: 1,
  };

  objectsList.push({
    id: b.id,
    name: b.name,
    category: b.category,
    ...(b.subCategory ? { subCategory: b.subCategory } : {}),
    roomId: b.roomId,
    assetId: b.id,
    path: b.path,
    version: 1,
    hash,
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
    parent: b.parent,
    attachmentPoint: b.attachmentPoint,
    visible: true,
    collidable: b.collidable !== undefined ? b.collidable : true,
    materials: materialIds,
    materialOverrides: {},
    constraints: b.constraints || {},
    dependencies: b.dependencies || [],
  });
}

// Sort objects logically: construction first, then doors, windows, counters, furniture, medical, lighting, signage, wall_panels, skirting, decorative
const catOrder = {
  construction: 0,
  doors: 1,
  windows: 2,
  counters: 3,
  furniture: 4,
  medical_equipment: 5,
  curtains: 6,
  lighting: 7,
  signage: 8,
  wall_panels: 9,
  skirting: 10,
  decorative: 11,
};
objectsList.sort((a, b) => (catOrder[a.category] ?? 99) - (catOrder[b.category] ?? 99) || a.id.localeCompare(b.id));

const rooms = {
  building_structure: { name: 'Building Structure', type: 'structure' },
  building_wide: { name: 'Building Wide', type: 'global' },
  exterior: { name: 'Exterior Forecourt & Facade', type: 'exterior' },
  entrance: { name: 'Main Entrance', type: 'entrance' },
  lobby: { name: 'Double-Height Waiting Lobby', type: 'waiting' },
  reception: { name: 'Reception Area', type: 'service' },
  corridor_central: { name: 'Central OPD Corridor', type: 'corridor' },
  corridor_east: { name: 'East Wing Corridor', type: 'corridor' },
  corridor_west: { name: 'West Wing Corridor', type: 'corridor' },
  room_01: { name: 'Consultation Room 01', type: 'consultation', doorId: 'door_room_01', signageId: 'sign_room_01' },
  room_02: { name: 'Consultation Room 02', type: 'consultation', doorId: 'door_room_02', signageId: 'sign_room_02' },
  room_03: { name: 'Consultation Room 03', type: 'consultation', doorId: 'door_room_03', signageId: 'sign_room_03' },
  room_04: { name: 'Consultation Room 04', type: 'consultation', doorId: 'door_room_04', signageId: 'sign_room_04' },
  room_05: { name: 'Consultation Room 05', type: 'consultation', doorId: 'door_room_05', signageId: 'sign_room_05' },
  room_06: { name: 'Consultation Room 06', type: 'consultation', doorId: 'door_room_06', signageId: 'sign_room_06' },
  room_07: { name: 'Consultation Room 07', type: 'consultation', doorId: 'door_room_07', signageId: 'sign_room_07' },
  room_08: { name: 'Consultation Room 08', type: 'consultation', doorId: 'door_room_08', signageId: 'sign_room_08' },
  lounge: { name: 'Doctor Lounge', type: 'staff', doorId: 'door_lounge' },
  store: { name: 'Medical Store', type: 'storage', doorId: 'door_store' },
};

const totalGlbBytes = Object.values(assetsDict).reduce((s, a) => s + a.byteSize, 0);
const manifest = {
  schemaVersion: '1.0.0',
  projectName: 'Royal Bloom Hospital Studio',
  units: 'meters',
  coordinateSystem: 'glTF_Y_up_right_handed',
  origin: 'ground_floor_finished_level_y0',
  upAxis: 'Y',
  forwardAxis: '-Z',
  backupSource: 'backups/Royal Bloom Hospital - Studio.pre-modular.glb',
  backupSourceSha256: srcHash,
  generatedAt: new Date().toISOString(),
  manifestVersion: 1,
  policies: {
    doorPolicy: 'blender/door_policy.json',
    removedAssetsPolicy: 'blender/removed_assets_policy.json',
    modularScenePolicy: 'blender/modular_scene_policy.json',
  },
  libraries: {
    materials: 'materials/materials.json',
    textures: 'textures/textures.json',
  },
  removedCategories: {
    curtains: {
      directory: 'attachments/curtains',
      status: 'permanently_removed',
      policyRef: 'blender/removed_assets_policy.json',
    },
  },
  stats: {
    sourceRootNodes: sceneRootIndices.length,
    uniqueAssetFiles: Object.keys(assetsDict).length,
    sceneInstances: objectsList.length,
    reusedSharedAssetInstances: sharedInstances.length,
    totalModularGlbBytes: totalGlbBytes,
    materialCount: materialsLib.materials.length,
    textureCount: texturesLib.textures.length,
  },
  rooms,
  assets: assetsDict,
  objects: objectsList,
};

const manifestStr = JSON.stringify(manifest, null, 2);
fs.writeFileSync(path.join(MODELS_DIR, 'scene.json'), manifestStr);

console.log(
  JSON.stringify(
    {
      status: 'OK',
      sourceRootNodes: sceneRootIndices.length,
      assignedCount,
      uniqueAssets: Object.keys(assetsDict).length,
      sceneObjects: objectsList.length,
      sharedBenchInstances: sharedInstances.length,
      sharedBenchTemplates: bench3SigMap.size + bench4SigMap.size,
      totalModularGlbBytes: totalGlbBytes,
      sourceGlbBytes: srcBuf.length,
      materialsExported: materialsLib.materials.length,
      texturesExported: texturesLib.textures.length,
    },
    null,
    2,
  ),
);

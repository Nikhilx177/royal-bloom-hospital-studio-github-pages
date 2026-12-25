import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const DOORS_DIR = path.join(ROOT, 'models/attachments/doors');
const WALLS_GLB = path.join(ROOT, 'models/construction/walls.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// --- STRICT SCOPE: ONLY Doctor Rooms 1–8 + Doctor Hall/Lounge ---
const TARGET_DOORS = [
  { file: 'door_room_01.glb', assetId: 'door_room_01', hingeName: 'Doctor door hinge 1', label: 'Doctor Room 01', leafBounds: [0.002, 0.898, 0.004, 2.386] },
  { file: 'door_room_02.glb', assetId: 'door_room_02', hingeName: 'Doctor door hinge 2', label: 'Doctor Room 02', leafBounds: [0.002, 0.898, 0.004, 2.386] },
  { file: 'door_room_03.glb', assetId: 'door_room_03', hingeName: 'Expanded door hinge 03', label: 'Doctor Room 03', leafBounds: [0.002, 0.898, 0.004, 2.303] },
  { file: 'door_room_04.glb', assetId: 'door_room_04', hingeName: 'Expanded door hinge 04', label: 'Doctor Room 04', leafBounds: [0.002, 0.898, 0.004, 2.303] },
  { file: 'door_room_05.glb', assetId: 'door_room_05', hingeName: 'Expanded door hinge 05', label: 'Doctor Room 05', leafBounds: [0.002, 0.898, 0.004, 2.303] },
  { file: 'door_room_06.glb', assetId: 'door_room_06', hingeName: 'Expanded door hinge 06', label: 'Doctor Room 06', leafBounds: [0.002, 0.898, 0.004, 2.303] },
  { file: 'door_room_07.glb', assetId: 'door_room_07', hingeName: 'Expanded door hinge 07', label: 'Doctor Room 07', leafBounds: [0.002, 0.898, 0.004, 2.303] },
  { file: 'door_room_08.glb', assetId: 'door_room_08', hingeName: 'Expanded door hinge 08', label: 'Doctor Room 08', leafBounds: [0.002, 0.898, 0.004, 2.303] },
  { file: 'door_lounge.glb', assetId: 'door_lounge', hingeName: 'Expanded door hinge Lounge', label: 'Doctor Hall / Lounge', leafBounds: [0.002, 0.898, 0.004, 2.303] },
];

const UNTOUCHED_DOORS = ['door_main_entrance.glb', 'door_store.glb'];

// Bulky oak wooden portal surround directly framing the Doctor Hall / Lounge door
const LOUNGE_PORTAL_TRIMS = new Set([
  'Oak portal header.002',
  'Oak portal jamb.004',
  'Oak portal jamb.005',
]);

// --- Lossless GLB reader / writer ---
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

// --- CCW-wound valid glTF 2.0 box geometry ---
function makeBoxGeometry(xMin, xMax, yMin, yMax, zMin, zMax) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const faces = [
    { n: [0, 0, 1], v: [[xMin, yMin, zMax], [xMax, yMin, zMax], [xMax, yMax, zMax], [xMin, yMax, zMax]] },
    { n: [0, 0, -1], v: [[xMax, yMin, zMin], [xMin, yMin, zMin], [xMin, yMax, zMin], [xMax, yMax, zMin]] },
    { n: [1, 0, 0], v: [[xMax, yMin, zMax], [xMax, yMin, zMin], [xMax, yMax, zMin], [xMax, yMax, zMax]] },
    { n: [-1, 0, 0], v: [[xMin, yMin, zMin], [xMin, yMin, zMax], [xMin, yMax, zMax], [xMin, yMax, zMin]] },
    { n: [0, 1, 0], v: [[xMin, yMax, zMax], [xMax, yMax, zMax], [xMax, yMax, zMin], [xMin, yMax, zMin]] },
    { n: [0, -1, 0], v: [[xMin, yMin, zMin], [xMax, yMin, zMin], [xMax, yMin, zMax], [xMin, yMin, zMax]] },
  ];
  for (const f of faces) {
    const base = positions.length / 3;
    for (const p of f.v) positions.push(p[0], p[1], p[2]);
    for (let i = 0; i < 4; i++) normals.push(f.n[0], f.n[1], f.n[2]);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint16Array(indices),
    min: [xMin, yMin, zMin],
    max: [xMax, yMax, zMax],
  };
}

function appendChildBox(gltf, binChunks, state, parentNode, { name, bounds, materialIdx }) {
  const [xMin, xMax, yMin, yMax, zMin, zMax] = bounds;
  const geo = makeBoxGeometry(xMin, xMax, yMin, yMax, zMin, zMax);

  function pushTyped(typedArr, target) {
    const pad = (4 - (state.binLen % 4)) % 4;
    if (pad) {
      binChunks.push(Buffer.alloc(pad, 0));
      state.binLen += pad;
    }
    const raw = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
    const bvIdx = gltf.bufferViews.length;
    gltf.bufferViews.push({ buffer: 0, byteOffset: state.binLen, byteLength: raw.length, target });
    binChunks.push(raw);
    state.binLen += raw.length;
    return bvIdx;
  }

  const posBv = pushTyped(geo.positions, 34962);
  const normBv = pushTyped(geo.normals, 34962);
  const uvBv = pushTyped(geo.uvs, 34962);
  const idxBv = pushTyped(geo.indices, 34963);

  const posAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: posBv, componentType: 5126, count: 24, type: 'VEC3', min: geo.min, max: geo.max });
  const normAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: normBv, componentType: 5126, count: 24, type: 'VEC3' });
  const uvAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: uvBv, componentType: 5126, count: 24, type: 'VEC2' });
  const idxAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: idxBv, componentType: 5123, count: 36, type: 'SCALAR', min: [0], max: [23] });

  const meshIdx = gltf.meshes.length;
  gltf.meshes.push({
    name,
    primitives: [
      { attributes: { POSITION: posAcc, NORMAL: normAcc, TEXCOORD_0: uvAcc }, indices: idxAcc, material: materialIdx, mode: 4 },
    ],
  });
  const nodeIdx = gltf.nodes.length;
  gltf.nodes.push({ name, mesh: meshIdx });
  parentNode.children = parentNode.children || [];
  parentNode.children.push(nodeIdx);
  return nodeIdx;
}

const isTargetWoodenFrame = (name = '') =>
  /^(Door head(\.\d+)?|Oak doctor jamb(\.\d+)?|Expanded doctor door header\.(00[1-7])|Expanded doctor door jamb\.(00[2-9]|01[0-5]))$/.test(name);

function stripWoodenFramesAndExpandFramelessLeaf(gltf, binChunks, state, spec) {
  const clearGlassIdx = gltf.materials.findIndex((m) => m.name === 'Clear glazing' && m.alphaMode === 'BLEND');
  const edgeIdx = gltf.materials.findIndex((m) => m.name === 'Clear glazing edge tint');
  const hardwareIdx = gltf.materials.findIndex((m) => m.name === 'Champagne satin metal');
  if (clearGlassIdx < 0 || edgeIdx < 0 || hardwareIdx < 0) {
    throw new Error(`[${spec.label}] Missing glass/edge/hardware materials`);
  }

  const hingeNode = gltf.nodes.find((n) => n.name === spec.hingeName);
  if (!hingeNode) throw new Error(`[${spec.label}] Missing hinge '${spec.hingeName}'`);

  // Replace previous leaf, edge, and patch-hinge geometry under hinge (keep lever handle & interior handle/rosette!)
  const keptKids = [];
  for (const ci of hingeNode.children || []) {
    const nm = gltf.nodes[ci]?.name || '';
    if (/Frameless Glass Door Leaf|Glass Edge Latch|Glass Edge Top|Minimal Patch Hinge/i.test(nm)) {
      continue;
    }
    keptKids.push(ci);
  }
  hingeNode.children = keptKids;

  const [x0, x1, y0, y1] = spec.leafBounds;
  const GLASS_HALF_T = 0.006;
  const EDGE_T = 0.002;

  // Full-height frameless 12 mm tempered glass leaf (fills entire doorway opening cleanly with 2 mm hairline gap!)
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${spec.label} Frameless Glass Door Leaf`,
    bounds: [x0, x1, y0, y1, -GLASS_HALF_T, GLASS_HALF_T],
    materialIdx: clearGlassIdx,
  });

  // Clean polished low-iron glass perimeter edges (hinge edge, latch edge, top edge — zero black/wood border!)
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${spec.label} Glass Edge Latch`,
    bounds: [+(x1 - EDGE_T).toFixed(4), x1, y0, y1, -GLASS_HALF_T, GLASS_HALF_T],
    materialIdx: edgeIdx,
  });
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${spec.label} Glass Edge Top`,
    bounds: [x0, x1, +(y1 - EDGE_T).toFixed(4), y1, -GLASS_HALF_T, GLASS_HALF_T],
    materialIdx: edgeIdx,
  });
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${spec.label} Glass Edge Hinge`,
    bounds: [x0, +(x0 + EDGE_T).toFixed(4), y0, y1, -GLASS_HALF_T, GLASS_HALF_T],
    materialIdx: edgeIdx,
  });

  // Discreet minimal brushed stainless-steel / satin corner pivot patch fittings (authentic frameless floor-spring & top pivot)
  const pX1 = +(x0 + 0.068).toFixed(4);
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${spec.label} Minimal Patch Hinge Bottom`,
    bounds: [x0, pX1, y0, +(y0 + 0.048).toFixed(4), -0.010, 0.010],
    materialIdx: hardwareIdx,
  });
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${spec.label} Minimal Patch Hinge Top`,
    bounds: [x0, pX1, +(y1 - 0.048).toFixed(4), y1, -0.010, 0.010],
    materialIdx: hardwareIdx,
  });
}

// Snapshot hashes of untouched out-of-scope doors BEFORE editing
const beforeUntouchedHashes = {};
for (const u of UNTOUCHED_DOORS) {
  beforeUntouchedHashes[u] = sha256Short(fs.readFileSync(path.join(DOORS_DIR, u)));
}

// 1. Update each of the 9 modular Doctor Room / Doctor Hall door GLBs
const touchedAssets = [];
for (const spec of TARGET_DOORS) {
  const fullPath = path.join(DOORS_DIR, spec.file);
  const { gltf, bin } = readGlb(fullPath);

  // Remove ALL bulky wooden perimeter frame root nodes (header + both vertical jambs)
  const removed = [];
  const kept = [];
  for (const ni of gltf.scenes[0].nodes || []) {
    const nm = gltf.nodes[ni]?.name || '';
    if (isTargetWoodenFrame(nm)) removed.push(nm);
    else kept.push(ni);
  }
  if (removed.length !== 3) {
    throw new Error(`[${spec.file}] Expected 3 wooden frame nodes removed, got ${removed.length}: ${removed}`);
  }
  gltf.scenes[0].nodes = kept;

  const binChunks = [Buffer.from(bin)];
  const state = { binLen: bin.length };
  stripWoodenFramesAndExpandFramelessLeaf(gltf, binChunks, state, spec);

  const outBin = Buffer.concat(binChunks);
  gltf.buffers = gltf.buffers || [{}];
  gltf.buffers[0].byteLength = outBin.length;
  const outBuf = writeGlb(fullPath, gltf, outBin);
  console.log(`  [${spec.label}] Removed 3 wooden frame nodes (${removed.join(', ')}) -> saved ${spec.file} (${outBuf.length} bytes)`);
  touchedAssets.push(touchAsset(spec.assetId));
}

// 2. Remove bulky oak portal trim framing the Doctor Hall / Lounge door in walls.glb (preserves all other portals!)
{
  const { gltf, bin } = readGlb(WALLS_GLB);
  const removed = [];
  gltf.scenes[0].nodes = (gltf.scenes[0].nodes || []).filter((ni) => {
    const nm = gltf.nodes[ni]?.name || '';
    if (LOUNGE_PORTAL_TRIMS.has(nm)) {
      removed.push(nm);
      return false;
    }
    return true;
  });
  if (removed.length !== 3) throw new Error(`[walls.glb] Expected 3 lounge portal trim nodes removed, got ${removed.length}`);
  writeGlb(WALLS_GLB, gltf, bin);
  console.log(`[walls.glb] Removed 3 bulky oak portal surround nodes around Doctor Hall/Lounge door:`, removed);
  touchedAssets.push(touchAsset('construction_walls'));
}

// 3. Apply identical edits directly to monolithic models/Royal Bloom Hospital - Studio.glb
{
  const { gltf, bin } = readGlb(MONO_GLB);
  const removedFrames = [];
  gltf.scenes[0].nodes = (gltf.scenes[0].nodes || []).filter((ni) => {
    const nm = gltf.nodes[ni]?.name || '';
    if (isTargetWoodenFrame(nm) || LOUNGE_PORTAL_TRIMS.has(nm)) {
      removedFrames.push(nm);
      return false;
    }
    return true;
  });
  if (removedFrames.length !== 30) {
    throw new Error(`[mono] Expected 30 wooden frame/portal nodes removed (27 door frames + 3 lounge portal), got ${removedFrames.length}`);
  }

  const binChunks = [Buffer.from(bin)];
  const state = { binLen: bin.length };
  for (const spec of TARGET_DOORS) {
    stripWoodenFramesAndExpandFramelessLeaf(gltf, binChunks, state, spec);
  }

  const outBin = Buffer.concat(binChunks);
  gltf.buffers = gltf.buffers || [{}];
  gltf.buffers[0].byteLength = outBin.length;
  const outBuf = writeGlb(MONO_GLB, gltf, outBin);
  console.log(`[Royal Bloom Hospital - Studio.glb] Removed 30 wooden frame/portal nodes + upgraded all 9 doors to completely frameless (${outBuf.length} bytes, sha256:${sha256Short(outBuf)})`);
}

// 4. Verify untouched out-of-scope doors are BYTE-FOR-BYTE identical
for (const u of UNTOUCHED_DOORS) {
  const afterHash = sha256Short(fs.readFileSync(path.join(DOORS_DIR, u)));
  if (afterHash !== beforeUntouchedHashes[u]) {
    throw new Error(`ERROR: Out-of-scope door ${u} was modified!`);
  }
  console.log(`[PRESERVED UNTOUCHED] ${u} sha256:${afterHash}`);
}

// 5. Sync manifest total size & validate scene integrity
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
manifest.stats.totalModularGlbBytes = Object.values(manifest.assets).reduce((s, a) => s + (a.byteSize || 0), 0);
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

const validation = validateScene();
console.log(JSON.stringify({ touchedCount: touchedAssets.length, validation }, null, 2));
if (!validation.ok) process.exit(1);

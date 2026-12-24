import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const WALLS_GLB = path.join(ROOT, 'models/construction/walls.glb');
const WALL_PANELS_GLB = path.join(ROOT, 'models/attachments/wall_panels/wall_panels.glb');
const SKIRTING_GLB = path.join(ROOT, 'models/attachments/skirting/skirting.glb');
const WINDOWS_GLB = path.join(ROOT, 'models/attachments/windows/windows_curtain_wall.glb');
const SIGN_04_GLB = path.join(ROOT, 'models/attachments/signage/sign_room_04.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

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

function appendBoxNode(gltf, binChunks, state, { name, bounds, materialIdx }) {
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
  gltf.scenes[0].nodes.push(nodeIdx);
  return nodeIdx;
}

function removeNamedRoots(gltf, nameSet, label) {
  const removed = [];
  const kept = [];
  for (const ni of gltf.scenes[0].nodes || []) {
    const nm = gltf.nodes[ni]?.name || '';
    if (nameSet.has(nm)) removed.push(nm);
    else kept.push(ni);
  }
  gltf.scenes[0].nodes = kept;
  console.log(`[${label}] Removed ${removed.length} solid wall/cladding/skirting node(s):`, removed);
  return removed;
}

// The EXACT solid wall section shown in the user's screenshot (behind the 4-seat waiting bench, next to Door 04):
//   'Expanded wall west central side below doctor access'  x[7.700, 7.790], y[0, 3.2], z[-8.100, -6.000]
// TOP wall ('Expanded wall west doctor partition') stays 100% SOLID OPAQUE!
const WALLS_TO_REMOVE = new Set(['Expanded wall west central side below doctor access']);
const PANELS_TO_REMOVE = new Set(['Expanded washable wall protection']);
const SKIRTING_TO_REMOVE = new Set(['Expanded coved skirting', 'Fine brass dado reveal.007']);

// Replace it with ONE seamless frameless 12 mm tempered glass panel + 2 mm transparent silicone perimeter joints
const CORRIDOR_GLASS_BOUNDS = [7.739, 7.751, 0.002, 3.188, -8.098, -6.002];
const SIL_BOT = [7.739, 7.751, 0.000, 0.002, -8.100, -6.000];
const SIL_TOP = [7.739, 7.751, 3.188, 3.190, -8.100, -6.000];
const SIL_SOUTH = [7.739, 7.751, 0.000, 3.190, -8.100, -8.098];
const SIL_NORTH = [7.739, 7.751, 0.000, 3.190, -6.002, -6.000];

// Mount Consultation Signage Board - Room 04 flush against glass outer face (x = 7.739; frame back = +0.008 -> t_x = 7.731)
const SIGN_NAME = 'Consultation Signage Board - Room 04';
const SIGN_NEW_X = 7.731;

function addRoom04CorridorGlassPanel(gltf, origBin, label) {
  const clearGlassMatIdx = gltf.materials.findIndex(
    (m) => m.name === 'Clear glazing' && m.alphaMode === 'BLEND',
  );
  const siliconeMatIdx = gltf.materials.findIndex(
    (m) => m.name === 'Clear structural silicone glazing joint',
  );
  if (clearGlassMatIdx < 0 || siliconeMatIdx < 0) {
    throw new Error(`[${label}] Missing frameless glass/silicone materials: glass=${clearGlassMatIdx}, sil=${siliconeMatIdx}`);
  }

  const binChunks = [Buffer.from(origBin)];
  const state = { binLen: origBin.length };

  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 04 Glass Panel Corridor Wall',
    bounds: CORRIDOR_GLASS_BOUNDS,
    materialIdx: clearGlassMatIdx,
  });
  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 04 Corridor Glass Silicone Joint Bottom',
    bounds: SIL_BOT,
    materialIdx: siliconeMatIdx,
  });
  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 04 Corridor Glass Silicone Joint Top',
    bounds: SIL_TOP,
    materialIdx: siliconeMatIdx,
  });
  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 04 Corridor Glass Silicone Joint South',
    bounds: SIL_SOUTH,
    materialIdx: siliconeMatIdx,
  });
  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 04 Corridor Glass Silicone Joint North',
    bounds: SIL_NORTH,
    materialIdx: siliconeMatIdx,
  });

  const outBin = Buffer.concat(binChunks);
  gltf.buffers = gltf.buffers || [{}];
  gltf.buffers[0].byteLength = outBin.length;
  console.log(`[${label}] Added frameless full-height Room 04 corridor glass panel + 2 mm silicone perimeter joints`);
  return outBin;
}

function alignSign04ToGlass(gltf, label) {
  const ni = (gltf.scenes[0].nodes || []).find((i) => gltf.nodes[i]?.name === SIGN_NAME);
  if (ni === undefined) throw new Error(`[${label}] Missing ${SIGN_NAME}`);
  const node = gltf.nodes[ni];
  node.translation = [SIGN_NEW_X, node.translation[1], node.translation[2]];
  console.log(`[${label}] Aligned ${SIGN_NAME} flush on glass exterior face (x=${SIGN_NEW_X})`);
}

// 1. walls.glb
{
  const { gltf, bin } = readGlb(WALLS_GLB);
  const removed = removeNamedRoots(gltf, WALLS_TO_REMOVE, 'walls.glb');
  if (removed.length !== 1) throw new Error(`Expected 1 wall removed in walls.glb, got ${removed.length}`);
  writeGlb(WALLS_GLB, gltf, bin);
}

// 2. wall_panels.glb
{
  const { gltf, bin } = readGlb(WALL_PANELS_GLB);
  const removed = removeNamedRoots(gltf, PANELS_TO_REMOVE, 'wall_panels.glb');
  if (removed.length !== 1) throw new Error(`Expected 1 wall panel removed in wall_panels.glb, got ${removed.length}`);
  writeGlb(WALL_PANELS_GLB, gltf, bin);
}

// 3. skirting.glb
{
  const { gltf, bin } = readGlb(SKIRTING_GLB);
  const removed = removeNamedRoots(gltf, SKIRTING_TO_REMOVE, 'skirting.glb');
  if (removed.length !== 2) throw new Error(`Expected 2 skirting/dado nodes removed in skirting.glb, got ${removed.length}`);
  writeGlb(SKIRTING_GLB, gltf, bin);
}

// 4. windows_curtain_wall.glb
{
  const { gltf, bin } = readGlb(WINDOWS_GLB);
  const outBin = addRoom04CorridorGlassPanel(gltf, bin, 'windows_curtain_wall.glb');
  const buf = writeGlb(WINDOWS_GLB, gltf, outBin);
  console.log(`[windows_curtain_wall.glb] Exported (${buf.length} bytes, sha256:${sha256Short(buf)})`);
}

// 5. sign_room_04.glb
{
  const { gltf, bin } = readGlb(SIGN_04_GLB);
  alignSign04ToGlass(gltf, 'sign_room_04.glb');
  writeGlb(SIGN_04_GLB, gltf, bin);
}

// 6. Monolithic models/Royal Bloom Hospital - Studio.glb
{
  const { gltf, bin } = readGlb(MONO_GLB);
  const removed = removeNamedRoots(
    gltf,
    new Set([...WALLS_TO_REMOVE, ...PANELS_TO_REMOVE, ...SKIRTING_TO_REMOVE]),
    'Royal Bloom Hospital - Studio.glb',
  );
  if (removed.length !== 4) throw new Error(`Expected 4 wall/panel/skirting nodes removed in mono GLB, got ${removed.length}`);
  alignSign04ToGlass(gltf, 'Royal Bloom Hospital - Studio.glb');
  const outBin = addRoom04CorridorGlassPanel(gltf, bin, 'Royal Bloom Hospital - Studio.glb');
  const buf = writeGlb(MONO_GLB, gltf, outBin);
  console.log(`[Royal Bloom Hospital - Studio.glb] Exported (${buf.length} bytes, sha256:${sha256Short(buf)})`);
}

// 7. Sync manifest hashes, versions, byte sizes & validate scene integrity
const touchedAssets = [
  touchAsset('construction_walls'),
  touchAsset('wall_panels'),
  touchAsset('skirting'),
  touchAsset('windows_curtain_wall'),
  touchAsset('sign_room_04'),
];
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
manifest.stats.totalModularGlbBytes = Object.values(manifest.assets).reduce((s, a) => s + (a.byteSize || 0), 0);
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

const validation = validateScene();
console.log(JSON.stringify({ touchedAssets, validation }, null, 2));
if (!validation.ok) process.exit(1);

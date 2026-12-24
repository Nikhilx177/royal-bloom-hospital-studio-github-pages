import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const WALLS_GLB = path.join(ROOT, 'models/construction/walls.glb');
const WINDOWS_GLB = path.join(ROOT, 'models/attachments/windows/windows_curtain_wall.glb');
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

const REMOVE_NODE_NAME = 'Wall above door frame - Door 03';

function removeDoor03TransomWall(gltf, label) {
  const idx = (gltf.scenes[0].nodes || []).find((i) => gltf.nodes[i]?.name === REMOVE_NODE_NAME);
  if (idx === undefined) throw new Error(`[${label}] Missing node: ${REMOVE_NODE_NAME}`);
  gltf.scenes[0].nodes = gltf.scenes[0].nodes.filter((i) => i !== idx);
  console.log(`[${label}] Removed '${REMOVE_NODE_NAME}' (door, frame, and adjacent walls kept untouched)`);
}

function addRoom03GlassTransom(gltf, origBin, { zMin, zMax }, label) {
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

  // Full width frameless 12 mm tempered glass transom above Room 03 door (x=7.745, y=2.305..3.190)
  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 03 Glass Panel Door Transom',
    bounds: [7.739, 7.751, 2.307, 3.188, +(zMin + 0.002).toFixed(4), +(zMax - 0.002).toFixed(4)],
    materialIdx: clearGlassMatIdx,
  });
  // Minimal 2 mm transparent structural silicone perimeter joints (zero black frame)
  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 03 Glass Panel Silicone Joint Bottom',
    bounds: [7.739, 7.751, 2.305, 2.307, zMin, zMax],
    materialIdx: siliconeMatIdx,
  });
  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 03 Glass Panel Silicone Joint Top',
    bounds: [7.739, 7.751, 3.188, 3.190, zMin, zMax],
    materialIdx: siliconeMatIdx,
  });
  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 03 Glass Panel Silicone Joint South',
    bounds: [7.739, 7.751, 2.305, 3.190, zMin, +(zMin + 0.002).toFixed(4)],
    materialIdx: siliconeMatIdx,
  });
  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 03 Glass Panel Silicone Joint North',
    bounds: [7.739, 7.751, 2.305, 3.190, +(zMax - 0.002).toFixed(4), zMax],
    materialIdx: siliconeMatIdx,
  });

  const outBin = Buffer.concat(binChunks);
  gltf.buffers = gltf.buffers || [{}];
  gltf.buffers[0].byteLength = outBin.length;
  console.log(`[${label}] Added frameless Room 03 door transom glass z[${zMin}, ${zMax}] + 2 mm silicone joints`);
  return outBin;
}

// 1. Modular walls.glb: remove ONLY 'Wall above door frame - Door 03'
{
  const { gltf, bin } = readGlb(WALLS_GLB);
  removeDoor03TransomWall(gltf, 'walls.glb');
  writeGlb(WALLS_GLB, gltf, bin);
}

// 2. Modular windows_curtain_wall.glb: matches live walls.glb opening z[-4.485, -3.556] (meets Room 01 left glass seamlessly!)
{
  const { gltf, bin } = readGlb(WINDOWS_GLB);
  const outBin = addRoom03GlassTransom(gltf, bin, { zMin: -4.485, zMax: -3.556 }, 'windows_curtain_wall.glb');
  const buf = writeGlb(WINDOWS_GLB, gltf, outBin);
  console.log(`[windows_curtain_wall.glb] Exported (${buf.length} bytes, sha256:${sha256Short(buf)})`);
}

// 3. Monolithic models/Royal Bloom Hospital - Studio.glb: matches mono opening z[-5.047, -4.510] (meets Room 04 corner transom seamlessly!)
{
  const { gltf, bin } = readGlb(MONO_GLB);
  removeDoor03TransomWall(gltf, 'Royal Bloom Hospital - Studio.glb');
  const outBin = addRoom03GlassTransom(gltf, bin, { zMin: -5.047, zMax: -4.510 }, 'Royal Bloom Hospital - Studio.glb');
  const buf = writeGlb(MONO_GLB, gltf, outBin);
  console.log(`[Royal Bloom Hospital - Studio.glb] Exported (${buf.length} bytes, sha256:${sha256Short(buf)})`);
}

// 4. Sync manifest hashes, versions, byte sizes & validate scene integrity
const touchedAssets = [
  touchAsset('construction_walls'),
  touchAsset('windows_curtain_wall'),
];
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
manifest.stats.totalModularGlbBytes = Object.values(manifest.assets).reduce((s, a) => s + (a.byteSize || 0), 0);
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

const validation = validateScene();
console.log(JSON.stringify({ touchedAssets, validation }, null, 2));
if (!validation.ok) process.exit(1);

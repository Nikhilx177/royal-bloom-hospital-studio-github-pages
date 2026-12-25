import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const WALLS_GLB = path.join(ROOT, 'models/construction/walls.glb');
const CEILINGS_GLB = path.join(ROOT, 'models/construction/ceilings.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// Exact decorative oak portal beams, headers, and vertical support strips visible at the
// double-height lobby-to-corridor transition (z = -11.315 .. -8.30).
// All structural RCC columns (CAD structural column.*) and structural ceiling/bulkhead remain preserved.
const DECORATIVE_BEAM_NODES = new Set([
  'Oak architectural lintel',
  'Oak portal header.001',
  'Oak portal header.003',
  'Oak portal jamb.002',
  'Oak portal jamb.003',
  'Oak portal jamb.006',
  'Oak portal jamb.007',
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

function removeNodesFromScene(gltf, nameSet) {
  const removed = [];
  const removeIndices = new Set();
  for (let i = 0; i < (gltf.nodes || []).length; i++) {
    const name = gltf.nodes[i]?.name || '';
    if (nameSet.has(name)) {
      removeIndices.add(i);
      removed.push(name);
    }
  }
  if (removeIndices.size === 0) return removed;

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
  // Detach mesh links so removed decorative beams are truly gone from geometry refs as well
  for (const idx of removeIndices) {
    delete gltf.nodes[idx].mesh;
    delete gltf.nodes[idx].children;
  }
  return removed;
}

// Extend ONLY the bottom plane of Draco-compressed "Double-height transition bulkhead"
// downward from y = 3.305 m to y = 3.162 m (flush with the 3.16–3.19 m T-grid ceiling)
// via lossless node transform update, preserving the original scale sign (-1) and top edge (6.215 m).
function sealBulkheadBottom(gltf, targetBottomWorldY = 3.162) {
  const node = (gltf.nodes || []).find((n) => n?.name === 'Double-height transition bulkhead');
  if (!node || node.mesh === undefined) return null;
  const prim = gltf.meshes?.[node.mesh]?.primitives?.[0];
  const acc = gltf.accessors?.[prim?.attributes?.POSITION];
  if (!acc?.min || !acc?.max) return null;

  const ty = node.translation?.[1] ?? 0;
  const sy = node.scale?.[1] ?? 1;
  const signY = sy < 0 ? -1 : 1;
  const absSy = Math.abs(sy);

  const w0 = acc.min[1] * sy + ty;
  const w1 = acc.max[1] * sy + ty;
  const oldMinWorldY = Math.min(w0, w1);
  const maxWorldY = Math.max(w0, w1);
  const oldHeight = maxWorldY - oldMinWorldY;
  const newHeight = maxWorldY - targetBottomWorldY;
  const localSpan = acc.max[1] - acc.min[1];
  const nextAbsSy = absSy * (newHeight / oldHeight);
  const nextSy = signY * nextAbsSy;
  const localCenter = (acc.min[1] + acc.max[1]) * 0.5;
  const nextCenterWorldY = (targetBottomWorldY + maxWorldY) * 0.5;
  const nextTy = nextCenterWorldY - localCenter * nextSy;

  node.translation = [...(node.translation || [0, 0, 0])];
  node.translation[1] = nextTy;
  node.scale = [...(node.scale || [1, 1, 1])];
  node.scale[1] = nextSy;

  return {
    oldMinWorldY: +oldMinWorldY.toFixed(4),
    newMinWorldY: +Math.min(acc.min[1] * nextSy + nextTy, acc.max[1] * nextSy + nextTy).toFixed(4),
    maxWorldY: +Math.max(acc.min[1] * nextSy + nextTy, acc.max[1] * nextSy + nextTy).toFixed(4),
    newScaleY: +nextSy.toFixed(6),
    newTransY: +nextTy.toFixed(6),
    localSpan: +localSpan.toFixed(4),
  };
}

// 1. Modular walls.glb — remove all 7 decorative oak portal beam/header/jamb nodes
{
  const { gltf, bin } = readGlb(WALLS_GLB);
  const removed = removeNodesFromScene(gltf, DECORATIVE_BEAM_NODES);
  const out = writeGlb(WALLS_GLB, gltf, bin);
  console.log(`[walls.glb] Removed ${removed.length} decorative oak beam/jamb nodes:`, removed, `(${out.length} bytes)`);
}

// 2. Modular ceilings.glb — seal bulkhead bottom flush with T-grid ceiling (3.162 m)
{
  const { gltf, bin } = readGlb(CEILINGS_GLB);
  const sealed = sealBulkheadBottom(gltf, 3.162);
  const out = writeGlb(CEILINGS_GLB, gltf, bin);
  console.log('[ceilings.glb] Sealed Double-height transition bulkhead bottom:', sealed, `(${out.length} bytes)`);
}

// 3. Monolithic export GLB — apply identical changes for exact parity
{
  const { gltf, bin } = readGlb(MONO_GLB);
  const removed = removeNodesFromScene(gltf, DECORATIVE_BEAM_NODES);
  const sealed = sealBulkheadBottom(gltf, 3.162);
  const out = writeGlb(MONO_GLB, gltf, bin);
  console.log(`[Royal Bloom Hospital - Studio.glb] Removed ${removed.length} decorative oak nodes + sealed bulkhead:`, sealed, `(${out.length} bytes, sha256:${sha256Short(out)})`);
}

// 4. Touch changed modular assets in manifest & validate scene
touchAsset('construction_walls');
touchAsset('construction_ceilings');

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
console.log(JSON.stringify({ totalModularGlbBytes: totalBytes, validation }, null, 2));
if (!validation.ok) process.exit(1);

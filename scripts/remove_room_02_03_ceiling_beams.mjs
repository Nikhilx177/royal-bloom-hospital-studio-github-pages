import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const WALL_PANELS_GLB = path.join(ROOT, 'models/attachments/wall_panels/wall_panels.glb');
const WALLS_GLB = path.join(ROOT, 'models/construction/walls.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// Exact decorative brown wooden ceiling beams inside Doctor Room 02
// (x = 0.93..1.07 and 2.73..2.87, y = 3.129..3.171, z = -3.47..-0.13).
// Room 01 profiles (.002, .003) are strictly preserved.
const ROOM_02_CEILING_BEAMS = new Set([
  'Consultation ceiling timber profile',
  'Consultation ceiling timber profile.001',
]);

// Exact decorative oak portal beams/strips at Doctor Room 03 (x = 7.685..7.915, z = -5.05..-3.65).
const ROOM_03_PORTAL_BEAMS = new Set([
  'Oak portal header',
  'Oak portal jamb',
  'Oak portal jamb.001',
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

function removeNodesCompletely(gltf, nameSet) {
  const removed = [];
  const removeIndices = new Set();
  for (let i = 0; i < (gltf.nodes || []).length; i++) {
    const node = gltf.nodes[i];
    const name = node?.name || '';
    if (nameSet.has(name)) {
      removeIndices.add(i);
      removed.push(name);
    }
  }
  if (removeIndices.size === 0) return { removed, wasActive: 0, detachedMeshRefs: 0 };

  let wasActive = 0;
  for (const scene of gltf.scenes || []) {
    if (Array.isArray(scene.nodes)) {
      const before = scene.nodes.length;
      scene.nodes = scene.nodes.filter((idx) => !removeIndices.has(idx));
      wasActive += before - scene.nodes.length;
    }
  }
  for (const node of gltf.nodes || []) {
    if (Array.isArray(node.children)) {
      const before = node.children.length;
      node.children = node.children.filter((idx) => !removeIndices.has(idx));
      wasActive += before - node.children.length;
    }
  }

  let detachedMeshRefs = 0;
  for (const idx of removeIndices) {
    const n = gltf.nodes[idx];
    if (n.mesh !== undefined) detachedMeshRefs++;
    delete n.mesh;
    delete n.children;
    delete n.translation;
    delete n.rotation;
    delete n.scale;
    delete n.matrix;
  }
  return { removed, wasActive, detachedMeshRefs };
}

// 1. Modular wall_panels.glb — remove both decorative oak ceiling beams inside Doctor Room 02
let wpReport;
{
  const { gltf, bin } = readGlb(WALL_PANELS_GLB);
  const res = removeNodesCompletely(gltf, ROOM_02_CEILING_BEAMS);
  const out = writeGlb(WALL_PANELS_GLB, gltf, bin);
  wpReport = { file: 'models/attachments/wall_panels/wall_panels.glb', bytes: out.length, sha256: sha256Short(out), ...res };
}

// 2. Modular walls.glb — detach leftover mesh refs on Doctor Room 03 oak portal beams (already unlinked)
let wallsReport;
{
  const { gltf, bin } = readGlb(WALLS_GLB);
  const res = removeNodesCompletely(gltf, ROOM_03_PORTAL_BEAMS);
  const out = writeGlb(WALLS_GLB, gltf, bin);
  wallsReport = { file: 'models/construction/walls.glb', bytes: out.length, sha256: sha256Short(out), ...res };
}

// 3. Monolithic export GLB — remove both Room 02 ceiling beams and Room 03 oak portal beams
let monoReport;
{
  const { gltf, bin } = readGlb(MONO_GLB);
  const combined = new Set([...ROOM_02_CEILING_BEAMS, ...ROOM_03_PORTAL_BEAMS]);
  const res = removeNodesCompletely(gltf, combined);
  const out = writeGlb(MONO_GLB, gltf, bin);
  monoReport = { file: 'models/Royal Bloom Hospital - Studio.glb', bytes: out.length, sha256: sha256Short(out), ...res };
}

// 4. Touch modified modular assets in scene.json and refresh totalModularGlbBytes
touchAsset('wall_panels');
touchAsset('construction_walls');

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
console.log(JSON.stringify({ wpReport, wallsReport, monoReport, totalModularGlbBytes: totalBytes, validation }, null, 2));
if (!validation.ok) process.exit(1);

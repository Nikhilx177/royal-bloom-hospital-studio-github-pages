import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const WALL_PANELS_GLB = path.join(ROOT, 'models/attachments/wall_panels/wall_panels.glb');
const SKIRTING_GLB = path.join(ROOT, 'models/attachments/skirting/skirting.glb');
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

// Lobby decorative wall elements to remove completely (reveals clean uninterrupted matte base walls underneath):
//   - 48 × Waiting vertical timber feature (vertical wooden slats & strips)
//   -  4 × Waiting textured mineral wall field (large dark-brown textured decorative wall panels)
//   -  4 × Framed acoustic art (oak art frames)
//   -  4 × Matte art backing (framed landscape paintings / artwork)
//   -  2 × Sage cleanable wall cladding.010/.011 (extra decorative cladding on double-height lobby side walls)
//   -  2 × Fine brass dado reveal.010/.011 (decorative dado strips along double-height lobby side walls)
const isLobbyWallDecor = (name = '') =>
  /^(Waiting vertical timber feature|Waiting textured mineral wall field|Framed acoustic art|Matte art backing)(\.\d+)?$/.test(name) ||
  name === 'Sage cleanable wall cladding.010' ||
  name === 'Sage cleanable wall cladding.011';

const isLobbyDadoTrim = (name = '') =>
  name === 'Fine brass dado reveal.010' ||
  name === 'Fine brass dado reveal.011';

function removeMatchingRoots(gltf, predicate, label) {
  const removed = [];
  const kept = [];
  for (const ni of gltf.scenes[0].nodes || []) {
    const nm = gltf.nodes[ni]?.name || '';
    if (predicate(nm)) removed.push(nm);
    else kept.push(ni);
  }
  gltf.scenes[0].nodes = kept;
  const counts = {};
  for (const nm of removed) {
    const base = nm.replace(/\.\d+$/, '');
    counts[base] = (counts[base] || 0) + 1;
  }
  console.log(`[${label}] Removed ${removed.length} lobby decorative wall node(s):`, counts);
  return removed;
}

// 1. Modular wall_panels.glb: remove 62 lobby decorative wall nodes
{
  const { gltf, bin } = readGlb(WALL_PANELS_GLB);
  const removed = removeMatchingRoots(gltf, isLobbyWallDecor, 'wall_panels.glb');
  if (removed.length !== 62) throw new Error(`Expected 62 nodes removed in wall_panels.glb, got ${removed.length}`);
  const buf = writeGlb(WALL_PANELS_GLB, gltf, bin);
  console.log(`[wall_panels.glb] Exported (${buf.length} bytes, sha256:${sha256Short(buf)})`);
}

// 2. Modular skirting.glb: remove 2 lobby decorative brass dado reveal strips (preserves floor skirting!)
{
  const { gltf, bin } = readGlb(SKIRTING_GLB);
  const removed = removeMatchingRoots(gltf, isLobbyDadoTrim, 'skirting.glb');
  if (removed.length !== 2) throw new Error(`Expected 2 dado nodes removed in skirting.glb, got ${removed.length}`);
  const buf = writeGlb(SKIRTING_GLB, gltf, bin);
  console.log(`[skirting.glb] Exported (${buf.length} bytes, sha256:${sha256Short(buf)})`);
}

// 3. Monolithic models/Royal Bloom Hospital - Studio.glb: remove exact same 64 nodes
{
  const { gltf, bin } = readGlb(MONO_GLB);
  const removed = removeMatchingRoots(
    gltf,
    (nm) => isLobbyWallDecor(nm) || isLobbyDadoTrim(nm),
    'Royal Bloom Hospital - Studio.glb',
  );
  if (removed.length !== 64) throw new Error(`Expected 64 nodes removed in mono GLB, got ${removed.length}`);
  const buf = writeGlb(MONO_GLB, gltf, bin);
  console.log(`[Royal Bloom Hospital - Studio.glb] Exported (${buf.length} bytes, sha256:${sha256Short(buf)})`);
}

// 4. Sync manifest hashes, versions, byte sizes & validate scene integrity
const touchedAssets = [
  touchAsset('wall_panels'),
  touchAsset('skirting'),
];
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
manifest.stats.totalModularGlbBytes = Object.values(manifest.assets).reduce((s, a) => s + (a.byteSize || 0), 0);
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

const validation = validateScene();
console.log(JSON.stringify({ touchedAssets, validation }, null, 2));
if (!validation.ok) process.exit(1);

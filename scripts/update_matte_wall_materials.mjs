import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const WALLS_GLB = path.join(ROOT, 'models/construction/walls.glb');
const WALL_PANELS_GLB = path.join(ROOT, 'models/attachments/wall_panels/wall_panels.glb');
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

// Target ONLY wall surface materials (never ceilings, floors, glass, doors, furniture, or metals)
const WALL_MAT_RULES = {
  'warm ivory washable plaster': { roughness: 0.92, specular: 0.08 },
  'sage wall protection': { roughness: 0.90, specular: 0.08 },
  'healthcare wall protection | muted sage hpl': { roughness: 0.90, specular: 0.08 },
  'earth-toned mineral wall cladding': { roughness: 0.92, specular: 0.08 },
  'warm peach travertine inspired cladding': { roughness: 0.88, specular: 0.10 },
  'deep cocoa wall panel': { roughness: 0.90, specular: 0.08 },
  'warm limestone wall panel': { roughness: 0.90, specular: 0.08 },
};

function applyMatteWallFinish(filePath, label) {
  const { gltf, bin } = readGlb(filePath);
  gltf.extensionsUsed = gltf.extensionsUsed || [];
  let updated = 0;

  for (const mat of gltf.materials || []) {
    const key = (mat.name || '').trim().toLowerCase();
    const rule = WALL_MAT_RULES[key];
    if (!rule) continue;

    mat.pbrMetallicRoughness = mat.pbrMetallicRoughness || {};
    mat.pbrMetallicRoughness.metallicFactor = 0.0;
    mat.pbrMetallicRoughness.roughnessFactor = rule.roughness;
    // Remove glossy metallicRoughness texture variation if it would push roughness below matte range
    if (mat.pbrMetallicRoughness.metallicRoughnessTexture) {
      delete mat.pbrMetallicRoughness.metallicRoughnessTexture;
    }

    mat.extensions = mat.extensions || {};
    // Remove any glossy clearcoat layer on wall finishes
    if (mat.extensions.KHR_materials_clearcoat) {
      delete mat.extensions.KHR_materials_clearcoat;
    }
    mat.extensions.KHR_materials_specular = { specularFactor: rule.specular };
    if (!gltf.extensionsUsed.includes('KHR_materials_specular')) {
      gltf.extensionsUsed.push('KHR_materials_specular');
    }
    console.log(`[${label}] Matte finish applied -> '${mat.name}': roughness=${rule.roughness}, metallic=0.0, specularFactor=${rule.specular}`);
    updated++;
  }

  gltf.extensionsUsed.sort();
  if (updated === 0) throw new Error(`[${label}] No wall materials matched!`);
  const buf = writeGlb(filePath, gltf, bin);
  console.log(`[${label}] Exported (${buf.length} bytes, sha256:${sha256Short(buf)}) — ${updated} wall material(s) updated`);
}

applyMatteWallFinish(WALLS_GLB, 'walls.glb');
applyMatteWallFinish(WALL_PANELS_GLB, 'wall_panels.glb');
applyMatteWallFinish(MONO_GLB, 'Royal Bloom Hospital - Studio.glb');

// Sync manifest hashes, versions, byte sizes & validate scene integrity
const touchedAssets = [
  touchAsset('construction_walls'),
  touchAsset('wall_panels'),
];
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
manifest.stats.totalModularGlbBytes = Object.values(manifest.assets).reduce((s, a) => s + (a.byteSize || 0), 0);
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

const validation = validateScene();
console.log(JSON.stringify({ touchedAssets, validation }, null, 2));
if (!validation.ok) process.exit(1);

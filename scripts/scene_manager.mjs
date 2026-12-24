import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MODELS_DIR = path.join(ROOT, 'models');
const MANIFEST_PATH = path.join(MODELS_DIR, 'scene.json');
const MATERIALS_PATH = path.join(MODELS_DIR, 'materials/materials.json');
const TEXTURES_PATH = path.join(MODELS_DIR, 'textures/textures.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

export function loadManifest() {
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
}

export function saveManifest(manifest) {
  manifest.manifestVersion = (manifest.manifestVersion || 1) + 1;
  manifest.generatedAt = new Date().toISOString();
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
  return manifest;
}

export function loadMaterials() {
  return JSON.parse(fs.readFileSync(MATERIALS_PATH, 'utf8'));
}

export function loadTextures() {
  return JSON.parse(fs.readFileSync(TEXTURES_PATH, 'utf8'));
}

export function locateObject(idOrQuery) {
  const m = loadManifest();
  const exact = m.objects.find((o) => o.id === idOrQuery);
  if (exact) return exact;
  const q = String(idOrQuery).toLowerCase();
  return m.objects.filter(
    (o) =>
      o.id.toLowerCase().includes(q) ||
      o.name.toLowerCase().includes(q) ||
      o.roomId.toLowerCase().includes(q) ||
      o.category.toLowerCase().includes(q),
  );
}

export function listRoom(roomId) {
  const m = loadManifest();
  return m.objects.filter((o) => o.roomId === roomId);
}

export function listCategory(category) {
  const m = loadManifest();
  return m.objects.filter((o) => o.category === category);
}

export function getDependents(objectId) {
  const m = loadManifest();
  return m.objects.filter((o) => (o.dependencies || []).includes(objectId)).map((o) => o.id);
}

export function updateTransform(objectId, { position, rotation, scale } = {}) {
  const m = loadManifest();
  const obj = m.objects.find((o) => o.id === objectId);
  if (!obj) throw new Error(`Object not found: ${objectId}`);
  if (position) obj.position = position.map((v) => +Number(v).toFixed(6));
  if (rotation) obj.rotation = rotation.map((v) => +Number(v).toFixed(6));
  if (scale) obj.scale = scale.map((v) => +Number(v).toFixed(6));
  obj.version = (obj.version || 1) + 1;
  saveManifest(m);
  return { updated: obj.id, version: obj.version, dependentsToReview: getDependents(objectId) };
}

export function setVisibility(objectId, visible) {
  const m = loadManifest();
  const obj = m.objects.find((o) => o.id === objectId);
  if (!obj) throw new Error(`Object not found: ${objectId}`);
  obj.visible = Boolean(visible);
  obj.version = (obj.version || 1) + 1;
  saveManifest(m);
  return { updated: obj.id, visible: obj.visible, version: obj.version };
}

export function updateMaterialOverride(objectId, materialId, overrideProps) {
  const m = loadManifest();
  const obj = m.objects.find((o) => o.id === objectId);
  if (!obj) throw new Error(`Object not found: ${objectId}`);
  const mats = loadMaterials();
  if (materialId !== '*' && !mats.materials.some((mt) => mt.id === materialId)) {
    throw new Error(`Material ID not found in materials.json: ${materialId}`);
  }
  obj.materialOverrides = obj.materialOverrides || {};
  if (overrideProps === null) {
    delete obj.materialOverrides[materialId];
  } else {
    obj.materialOverrides[materialId] = { ...(obj.materialOverrides[materialId] || {}), ...overrideProps };
  }
  obj.version = (obj.version || 1) + 1;
  saveManifest(m);
  return {
    updated: obj.id,
    materialId,
    materialOverrides: obj.materialOverrides,
    version: obj.version,
  };
}

export function touchAsset(assetOrObjectId) {
  const m = loadManifest();
  const asset = m.assets[assetOrObjectId] || m.assets[m.objects.find((o) => o.id === assetOrObjectId)?.assetId];
  if (!asset) throw new Error(`Asset not found: ${assetOrObjectId}`);
  const fullPath = path.join(MODELS_DIR, asset.path);
  if (!fs.existsSync(fullPath)) throw new Error(`GLB missing on disk: ${fullPath}`);
  const buf = fs.readFileSync(fullPath);
  const newHash = sha256Short(buf);
  const changed = newHash !== asset.hash;
  asset.hash = newHash;
  asset.byteSize = buf.length;
  if (changed) asset.version = (asset.version || 1) + 1;
  const affected = [];
  for (const obj of m.objects) {
    if (obj.assetId === asset.id) {
      obj.hash = newHash;
      obj.version = asset.version;
      affected.push(obj.id);
    }
  }
  saveManifest(m);
  return { assetId: asset.id, changed, hash: newHash, version: asset.version, affectedObjects: affected };
}

export function replaceAsset(objectId, newRelPath) {
  const m = loadManifest();
  const obj = m.objects.find((o) => o.id === objectId);
  if (!obj) throw new Error(`Object not found: ${objectId}`);
  const fullPath = path.join(MODELS_DIR, newRelPath);
  if (!fs.existsSync(fullPath)) throw new Error(`Replacement GLB not found: ${fullPath}`);
  const buf = fs.readFileSync(fullPath);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`Not a valid GLB file: ${newRelPath}`);
  const newHash = sha256Short(buf);
  const newAssetId = obj.assetId;
  m.assets[newAssetId] = {
    ...(m.assets[newAssetId] || { id: newAssetId }),
    path: newRelPath,
    hash: newHash,
    byteSize: buf.length,
    version: ((m.assets[newAssetId]?.version) || 1) + 1,
  };
  obj.path = newRelPath;
  obj.hash = newHash;
  obj.version = m.assets[newAssetId].version;
  saveManifest(m);
  return { replaced: obj.id, path: newRelPath, hash: newHash, version: obj.version, dependents: getDependents(objectId) };
}

export function validateScene() {
  const m = loadManifest();
  const mats = loadMaterials();
  const texs = loadTextures();
  const matIds = new Set(mats.materials.map((x) => x.id));
  const errors = [];
  const warnings = [];
  const seenIds = new Set();

  // Check textures exist
  for (const t of texs.textures) {
    if (!t.path) continue;
    const fp = path.join(MODELS_DIR, t.path);
    if (!fs.existsSync(fp)) errors.push(`Missing texture file: ${t.path}`);
  }

  // Check every asset file exists, valid GLB magic, matching SHA-256, and valid external URIs
  for (const [aid, a] of Object.entries(m.assets)) {
    const fp = path.join(MODELS_DIR, a.path);
    if (!fs.existsSync(fp)) {
      errors.push(`Missing asset GLB [${aid}]: ${a.path}`);
      continue;
    }
    const buf = fs.readFileSync(fp);
    if (buf.readUInt32LE(0) !== 0x46546c67) {
      errors.push(`Invalid GLB magic [${aid}]: ${a.path}`);
      continue;
    }
    const actualHash = sha256Short(buf);
    if (a.hash && actualHash !== a.hash) {
      errors.push(`Hash mismatch [${aid}]: manifest=${a.hash} disk=${actualHash}`);
    }
    const jsonLen = buf.readUInt32LE(12);
    const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
    const assetDir = path.dirname(fp);
    for (const im of gltf.images || []) {
      if (im.uri) {
        const cleanUri = im.uri.split('?')[0];
        const target = path.resolve(assetDir, cleanUri);
        if (!fs.existsSync(target)) {
          errors.push(`Broken texture URI in [${aid}]: ${im.uri}`);
        }
      }
    }
    for (const mid of a.materials || []) {
      if (!matIds.has(mid)) warnings.push(`Unknown material ID [${mid}] in asset [${aid}]`);
    }
  }

  // Check objects
  for (const o of m.objects) {
    if (seenIds.has(o.id)) errors.push(`Duplicate object ID: ${o.id}`);
    seenIds.add(o.id);
    if (!m.assets[o.assetId]) errors.push(`Object [${o.id}] references missing asset [${o.assetId}]`);
    if (!m.rooms[o.roomId]) warnings.push(`Object [${o.id}] has unregistered roomId [${o.roomId}]`);
    if (o.parent && o.parent !== 'scene_root' && !m.objects.some((p) => p.id === o.parent)) {
      errors.push(`Object [${o.id}] has missing parent [${o.parent}]`);
    }
    for (const d of o.dependencies || []) {
      if (!m.objects.some((p) => p.id === d)) errors.push(`Object [${o.id}] has missing dependency [${d}]`);
    }
  }

  return {
    ok: errors.length === 0,
    manifestVersion: m.manifestVersion,
    assetsChecked: Object.keys(m.assets).length,
    objectsChecked: m.objects.length,
    materialsChecked: mats.materials.length,
    texturesChecked: texs.textures.length,
    errors,
    warnings,
  };
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const [cmd, ...args] = process.argv.slice(2);
  let out;
  switch (cmd) {
    case 'validate':
      out = validateScene();
      break;
    case 'locate':
      out = locateObject(args[0] || '');
      break;
    case 'room':
      out = listRoom(args[0] || '');
      break;
    case 'category':
      out = listCategory(args[0] || '');
      break;
    case 'touch':
      out = touchAsset(args[0]);
      break;
    case 'dependents':
      out = getDependents(args[0]);
      break;
    case 'visibility':
      out = setVisibility(args[0], args[1] !== 'false');
      break;
    case 'material':
      out = updateMaterialOverride(args[0], args[1], args[2] === 'null' ? null : JSON.parse(args[2]));
      break;
    case 'transform':
      out = updateTransform(args[0], JSON.parse(args[1]));
      break;
    case 'replace':
      out = replaceAsset(args[0], args[1]);
      break;
    default:
      out = {
        usage: 'node scripts/scene_manager.mjs <validate|locate|room|category|touch|dependents|visibility|material|transform|replace> ...',
      };
  }
  console.log(JSON.stringify(out, null, 2));
  if (cmd === 'validate' && !out.ok) process.exit(1);
}

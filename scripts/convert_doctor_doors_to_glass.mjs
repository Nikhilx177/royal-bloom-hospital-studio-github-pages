import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const DOORS_DIR = path.join(ROOT, 'models/attachments/doors');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// --- STRICT SCOPE: ONLY Doctor Rooms 1–8 + Doctor Hall/Lounge ---
// Out of scope (NEVER modified): door_main_entrance.glb, door_store.glb
const TARGET_DOORS = [
  { file: 'door_room_01.glb', assetId: 'door_room_01', hingeName: 'Doctor door hinge 1', label: 'Doctor Room 01' },
  { file: 'door_room_02.glb', assetId: 'door_room_02', hingeName: 'Doctor door hinge 2', label: 'Doctor Room 02' },
  { file: 'door_room_03.glb', assetId: 'door_room_03', hingeName: 'Expanded door hinge 03', label: 'Doctor Room 03' },
  { file: 'door_room_04.glb', assetId: 'door_room_04', hingeName: 'Expanded door hinge 04', label: 'Doctor Room 04' },
  { file: 'door_room_05.glb', assetId: 'door_room_05', hingeName: 'Expanded door hinge 05', label: 'Doctor Room 05' },
  { file: 'door_room_06.glb', assetId: 'door_room_06', hingeName: 'Expanded door hinge 06', label: 'Doctor Room 06' },
  { file: 'door_room_07.glb', assetId: 'door_room_07', hingeName: 'Expanded door hinge 07', label: 'Doctor Room 07' },
  { file: 'door_room_08.glb', assetId: 'door_room_08', hingeName: 'Expanded door hinge 08', label: 'Doctor Room 08' },
  { file: 'door_lounge.glb', assetId: 'door_lounge', hingeName: 'Expanded door hinge Lounge', label: 'Doctor Hall / Lounge' },
];

const UNTOUCHED_DOORS = ['door_main_entrance.glb', 'door_store.glb'];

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

function ensureDoorGlassMaterials(gltf) {
  gltf.materials = gltf.materials || [];
  gltf.extensionsUsed = gltf.extensionsUsed || [];
  for (const ext of ['KHR_materials_ior', 'KHR_materials_specular', 'KHR_materials_transmission']) {
    if (!gltf.extensionsUsed.includes(ext)) gltf.extensionsUsed.push(ext);
  }
  gltf.extensionsUsed.sort();

  // Reuse/create premium low-iron clear tempered architectural glass (matches partitions!)
  let clearGlassIdx = gltf.materials.findIndex(
    (m) => m.name === 'Clear glazing' && m.alphaMode === 'BLEND',
  );
  if (clearGlassIdx < 0) {
    clearGlassIdx = gltf.materials.length;
    gltf.materials.push({
      name: 'Clear glazing',
      pbrMetallicRoughness: {
        baseColorFactor: [0.78, 0.93, 0.91, 0.18],
        metallicFactor: 0.0,
        roughnessFactor: 0.04,
      },
      alphaMode: 'BLEND',
      doubleSided: true,
      extensions: {
        KHR_materials_ior: { ior: 1.52 },
        KHR_materials_specular: { specularFactor: 0.92 },
        KHR_materials_transmission: { transmissionFactor: 0.92 },
      },
    });
  }

  // Subtle polished tempered glass edge sheen (keeps frameless edges readable, never black!)
  let edgeIdx = gltf.materials.findIndex((m) => m.name === 'Clear glazing edge tint');
  if (edgeIdx < 0) {
    edgeIdx = gltf.materials.length;
    gltf.materials.push({
      name: 'Clear glazing edge tint',
      pbrMetallicRoughness: {
        baseColorFactor: [0.64, 0.88, 0.86, 0.34],
        metallicFactor: 0.0,
        roughnessFactor: 0.06,
      },
      alphaMode: 'BLEND',
      doubleSided: true,
      extensions: {
        KHR_materials_ior: { ior: 1.52 },
        KHR_materials_specular: { specularFactor: 0.9 },
      },
    });
  }

  // Minimal elegant brushed stainless / champagne satin door hardware (hinges & handle rosettes)
  let hardwareIdx = gltf.materials.findIndex((m) => m.name === 'Champagne satin metal');
  if (hardwareIdx < 0) {
    hardwareIdx = gltf.materials.length;
    gltf.materials.push({
      name: 'Champagne satin metal',
      pbrMetallicRoughness: {
        baseColorFactor: [0.78, 0.76, 0.72, 1.0],
        metallicFactor: 0.88,
        roughnessFactor: 0.24,
      },
      alphaMode: 'OPAQUE',
      doubleSided: false,
    });
  }

  return { clearGlassIdx, edgeIdx, hardwareIdx };
}

const isOpaqueLeafPart = (name = '') =>
  /stile|solid panel|solid door leaf|vision panel|observation window/i.test(name);

function convertSingleHingeDoor(gltf, binChunks, state, hingeNode, doorLabel, mats) {
  const { clearGlassIdx, edgeIdx, hardwareIdx } = mats;
  const origChildren = hingeNode.children || [];

  // Measure EXACT original leaf bounds inside hinge local coordinates (preserves width, height, swing!)
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  const keptChildren = [];
  let removedLeafParts = 0;

  for (const ci of origChildren) {
    const child = gltf.nodes[ci];
    const nm = child.name || '';
    if (isOpaqueLeafPart(nm)) {
      const mesh = gltf.meshes[child.mesh];
      const posAcc = gltf.accessors[mesh.primitives[0].attributes.POSITION];
      const [sx, sy] = child.scale || [1, 1];
      const [tx, ty] = child.translation || [0, 0];
      x0 = Math.min(x0, tx + posAcc.min[0] * sx);
      x1 = Math.max(x1, tx + posAcc.max[0] * sx);
      y0 = Math.min(y0, ty + posAcc.min[1] * sy);
      y1 = Math.max(y1, ty + posAcc.max[1] * sy);
      removedLeafParts++;
    } else {
      keptChildren.push(ci);
    }
  }
  if (removedLeafParts === 0 || !Number.isFinite(x0)) {
    throw new Error(`[${doorLabel}] No wooden leaf parts found under hinge '${hingeNode.name}'`);
  }
  hingeNode.children = keptChildren;

  // Round to exact millimeter precision
  x0 = +x0.toFixed(4);
  x1 = +x1.toFixed(4);
  y0 = +y0.toFixed(4);
  y1 = +y1.toFixed(4);

  // Check existing handle/lever inside hinge, bring it flush to 12 mm glass, and refine material to satin hardware
  const leverChildIdx = keptChildren.find((ci) => /lever|handle/i.test(gltf.nodes[ci]?.name || ''));
  let leverY = 1.045;
  let leverXMin = x1 - 0.24;
  let leverXMax = x1 - 0.10;

  if (leverChildIdx !== undefined) {
    const lever = gltf.nodes[leverChildIdx];
    const t = lever.translation || [x1 - 0.17, 1.045, 0.06];
    leverY = +t[1].toFixed(4);
    // Bring front lever flush to 12 mm glass face (z=+0.006) with slim standoff clearance
    const isRoom12 = /^Lever handle(\.\d+)?$/i.test(lever.name || '');
    lever.translation = [t[0], t[1], isRoom12 ? 0.042 : 0.044];
    leverXMin = +(t[0] - 0.068).toFixed(4);
    leverXMax = +(t[0] + 0.068).toFixed(4);

    // Upgrade lever material to unified Champagne satin metal (no dark bulky handle on Rooms 3-8/Lounge)
    if (lever.mesh !== undefined && gltf.meshes[lever.mesh]?.primitives?.[0]) {
      // Clone mesh ref safely so we don't mutate shared graphite materials used by store door!
      const srcMesh = gltf.meshes[lever.mesh];
      const newMeshIdx = gltf.meshes.length;
      gltf.meshes.push({
        name: `${lever.name} satin hardware`,
        primitives: srcMesh.primitives.map((p) => ({ ...p, material: hardwareIdx })),
      });
      lever.mesh = newMeshIdx;
    }
  }

  // 1. Frameless 12 mm clear tempered architectural glass door leaf (EXACT original width & height!)
  const GLASS_HALF_T = 0.006;
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${doorLabel} Frameless Glass Door Leaf`,
    bounds: [x0, x1, y0, y1, -GLASS_HALF_T, GLASS_HALF_T],
    materialIdx: clearGlassIdx,
  });

  // 2. Subtle 2 mm polished glass edges on perimeter (clean architectural edge readability, zero black borders!)
  const EDGE_T = 0.002;
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${doorLabel} Glass Edge Latch`,
    bounds: [+(x1 - EDGE_T).toFixed(4), x1, y0, y1, -GLASS_HALF_T, GLASS_HALF_T],
    materialIdx: edgeIdx,
  });
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${doorLabel} Glass Edge Top`,
    bounds: [x0, x1, +(y1 - EDGE_T).toFixed(4), y1, -GLASS_HALF_T, GLASS_HALF_T],
    materialIdx: edgeIdx,
  });

  // 3. Minimal brushed satin patch-fitting hinges (top & bottom at original hinge edge x0)
  const hClampX1 = +(x0 + 0.068).toFixed(4);
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${doorLabel} Minimal Patch Hinge Bottom`,
    bounds: [x0, hClampX1, +(y0 + 0.16).toFixed(4), +(y0 + 0.22).toFixed(4), -0.011, 0.011],
    materialIdx: hardwareIdx,
  });
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${doorLabel} Minimal Patch Hinge Top`,
    bounds: [x0, hClampX1, +(y1 - 0.22).toFixed(4), +(y1 - 0.16).toFixed(4), -0.011, 0.011],
    materialIdx: hardwareIdx,
  });

  // 4. Minimal through-glass handle rosette & matching opposite-side interior lever bar
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${doorLabel} Handle Rosette`,
    bounds: [+(leverXMax - 0.036).toFixed(4), +(leverXMax + 0.012).toFixed(4), +(leverY - 0.024).toFixed(4), +(leverY + 0.024).toFixed(4), -0.022, 0.022],
    materialIdx: hardwareIdx,
  });
  appendChildBox(gltf, binChunks, state, hingeNode, {
    name: `${doorLabel} Interior Lever Handle`,
    bounds: [leverXMin, leverXMax, +(leverY - 0.013).toFixed(4), +(leverY + 0.013).toFixed(4), -0.056, -0.022],
    materialIdx: hardwareIdx,
  });

  console.log(`  [${doorLabel}] Replaced ${removedLeafParts} solid/frosted parts -> 12 mm frameless glass leaf x[${x0},${x1}] y[${y0},${y1}] + 2 patch hinges + dual-side satin handle`);
}

// Snapshot hashes of untouched out-of-scope doors BEFORE editing
const beforeUntouchedHashes = {};
for (const u of UNTOUCHED_DOORS) {
  beforeUntouchedHashes[u] = sha256Short(fs.readFileSync(path.join(DOORS_DIR, u)));
}

// 1. Update each modular Doctor Room / Doctor Hall door GLB
const touchedAssets = [];
for (const spec of TARGET_DOORS) {
  const fullPath = path.join(DOORS_DIR, spec.file);
  const { gltf, bin } = readGlb(fullPath);
  const hingeNode = gltf.nodes.find((n) => n.name === spec.hingeName);
  if (!hingeNode) throw new Error(`Missing hinge '${spec.hingeName}' in ${spec.file}`);

  const mats = ensureDoorGlassMaterials(gltf);
  const binChunks = [Buffer.from(bin)];
  const state = { binLen: bin.length };

  convertSingleHingeDoor(gltf, binChunks, state, hingeNode, spec.label, mats);

  const outBin = Buffer.concat(binChunks);
  gltf.buffers = gltf.buffers || [{}];
  gltf.buffers[0].byteLength = outBin.length;
  const outBuf = writeGlb(fullPath, gltf, outBin);
  console.log(`  -> Saved ${spec.file} (${outBuf.length} bytes, sha256:${sha256Short(outBuf)})`);

  touchedAssets.push(touchAsset(spec.assetId));
}

// 2. Update monolithic models/Royal Bloom Hospital - Studio.glb (exact same 9 doors only!)
{
  const { gltf, bin } = readGlb(MONO_GLB);
  const mats = ensureDoorGlassMaterials(gltf);
  const binChunks = [Buffer.from(bin)];
  const state = { binLen: bin.length };

  console.log('\n[Royal Bloom Hospital - Studio.glb] Converting ONLY the 9 Doctor Room & Doctor Hall doors...');
  for (const spec of TARGET_DOORS) {
    const matches = gltf.nodes.filter((n) => n.name === spec.hingeName);
    if (matches.length !== 1) throw new Error(`Expected 1 '${spec.hingeName}' in mono GLB, found ${matches.length}`);
    convertSingleHingeDoor(gltf, binChunks, state, matches[0], spec.label, mats);
  }

  const outBin = Buffer.concat(binChunks);
  gltf.buffers = gltf.buffers || [{}];
  gltf.buffers[0].byteLength = outBin.length;
  const outBuf = writeGlb(MONO_GLB, gltf, outBin);
  console.log(`[Royal Bloom Hospital - Studio.glb] Exported (${outBuf.length} bytes, sha256:${sha256Short(outBuf)})`);
}

// 3. Verify untouched out-of-scope doors are BYTE-FOR-BYTE identical
for (const u of UNTOUCHED_DOORS) {
  const afterHash = sha256Short(fs.readFileSync(path.join(DOORS_DIR, u)));
  if (afterHash !== beforeUntouchedHashes[u]) {
    throw new Error(`ERROR: Out-of-scope door ${u} was modified!`);
  }
  console.log(`[PRESERVED UNTOUCHED] ${u} sha256:${afterHash} (exact match)`);
}

// 4. Sync manifest total size & validate scene integrity
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
manifest.stats.totalModularGlbBytes = Object.values(manifest.assets).reduce((s, a) => s + (a.byteSize || 0), 0);
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

const validation = validateScene();
console.log(JSON.stringify({ touchedCount: touchedAssets.length, validation }, null, 2));
if (!validation.ok) process.exit(1);

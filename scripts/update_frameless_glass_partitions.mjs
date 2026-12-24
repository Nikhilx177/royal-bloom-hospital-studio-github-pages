import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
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
    gltf.bufferViews.push({
      buffer: 0,
      byteOffset: state.binLen,
      byteLength: raw.length,
      target,
    });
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

function isRoomGlassPartitionNode(name) {
  return name.startsWith('Room 01 Glass Partition ') || name.startsWith('Room 02 Glass Partition ');
}

// Replace ALL framed Room 01 & Room 02 glass partitions with a completely frameless,
// continuous architectural tempered glass system featuring 2 mm transparent structural
// silicone butt joints and seamless 90° glass-to-glass transom-to-side-wall corners.
function upgradeToFramelessGlassPartitions(filePath, label) {
  const { gltf, bin } = readGlb(filePath);

  // 1. Remove ALL 62 previous framed interior glass partition nodes (including all black frames/tracks/jambs/seams)
  const origRoots = gltf.scenes[0].nodes || [];
  const keptRoots = [];
  let removedFrames = 0;
  let removedTotal = 0;
  for (const ni of origRoots) {
    const nm = gltf.nodes[ni]?.name || '';
    if (isRoomGlassPartitionNode(nm)) {
      removedTotal++;
      if (nm.includes('Frame ')) removedFrames++;
    } else {
      keptRoots.push(ni);
    }
  }
  if (removedTotal !== 62 || removedFrames !== 28) {
    throw new Error(`[${label}] Expected 62 old nodes (28 black frame nodes), found ${removedTotal} (${removedFrames} frame)`);
  }
  gltf.scenes[0].nodes = keptRoots;
  console.log(`[${label}] Removed ${removedTotal} old interior partition nodes (${removedFrames} black aluminium frame nodes eliminated)`);

  // 2. Ensure required glTF PBR glass extensions are declared
  gltf.extensionsUsed = gltf.extensionsUsed || [];
  for (const ext of ['KHR_materials_ior', 'KHR_materials_specular', 'KHR_materials_transmission']) {
    if (!gltf.extensionsUsed.includes(ext)) gltf.extensionsUsed.push(ext);
  }
  gltf.extensionsUsed.sort();

  // 3. Refine premium low-iron clear architectural tempered glass material (reuse existing BLEND Clear glazing slot)
  let clearGlassMatIdx = gltf.materials.findIndex(
    (m) => m.name === 'Clear glazing' && m.alphaMode === 'BLEND',
  );
  const temperedGlassMatDef = {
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
  };
  if (clearGlassMatIdx >= 0) {
    gltf.materials[clearGlassMatIdx] = temperedGlassMatDef;
  } else {
    clearGlassMatIdx = gltf.materials.length;
    gltf.materials.push(temperedGlassMatDef);
  }

  // 4. Add razor-thin transparent structural silicone glazing joint material (contains "glazing" so viewer keeps castShadow=false!)
  let siliconeMatIdx = gltf.materials.findIndex((m) => m.name === 'Clear structural silicone glazing joint');
  const siliconeMatDef = {
    name: 'Clear structural silicone glazing joint',
    pbrMetallicRoughness: {
      baseColorFactor: [0.80, 0.94, 0.93, 0.16],
      metallicFactor: 0.0,
      roughnessFactor: 0.08,
    },
    alphaMode: 'BLEND',
    doubleSided: true,
    extensions: {
      KHR_materials_ior: { ior: 1.46 },
      KHR_materials_specular: { specularFactor: 0.65 },
      KHR_materials_transmission: { transmissionFactor: 0.92 },
    },
  };
  if (siliconeMatIdx >= 0) {
    gltf.materials[siliconeMatIdx] = siliconeMatDef;
  } else {
    siliconeMatIdx = gltf.materials.length;
    gltf.materials.push(siliconeMatDef);
  }

  // 5. Refine existing polished edge tint material to ultra-subtle low-iron beveled polish (if still referenced anywhere)
  const edgeTintIdx = gltf.materials.findIndex((m) => m.name === 'Clear glazing edge tint');
  if (edgeTintIdx >= 0) {
    gltf.materials[edgeTintIdx] = {
      name: 'Clear glazing edge tint',
      pbrMetallicRoughness: {
        baseColorFactor: [0.68, 0.90, 0.88, 0.24],
        metallicFactor: 0.0,
        roughnessFactor: 0.06,
      },
      alphaMode: 'BLEND',
      doubleSided: true,
      extensions: {
        KHR_materials_ior: { ior: 1.52 },
        KHR_materials_specular: { specularFactor: 0.9 },
      },
    };
  }

  const binChunks = [Buffer.from(bin)];
  const state = { binLen: bin.length };

  const H = 3.190;            // Exact full ceiling height (zero top/bottom black tracks!)
  const GLASS_HALF_T = 0.006; // 12 mm premium tempered architectural glass
  const SIL_GAP = 0.002;      // 2 mm ultra-thin transparent structural silicone butt joint
  const SIL_HALF = SIL_GAP / 2;

  let addedGlass = 0;
  let addedJoints = 0;

  function addPane(name, bounds) {
    appendBoxNode(gltf, binChunks, state, { name, bounds, materialIdx: clearGlassMatIdx });
    addedGlass++;
  }
  function addSiliconeJoint(name, bounds) {
    appendBoxNode(gltf, binChunks, state, { name, bounds, materialIdx: siliconeMatIdx });
    addedJoints++;
  }

  // Full-height side-wall glass partition along Z (frameless, butt-jointed with 2 mm silicone)
  function buildFramelessWallAlongZ(prefix, cx, z0, z1, panes = 3) {
    const step = (z1 - z0) / panes;
    for (let i = 0; i < panes; i++) {
      const s0 = +(z0 + i * step + (i === 0 ? 0 : SIL_HALF)).toFixed(4);
      const s1 = +(z0 + (i + 1) * step - (i === panes - 1 ? 0 : SIL_HALF)).toFixed(4);
      addPane(`${prefix} Clear Glass Pane ${i + 1}`, [cx - GLASS_HALF_T, cx + GLASS_HALF_T, 0, H, s0, s1]);
      if (i > 0) {
        const seamZ = +(z0 + i * step).toFixed(4);
        addSiliconeJoint(
          `${prefix} Structural Silicone Joint ${i}`,
          [cx - GLASS_HALF_T, cx + GLASS_HALF_T, 0, H, seamZ - SIL_HALF, seamZ + SIL_HALF],
        );
      }
    }
  }

  // Full-height front glass partition along X (frameless, butt-jointed with 2 mm silicone)
  function buildFramelessWallAlongX(prefix, cz, x0, x1, y0 = 0, y1 = H, panes = 3) {
    const step = (x1 - x0) / panes;
    for (let i = 0; i < panes; i++) {
      const s0 = +(x0 + i * step + (i === 0 ? 0 : SIL_HALF)).toFixed(4);
      const s1 = +(x0 + (i + 1) * step - (i === panes - 1 ? 0 : SIL_HALF)).toFixed(4);
      addPane(`${prefix} Clear Glass Pane ${i + 1}`, [s0, s1, y0, y1, cz - GLASS_HALF_T, cz + GLASS_HALF_T]);
      if (i > 0) {
        const seamX = +(x0 + i * step).toFixed(4);
        addSiliconeJoint(
          `${prefix} Structural Silicone Joint ${i}`,
          [seamX - SIL_HALF, seamX + SIL_HALF, y0, y1, cz - GLASS_HALF_T, cz + GLASS_HALF_T],
        );
      }
    }
  }

  // --- Side-wall full-height frameless partitions (z = [-3.556, -0.115], y = [0, 3.190]) ---
  // Note: extending to -3.556 aligns outer glass faces cleanly into every 90° corner at z = -3.550!
  buildFramelessWallAlongZ('Room 01 Glass Partition Left', 7.745, -3.556, -0.115, 3);
  buildFramelessWallAlongZ('Room 01 Glass Partition Right', 3.850, -3.556, -0.115, 3); // Shared with Room 02 Left
  buildFramelessWallAlongZ('Room 02 Glass Partition Right', -0.050, -3.556, -0.115, 3);

  // --- Front glass partitions (z = -3.550, glass z = [-3.556, -3.544]) ---
  // Room 01 Bottom: meets Room 01 Door Transom at x=4.794 & Room 01 Left side glass at x=7.739
  buildFramelessWallAlongX('Room 01 Glass Partition Bottom', -3.550, 4.794, 7.737, 0, H, 3);
  // Room 01 Door Transom: meets Room 01 Right side glass directly at 90° corner x=3.856 & inline bottom at x=4.794!
  buildFramelessWallAlongX('Room 01 Glass Partition Door Transom', -3.550, 3.858, 4.792, 2.388, H, 1);

  // Room 02 Bottom: meets Room 02 Right side glass at x=-0.044 & Room 02 Door Transom at x=2.904
  buildFramelessWallAlongX('Room 02 Glass Partition Bottom', -3.550, -0.042, 2.903, 0, H, 3);
  // Room 02 Door Transom: meets Room 02 Bottom inline at x=2.904 & shared side glass directly at 90° corner x=3.844!
  buildFramelessWallAlongX('Room 02 Glass Partition Door Transom', -3.550, 2.905, 3.842, 2.388, H, 1);

  // --- Seamless 2 mm transparent structural silicone 90° corner & inline butt joints ---
  // 90° Corner: Room 01 Bottom ↔ Room 01 Left side-wall glass (full height)
  addSiliconeJoint(
    'Room 01 Glass Partition Corner Silicone Joint Left',
    [7.737, 7.739, 0, H, -3.556, -3.544],
  );
  // 90° Corner: Room 01 Door Transom ↔ Room 01 Right side-wall glass (overhead glass junction!)
  addSiliconeJoint(
    'Room 01 Glass Partition Corner Silicone Joint Right Transom',
    [3.856, 3.858, 2.388, H, -3.556, -3.544],
  );
  // Inline butt joint: Room 01 Door Transom ↔ Room 01 Bottom glass
  addSiliconeJoint(
    'Room 01 Glass Partition Transom Silicone Joint Inline',
    [4.792, 4.794, 2.388, H, -3.556, -3.544],
  );
  // 90° Corner: Room 02 Bottom ↔ Room 02 Right side-wall glass (full height)
  addSiliconeJoint(
    'Room 02 Glass Partition Corner Silicone Joint Right',
    [-0.044, -0.042, 0, H, -3.556, -3.544],
  );
  // 90° Corner: Room 02 Door Transom ↔ Shared Room 01/02 side-wall glass (overhead glass junction!)
  addSiliconeJoint(
    'Room 02 Glass Partition Corner Silicone Joint Left Transom',
    [3.842, 3.844, 2.388, H, -3.556, -3.544],
  );
  // Inline butt joint: Room 02 Bottom glass ↔ Room 02 Door Transom
  addSiliconeJoint(
    'Room 02 Glass Partition Transom Silicone Joint Inline',
    [2.903, 2.905, 2.388, H, -3.556, -3.544],
  );

  const outBin = Buffer.concat(binChunks);
  gltf.buffers = gltf.buffers || [{}];
  gltf.buffers[0].byteLength = outBin.length;
  const outBuf = writeGlb(filePath, gltf, outBin);
  console.log(`[${label}] Added ${addedGlass} frameless tempered glass panes + ${addedJoints} transparent 2 mm structural silicone joints (${outBuf.length} bytes, sha256:${sha256Short(outBuf)})`);
}

upgradeToFramelessGlassPartitions(WINDOWS_GLB, 'windows_curtain_wall.glb');
upgradeToFramelessGlassPartitions(MONO_GLB, 'Royal Bloom Hospital - Studio.glb');

// Sync manifest hash, version, byte size & validate scene integrity
const touchedAssets = [touchAsset('windows_curtain_wall')];
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
manifest.stats.totalModularGlbBytes = Object.values(manifest.assets).reduce((s, a) => s + (a.byteSize || 0), 0);
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

const validation = validateScene();
console.log(JSON.stringify({ touchedAssets, validation }, null, 2));
if (!validation.ok) process.exit(1);

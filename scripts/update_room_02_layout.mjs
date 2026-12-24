import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const WALLS_GLB = path.join(ROOT, 'models/construction/walls.glb');
const WALL_PANELS_GLB = path.join(ROOT, 'models/attachments/wall_panels/wall_panels.glb');
const SKIRTING_GLB = path.join(ROOT, 'models/attachments/skirting/skirting.glb');
const WINDOWS_GLB = path.join(ROOT, 'models/attachments/windows/windows_curtain_wall.glb');
const FURNITURE_02_GLB = path.join(ROOT, 'models/attachments/furniture/furniture_room_02.glb');
const MEDICAL_02_GLB = path.join(ROOT, 'models/attachments/medical_equipment/medical_room_02.glb');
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

// --- Rigid Y-axis transform helpers (commutes with uniform scale including [-1,-1,-1]) ---
function qMul(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  const q = [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
  const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return q.map((v) => +(v / len).toFixed(7));
}
function qY(theta) {
  return [0, Math.sin(theta / 2), 0, Math.cos(theta / 2)];
}
function rotYVec([x, y, z], theta) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return [x * c + z * s, y, -x * s + z * c];
}
function applyRigidTransform(node, pivotOld, pivotNew, theta, extraOffset = [0, 0, 0]) {
  const t0 = node.translation ? [...node.translation] : [0, 0, 0];
  const q0 = node.rotation ? [...node.rotation] : [0, 0, 0, 1];
  const rel = [t0[0] - pivotOld[0], t0[1] - pivotOld[1], t0[2] - pivotOld[2]];
  const rot = rotYVec(rel, theta);
  node.translation = [
    +(pivotNew[0] + rot[0] + extraOffset[0]).toFixed(6),
    +(pivotNew[1] + rot[1] + extraOffset[1]).toFixed(6),
    +(pivotNew[2] + rot[2] + extraOffset[2]).toFixed(6),
  ];
  node.rotation = qMul(qY(theta), q0);
}

function removeNamedRoots(gltf, nameSet, label) {
  const removeIdx = new Set();
  const removed = [];
  for (const ni of gltf.scenes[0].nodes || []) {
    const nm = gltf.nodes[ni]?.name || '';
    if (nameSet.has(nm)) {
      removeIdx.add(ni);
      removed.push(nm);
    }
  }
  if (removeIdx.size > 0) {
    gltf.scenes[0].nodes = gltf.scenes[0].nodes.filter((i) => !removeIdx.has(i));
  }
  console.log(`[${label}] Removed ${removed.length} solid-wall nodes:`, removed);
  return removed;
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

// Add Room 02 full-height transparent glass partitions on RIGHT (x = -0.050),
// BOTTOM (z = -3.550, x = [-0.050, 2.866]), and Door 02 transom (x = [2.904, 3.805], y = [2.388, 3.190]).
// NOTE: Room 02 LEFT side (x = 3.850) already has the shared full-height glass partition from Room 01!
function addRoom02GlassPartitions(gltf, origBin, label) {
  gltf.materials = gltf.materials || [];
  gltf.extensionsUsed = gltf.extensionsUsed || [];
  for (const ext of ['KHR_materials_ior', 'KHR_materials_specular', 'KHR_materials_transmission']) {
    if (!gltf.extensionsUsed.includes(ext)) gltf.extensionsUsed.push(ext);
  }
  gltf.extensionsUsed.sort();

  // Reuse the exact Room 01 clear architectural glass & edge tint materials if present
  let clearGlassMatIdx = gltf.materials.findIndex(
    (m) => m.name === 'Clear glazing' && m.alphaMode === 'BLEND',
  );
  if (clearGlassMatIdx < 0) {
    clearGlassMatIdx = gltf.materials.length;
    gltf.materials.push({
      name: 'Clear glazing',
      pbrMetallicRoughness: { baseColorFactor: [0.64, 0.87, 0.84, 0.22], metallicFactor: 0.0, roughnessFactor: 0.05 },
      alphaMode: 'BLEND',
      doubleSided: true,
      extensions: {
        KHR_materials_ior: { ior: 1.52 },
        KHR_materials_specular: { specularFactor: 0.88 },
        KHR_materials_transmission: { transmissionFactor: 0.88 },
      },
    });
  }
  let glassEdgeMatIdx = gltf.materials.findIndex((m) => m.name === 'Clear glazing edge tint');
  if (glassEdgeMatIdx < 0) {
    glassEdgeMatIdx = gltf.materials.length;
    gltf.materials.push({
      name: 'Clear glazing edge tint',
      pbrMetallicRoughness: { baseColorFactor: [0.36, 0.74, 0.72, 0.56], metallicFactor: 0.05, roughnessFactor: 0.08 },
      alphaMode: 'BLEND',
      doubleSided: true,
      extensions: { KHR_materials_ior: { ior: 1.52 }, KHR_materials_specular: { specularFactor: 0.9 } },
    });
  }
  let frameMatIdx = gltf.materials.findIndex((m) => m.name === 'Curtain wall slim charcoal aluminium');
  if (frameMatIdx < 0) {
    frameMatIdx = gltf.materials.length;
    gltf.materials.push({
      name: 'Curtain wall slim charcoal aluminium',
      pbrMetallicRoughness: { baseColorFactor: [0.09, 0.11, 0.12, 1.0], metallicFactor: 0.78, roughnessFactor: 0.30 },
      alphaMode: 'OPAQUE',
      doubleSided: true,
    });
  }

  const binChunks = [Buffer.from(origBin)];
  const state = { binLen: origBin.length };

  const H = 3.19;
  const TRACK_H = 0.038;
  const TRACK_HALF_T = 0.018;
  const GLASS_HALF_T = 0.008;
  const MULL_HALF = 0.014;
  const EDGE_HALF = 0.004;

  let count = 0;
  function add(name, bounds, materialIdx) {
    appendBoxNode(gltf, binChunks, state, { name, bounds, materialIdx });
    count++;
  }

  function buildWallAlongZ(prefix, cx, z0, z1, panes = 3) {
    add(`${prefix} Frame Track Bottom`, [cx - TRACK_HALF_T, cx + TRACK_HALF_T, 0, TRACK_H, z0, z1], frameMatIdx);
    add(`${prefix} Frame Track Top`, [cx - TRACK_HALF_T, cx + TRACK_HALF_T, H - TRACK_H, H, z0, z1], frameMatIdx);
    add(`${prefix} Frame Jamb Start`, [cx - TRACK_HALF_T, cx + TRACK_HALF_T, 0, H, z0, z0 + MULL_HALF * 2], frameMatIdx);
    add(`${prefix} Frame Jamb End`, [cx - TRACK_HALF_T, cx + TRACK_HALF_T, 0, H, z1 - MULL_HALF * 2, z1], frameMatIdx);
    const step = (z1 - z0) / panes;
    for (let i = 0; i < panes; i++) {
      const pz0 = +(z0 + i * step).toFixed(4);
      const pz1 = +(z0 + (i + 1) * step).toFixed(4);
      add(
        `${prefix} Clear Glass Pane ${i + 1}`,
        [cx - GLASS_HALF_T, cx + GLASS_HALF_T, TRACK_H, H - TRACK_H, pz0 + 0.004, pz1 - 0.004],
        clearGlassMatIdx,
      );
      if (i > 0) {
        add(
          `${prefix} Glass Seam Edge ${i}`,
          [cx - GLASS_HALF_T - 0.001, cx + GLASS_HALF_T + 0.001, TRACK_H, H - TRACK_H, pz0 - EDGE_HALF, pz0 + EDGE_HALF],
          glassEdgeMatIdx,
        );
      }
    }
    add(`${prefix} Glass Top Edge Tint`, [cx - GLASS_HALF_T - 0.001, cx + GLASS_HALF_T + 0.001, H - TRACK_H - 0.012, H - TRACK_H, z0, z1], glassEdgeMatIdx);
  }

  function buildWallAlongX(prefix, cz, x0, x1, y0 = 0, y1 = H, panes = 3) {
    add(`${prefix} Frame Track Bottom`, [x0, x1, y0, y0 + TRACK_H, cz - TRACK_HALF_T, cz + TRACK_HALF_T], frameMatIdx);
    add(`${prefix} Frame Track Top`, [x0, x1, y1 - TRACK_H, y1, cz - TRACK_HALF_T, cz + TRACK_HALF_T], frameMatIdx);
    add(`${prefix} Frame Jamb Start`, [x0, x0 + MULL_HALF * 2, y0, y1, cz - TRACK_HALF_T, cz + TRACK_HALF_T], frameMatIdx);
    add(`${prefix} Frame Jamb End`, [x1 - MULL_HALF * 2, x1, y0, y1, cz - TRACK_HALF_T, cz + TRACK_HALF_T], frameMatIdx);
    const step = (x1 - x0) / panes;
    for (let i = 0; i < panes; i++) {
      const px0 = +(x0 + i * step).toFixed(4);
      const px1 = +(x0 + (i + 1) * step).toFixed(4);
      add(
        `${prefix} Clear Glass Pane ${i + 1}`,
        [px0 + 0.004, px1 - 0.004, y0 + TRACK_H, y1 - TRACK_H, cz - GLASS_HALF_T, cz + GLASS_HALF_T],
        clearGlassMatIdx,
      );
      if (i > 0) {
        add(
          `${prefix} Glass Seam Edge ${i}`,
          [px0 - EDGE_HALF, px0 + EDGE_HALF, y0 + TRACK_H, y1 - TRACK_H, cz - GLASS_HALF_T - 0.001, cz + GLASS_HALF_T + 0.001],
          glassEdgeMatIdx,
        );
      }
    }
    add(`${prefix} Glass Top Edge Tint`, [x0, x1, y1 - TRACK_H - 0.012, y1 - TRACK_H, cz - GLASS_HALF_T - 0.001, cz + GLASS_HALF_T + 0.001], glassEdgeMatIdx);
  }

  buildWallAlongZ('Room 02 Glass Partition Right', -0.050, -3.568, -0.115, 3);
  buildWallAlongX('Room 02 Glass Partition Bottom', -3.550, -0.050, 2.866, 0, H, 3);
  buildWallAlongX('Room 02 Glass Partition Door Transom', -3.550, 2.904, 3.805, 2.388, H, 1);

  const outBin = Buffer.concat(binChunks);
  gltf.buffers = gltf.buffers || [{}];
  gltf.buffers[0].byteLength = outBin.length;
  console.log(`[${label}] Added ${count} Room 02 glass partition & slim frame nodes`);
  return outBin;
}

// Add short privacy nook partition walls framing the bottom-right washbasin nook
// while keeping the full-height bottom glass partition clearly visible above y=1.25 m!
function addRoom02WashbasinNookWalls(gltf, origBin, label) {
  let wallMatIdx = gltf.materials.findIndex((m) =>
    (m.name || '').toLowerCase().includes('warm ivory washable plaster'),
  );
  if (wallMatIdx < 0) {
    wallMatIdx = gltf.materials.length;
    gltf.materials.push({
      name: 'Warm ivory washable plaster',
      pbrMetallicRoughness: { baseColorFactor: [0.95, 0.94, 0.91, 1.0], metallicFactor: 0.0, roughnessFactor: 0.80 },
      alphaMode: 'OPAQUE',
      doubleSided: true,
    });
  }
  const binChunks = [Buffer.from(origBin)];
  const state = { binLen: origBin.length };

  // Short left side wing separating washbasin nook from examination couch
  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 02 Washbasin Nook Side Partition',
    bounds: [0.64, 0.72, 0, 1.25, -3.532, -2.84],
    materialIdx: wallMatIdx,
  });
  // Short low backing panel behind the vanity/plumbing (leaves upper glass transparent!)
  appendBoxNode(gltf, binChunks, state, {
    name: 'Room 02 Washbasin Nook Back Panel',
    bounds: [-0.032, 0.72, 0, 1.25, -3.532, -3.475],
    materialIdx: wallMatIdx,
  });

  const outBin = Buffer.concat(binChunks);
  gltf.buffers[0].byteLength = outBin.length;
  console.log(`[${label}] Added 2 Room 02 washbasin nook short partition walls`);
  return outBin;
}

const WALLS_TO_REMOVE = new Set([
  'Doctor2 east',
  'Doctor2 front',
  'Wall above door frame - Doctor 2',
]);
const PANELS_TO_REMOVE = new Set([
  'Sage cleanable wall cladding.002',
  'Sage cleanable wall cladding.006',
]);
const SKIRTING_TO_REMOVE = new Set([
  'Coved graphite skirting.002',
  'Coved graphite skirting.006',
  'Fine brass dado reveal.002',
  'Fine brass dado reveal.006',
]);

// =============================================================================
// ROOM 02 EXACT FURNITURE PLACEMENT (3800 mm × 3400 mm)
//   Floorplan view: +X LEFT, -X RIGHT, +Z TOP, -Z BOTTOM
//   TOP solid wall inner face:       z = -0.115 (splashback -0.173)
//   LEFT glass partition inner:      x =  3.832 (shared with Room 01)
//   RIGHT glass partition inner:     x = -0.032 (centerline -0.050)
//   BOTTOM glass partition inner:    z = -3.532 (centerline -3.550)
//   BOTTOM-LEFT Door 02 opening:     x = [2.904, 3.804], z = -3.550 (90° arc clear: x>2.86, z<-2.62)
// =============================================================================

const DESK_OLD_PIVOT = [1.9, 0, -1.26];
const DESK_NEW_PIVOT = [1.62, 0, -1.085]; // Upper-right vertical desk: x=[1.23, 2.01], z=[-1.85, -0.32]
const DESK_ROT = -Math.PI / 2; // -90°: doctor side (+Z orig) -> -X (RIGHT), visitor side (-Z orig) -> +X (LEFT)

const DOCTOR_CHAIR_OLD = [1.9, 0, -0.48];
const DOCTOR_CHAIR_NEW = [0.84, 0, -1.085]; // Right of desk, facing LEFT (+X)

const VISITOR_CHAIR_1_OLD = [2.3, 0.008, -1.99];
const VISITOR_CHAIR_1_NEW = [2.38, 0.008, -0.78]; // Upper visitor chair left of desk, facing RIGHT (-X)

const VISITOR_CHAIR_2_OLD = [1.5, 0.008, -1.99];
const VISITOR_CHAIR_2_NEW = [2.38, 0.008, -1.48]; // Lower visitor chair left of desk, facing RIGHT (-X)

const COUCH_OLD_PIVOT = [1.9, 0, -2.96];
const COUCH_NEW_PIVOT = [1.86, 0, -3.14]; // Bottom-centre horizontal: x=[0.955, 2.70], z=[-3.45, -2.83]
const COUCH_ROT = 0; // Backrest/head already on RIGHT (-X), foot on LEFT (+X), step facing +Z (room)!

const BASIN_OLD_PIVOT = [0.31, 0, -3.25];
const BASIN_NEW_PIVOT = [0.31, 0, -3.18]; // Bottom-right recessed nook flush against short back panel (z=-3.475)
const BASIN_ROT = 0; // Faucet/mirror at back (-Z), spout pointing +Z (into room standing zone!)

const DESK_NODES = new Set([
  'Consultation desk.001',
  'Desk modesty panel.001',
  'Desk support.001',
  'Drawer pedestal.001',
  'Drawer pull.003',
  'Drawer pull.004',
  'Drawer pull.005',
  'Computer monitor.003',
  'Monitor base.003',
  'Monitor support.003',
  'Keyboard.003',
  'Mouse.003',
  'Consultation sealed fine desk ribs',
  ...Array.from({ length: 17 }, (_, i) => `Consultation sealed fine desk ribs.${String(1 + i).padStart(3, '0')}`),
]);

const DESK_PROP_OFFSETS = {
  'Computer monitor.003': [0.28, 0, 0],
  'Monitor base.003': [0.28, 0, 0],
  'Monitor support.003': [0.28, 0, 0],
  'Keyboard.003': [-0.42, 0, 0],
  'Mouse.003': [-0.42, 0, 0],
};

const COUCH_NODES = new Set([
  'Adjustable examination backrest.001',
  'Anti-slip examination step.001',
  'Clean disposable head sheet.001',
  'Clinical examination steel frame.001',
  'Examination couch lower frame.001',
  'Sage examination cushion.001',
]);

const BASIN_NODES = new Set([
  'Basin bowl.001',
  'Faucet spout.001',
  'Faucet stem.001',
  'Handwash basin vanity.001',
  'Solid-surface basin top.001',
]);

const BASIN_WALL_MOUNT_NODES = {
  'Polished wall mirror.001': { extra: [0, 0, -0.02] }, // Mount flush on nook back panel (-3.475)
  'Clinical hygiene dispenser': { target: [0.31, 1.15, -3.42], rot: 0 },
  'Clinical paper towel dispenser': { target: [0.588, 1.08, -3.05], rot: -Math.PI / 2 },
};

function transformRoom02FurnitureAndMedical(gltf, label) {
  const touched = [];
  const rootSet = new Set(gltf.scenes[0].nodes || []);
  for (const ni of rootSet) {
    const node = gltf.nodes[ni];
    const name = node.name || '';
    if (DESK_NODES.has(name)) {
      applyRigidTransform(node, DESK_OLD_PIVOT, DESK_NEW_PIVOT, DESK_ROT, DESK_PROP_OFFSETS[name] || [0, 0, 0]);
      touched.push(name);
    } else if (name === 'Staff ergonomic task chair 112') {
      applyRigidTransform(node, DOCTOR_CHAIR_OLD, DOCTOR_CHAIR_NEW, -Math.PI / 2);
      touched.push(name);
    } else if (name === 'Consultation visitor | clinical guest chair.002') {
      applyRigidTransform(node, VISITOR_CHAIR_1_OLD, VISITOR_CHAIR_1_NEW, -Math.PI / 2);
      touched.push(name);
    } else if (name === 'Consultation visitor | clinical guest chair.003') {
      applyRigidTransform(node, VISITOR_CHAIR_2_OLD, VISITOR_CHAIR_2_NEW, -Math.PI / 2);
      touched.push(name);
    } else if (COUCH_NODES.has(name)) {
      applyRigidTransform(node, COUCH_OLD_PIVOT, COUCH_NEW_PIVOT, COUCH_ROT);
      touched.push(name);
    } else if (BASIN_NODES.has(name)) {
      applyRigidTransform(node, BASIN_OLD_PIVOT, BASIN_NEW_PIVOT, BASIN_ROT);
      touched.push(name);
    } else if (BASIN_WALL_MOUNT_NODES[name]) {
      const spec = BASIN_WALL_MOUNT_NODES[name];
      if (spec.target) {
        node.translation = [...spec.target];
        const q0 = node.rotation ? [...node.rotation] : [0, 0, 0, 1];
        node.rotation = qMul(qY(spec.rot), q0);
      } else {
        applyRigidTransform(node, BASIN_OLD_PIVOT, BASIN_NEW_PIVOT, BASIN_ROT, spec.extra || [0, 0, 0]);
      }
      touched.push(name);
    }
  }
  console.log(`[${label}] Transformed ${touched.length} Room 02 furniture/medical nodes`);
  return touched;
}

// 1. walls.glb: remove solid walls on Room 02 RIGHT, BOTTOM & Door 02 header; add short washbasin nook walls
{
  const { gltf, bin } = readGlb(WALLS_GLB);
  const removed = removeNamedRoots(gltf, WALLS_TO_REMOVE, 'walls.glb');
  if (removed.length !== 3) throw new Error(`Expected 3 wall nodes removed in walls.glb, got ${removed.length}`);
  const outBin = addRoom02WashbasinNookWalls(gltf, bin, 'walls.glb');
  writeGlb(WALLS_GLB, gltf, outBin);
}

// 2. wall_panels.glb: remove sage lower wall cladding on Room 02's RIGHT and BOTTOM glass sides
{
  const { gltf, bin } = readGlb(WALL_PANELS_GLB);
  const removed = removeNamedRoots(gltf, PANELS_TO_REMOVE, 'wall_panels.glb');
  if (removed.length !== 2) throw new Error(`Expected 2 panel nodes removed in wall_panels.glb, got ${removed.length}`);
  writeGlb(WALL_PANELS_GLB, gltf, bin);
}

// 3. skirting.glb: remove coved skirting & brass dado reveals on Room 02's RIGHT and BOTTOM glass sides
{
  const { gltf, bin } = readGlb(SKIRTING_GLB);
  const removed = removeNamedRoots(gltf, SKIRTING_TO_REMOVE, 'skirting.glb');
  if (removed.length !== 4) throw new Error(`Expected 4 skirting/dado nodes removed in skirting.glb, got ${removed.length}`);
  writeGlb(SKIRTING_GLB, gltf, bin);
}

// 4. windows_curtain_wall.glb: add Room 02 RIGHT, BOTTOM & Door 02 transom full-height transparent glass partitions
{
  const { gltf, bin } = readGlb(WINDOWS_GLB);
  const outBin = addRoom02GlassPartitions(gltf, bin, 'windows_curtain_wall.glb');
  writeGlb(WINDOWS_GLB, gltf, outBin);
}

// 5. furniture_room_02.glb: update desk, doctor chair, 2 vertical visitor chairs
{
  const { gltf, bin } = readGlb(FURNITURE_02_GLB);
  const touched = transformRoom02FurnitureAndMedical(gltf, 'furniture_room_02.glb');
  if (touched.length !== 33) throw new Error(`Expected 33 furniture nodes in furniture_room_02.glb, got ${touched.length}`);
  writeGlb(FURNITURE_02_GLB, gltf, bin);
}

// 6. medical_room_02.glb: update couch & washbasin (keep top-wall splashback untouched!)
{
  const { gltf, bin } = readGlb(MEDICAL_02_GLB);
  const touched = transformRoom02FurnitureAndMedical(gltf, 'medical_room_02.glb');
  if (touched.length !== 14) throw new Error(`Expected 14 medical nodes in medical_room_02.glb, got ${touched.length}`);
  writeGlb(MEDICAL_02_GLB, gltf, bin);
}

// 7. Monolithic models/Royal Bloom Hospital - Studio.glb: apply ALL exact same Room 02 edits directly!
{
  const { gltf, bin } = readGlb(MONO_GLB);
  const removedAll = removeNamedRoots(
    gltf,
    new Set([...WALLS_TO_REMOVE, ...PANELS_TO_REMOVE, ...SKIRTING_TO_REMOVE]),
    'Royal Bloom Hospital - Studio.glb',
  );
  if (removedAll.length !== 9) throw new Error(`Expected 9 wall/panel/skirting nodes removed in mono GLB, got ${removedAll.length}`);
  const touched = transformRoom02FurnitureAndMedical(gltf, 'Royal Bloom Hospital - Studio.glb');
  if (touched.length !== 47) throw new Error(`Expected 47 Room 02 furniture/medical nodes in mono GLB, got ${touched.length}`);
  const binWithGlass = addRoom02GlassPartitions(gltf, bin, 'Royal Bloom Hospital - Studio.glb');
  const outBin = addRoom02WashbasinNookWalls(gltf, binWithGlass, 'Royal Bloom Hospital - Studio.glb');
  const outBuf = writeGlb(MONO_GLB, gltf, outBin);
  console.log(`[Royal Bloom Hospital - Studio.glb] Exported valid GLB (${outBuf.length} bytes, sha256:${sha256Short(outBuf)})`);
}

// 8. Sync manifest hashes, versions, byte sizes & validate scene integrity
const touchedAssets = [
  touchAsset('construction_walls'),
  touchAsset('wall_panels'),
  touchAsset('skirting'),
  touchAsset('windows_curtain_wall'),
  touchAsset('furniture_room_02'),
  touchAsset('medical_room_02'),
];
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
manifest.stats.totalModularGlbBytes = Object.values(manifest.assets).reduce((s, a) => s + (a.byteSize || 0), 0);
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

const validation = validateScene();
console.log(JSON.stringify({ touchedAssets, validation }, null, 2));
if (!validation.ok) process.exit(1);

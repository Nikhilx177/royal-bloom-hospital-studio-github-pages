import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const FURNITURE_04_GLB = path.join(ROOT, 'models/attachments/furniture/furniture_room_04.glb');
const MEDICAL_04_GLB = path.join(ROOT, 'models/attachments/medical_equipment/medical_room_04.glb');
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

// =============================================================================
// DOCTOR ROOM 04 EXACT FURNITURE PLACEMENT (4400 mm × 3000 mm)
//   Floorplan view: +X LEFT, -X RIGHT, +Z TOP, -Z BOTTOM
//   Walls (preserved untouched):
//     LEFT wall inner face (skirting):   x = 12.190
//     RIGHT wall inner face (skirting):  x =  7.800
//     TOP wall inner face (skirting):    z = -5.108
//     BOTTOM wall inner face (skirting): z = -8.088
//   TOP-RIGHT Door 04 opening: x = 7.745, z = [-6.00, -5.10]
//     90° inward swing clear zone: x ∈ [7.80, 8.70], z ∈ [-6.02, -5.10]
// =============================================================================

const DESK_OLD_PIVOT = [9.9945, 0, -6.1735];
const DESK_NEW_PIVOT = [10.72, 0, -7.24]; // Left-centre vertical: x=[10.33, 11.11], z=[-8.005, -6.475]
const DESK_ROT = Math.PI / 2; // +90°: doctor knee-hole (+Z orig) -> +X (LEFT), modesty panel (-Z orig) -> -X (RIGHT)

const DOCTOR_CHAIR_OLD = [9.9945, 0, -5.5266];
const DOCTOR_CHAIR_NEW = [11.52, 0, -7.12]; // Left of desk, facing RIGHT (-X)

const VISITOR_CHAIR_1_OLD = [10.3945, 0.008, -6.779];
const VISITOR_CHAIR_1_NEW = [9.95, 0.008, -6.88]; // Upper visitor chair right of desk, facing LEFT (+X)

const VISITOR_CHAIR_2_OLD = [9.5945, 0.008, -6.779];
const VISITOR_CHAIR_2_NEW = [9.95, 0.008, -7.58]; // Lower visitor chair right of desk, facing LEFT (+X)

const COUCH_OLD_PIVOT = [9.9945, 0, -7.5835];
const COUCH_NEW_PIVOT = [8.18, 0, -7.12]; // Right side vertical: x=[7.87, 8.49], z=[-7.96, -6.215] (clears Door 04 swing -6.02!)
const COUCH_ROT = -Math.PI / 2; // -90°: head/backrest (+X orig) -> +Z (TOP), foot -> -Z (BOTTOM)

// Step placed alongside room-facing (+X) side of examination couch
const STEP_OLD = [9.9445, 0.2, -7.1771];
const STEP_NEW = [8.66, 0.2, -7.12]; // x=[8.505, 8.815], z=[-7.33, -6.91]

const BASIN_OLD_PIVOT = [11.5845, 0, -7.8241];
const BASIN_NEW_PIVOT = [11.895, 0, -5.48]; // Top-left corner: vanity/top flush against LEFT wall x=12.19
const BASIN_ROT = -Math.PI / 2; // -90°: back (-Z orig) -> +X (LEFT wall), faucet spout -> -X (RIGHT into room)

const DESK_NODES = new Set([
  'Expanded Consultation desk.001',
  'Expanded Desk modesty panel.001',
  'Expanded Desk support.001',
  'Expanded Drawer pedestal.001',
  'Expanded Drawer pull.003',
  'Expanded Drawer pull.004',
  'Expanded Drawer pull.005',
  'Expanded Computer monitor.001',
  'Expanded Monitor base.001',
  'Expanded Monitor support.001',
  'Expanded Keyboard.001',
  'Expanded Mouse.001',
]);

const COUCH_NODES = new Set([
  'Expanded Adjustable examination backrest.001',
  'Expanded Clean disposable head sheet.001',
  'Expanded Clinical examination steel frame.001',
  'Expanded Examination couch lower frame.001',
  'Expanded Sage examination cushion.001',
]);

const BASIN_NODES = new Set([
  'Expanded Basin bowl.001',
  'Expanded Faucet spout.001',
  'Expanded Faucet stem.001',
  'Expanded Handwash basin vanity.001',
  'Expanded Solid-surface basin top.001',
]);

// Swap monitor (visitor side) and keyboard/mouse (doctor side) to match Room 02 ergonomic layout
const DESK_PROP_OFFSETS = {
  'Expanded Computer monitor.001': [-0.30, 0, 0],
  'Expanded Monitor base.001': [-0.30, 0, 0],
  'Expanded Monitor support.001': [-0.30, 0, 0],
  'Expanded Keyboard.001': [0.34, 0, 0],
  'Expanded Mouse.001': [0.34, 0, 0],
};

// Flush wall offsets on LEFT wall (x=12.19) after BASIN_ROT = -π/2, zero mirror overlap
const BASIN_WALL_MOUNT_EXTRAS = {
  'Expanded Polished wall mirror.001': [0.088, 0, 0],
  'Expanded Clinical hygiene dispenser.002': [0.055, -0.11, -0.40],
  'Expanded Clinical paper towel dispenser.002': [0.058, 0, -0.14],
};

function transformRoom04FurnitureAndMedical(gltf, label) {
  const touched = [];
  const rootSet = new Set(gltf.scenes[0].nodes || []);
  for (const ni of rootSet) {
    const node = gltf.nodes[ni];
    const name = node.name || '';
    if (DESK_NODES.has(name)) {
      applyRigidTransform(node, DESK_OLD_PIVOT, DESK_NEW_PIVOT, DESK_ROT, DESK_PROP_OFFSETS[name] || [0, 0, 0]);
      touched.push(name);
    } else if (name === 'Expanded Staff ergonomic task chair 111.001') {
      applyRigidTransform(node, DOCTOR_CHAIR_OLD, DOCTOR_CHAIR_NEW, Math.PI / 2);
      touched.push(name);
    } else if (name === 'Expanded Consultation visitor | clinical guest chair.002') {
      applyRigidTransform(node, VISITOR_CHAIR_1_OLD, VISITOR_CHAIR_1_NEW, Math.PI / 2);
      touched.push(name);
    } else if (name === 'Expanded Consultation visitor | clinical guest chair.003') {
      applyRigidTransform(node, VISITOR_CHAIR_2_OLD, VISITOR_CHAIR_2_NEW, Math.PI / 2);
      touched.push(name);
    } else if (COUCH_NODES.has(name)) {
      applyRigidTransform(node, COUCH_OLD_PIVOT, COUCH_NEW_PIVOT, COUCH_ROT);
      touched.push(name);
    } else if (name === 'Expanded Anti-slip examination step.001') {
      applyRigidTransform(node, STEP_OLD, STEP_NEW, COUCH_ROT);
      touched.push(name);
    } else if (BASIN_NODES.has(name)) {
      applyRigidTransform(node, BASIN_OLD_PIVOT, BASIN_NEW_PIVOT, BASIN_ROT);
      touched.push(name);
    } else if (BASIN_WALL_MOUNT_EXTRAS[name]) {
      applyRigidTransform(node, BASIN_OLD_PIVOT, BASIN_NEW_PIVOT, BASIN_ROT, BASIN_WALL_MOUNT_EXTRAS[name]);
      touched.push(name);
    }
  }
  console.log(`[${label}] Transformed ${touched.length} Room 04 furniture/medical nodes`);
  return touched;
}

// 1. Update modular furniture_room_04.glb (15 roots: desk, doctor chair, 2 visitor chairs, monitor/kb/mouse)
{
  const { gltf, bin } = readGlb(FURNITURE_04_GLB);
  const touched = transformRoom04FurnitureAndMedical(gltf, 'furniture_room_04.glb');
  if (touched.length !== 15) throw new Error(`Expected 15 furniture nodes in furniture_room_04.glb, got ${touched.length}`);
  writeGlb(FURNITURE_04_GLB, gltf, bin);
}

// 2. Update modular medical_room_04.glb (14 roots: couch, step, washbasin & wall mounts; keeps top-wall splashback untouched)
{
  const { gltf, bin } = readGlb(MEDICAL_04_GLB);
  const touched = transformRoom04FurnitureAndMedical(gltf, 'medical_room_04.glb');
  if (touched.length !== 14) throw new Error(`Expected 14 medical nodes in medical_room_04.glb, got ${touched.length}`);
  writeGlb(MEDICAL_04_GLB, gltf, bin);
}

// 3. Apply exact same Room 04 edits directly in monolithic models/Royal Bloom Hospital - Studio.glb
{
  const { gltf, bin } = readGlb(MONO_GLB);
  const touched = transformRoom04FurnitureAndMedical(gltf, 'Royal Bloom Hospital - Studio.glb');
  if (touched.length !== 29) throw new Error(`Expected 29 Room 04 furniture/medical nodes in mono GLB, got ${touched.length}`);
  const outBuf = writeGlb(MONO_GLB, gltf, bin);
  console.log(`[Royal Bloom Hospital - Studio.glb] Exported valid GLB (${outBuf.length} bytes, sha256:${sha256Short(outBuf)})`);
}

// 4. Sync manifest hashes, versions, byte sizes & validate scene integrity
const touchedAssets = [
  touchAsset('furniture_room_04'),
  touchAsset('medical_room_04'),
];
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
manifest.stats.totalModularGlbBytes = Object.values(manifest.assets).reduce((s, a) => s + (a.byteSize || 0), 0);
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

const validation = validateScene();
console.log(JSON.stringify({ touchedAssets, validation }, null, 2));
if (!validation.ok) process.exit(1);

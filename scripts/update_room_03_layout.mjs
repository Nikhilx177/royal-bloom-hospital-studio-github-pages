import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const FURNITURE_03_GLB = path.join(ROOT, 'models/attachments/furniture/furniture_room_03.glb');
const MEDICAL_03_GLB = path.join(ROOT, 'models/attachments/medical_equipment/medical_room_03.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// --- GLB binary reader / lossless writer (preserves Draco, WebP, extensions, hierarchy) ---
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

// --- Exact quaternion & rigid Y-axis similarity transform math ---
// Right-handed glTF Y-up:
//   q = [x, y, z, w]
//   qY(theta) = [0, sin(theta/2), 0, cos(theta/2)]
//   For uniform scale (including [-1,-1,-1]), R_y(theta) commutes with S, so:
//     t_new = pivotNew + R_y(theta) * (t_orig - pivotOld)
//     q_new = qY(theta) * q_orig
//     s_new = s_orig (unchanged, zero skew, zero normal flips)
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
  // Matches right-handed Y rotation: (x cos + z sin, y, -x sin + z cos)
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

// Compute world-space AABB for verification
function localBox(g, mi) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const pr of g.meshes[mi].primitives || []) {
    const a = g.accessors[pr.attributes?.POSITION];
    if (a?.min && a?.max) {
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], a.min[i]);
        max[i] = Math.max(max[i], a.max[i]);
      }
    }
  }
  return { min, max };
}
function qToM([x, y, z, w]) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
    0, 0, 0, 1,
  ];
}
function mulM(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    }
  }
  return o;
}
function trsM(n) {
  if (n.matrix) return n.matrix;
  const [tx, ty, tz] = n.translation || [0, 0, 0];
  const [sx, sy, sz] = n.scale || [1, 1, 1];
  const r = qToM(n.rotation || [0, 0, 0, 1]);
  return [
    r[0] * sx, r[1] * sx, r[2] * sx, 0,
    r[4] * sy, r[5] * sy, r[6] * sy, 0,
    r[8] * sz, r[9] * sz, r[10] * sz, 0,
    tx, ty, tz, 1,
  ];
}
function xform(m, [x, y, z]) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}
function subtreeBounds(g, ni, pm) {
  const n = g.nodes[ni];
  const m = mulM(pm, trsM(n));
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  if (n.mesh !== undefined) {
    const lb = localBox(g, n.mesh);
    for (const x of [lb.min[0], lb.max[0]]) {
      for (const y of [lb.min[1], lb.max[1]]) {
        for (const z of [lb.min[2], lb.max[2]]) {
          const p = xform(m, [x, y, z]);
          for (let i = 0; i < 3; i++) {
            min[i] = Math.min(min[i], p[i]);
            max[i] = Math.max(max[i], p[i]);
          }
        }
      }
    }
  }
  for (const c of n.children || []) {
    const cb = subtreeBounds(g, c, m);
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], cb.min[i]);
      max[i] = Math.max(max[i], cb.max[i]);
    }
  }
  return { min: min.map((v) => +v.toFixed(3)), max: max.map((v) => +v.toFixed(3)) };
}

// =============================================================================
// ROOM 03 EXACT INTERIOR COORDINATES (Floorplan view: +X Left, -X Right, +Z Top, -Z Bottom)
//   Left wall inner face (skirting):   x = 12.190
//   Right wall inner face (dado/wall): x =  7.824  (Door 03 at z = [-4.485, -3.600], open inward to x = 8.630)
//   Top wall inner face (skirting):    z = -0.125
//   Bottom wall inner face (skirting): z = -4.998
//   Clear dimensions: 4.366 m (X) × 4.873 m (Z)  [wall-to-wall 4395 × 4893 mm ≈ 4400 × 4900 mm]
// =============================================================================

const DESK_OLD_PIVOT = [9.9945, 0, -1.385];
const DESK_NEW_PIVOT = [10.38, 0, -2.98]; // Centre-left vertical desk: x=[9.99, 10.77], z=[-3.745, -2.215]
const DESK_ROT = Math.PI / 2; // +90°: doctor side (+Z orig) -> +X (LEFT), visitor side (-Z orig) -> -X (RIGHT)

const DOCTOR_CHAIR_OLD = [9.9945, 0, -0.605];
const DOCTOR_CHAIR_NEW = [11.16, 0, -2.98]; // Left side of desk, facing RIGHT (-X) toward desk

const VISITOR_CHAIR_1_OLD = [10.3945, 0.008, -2.115];
const VISITOR_CHAIR_1_NEW = [9.62, 0.008, -2.62]; // Upper visitor chair on right side, facing LEFT (+X)

const VISITOR_CHAIR_2_OLD = [9.5945, 0.008, -2.115];
const VISITOR_CHAIR_2_NEW = [9.62, 0.008, -3.32]; // Lower visitor chair on right side, facing LEFT (+X)

const COUCH_OLD_PIVOT = [9.9945, 0, -3.085];
const COUCH_NEW_PIVOT = [11.80, 0, -1.21]; // Top-left vertical along left wall: x=[11.49, 12.11], z=[-2.05, -0.305]
const COUCH_ROT = -Math.PI / 2; // -90°: head/backrest (+X orig) -> +Z (TOP wall), step (+Z orig) -> -X (into room)

const BASIN_OLD_PIVOT = [11.5845, 0, -3.375];
const BASIN_NEW_PIVOT = [11.895, 0, -4.64]; // Bottom-left corner flush against left wall (x=12.19)
const BASIN_ROT = -Math.PI / 2; // -90°: back (-Z orig: mirror, faucet stem) -> +X (LEFT wall), spout -> -X (RIGHT)

const DESK_NODES = new Set([
  'Expanded Consultation desk',
  'Expanded Desk modesty panel',
  'Expanded Desk support',
  'Expanded Drawer pedestal',
  'Expanded Drawer pull',
  'Expanded Drawer pull.001',
  'Expanded Drawer pull.002',
  'Expanded Computer monitor.002',
  'Expanded Monitor base.002',
  'Expanded Monitor support.002',
  'Expanded Keyboard.002',
  'Expanded Mouse.002',
]);

// Ergonomic desk prop adjustments after R_y(+90°) so keyboard/mouse sit on the Doctor (left/+X)
// side and monitor sits toward the Visitor (right/-X) side facing the Doctor.
const DESK_PROP_OFFSETS = {
  'Expanded Computer monitor.002': [-0.28, 0, 0],
  'Expanded Monitor base.002': [-0.28, 0, 0],
  'Expanded Monitor support.002': [-0.28, 0, 0],
  'Expanded Keyboard.002': [0.42, 0, 0],
  'Expanded Mouse.002': [0.42, 0, 0],
};

const COUCH_NODES = new Set([
  'Expanded Adjustable examination backrest',
  'Expanded Anti-slip examination step',
  'Expanded Clean disposable head sheet',
  'Expanded Clinical examination steel frame',
  'Expanded Examination couch lower frame',
  'Expanded Sage examination cushion',
]);

const BASIN_NODES = new Set([
  'Expanded Basin bowl',
  'Expanded Faucet spout',
  'Expanded Faucet stem',
  'Expanded Handwash basin vanity',
  'Expanded Solid-surface basin top',
]);

const BASIN_WALL_MOUNT_NODES = {
  // Mirror mounted flush on left wall (x = 12.19 -> mirror center x = 12.165, back at 12.178)
  'Expanded Polished wall mirror': { extra: [0.025, 0, 0] },
  // Hygiene & paper towel dispensers mounted cleanly on the left wall beside the mirror (no overlap, no bottom wall clipping)
  'Expanded Clinical hygiene dispenser.001': { target: [12.135, 1.28, -4.17], rot: -Math.PI / 2 },
  'Expanded Clinical paper towel dispenser.001': { target: [12.138, 1.54, -4.17], rot: -Math.PI / 2 },
};

function transformRoom03Nodes(gltf, label) {
  const touched = [];
  const sceneRootSet = new Set(gltf.scenes[0].nodes || []);
  for (const ni of sceneRootSet) {
    const node = gltf.nodes[ni];
    const name = node.name || '';

    if (DESK_NODES.has(name)) {
      const extra = DESK_PROP_OFFSETS[name] || [0, 0, 0];
      applyRigidTransform(node, DESK_OLD_PIVOT, DESK_NEW_PIVOT, DESK_ROT, extra);
      touched.push(name);
    } else if (name === 'Expanded Staff ergonomic task chair 111') {
      applyRigidTransform(node, DOCTOR_CHAIR_OLD, DOCTOR_CHAIR_NEW, Math.PI / 2);
      touched.push(name);
    } else if (name === 'Expanded Consultation visitor | clinical guest chair') {
      applyRigidTransform(node, VISITOR_CHAIR_1_OLD, VISITOR_CHAIR_1_NEW, Math.PI / 2);
      touched.push(name);
    } else if (name === 'Expanded Consultation visitor | clinical guest chair.001') {
      applyRigidTransform(node, VISITOR_CHAIR_2_OLD, VISITOR_CHAIR_2_NEW, Math.PI / 2);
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
  console.log(`[${label}] Updated ${touched.length} Room 03 interior nodes`);
  return touched;
}

// 1. Update modular furniture_room_03.glb (preserve exact hierarchy & materials)
{
  const { gltf, bin } = readGlb(FURNITURE_03_GLB);
  const touched = transformRoom03Nodes(gltf, 'furniture_room_03.glb');
  if (touched.length !== 15) {
    throw new Error(`Expected 15 furniture nodes in furniture_room_03.glb, got ${touched.length}`);
  }
  writeGlb(FURNITURE_03_GLB, gltf, bin);
}

// 2. Update modular medical_room_03.glb (preserve clinical splashback & exact hierarchy)
{
  const { gltf, bin } = readGlb(MEDICAL_03_GLB);
  const touched = transformRoom03Nodes(gltf, 'medical_room_03.glb');
  if (touched.length !== 14) {
    throw new Error(`Expected 14 medical nodes in medical_room_03.glb, got ${touched.length}`);
  }
  writeGlb(MEDICAL_03_GLB, gltf, bin);
}

// 3. Update monolithic models/Royal Bloom Hospital - Studio.glb directly (same exact transforms)
{
  const { gltf, bin } = readGlb(MONO_GLB);
  const touched = transformRoom03Nodes(gltf, 'Royal Bloom Hospital - Studio.glb');
  if (touched.length !== 29) {
    throw new Error(`Expected 29 Room 03 nodes in monolithic GLB, got ${touched.length}`);
  }
  const outBuf = writeGlb(MONO_GLB, gltf, bin);
  console.log(`[Royal Bloom Hospital - Studio.glb] Exported valid GLB (${outBuf.length} bytes, sha256:${sha256Short(outBuf)})`);
}

// 4. Touch modular manifest assets & refresh totalModularGlbBytes
const tFurn = touchAsset('furniture_room_03');
const tMed = touchAsset('medical_room_03');
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
manifest.stats.totalModularGlbBytes = Object.values(manifest.assets).reduce((s, a) => s + (a.byteSize || 0), 0);
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

// 5. Verify world-space bounds & clearances for every updated Room 03 item
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const report = { furniture: {}, medical: {} };
for (const [key, glbPath] of [['furniture', FURNITURE_03_GLB], ['medical', MEDICAL_03_GLB]]) {
  const { gltf } = readGlb(glbPath);
  for (const ni of gltf.scenes[0].nodes) {
    report[key][gltf.nodes[ni].name] = subtreeBounds(gltf, ni, I);
  }
}

const validation = validateScene();
console.log(JSON.stringify({ tFurn, tMed, validation, report }, null, 2));
if (!validation.ok) process.exit(1);

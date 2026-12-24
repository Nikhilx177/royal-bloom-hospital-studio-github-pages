import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const FURNITURE_LOUNGE_GLB = path.join(ROOT, 'models/attachments/furniture/furniture_lounge.glb');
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

// --- Rigid Y-axis transform helpers ---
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
function applyRigidTransform(node, pivotOld, pivotNew, theta) {
  const t0 = node.translation ? [...node.translation] : [0, 0, 0];
  const q0 = node.rotation ? [...node.rotation] : [0, 0, 0, 1];
  const rel = [t0[0] - pivotOld[0], t0[1] - pivotOld[1], t0[2] - pivotOld[2]];
  const rot = rotYVec(rel, theta);
  node.translation = [
    +(pivotNew[0] + rot[0]).toFixed(6),
    +(pivotNew[1] + rot[1]).toFixed(6),
    +(pivotNew[2] + rot[2]).toFixed(6),
  ];
  node.rotation = qMul(qY(theta), q0);
}

// --- Binary buffer push helper ---
function pushPrimitiveToGltf(gltf, binChunks, state, { name, geo, materialIdx }) {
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

  const vertCount = geo.positions.length / 3;
  const idxCount = geo.indices.length;

  const posAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: posBv, componentType: 5126, count: vertCount, type: 'VEC3', min: geo.min, max: geo.max });
  const normAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: normBv, componentType: 5126, count: vertCount, type: 'VEC3' });
  const uvAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: uvBv, componentType: 5126, count: vertCount, type: 'VEC2' });
  const idxAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: idxBv, componentType: 5123, count: idxCount, type: 'SCALAR', min: [0], max: [vertCount - 1] });

  const meshIdx = gltf.meshes.length;
  gltf.meshes.push({
    name,
    primitives: [
      { attributes: { POSITION: posAcc, NORMAL: normAcc, TEXCOORD_0: uvAcc }, indices: idxAcc, material: materialIdx, mode: 4 },
    ],
  });
  return meshIdx;
}

// --- CCW-wound geometry builder (supports merging multiple solid parts in local coords) ---
function createGeoBuilder() {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  function addTri(p0, p1, p2, n, uv0 = [0, 0], uv1 = [1, 0], uv2 = [0.5, 1]) {
    const base = positions.length / 3;
    positions.push(...p0, ...p1, ...p2);
    normals.push(...n, ...n, ...n);
    uvs.push(...uv0, ...uv1, ...uv2);
    indices.push(base, base + 1, base + 2);
  }

  function addQuad(p0, p1, p2, p3, n0, n1, n2, n3, u0, u1, u2, u3) {
    const base = positions.length / 3;
    positions.push(...p0, ...p1, ...p2, ...p3);
    normals.push(...n0, ...n1, ...n2, ...n3);
    uvs.push(...u0, ...u1, ...u2, ...u3);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  function addCylinder(radius, y0, y1, segments = 40) {
    // Side walls (CCW outward: up x tangent = radial outward)
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const b0 = [radius * c0, y0, radius * s0];
      const b1 = [radius * c1, y0, radius * s1];
      const t0 = [radius * c0, y1, radius * s0];
      const t1 = [radius * c1, y1, radius * s1];
      const n0 = [c0, 0, s0];
      const n1 = [c1, 0, s1];
      const u0 = i / segments;
      const u1 = (i + 1) / segments;
      addQuad(b0, t0, t1, b1, n0, n0, n1, n1, [u0, 0], [u0, 1], [u1, 1], [u1, 0]);
    }
    // Top cap (CCW +Y)
    const cTop = [0, y1, 0];
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      addTri(
        cTop,
        [radius * c1, y1, radius * s1],
        [radius * c0, y1, radius * s0],
        [0, 1, 0],
        [0.5, 0.5],
        [0.5 + 0.5 * c1, 0.5 + 0.5 * s1],
        [0.5 + 0.5 * c0, 0.5 + 0.5 * s0],
      );
    }
    // Bottom cap (CCW -Y)
    const cBot = [0, y0, 0];
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      addTri(
        cBot,
        [radius * c0, y0, radius * s0],
        [radius * c1, y0, radius * s1],
        [0, -1, 0],
        [0.5, 0.5],
        [0.5 + 0.5 * c0, 0.5 + 0.5 * s0],
        [0.5 + 0.5 * c1, 0.5 + 0.5 * s1],
      );
    }
  }

  // Subtle 8-point compass star rosette inlay (matches floor-plan circular corner elements)
  function addCompassStar(outerR, innerR, y0, y1, points = 8) {
    const total = points * 2;
    const verts = [];
    for (let i = 0; i < total; i++) {
      const a = (i / total) * Math.PI * 2;
      const r = i % 2 === 0 ? outerR : innerR;
      verts.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    const cTop = [0, y1, 0];
    for (let i = 0; i < total; i++) {
      const [x0, z0] = verts[i];
      const [x1, z1] = verts[(i + 1) % total];
      // Top cap (CCW +Y)
      addTri(cTop, [x1, y1, z1], [x0, y1, z0], [0, 1, 0], [0.5, 0.5], [0.5 + x1, 0.5 + z1], [0.5 + x0, 0.5 + z0]);
      // Side bevel face (CCW outward)
      const dx = x1 - x0, dz = z1 - z0;
      const len = Math.hypot(dx, dz) || 1;
      // Normal pointing outward for increasing angle: (-dz, 0, dx)
      const nx = dz / len, nz = -dx / len;
      addQuad([x0, y0, z0], [x0, y1, z0], [x1, y1, z1], [x1, y0, z1], [nx, 0, nz], [nx, 0, nz], [nx, 0, nz], [nx, 0, nz], [0, 0], [0, 1], [1, 1], [1, 0]);
    }
  }

  function addRing(rIn, rOut, y0, y1, segments = 40) {
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      // Top annular face (+Y)
      addQuad(
        [rIn * c0, y1, rIn * s0],
        [rIn * c1, y1, rIn * s1],
        [rOut * c1, y1, rOut * s1],
        [rOut * c0, y1, rOut * s0],
        [0, 1, 0], [0, 1, 0], [0, 1, 0], [0, 1, 0],
        [0, 0], [1, 0], [1, 1], [0, 1],
      );
      // Outer cylinder side
      addQuad(
        [rOut * c0, y0, rOut * s0],
        [rOut * c0, y1, rOut * s0],
        [rOut * c1, y1, rOut * s1],
        [rOut * c1, y0, rOut * s1],
        [c0, 0, s0], [c0, 0, s0], [c1, 0, s1], [c1, 0, s1],
        [0, 0], [0, 1], [1, 1], [1, 0],
      );
      // Inner cylinder side (facing inward)
      addQuad(
        [rIn * c1, y0, rIn * s1],
        [rIn * c1, y1, rIn * s1],
        [rIn * c0, y1, rIn * s0],
        [rIn * c0, y0, rIn * s0],
        [-c1, 0, -s1], [-c1, 0, -s1], [-c0, 0, -s0], [-c0, 0, -s0],
        [0, 0], [0, 1], [1, 1], [1, 0],
      );
    }
  }

  function build() {
    let mn = [Infinity, Infinity, Infinity];
    let mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (positions[i + k] < mn[k]) mn[k] = positions[i + k];
        if (positions[i + k] > mx[k]) mx[k] = positions[i + k];
      }
    }
    return {
      positions: new Float32Array(positions),
      normals: new Float32Array(normals),
      uvs: new Float32Array(uvs),
      indices: new Uint16Array(indices),
      min: mn,
      max: mx,
    };
  }

  return { addCylinder, addCompassStar, addRing, build };
}

// =============================================================================
// DOCTOR LOUNGE EXACT FURNITURE PLACEMENT (4270 mm × 4750 mm)
//   Floorplan view: +X LEFT, -X RIGHT, +Z TOP, -Z BOTTOM
//   Clear interior walls:
//     TOP wall skirting inner face:    z = -0.125
//     BOTTOM wall skirting inner face: z = -4.974
//     RIGHT wall skirting inner face:  x = -4.485
//     LEFT glass partition inner face: x = -0.068 (return wall -0.105)
//     BOTTOM-LEFT door_lounge.glb:     z = [-4.532, -3.567], inward swing x ∈ [-1.05, -0.05]
// =============================================================================

const LEFT_SOFA_OLD_PIVOT = [-0.673, 0, -2.5495];
const LEFT_SOFA_NEW_PIVOT = [-0.50, 0, -2.32]; // Back face -0.145 (77 mm off left wall), z ∈ [-3.38, -1.26] (clears door jamb -3.567!)

const RIGHT_SOFA_OLD_PIVOT = [-3.936, 0, -2.5495];
const RIGHT_SOFA_NEW_PIVOT = [-4.06, 0, -2.32]; // Back face -4.415 (70 mm off right wall), z ∈ [-3.38, -1.26]

const TOP_SOFA_NEW_PIVOT = [-2.28, 0, -0.52]; // Rotated -90° from left sofa: back face -0.165 (40 mm off top wall), x ∈ [-3.34, -1.22]
const TOP_SOFA_ROT = -Math.PI / 2;

const TABLE_OLD_PIVOT = [-2.3045, 0, -2.5495];
const TABLE_NEW_PIVOT = [-2.28, 0, -2.32]; // Rotated 90° vertical: x ∈ [-2.60, -1.96] (0.64 m), z ∈ [-2.88, -1.76] (1.12 m)
const TABLE_ROT = Math.PI / 2;

const LEFT_SOFA_NODES = [
  'Doctor lounge sofa stage',
  'Doctor lounge supportive back',
  'Doctor lounge upholstered seat',
  'Doctor lounge rounded armrest',
  'Doctor lounge rounded armrest.001',
];

const RIGHT_SOFA_NODES = [
  'Doctor lounge sofa stage.001',
  'Doctor lounge supportive back.001',
  'Doctor lounge upholstered seat.001',
  'Doctor lounge rounded armrest.002',
  'Doctor lounge rounded armrest.003',
];

const TOP_SOFA_NAME_MAP = {
  'Doctor lounge sofa stage': 'Doctor lounge top sofa stage',
  'Doctor lounge supportive back': 'Doctor lounge top supportive back',
  'Doctor lounge upholstered seat': 'Doctor lounge top upholstered seat',
  'Doctor lounge rounded armrest': 'Doctor lounge top rounded armrest',
  'Doctor lounge rounded armrest.001': 'Doctor lounge top rounded armrest.001',
};

const TABLE_NODES = [
  'Doctor lounge coffee table',
  'Doctor lounge table base',
];

const REMOVE_NODES = new Set([
  'Doctor lounge shared storage',
]);

// Three circular corner elements matching the floor plan (top-left, top-right, bottom-right)
const CORNER_ELEMENTS = [
  { id: 'top-left', label: 'Doctor lounge corner circular element top-left', x: -0.62, z: -0.66 },
  { id: 'top-right', label: 'Doctor lounge corner circular element top-right', x: -3.94, z: -0.66 },
  { id: 'bottom-right', label: 'Doctor lounge corner circular element bottom-right', x: -3.94, z: -4.34 },
];

function updateLoungeGlb(filePath, label) {
  const { gltf, bin } = readGlb(filePath);
  const sceneNodes = gltf.scenes[0].nodes || [];
  const rootSet = new Set(sceneNodes);

  // Locate existing oak & graphite materials in this GLB (reuses exact existing finishes!)
  const oakMatIdx = gltf.materials.findIndex((m) => m.name === 'Natural oak veneer • 2K photographed PBR');
  const graphiteMatIdx = gltf.materials.findIndex((m) => m.name === 'Graphite powder coating');
  if (oakMatIdx < 0 || graphiteMatIdx < 0) {
    throw new Error(`[${label}] Missing required existing materials: oak=${oakMatIdx}, graphite=${graphiteMatIdx}`);
  }

  // Snapshot original node references for cloning top-centre sofa before mutating transforms
  const leftSofaSourceClones = [];
  for (const name of LEFT_SOFA_NODES) {
    const ni = sceneNodes.find((i) => gltf.nodes[i]?.name === name);
    if (ni === undefined) throw new Error(`[${label}] Missing left sofa node: ${name}`);
    const orig = gltf.nodes[ni];
    leftSofaSourceClones.push({
      origName: name,
      newName: TOP_SOFA_NAME_MAP[name],
      mesh: orig.mesh,
      translation: orig.translation ? [...orig.translation] : [0, 0, 0],
      rotation: orig.rotation ? [...orig.rotation] : [0, 0, 0, 1],
      scale: orig.scale ? [...orig.scale] : undefined,
    });
  }

  // 1. Remove old top-wall shared storage cabinet (replaced by top-centre horizontal sofa)
  const removed = [];
  for (const ni of sceneNodes) {
    const nm = gltf.nodes[ni]?.name || '';
    if (REMOVE_NODES.has(nm)) removed.push(ni);
  }
  if (removed.length !== 1) throw new Error(`[${label}] Expected 1 storage cabinet removed, got ${removed.length}`);
  const removeSet = new Set(removed);
  gltf.scenes[0].nodes = sceneNodes.filter((i) => !removeSet.has(i));
  console.log(`[${label}] Removed ${removed.length} conflicting node(s):`, removed.map((i) => gltf.nodes[i].name));

  // 2. Transform left sofa, right sofa, and rotate centre table to vertical orientation
  let touched = 0;
  for (const ni of gltf.scenes[0].nodes) {
    if (!rootSet.has(ni)) continue;
    const node = gltf.nodes[ni];
    const nm = node.name || '';
    if (LEFT_SOFA_NODES.includes(nm)) {
      applyRigidTransform(node, LEFT_SOFA_OLD_PIVOT, LEFT_SOFA_NEW_PIVOT, 0);
      touched++;
    } else if (RIGHT_SOFA_NODES.includes(nm)) {
      applyRigidTransform(node, RIGHT_SOFA_OLD_PIVOT, RIGHT_SOFA_NEW_PIVOT, 0);
      touched++;
    } else if (TABLE_NODES.includes(nm)) {
      applyRigidTransform(node, TABLE_OLD_PIVOT, TABLE_NEW_PIVOT, TABLE_ROT);
      touched++;
    }
  }
  if (touched !== 12) throw new Error(`[${label}] Expected 12 existing lounge nodes transformed, got ${touched}`);
  console.log(`[${label}] Transformed 12 existing lounge nodes (left sofa, right sofa, vertical centre table)`);

  // 3. Add top-centre horizontal 3–4 seater sofa (reusing exact existing sofa mesh references)
  for (const clone of leftSofaSourceClones) {
    const newNode = {
      name: clone.newName,
      mesh: clone.mesh,
      translation: clone.translation,
      rotation: clone.rotation,
    };
    if (clone.scale) newNode.scale = clone.scale;
    applyRigidTransform(newNode, LEFT_SOFA_OLD_PIVOT, TOP_SOFA_NEW_PIVOT, TOP_SOFA_ROT);
    const nodeIdx = gltf.nodes.length;
    gltf.nodes.push(newNode);
    gltf.scenes[0].nodes.push(nodeIdx);
  }
  console.log(`[${label}] Added 5 cloned nodes for top-centre horizontal sofa (zero duplicate binary geometry)`);

  // 4. Build shared circular corner element meshes (reusing oak & graphite materials)
  const binChunks = [Buffer.from(bin)];
  const state = { binLen: bin.length };

  const oakTopBuilder = createGeoBuilder();
  oakTopBuilder.addCylinder(0.285, 0.448, 0.480, 40);
  const oakTopMeshIdx = pushPrimitiveToGltf(gltf, binChunks, state, {
    name: 'Doctor lounge circular corner table top',
    geo: oakTopBuilder.build(),
    materialIdx: oakMatIdx,
  });

  const graphiteBaseBuilder = createGeoBuilder();
  // Weighted circular base at floor y=0..0.020
  graphiteBaseBuilder.addCylinder(0.20, 0.0, 0.020, 36);
  // Slim pedestal column y=0.020..0.448
  graphiteBaseBuilder.addCylinder(0.055, 0.020, 0.448, 28);
  // Under-rim collar framing the oak top y=0.442..0.456
  graphiteBaseBuilder.addRing(0.250, 0.294, 0.442, 0.456, 40);
  // Perimeter rim band at top edge y=0.478..0.485
  graphiteBaseBuilder.addRing(0.264, 0.288, 0.478, 0.485, 40);
  // 8-point compass star rosette inlay echoing the floor-plan circular corner elements
  graphiteBaseBuilder.addCompassStar(0.242, 0.072, 0.480, 0.484, 8);
  const graphiteBaseMeshIdx = pushPrimitiveToGltf(gltf, binChunks, state, {
    name: 'Doctor lounge circular corner table frame and rosette',
    geo: graphiteBaseBuilder.build(),
    materialIdx: graphiteMatIdx,
  });

  for (const el of CORNER_ELEMENTS) {
    const topNodeIdx = gltf.nodes.length;
    gltf.nodes.push({
      name: `${el.label} top`,
      mesh: oakTopMeshIdx,
      translation: [el.x, 0, el.z],
    });
    gltf.scenes[0].nodes.push(topNodeIdx);

    const frameNodeIdx = gltf.nodes.length;
    gltf.nodes.push({
      name: `${el.label} frame`,
      mesh: graphiteBaseMeshIdx,
      translation: [el.x, 0, el.z],
    });
    gltf.scenes[0].nodes.push(frameNodeIdx);
  }
  console.log(`[${label}] Added 3 circular corner elements (6 nodes sharing 2 clean CCW meshes)`);

  const outBin = Buffer.concat(binChunks);
  gltf.buffers = gltf.buffers || [{}];
  gltf.buffers[0].byteLength = outBin.length;

  const outBuf = writeGlb(filePath, gltf, outBin);
  console.log(`[${label}] Exported valid GLB (${outBuf.length} bytes, sha256:${sha256Short(outBuf)})`);
}

updateLoungeGlb(FURNITURE_LOUNGE_GLB, 'furniture_lounge.glb');
updateLoungeGlb(MONO_GLB, 'Royal Bloom Hospital - Studio.glb');

// Sync manifest hash, version, byte size & validate scene integrity
const touchedAssets = [touchAsset('furniture_lounge')];
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
manifest.stats.totalModularGlbBytes = Object.values(manifest.assets).reduce((s, a) => s + (a.byteSize || 0), 0);
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

const validation = validateScene();
console.log(JSON.stringify({ touchedAssets, validation }, null, 2));
if (!validation.ok) process.exit(1);

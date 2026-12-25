import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// Exact installation spec for all 8 doctor-room washbasin units.
// Local unit frame:
//   u in [-0.31, +0.31]  (width W = 0.62 m along front wall)
//   y in [0, ...]        (y = 0 is floor)
//   d in [0, 0.59]       (d = 0 is back wall face, +d projects forward into room)
// World mapping:
//   dir = '+Z' => (centerX + u, y, wallZ + d)
//   dir = '-X' => (wallX - d,   y, centerZ + u)   [right-handed 90° rotation around Y]
const UNITS = [
  {
    id: 'medical_room_01',
    file: 'models/attachments/medical_equipment/medical_room_01.glb',
    dir: '-X',
    wallCoord: 7.72,
    centerAlong: -3.14,
    basinOffsetU: 0,
    oldNodes: ['Basin bowl', 'Faucet spout', 'Faucet stem', 'Handwash basin vanity', 'Solid-surface basin top'],
  },
  {
    id: 'medical_room_02',
    file: 'models/attachments/medical_equipment/medical_room_02.glb',
    dir: '+Z',
    wallCoord: -3.475,
    centerAlong: 0.31,
    // Nudge ONLY the ceramic vessel + faucet -0.025 m away from side paper towel dispenser (x = 0.536)
    // while keeping vanity cabinet and countertop strictly inside the original x[0.00, 0.62] footprint.
    basinOffsetU: -0.025,
    oldNodes: ['Basin bowl.001', 'Faucet spout.001', 'Faucet stem.001', 'Handwash basin vanity.001', 'Solid-surface basin top.001'],
  },
  {
    id: 'medical_room_03',
    file: 'models/attachments/medical_equipment/medical_room_03.glb',
    dir: '-X',
    wallCoord: 12.19,
    centerAlong: -4.64,
    basinOffsetU: 0,
    oldNodes: ['Expanded Basin bowl', 'Expanded Faucet spout', 'Expanded Faucet stem', 'Expanded Handwash basin vanity', 'Expanded Solid-surface basin top'],
  },
  {
    id: 'medical_room_04',
    file: 'models/attachments/medical_equipment/medical_room_04.glb',
    dir: '-X',
    wallCoord: 12.19,
    centerAlong: -5.48,
    basinOffsetU: 0,
    oldNodes: ['Expanded Basin bowl.001', 'Expanded Faucet spout.001', 'Expanded Faucet stem.001', 'Expanded Handwash basin vanity.001', 'Expanded Solid-surface basin top.001'],
  },
  {
    id: 'medical_room_05',
    file: 'models/attachments/medical_equipment/medical_room_05.glb',
    dir: '+Z',
    wallCoord: -14.333,
    centerAlong: 11.759,
    basinOffsetU: 0,
    oldNodes: ['Expanded Basin bowl.002', 'Expanded Faucet spout.002', 'Expanded Faucet stem.002', 'Expanded Handwash basin vanity.002', 'Expanded Solid-surface basin top.002'],
  },
  {
    id: 'medical_room_06',
    file: 'models/attachments/medical_equipment/medical_room_06.glb',
    dir: '+Z',
    wallCoord: -17.416,
    centerAlong: 11.759,
    basinOffsetU: 0,
    oldNodes: ['Expanded Basin bowl.003', 'Expanded Faucet spout.003', 'Expanded Faucet stem.003', 'Expanded Handwash basin vanity.003', 'Expanded Solid-surface basin top.003'],
  },
  {
    id: 'medical_room_07',
    file: 'models/attachments/medical_equipment/medical_room_07.glb',
    dir: '+Z',
    wallCoord: -14.333,
    centerAlong: -0.861,
    basinOffsetU: 0,
    oldNodes: ['Expanded Basin bowl.004', 'Expanded Faucet spout.004', 'Expanded Faucet stem.004', 'Expanded Handwash basin vanity.004', 'Expanded Solid-surface basin top.004'],
  },
  {
    id: 'medical_room_08',
    file: 'models/attachments/medical_equipment/medical_room_08.glb',
    dir: '+Z',
    wallCoord: -17.416,
    centerAlong: -0.861,
    basinOffsetU: 0,
    oldNodes: ['Expanded Basin bowl.005', 'Expanded Faucet spout.005', 'Expanded Faucet stem.005', 'Expanded Handwash basin vanity.005', 'Expanded Solid-surface basin top.005'],
  },
];

// ---- GLB I/O ----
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

function removeNodesByName(gltf, nameSet) {
  const removeIndices = new Set();
  const removed = [];
  for (let i = 0; i < (gltf.nodes || []).length; i++) {
    const nm = gltf.nodes[i]?.name || '';
    if (nameSet.has(nm)) {
      removeIndices.add(i);
      removed.push(nm);
    }
  }
  if (!removeIndices.size) return removed;
  for (const scene of gltf.scenes || []) {
    if (Array.isArray(scene.nodes)) scene.nodes = scene.nodes.filter((i) => !removeIndices.has(i));
  }
  for (const node of gltf.nodes || []) {
    if (Array.isArray(node.children)) node.children = node.children.filter((i) => !removeIndices.has(i));
  }
  for (const idx of removeIndices) {
    delete gltf.nodes[idx].mesh;
    delete gltf.nodes[idx].children;
  }
  return removed;
}

// ---- Vector helpers ----
const vSub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vCross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vDot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vNorm = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

// Local (u, y, d) -> World (x, y, z) using proper right-handed basis (det = +1)
// Note: for dir='+Z' => (u, y, d) = (x - cx, y, z - wz)
//       for dir='-X' => rotate -90° around Y: (u, y, d) -> (-d, y, +u) => (wx - d, y, cz + u)
//       Wait: det([[0,0,-1],[0,1,0],[1,0,0]]) = +1 (proper rotation, preserves CCW winding!)
function makeTransform(unit) {
  return (u, y, d) => {
    if (unit.dir === '+Z') return [unit.centerAlong + u, y, unit.wallCoord + d];
    return [unit.wallCoord - d, y, unit.centerAlong + u];
  };
}
function makeNormalTransform(unit) {
  return (nu, ny, nd) => {
    if (unit.dir === '+Z') return [nu, ny, nd];
    return [-nd, ny, nu];
  };
}

// ---- Mesh Builder (flat & smooth primitives with verified outward normals) ----
function createBuilder() {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  function pushTri(a, b, c, na, nb, nc, ua, ub, uc) {
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c);
    normals.push(...na, ...nb, ...nc);
    uvs.push(...ua, ...ub, ...uc);
    indices.push(base, base + 1, base + 2);
  }

  function pushQuadOriented(v0, v1, v2, v3, n, uv0, uv1, uv2, uv3) {
    const e1 = vSub(v1, v0);
    const e2 = vSub(v2, v0);
    const g = vCross(e1, e2);
    const base = positions.length / 3;
    positions.push(...v0, ...v1, ...v2, ...v3);
    normals.push(...n, ...n, ...n, ...n);
    uvs.push(...uv0, ...uv1, ...uv2, ...uv3);
    if (vDot(g, n) >= 0) {
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    } else {
      indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
  }

  // Axis-aligned box in local (u, y, d) space
  function addBox(u0, y0, d0, u1, y1, d1) {
    // -Y bottom
    pushQuadOriented([u0, y0, d0], [u1, y0, d0], [u1, y0, d1], [u0, y0, d1], [0, -1, 0], [0, 0], [1, 0], [1, 1], [0, 1]);
    // +Y top
    pushQuadOriented([u0, y1, d1], [u1, y1, d1], [u1, y1, d0], [u0, y1, d0], [0, 1, 0], [0, 0], [1, 0], [1, 1], [0, 1]);
    // -U left
    pushQuadOriented([u0, y0, d0], [u0, y0, d1], [u0, y1, d1], [u0, y1, d0], [-1, 0, 0], [0, 0], [1, 0], [1, 1], [0, 1]);
    // +U right
    pushQuadOriented([u1, y0, d1], [u1, y0, d0], [u1, y1, d0], [u1, y1, d1], [1, 0, 0], [0, 0], [1, 0], [1, 1], [0, 1]);
    // -D back
    pushQuadOriented([u1, y0, d0], [u0, y0, d0], [u0, y1, d0], [u1, y1, d0], [0, 0, -1], [0, 0], [1, 0], [1, 1], [0, 1]);
    // +D front
    pushQuadOriented([u0, y0, d1], [u1, y0, d1], [u1, y1, d1], [u0, y1, d1], [0, 0, 1], [0, 0], [1, 0], [1, 1], [0, 1]);
  }

  // Smooth chamfered rounded-rectangle vertical prism (great for countertop slab & beveled cabinet doors)
  function addRoundedPrism(u0, d0, u1, d1, y0, y1, r, bevel = 0.004, cornerSegs = 6) {
    const loop = roundedRectLoop(u0, d0, u1, d1, r, cornerSegs);
    const cu = (u0 + u1) * 0.5;
    const cd = (d0 + d1) * 0.5;
    const n = loop.length;
    const ringAt = (inset, y) => loop.map(([u, d]) => {
      const dx = u - cu, dz = d - cd;
      const rad = Math.hypot(dx, dz) || 1;
      const factor = Math.max(0.05, (rad - inset) / rad);
      // Approximate normal inset by moving toward center conservatively on flat sides
      const ox = u < cu ? Math.min(inset, (u1 - u0) * 0.4) : -Math.min(inset, (u1 - u0) * 0.4);
      const oz = d < cd ? Math.min(inset, (d1 - d0) * 0.4) : -Math.min(inset, (d1 - d0) * 0.4);
      void factor;
      return [u + ox * 0.65, y, d + oz * 0.65];
    });
    const b = Math.min(bevel, (y1 - y0) * 0.25);
    const rings = b > 0 ? [
      ringAt(b, y0),
      loop.map(([u, d]) => [u, y0 + b, d]),
      loop.map(([u, d]) => [u, y1 - b, d]),
      ringAt(b, y1),
    ] : [
      loop.map(([u, d]) => [u, y0, d]),
      loop.map(([u, d]) => [u, y1, d]),
    ];

    // Smooth loft side walls + bevels
    for (let rIdx = 0; rIdx < rings.length - 1; rIdx++) {
      const A = rings[rIdx];
      const B = rings[rIdx + 1];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const v0 = A[i], v1 = A[j], v2 = B[j], v3 = B[i];
        const mid = [(v0[0] + v1[0] + v2[0] + v3[0]) * 0.25, (v0[1] + v1[1] + v2[1] + v3[1]) * 0.25, (v0[2] + v1[2] + v2[2] + v3[2]) * 0.25];
        let g = vCross(vSub(v1, v0), vSub(v3, v0));
        const outDir = [mid[0] - cu, (rIdx === rings.length - 2 ? 0.08 : rIdx === 0 && b > 0 ? -0.08 : 0), mid[2] - cd];
        if (vDot(g, outDir) < 0) g = [-g[0], -g[1], -g[2]];
        const nn = vNorm(g);
        pushQuadOriented(v0, v1, v2, v3, nn, [i / n, rIdx / rings.length], [j / n, rIdx / rings.length], [j / n, (rIdx + 1) / rings.length], [i / n, (rIdx + 1) / rings.length]);
      }
    }
    // Top cap (+Y)
    const topRing = rings[rings.length - 1];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = [cu, y1, cd], bv = topRing[i], c = topRing[j];
      const g = vCross(vSub(bv, a), vSub(c, a));
      if (g[1] >= 0) pushTri(a, bv, c, [0, 1, 0], [0, 1, 0], [0, 1, 0], [0.5, 0.5], [i / n, 1], [j / n, 1]);
      else pushTri(a, c, bv, [0, 1, 0], [0, 1, 0], [0, 1, 0], [0.5, 0.5], [j / n, 1], [i / n, 1]);
    }
    // Bottom cap (-Y)
    const botRing = rings[0];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = [cu, y0, cd], bv = botRing[i], c = botRing[j];
      const g = vCross(vSub(bv, a), vSub(c, a));
      if (g[1] <= 0) pushTri(a, bv, c, [0, -1, 0], [0, -1, 0], [0, -1, 0], [0.5, 0.5], [i / n, 0], [j / n, 0]);
      else pushTri(a, c, bv, [0, -1, 0], [0, -1, 0], [0, -1, 0], [0.5, 0.5], [j / n, 0], [i / n, 0]);
    }
  }

  // Smooth cylinder oriented along any axis (default Y)
  function addCylinder(cx, y0, cz, rBot, rTop, height, segs = 28, capBottom = true, capTop = true) {
    const y1 = y0 + height;
    const basePts = [];
    const topPts = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      basePts.push([cx + rBot * c, y0, cz + rBot * s, c, s]);
      topPts.push([cx + rTop * c, y1, cz + rTop * s, c, s]);
    }
    const slopeY = (rBot - rTop) / (height || 1);
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const p0 = basePts[i], p1 = basePts[j], p2 = topPts[j], p3 = topPts[i];
      const n0 = vNorm([p0[3], slopeY, p0[4]]);
      const n1 = vNorm([p1[3], slopeY, p1[4]]);
      const e1 = vSub([p1[0], p1[1], p1[2]], [p0[0], p0[1], p0[2]]);
      const e2 = vSub([p3[0], p3[1], p3[2]], [p0[0], p0[1], p0[2]]);
      const g = vCross(e1, e2);
      const base = positions.length / 3;
      positions.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2]);
      normals.push(...n0, ...n1, ...n1, ...n0);
      uvs.push(i / segs, 0, (i + 1) / segs, 0, (i + 1) / segs, 1, i / segs, 1);
      if (vDot(g, n0) >= 0) indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      else indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
    if (capTop && rTop > 0) {
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        const a = [cx, y1, cz], bv = [topPts[i][0], y1, topPts[i][2]], c = [topPts[j][0], y1, topPts[j][2]];
        const g = vCross(vSub(bv, a), vSub(c, a));
        if (g[1] >= 0) pushTri(a, bv, c, [0, 1, 0], [0, 1, 0], [0, 1, 0], [0.5, 0.5], [i / segs, 1], [j / segs, 1]);
        else pushTri(a, c, bv, [0, 1, 0], [0, 1, 0], [0, 1, 0], [0.5, 0.5], [j / segs, 1], [i / segs, 1]);
      }
    }
    if (capBottom && rBot > 0) {
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        const a = [cx, y0, cz], bv = [basePts[i][0], y0, basePts[i][2]], c = [basePts[j][0], y0, basePts[j][2]];
        const g = vCross(vSub(bv, a), vSub(c, a));
        if (g[1] <= 0) pushTri(a, bv, c, [0, -1, 0], [0, -1, 0], [0, -1, 0], [0.5, 0.5], [i / segs, 0], [j / segs, 0]);
        else pushTri(a, c, bv, [0, -1, 0], [0, -1, 0], [0, -1, 0], [0.5, 0.5], [j / segs, 0], [i / segs, 0]);
      }
    }
  }

  // Horizontal cylinder running along D (front-to-back)
  function addCylinderAlongD(cu, cy, d0, d1, radius, segs = 20) {
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const p0 = [cu + radius * c0, cy + radius * s0, d0];
      const p1 = [cu + radius * c1, cy + radius * s1, d0];
      const p2 = [cu + radius * c1, cy + radius * s1, d1];
      const p3 = [cu + radius * c0, cy + radius * s0, d1];
      const n0 = [c0, s0, 0], n1 = [c1, s1, 0];
      const base = positions.length / 3;
      positions.push(...p0, ...p1, ...p2, ...p3);
      normals.push(...n0, ...n1, ...n1, ...n0);
      uvs.push(i / segs, 0, (i + 1) / segs, 0, (i + 1) / segs, 1, i / segs, 1);
      const g = vCross(vSub(p1, p0), vSub(p3, p0));
      if (vDot(g, n0) >= 0) indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      else indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
    // End caps
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      const b0 = [cu + radius * Math.cos(a0), cy + radius * Math.sin(a0), d0];
      const b1 = [cu + radius * Math.cos(a1), cy + radius * Math.sin(a1), d0];
      const g0 = vCross(vSub(b0, [cu, cy, d0]), vSub(b1, [cu, cy, d0]));
      if (g0[2] <= 0) pushTri([cu, cy, d0], b0, b1, [0, 0, -1], [0, 0, -1], [0, 0, -1], [0.5, 0.5], [0, 0], [1, 0]);
      else pushTri([cu, cy, d0], b1, b0, [0, 0, -1], [0, 0, -1], [0, 0, -1], [0.5, 0.5], [1, 0], [0, 0]);
      const f0 = [cu + radius * Math.cos(a0), cy + radius * Math.sin(a0), d1];
      const f1 = [cu + radius * Math.cos(a1), cy + radius * Math.sin(a1), d1];
      const g1 = vCross(vSub(f0, [cu, cy, d1]), vSub(f1, [cu, cy, d1]));
      if (g1[2] >= 0) pushTri([cu, cy, d1], f0, f1, [0, 0, 1], [0, 0, 1], [0, 0, 1], [0.5, 0.5], [0, 1], [1, 1]);
      else pushTri([cu, cy, d1], f1, f0, [0, 0, 1], [0, 0, 1], [0, 0, 1], [0.5, 0.5], [1, 1], [0, 1]);
    }
  }

  // Flat chrome annulus ring facing straight UP (+Y) or along -D / +D
  function addRingY(cx, y, cz, rIn, rOut, h = 0.004, segs = 28) {
    // Outer wall, inner wall, top face
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const o0 = [cx + rOut * c0, y, cz + rOut * s0];
      const o1 = [cx + rOut * c1, y, cz + rOut * s1];
      const o2 = [cx + rOut * c1, y + h, cz + rOut * s1];
      const o3 = [cx + rOut * c0, y + h, cz + rOut * s0];
      const i0 = [cx + rIn * c0, y, cz + rIn * s0];
      const i1 = [cx + rIn * c1, y, cz + rIn * s1];
      const i2 = [cx + rIn * c1, y + h, cz + rIn * s1];
      const i3 = [cx + rIn * c0, y + h, cz + rIn * s0];
      pushQuadOriented(o0, o1, o2, o3, [c0, 0, s0], [0, 0], [1, 0], [1, 1], [0, 1]);
      pushQuadOriented(i0, i1, i2, i3, [-c0, 0, -s0], [0, 0], [1, 0], [1, 1], [0, 1]);
      pushQuadOriented(o3, o2, i2, i3, [0, 1, 0], [0, 0], [1, 0], [1, 1], [0, 1]);
    }
  }

  // Overflow collar ring on the back inner wall (facing +D)
  function addRingD(cx, cy, dBack, rIn, rOut, depth = 0.006, segs = 24) {
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const o0 = [cx + rOut * c0, cy + rOut * s0, dBack];
      const o1 = [cx + rOut * c1, cy + rOut * s1, dBack];
      const o2 = [cx + rOut * c1, cy + rOut * s1, dBack + depth];
      const o3 = [cx + rOut * c0, cy + rOut * s0, dBack + depth];
      const i0 = [cx + rIn * c0, cy + rIn * s0, dBack];
      const i1 = [cx + rIn * c1, cy + rIn * s1, dBack];
      const i2 = [cx + rIn * c1, cy + rIn * s1, dBack + depth];
      const i3 = [cx + rIn * c0, cy + rIn * s0, dBack + depth];
      pushQuadOriented(o0, o1, o2, o3, [c0, s0, 0], [0, 0], [1, 0], [1, 1], [0, 1]);
      pushQuadOriented(i0, i1, i2, i3, [-c0, -s0, 0], [0, 0], [1, 0], [1, 1], [0, 1]);
      pushQuadOriented(o3, o2, i2, i3, [0, 0, 1], [0, 0], [1, 0], [1, 1], [0, 1]);
    }
  }

  // Build closed, watertight, smooth-shaded ceramic loft from ordered profile rings
  // where `wantOutward(pos, ringIndex)` returns an approximate outward direction vector for orientation & smooth normals.
  function addSmoothLoft(rings, outNormalFn) {
    const numRings = rings.length;
    const segs = rings[0].length;
    const baseVert = positions.length / 3;
    const vCount = numRings * segs;
    const accNrm = Array.from({ length: vCount }, () => [0, 0, 0]);

    for (let r = 0; r < numRings; r++) {
      for (let i = 0; i < segs; i++) {
        const p = rings[r][i];
        positions.push(p[0], p[1], p[2]);
        normals.push(0, 1, 0);
        uvs.push(i / segs, r / (numRings - 1));
      }
    }

    for (let r = 0; r < numRings - 1; r++) {
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        const idx0 = r * segs + i;
        const idx1 = r * segs + j;
        const idx2 = (r + 1) * segs + j;
        const idx3 = (r + 1) * segs + i;
        const p0 = rings[r][i], p1 = rings[r][j], p2 = rings[r + 1][j], p3 = rings[r + 1][i];
        const mid = [(p0[0] + p1[0] + p2[0] + p3[0]) * 0.25, (p0[1] + p1[1] + p2[1] + p3[1]) * 0.25, (p0[2] + p1[2] + p2[2] + p3[2]) * 0.25];
        const ref = outNormalFn(mid, r, i);
        let g = vCross(vSub(p1, p0), vSub(p2, p0));
        if (Math.hypot(g[0], g[1], g[2]) < 1e-10) {
          g = vCross(vSub(p2, p0), vSub(p3, p0));
        }
        const flip = vDot(g, ref) < 0;
        if (!flip) {
          indices.push(baseVert + idx0, baseVert + idx1, baseVert + idx2, baseVert + idx0, baseVert + idx2, baseVert + idx3);
        } else {
          indices.push(baseVert + idx0, baseVert + idx2, baseVert + idx1, baseVert + idx0, baseVert + idx3, baseVert + idx2);
          g = [-g[0], -g[1], -g[2]];
        }
        const gn = vNorm(g);
        for (const vi of [idx0, idx1, idx2, idx3]) {
          accNrm[vi][0] += gn[0];
          accNrm[vi][1] += gn[1];
          accNrm[vi][2] += gn[2];
        }
      }
    }

    for (let vi = 0; vi < vCount; vi++) {
      const n = vNorm(accNrm[vi]);
      normals[(baseVert + vi) * 3] = n[0];
      normals[(baseVert + vi) * 3 + 1] = n[1];
      normals[(baseVert + vi) * 3 + 2] = n[2];
    }
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    addBox,
    addRoundedPrism,
    addCylinder,
    addCylinderAlongD,
    addRingY,
    addRingD,
    addSmoothLoft,
  };
}

// Ordered rounded-rectangle loop starting from front-center (+D), going CCW viewed from +Y
// Exact fixed vertex count = 4 * (cornerSegs + 1) + 4 * edgeSegs? Simpler: exact fixed count 48!
// Always parameterized cleanly around angle theta in [0, 2π) so inner bowl & outer wall & drain circle map 1:1 with zero twist!
function roundedRectLoop(u0, d0, u1, d1, r, cornerSegs = 8) {
  const cu = (u0 + u1) * 0.5;
  const cd = (d0 + d1) * 0.5;
  const hw = (u1 - u0) * 0.5;
  const hd = (d1 - d0) * 0.5;
  const rad = Math.max(0.002, Math.min(r, hw - 0.002, hd - 0.002));
  const pts = [];
  // 4 corners in CCW order viewed from +Y (angle 0 = +U, π/2 = +D, π = -U, 3π/2 = -D)
  const corners = [
    { cx: cu + hw - rad, cd: cd + hd - rad, a0: 0, a1: Math.PI * 0.5 },             // front-right
    { cx: cu - hw + rad, cd: cd + hd - rad, a0: Math.PI * 0.5, a1: Math.PI },       // front-left
    { cx: cu - hw + rad, cd: cd - hd + rad, a0: Math.PI, a1: Math.PI * 1.5 },       // back-left
    { cx: cu + hw - rad, cd: cd - hd + rad, a0: Math.PI * 1.5, a1: Math.PI * 2 },   // back-right
  ];
  // 4 vertices along each straight span between corners + cornerSegs along each corner arc => 4*(cornerSegs + 3) = 44 (with cornerSegs=8)
  for (let cIdx = 0; cIdx < 4; cIdx++) {
    const c = corners[cIdx];
    for (let s = 0; s <= cornerSegs; s++) {
      const a = c.a0 + (s / cornerSegs) * (c.a1 - c.a0);
      pts.push([c.cx + rad * Math.cos(a), c.cd + rad * Math.sin(a)]);
    }
    const next = corners[(cIdx + 1) % 4];
    const pStart = [c.cx + rad * Math.cos(c.a1), c.cd + rad * Math.sin(c.a1)];
    const pEnd = [next.cx + rad * Math.cos(next.a0), next.cd + rad * Math.sin(next.a0)];
    for (const f of [0.333, 0.667]) {
      pts.push([pStart[0] + (pEnd[0] - pStart[0]) * f, pStart[1] + (pEnd[1] - pStart[1]) * f]);
    }
  }
  return pts;
}

// Same vertex count (44) circle loop starting at angle 0 aligned identically to roundedRectLoop!
function circleLoop(cu, cd, r, cornerSegs = 8) {
  const total = 4 * (cornerSegs + 3);
  const pts = [];
  for (let i = 0; i < total; i++) {
    const a = (i / total) * Math.PI * 2;
    pts.push([cu + r * Math.cos(a), cd + r * Math.sin(a)]);
  }
  return pts;
}

// Build ALL meshes for ONE washbasin unit in local coordinates, then transform into world space
function buildUnitMeshes(unit) {
  const bOff = unit.basinOffsetU || 0;
  const xform = makeTransform(unit);
  const xformN = makeNormalTransform(unit);

  const plinthB = createBuilder();
  const cabinetB = createBuilder();
  const shadowB = createBuilder();
  const doorsB = createBuilder();
  const counterB = createBuilder();
  const ceramicB = createBuilder();
  const chromeB = createBuilder();
  const darkB = createBuilder();
  const plumbingB = createBuilder();

  // ---- 1. VANITY CABINET (W = 0.620 m, D = 0.590 m, floor y = 0.000) ----
  // Recessed moisture-sealed dark-taupe toe-kick plinth matching hospital skirting
  plinthB.addBox(-0.292, 0.000, 0.000, 0.292, 0.088, 0.532);

  // Main warm-ivory vanity cabinet carcass (y = 0.088 .. 0.800)
  cabinetB.addBox(-0.300, 0.088, 0.000, 0.300, 0.800, 0.562);

  // Thin dark shadow reveal backing behind double door seams (top, center, sides)
  shadowB.addBox(-0.298, 0.090, 0.561, 0.298, 0.799, 0.565);

  // Double flush moisture-resistant vanity doors with crisp 4 mm center & top shadow reveals (matching reference photo!)
  doorsB.addRoundedPrism(-0.296, 0.564, -0.002, 0.584, 0.090, 0.795, 0.003, 0.002, 3);
  doorsB.addRoundedPrism(0.002, 0.564, 0.296, 0.584, 0.090, 0.795, 0.003, 0.002, 3);

  // Overhanging warm-ivory solid-surface countertop slab (y = 0.800 .. 0.840, exact 0.620 x 0.590 m footprint!)
  counterB.addRoundedPrism(-0.310, 0.000, 0.310, 0.590, 0.800, 0.840, 0.014, 0.004, 6);

  // ---- 2. SCULPTED DEEP CERAMIC COUNTERTOP WASHBASIN (sits flush on y = 0.840, rim y = 0.985) ----
  const bMinU = -0.250 + bOff;
  const bMaxU = 0.250 + bOff;
  const bMidU = bOff;
  const bBackD = 0.045;
  const bFrontD = 0.520;
  const drainU = bMidU;
  const drainD = 0.335;
  const rimY = 0.985;
  const baseY = 0.840;

  // Inner bowl opening (24 mm front/side rim thickness, generous 130 mm rear flat faucet deck)
  const iMinU = bMinU + 0.024;
  const iMaxU = bMaxU - 0.024;
  const iBackD = bBackD + 0.125; // 0.170 — faucet deck spans d = 0.045 .. 0.170!
  const iFrontD = bFrontD - 0.024; // 0.496
  const iMidD = (iBackD + iFrontD) * 0.5; // 0.333

  const liftLoop = (loop2d, y) => loop2d.map(([u, d]) => [u, y, d]);
  const lerpLoop = (L0, L1, t) => L0.map((p, i) => [p[0] + (L1[i][0] - p[0]) * t, p[1] + (L1[i][1] - p[1]) * t]);

  const cornerSegs = 8;
  const outerBaseL = roundedRectLoop(bMinU + 0.022, bBackD + 0.008, bMaxU - 0.022, bFrontD - 0.022, 0.052, cornerSegs);
  const outerLowL = roundedRectLoop(bMinU + 0.010, bBackD + 0.002, bMaxU - 0.010, bFrontD - 0.010, 0.044, cornerSegs);
  const outerMidL = roundedRectLoop(bMinU + 0.002, bBackD, bMaxU - 0.002, bFrontD - 0.002, 0.038, cornerSegs);
  const outerTopL = roundedRectLoop(bMinU, bBackD, bMaxU, bFrontD, 0.036, cornerSegs);
  const outerRimCrownL = roundedRectLoop(bMinU + 0.008, bBackD + 0.008, bMaxU - 0.008, bFrontD - 0.008, 0.034, cornerSegs);

  const innerRimCrownL = roundedRectLoop(iMinU - 0.006, iBackD - 0.006, iMaxU + 0.006, iFrontD + 0.006, 0.032, cornerSegs);
  const innerTopL = roundedRectLoop(iMinU, iBackD, iMaxU, iFrontD, 0.030, cornerSegs);
  const innerUpperL = roundedRectLoop(iMinU + 0.007, iBackD + 0.009, iMaxU - 0.007, iFrontD - 0.009, 0.038, cornerSegs);
  const innerMidL = roundedRectLoop(iMinU + 0.024, iBackD + 0.026, iMaxU - 0.024, iFrontD - 0.026, 0.058, cornerSegs);
  const innerBowlEdgeL = roundedRectLoop(iMinU + 0.055, iBackD + 0.050, iMaxU - 0.055, iFrontD - 0.050, 0.080, cornerSegs);
  const drainApronL = circleLoop(drainU, drainD, 0.055, cornerSegs);
  const drainRimL = circleLoop(drainU, drainD, 0.024, cornerSegs);
  const drainThroatL = circleLoop(drainU, drainD, 0.021, cornerSegs);

  // Outer wall loft (from base seated on countertop up to outer rim crown)
  const outerRings = [
    liftLoop(outerBaseL, baseY),
    liftLoop(outerLowL, baseY + 0.022),
    liftLoop(outerMidL, baseY + 0.078),
    liftLoop(outerTopL, rimY - 0.012),
    liftLoop(outerRimCrownL, rimY),
  ];
  const oMidD = (bBackD + bFrontD) * 0.5;
  ceramicB.addSmoothLoft(outerRings, (p, r) => {
    if (r === outerRings.length - 2) return vNorm([p[0] - bMidU, 0.85, p[2] - oMidD]);
    return vNorm([p[0] - bMidU, -0.18, p[2] - oMidD]);
  });

  // Flat rim + wide integrated rear faucet deck (smooth transition from outerRimCrown to innerRimCrown)
  const deckRings = [
    liftLoop(outerRimCrownL, rimY),
    liftLoop(lerpLoop(outerRimCrownL, innerRimCrownL, 0.5), rimY),
    liftLoop(innerRimCrownL, rimY),
  ];
  ceramicB.addSmoothLoft(deckRings, () => [0, 1, 0]);

  // Smooth sculpted deep inner cavity curving cleanly down into the circular drain throat
  const innerRings = [
    liftLoop(innerRimCrownL, rimY),
    liftLoop(innerTopL, rimY - 0.008),
    liftLoop(innerUpperL, rimY - 0.036),
    liftLoop(innerMidL, rimY - 0.082),
    liftLoop(innerBowlEdgeL, baseY + 0.032),
    liftLoop(drainApronL, baseY + 0.022),
    liftLoop(drainRimL, baseY + 0.016),
    liftLoop(drainThroatL, baseY + 0.002),
  ];
  ceramicB.addSmoothLoft(innerRings, (p, r) => {
    if (r >= innerRings.length - 2) return vNorm([drainU - p[0], 0.35, drainD - p[2]]);
    if (r >= innerRings.length - 4) return vNorm([(drainU - p[0]) * 0.4, 1.0, (drainD - p[2]) * 0.4]);
    return vNorm([bMidU - p[0], 0.28, iMidD - p[2]]);
  });

  // Flat underside closing the bottom of the ceramic basin cleanly onto y = 0.840
  const botCenterRings = [
    liftLoop(circleLoop(bMidU, oMidD, 0.02, cornerSegs), baseY),
    liftLoop(outerBaseL, baseY),
  ];
  ceramicB.addSmoothLoft(botCenterRings, () => [0, -1, 0]);

  // ---- 3. CHROME POP-UP DRAIN & OVERFLOW COLLAR ----
  // Flanged chrome waste ring on bottom of cavity
  chromeB.addRingY(drainU, baseY + 0.016, drainD, 0.019, 0.031, 0.004, 28);
  // Domed chrome click-clack pop-up plug slightly raised (reveals crisp shadow gap into drain!)
  chromeB.addCylinder(drainU, baseY + 0.023, drainD, 0.0185, 0.0185, 0.005, 28, true, true);
  // Dark waste throat cavity beneath the pop-up plug
  darkB.addCylinder(drainU, baseY + 0.002, drainD, 0.019, 0.019, 0.019, 24, true, true);

  // Subtle chrome overflow bezel ring centered on the back inner wall below the faucet
  const ovfY = rimY - 0.044;
  const ovfD = iBackD + 0.010;
  chromeB.addRingD(bMidU, ovfY, ovfD, 0.0095, 0.015, 0.006, 24);
  darkB.addCylinderAlongD(bMidU, ovfY, ovfD - 0.002, ovfD + 0.003, 0.009, 20);

  // ---- 4. MODERN CHROME SINGLE-LEVER FAUCET (sits squarely on flat rear ceramic deck y = 0.985) ----
  // d = 0.132 clears Room 02 wall hygiene dispenser (d_max = 0.110) with zero overlap while centering nicely on deck!
  const fU = bMidU;
  const fD = 0.132;
  // Base escutcheon collar ring flush on ceramic deck
  chromeB.addCylinder(fU, rimY, fD, 0.025, 0.023, 0.008, 28, true, true);
  // Tall sleek cylindrical body column
  chromeB.addCylinder(fU, rimY + 0.008, fD, 0.0185, 0.0185, 0.104, 28, false, true);
  // Angled rectangular modern spout extending forward over center of bowl (reach = 158 mm)
  // Build as cleanly beveled horizontal bar projecting from d = fD out to d = fD + 0.158
  chromeB.addRoundedPrism(fU - 0.013, fD - 0.004, fU + 0.013, fD + 0.158, rimY + 0.088, rimY + 0.106, 0.004, 0.002, 4);
  // Subtle underside chrome aerator nozzle collar directly above bowl center (d = 0.274)
  chromeB.addCylinder(fU, rimY + 0.079, fD + 0.142, 0.011, 0.011, 0.011, 20, true, true);
  darkB.addCylinder(fU, rimY + 0.0785, fD + 0.142, 0.0085, 0.0085, 0.002, 18, true, false);
  // Single-lever cartridge cap + slim stem + flat modern lever handle blade
  chromeB.addCylinder(fU, rimY + 0.112, fD, 0.018, 0.018, 0.016, 28, false, true);
  chromeB.addCylinder(fU, rimY + 0.128, fD - 0.002, 0.009, 0.009, 0.010, 20, false, true);
  chromeB.addRoundedPrism(fU - 0.011, fD - 0.016, fU + 0.011, fD + 0.072, rimY + 0.136, rimY + 0.144, 0.003, 0.0015, 3);

  // ---- 5. INTERNAL 3D PLUMBING (inside closed vanity carcass for complete realism) ----
  // Drain tailpiece descending from underside of ceramic basin down to bottle trap
  plumbingB.addCylinder(drainU, 0.435, drainD, 0.016, 0.016, baseY - 0.435, 16, false, true);
  // Bottle trap body
  plumbingB.addCylinder(drainU, 0.375, drainD, 0.028, 0.028, 0.082, 20, true, true);
  // Horizontal waste discharge pipe straight to back wall + wall flange
  plumbingB.addCylinderAlongD(drainU, 0.430, 0.002, drainD, 0.016, 16);
  chromeB.addCylinderAlongD(drainU, 0.430, 0.000, 0.010, 0.032, 20);
  // Hot & cold vertical braided supply lines & wall angle valves
  for (const sgn of [-1, 1]) {
    const su = fU + sgn * 0.055;
    plumbingB.addCylinder(su, 0.540, 0.050, 0.0055, 0.0055, baseY - 0.540, 12, true, true);
    chromeB.addCylinderAlongD(su, 0.545, 0.000, 0.058, 0.012, 12);
  }

  // Transform every builder from local (u, y, d) -> world (x, y, z)
  const applyXform = (b) => {
    for (let i = 0; i < b.positions.length; i += 3) {
      const [wx, wy, wz] = xform(b.positions[i], b.positions[i + 1], b.positions[i + 2]);
      b.positions[i] = wx;
      b.positions[i + 1] = wy;
      b.positions[i + 2] = wz;
    }
    for (let i = 0; i < b.normals.length; i += 3) {
      const [nx, ny, nz] = xformN(b.normals[i], b.normals[i + 1], b.normals[i + 2]);
      b.normals[i] = nx;
      b.normals[i + 1] = ny;
      b.normals[i + 2] = nz;
    }
    return b;
  };

  return [
    { suffix: 'Vanity Plinth', mat: 'Washbasin vanity taupe plinth', builder: applyXform(plinthB) },
    { suffix: 'Vanity Cabinet', mat: 'Washbasin vanity warm ivory', builder: applyXform(cabinetB) },
    { suffix: 'Vanity Shadow Reveals', mat: 'Washbasin dark drain interior', builder: applyXform(shadowB) },
    { suffix: 'Vanity Double Doors', mat: 'Washbasin vanity warm ivory', builder: applyXform(doorsB) },
    { suffix: 'Vanity Countertop', mat: 'Washbasin vanity countertop', builder: applyXform(counterB) },
    { suffix: 'Ceramic Vessel Basin', mat: 'Washbasin glazed ceramic', builder: applyXform(ceramicB) },
    { suffix: 'Chrome Mixer Faucet & Drain', mat: 'Washbasin polished chrome', builder: applyXform(chromeB) },
    { suffix: 'Drain & Overflow Recesses', mat: 'Washbasin dark drain interior', builder: applyXform(darkB) },
    { suffix: 'Internal Plumbing Trap', mat: 'Washbasin plumbing PVC', builder: applyXform(plumbingB) },
  ];
}

function ensureMaterial(gltf, name, matDef) {
  let idx = (gltf.materials || []).findIndex((m) => m?.name === name);
  if (idx >= 0) return idx;
  idx = gltf.materials.length;
  gltf.materials.push({ name, ...matDef });
  return idx;
}

function ensureWashbasinMaterials(gltf) {
  return {
    'Washbasin glazed ceramic': ensureMaterial(gltf, 'Washbasin glazed ceramic', {
      pbrMetallicRoughness: { baseColorFactor: [0.95, 0.94, 0.91, 1.0], metallicFactor: 0.0, roughnessFactor: 0.08 },
      extensions: { KHR_materials_clearcoat: { clearcoatFactor: 1.0, clearcoatRoughnessFactor: 0.05 } },
      doubleSided: false,
    }),
    'Washbasin polished chrome': ensureMaterial(gltf, 'Washbasin polished chrome', {
      pbrMetallicRoughness: { baseColorFactor: [0.80, 0.81, 0.83, 1.0], metallicFactor: 1.0, roughnessFactor: 0.14 },
      doubleSided: false,
    }),
    'Washbasin dark drain interior': ensureMaterial(gltf, 'Washbasin dark drain interior', {
      pbrMetallicRoughness: { baseColorFactor: [0.012, 0.013, 0.015, 1.0], metallicFactor: 0.15, roughnessFactor: 0.86 },
      doubleSided: false,
    }),
    'Washbasin vanity warm ivory': ensureMaterial(gltf, 'Washbasin vanity warm ivory', {
      pbrMetallicRoughness: { baseColorFactor: [0.73, 0.66, 0.54, 1.0], metallicFactor: 0.0, roughnessFactor: 0.48 },
      doubleSided: false,
    }),
    'Washbasin vanity countertop': ensureMaterial(gltf, 'Washbasin vanity countertop', {
      pbrMetallicRoughness: { baseColorFactor: [0.83, 0.78, 0.69, 1.0], metallicFactor: 0.0, roughnessFactor: 0.28 },
      extensions: { KHR_materials_clearcoat: { clearcoatFactor: 0.22, clearcoatRoughnessFactor: 0.18 } },
      doubleSided: false,
    }),
    'Washbasin vanity taupe plinth': ensureMaterial(gltf, 'Washbasin vanity taupe plinth', {
      pbrMetallicRoughness: { baseColorFactor: [0.15, 0.11, 0.085, 1.0], metallicFactor: 0.0, roughnessFactor: 0.68 },
      doubleSided: false,
    }),
    'Washbasin plumbing PVC': ensureMaterial(gltf, 'Washbasin plumbing PVC', {
      pbrMetallicRoughness: { baseColorFactor: [0.58, 0.60, 0.62, 1.0], metallicFactor: 0.35, roughnessFactor: 0.38 },
      doubleSided: false,
    }),
  };
}

function appendGeometryMesh(gltf, binChunks, curLen, builder, name, materialIndex) {
  const posArr = new Float32Array(builder.positions);
  const nrmArr = new Float32Array(builder.normals);
  const uvArr = new Float32Array(builder.uvs);
  const idxArr = posArr.length / 3 > 65535
    ? new Uint32Array(builder.indices)
    : new Uint16Array(builder.indices);

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < posArr.length; i += 3) {
    min[0] = Math.min(min[0], posArr[i]); min[1] = Math.min(min[1], posArr[i + 1]); min[2] = Math.min(min[2], posArr[i + 2]);
    max[0] = Math.max(max[0], posArr[i]); max[1] = Math.max(max[1], posArr[i + 1]); max[2] = Math.max(max[2], posArr[i + 2]);
  }

  function pushBuf(typed, target) {
    const raw = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (curLen % 4)) % 4;
    if (pad) {
      binChunks.push(Buffer.alloc(pad, 0));
      curLen += pad;
    }
    const bvIdx = gltf.bufferViews.length;
    gltf.bufferViews.push({ buffer: 0, byteOffset: curLen, byteLength: raw.length, target });
    binChunks.push(raw);
    curLen += raw.length;
    return bvIdx;
  }

  const posBv = pushBuf(posArr, 34962);
  const nrmBv = pushBuf(nrmArr, 34962);
  const uvBv = pushBuf(uvArr, 34962);
  const idxBv = pushBuf(idxArr, 34963);

  const vertCount = posArr.length / 3;
  const posAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: posBv, componentType: 5126, count: vertCount, type: 'VEC3', min, max });
  const nrmAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: nrmBv, componentType: 5126, count: vertCount, type: 'VEC3' });
  const uvAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: uvBv, componentType: 5126, count: vertCount, type: 'VEC2' });
  const idxAcc = gltf.accessors.length;
  gltf.accessors.push({ bufferView: idxBv, componentType: idxArr instanceof Uint32Array ? 5125 : 5123, count: idxArr.length, type: 'SCALAR' });

  const meshIdx = gltf.meshes.length;
  gltf.meshes.push({ name, primitives: [{ attributes: { POSITION: posAcc, NORMAL: nrmAcc, TEXCOORD_0: uvAcc }, indices: idxAcc, material: materialIndex }] });
  const nodeIdx = gltf.nodes.length;
  gltf.nodes.push({ name, mesh: meshIdx });
  gltf.scenes[gltf.scene || 0].nodes.push(nodeIdx);
  return { curLen, triCount: idxArr.length / 3 };
}

function updateGlbForUnits(filePath, targetUnits) {
  const { gltf, bin } = readGlb(filePath);
  const removeSet = new Set();
  for (const u of targetUnits) for (const nm of u.oldNodes) removeSet.add(nm);
  const removed = removeNodesByName(gltf, removeSet);

  gltf.extensionsUsed = gltf.extensionsUsed || [];
  if (!gltf.extensionsUsed.includes('KHR_materials_clearcoat')) {
    gltf.extensionsUsed.push('KHR_materials_clearcoat');
  }
  const matMap = ensureWashbasinMaterials(gltf);
  const binChunks = [bin];
  let curLen = bin.length;
  let totalNewTris = 0;
  let totalNewNodes = 0;

  for (const u of targetUnits) {
    const label = u.id.replace('medical_room_', 'Room ');
    const parts = buildUnitMeshes(u);
    for (const part of parts) {
      const res = appendGeometryMesh(gltf, binChunks, curLen, part.builder, `${label} ${part.suffix}`, matMap[part.mat]);
      curLen = res.curLen;
      totalNewTris += res.triCount;
      totalNewNodes++;
    }
  }

  const finalBin = Buffer.concat(binChunks);
  gltf.buffers[0].byteLength = finalBin.length;
  const out = writeGlb(filePath, gltf, finalBin);
  return { file: path.relative(ROOT, filePath), bytes: out.length, sha256: sha256Short(out), removedCount: removed.length, newNodes: totalNewNodes, newTris: totalNewTris };
}

const modularStats = [];
for (const u of UNITS) {
  const st = updateGlbForUnits(path.join(ROOT, u.file), [u]);
  modularStats.push(st);
  touchAsset(u.id);
}
const monoStats = updateGlbForUnits(MONO_GLB, UNITS);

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
console.log(JSON.stringify({ modularStats, monoStats, totalModularGlbBytes: totalBytes, validation }, null, 2));
if (!validation.ok) process.exit(1);

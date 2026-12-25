import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const COUNTER_GLB = path.join(ROOT, 'models/attachments/counters/counter_reception.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// Remove all 10 primitive placeholder workstation nodes (both duplicate right-side and old left-side)
const OLD_PC_NODES = new Set([
  'Computer monitor',
  'Computer monitor.001',
  'Keyboard',
  'Keyboard.001',
  'Monitor base',
  'Monitor base.001',
  'Monitor support',
  'Monitor support.001',
  'Mouse',
  'Mouse.001',
]);

// Exact coordinates on Reception Staff Worktop inside buildSignatureReception():
// worktop BoxGeometry(2.14, 0.044, 0.86) centered at (1.31, 0.75, -7.32)
// => x ∈ [0.24, 2.38], z ∈ [-7.75, -6.89], top surface y = 0.772 m
// Receptionist sits at z ≈ -6.36 facing -Z (display screen faces +Z toward receptionist!)
const DESK = {
  topY: 0.772,
  centerX: 1.28,
  standZ: -7.50,
  keyboardZ: -7.19,
  mouseX: 0.945, // Receptionist's right hand (facing -Z => right is -X)
  mouseZ: -7.185,
};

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

const vAdd = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vSub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vScale = (v, s) => [v[0] * s, v[1] * s, v[2] * s];
const vCross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vDot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vNorm = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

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
    const g = vCross(vSub(v1, v0), vSub(v2, v0));
    const base = positions.length / 3;
    positions.push(...v0, ...v1, ...v2, ...v3);
    normals.push(...n, ...n, ...n, ...n);
    uvs.push(...uv0, ...uv1, ...uv2, ...uv3);
    if (vDot(g, n) >= 0) indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }

  function addBox(x0, y0, z0, x1, y1, z1, ptFn = (p) => p, nFn = (n) => n) {
    const P = (x, y, z) => ptFn([x, y, z]);
    const N = (n) => vNorm(nFn(n));
    pushQuadOriented(P(x0, y0, z0), P(x1, y0, z0), P(x1, y0, z1), P(x0, y0, z1), N([0, -1, 0]), [0, 0], [1, 0], [1, 1], [0, 1]);
    pushQuadOriented(P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0), P(x0, y1, z0), N([0, 1, 0]), [0, 0], [1, 0], [1, 1], [0, 1]);
    pushQuadOriented(P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0), N([-1, 0, 0]), [0, 0], [1, 0], [1, 1], [0, 1]);
    pushQuadOriented(P(x1, y0, z1), P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), N([1, 0, 0]), [0, 0], [1, 0], [1, 1], [0, 1]);
    pushQuadOriented(P(x1, y0, z0), P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0), N([0, 0, -1]), [0, 0], [1, 0], [1, 1], [0, 1]);
    pushQuadOriented(P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1), N([0, 0, 1]), [0, 0], [1, 0], [1, 1], [0, 1]);
  }

  // Exact UV-mapped screen quad facing +Z (viewed from receptionist looking -Z, left=+X, right=-X!)
  // IMPORTANT: Check screen orientation when receptionist sits at z = -6.36 looking toward -Z:
  //   Forward = (0, 0, -1), Up = (0, 1, 0) => Screen RIGHT is cross((0,0,-1),(0,1,0)) = (-1, 0, 0)!
  //   So x_max (right from lobby) is LEFT edge of UI (u=0), and x_min (left from lobby) is RIGHT edge of UI (u=1)!
  function addScreenQuadFacingPlusZ(x0, y0, x1, y1, z, ptFn, nFn) {
    const bl = ptFn([x1, y0, z]); // receptionist bottom-left (u=0, v=0)
    const br = ptFn([x0, y0, z]); // receptionist bottom-right (u=1, v=0)
    const tr = ptFn([x0, y1, z]); // receptionist top-right (u=1, v=1)
    const tl = ptFn([x1, y1, z]); // receptionist top-left (u=0, v=1)
    const n = vNorm(nFn([0, 0, 1]));
    pushQuadOriented(bl, br, tr, tl, n, [0, 0], [1, 0], [1, 1], [0, 1]);
  }

  // Rounded-corner extruded prism in the XY plane (extruded along Z, great for slim monitor housing & bezel!)
  function addRoundedPanelXY(x0, y0, x1, y1, z0, z1, r, bevelZ = 0.002, bevelIn = 0.003, ptFn = (p) => p, nFn = (n) => n) {
    const loop = roundedRect2D(x0, y0, x1, y1, r, 6);
    const cx = (x0 + x1) * 0.5, cy = (y0 + y1) * 0.5;
    const hw = (x1 - x0) * 0.5, hh = (y1 - y0) * 0.5;
    const n = loop.length;
    const inset = (p, amt) => [
      cx + (p[0] - cx) * (hw > 0 ? Math.max(0.1, (hw - amt) / hw) : 1),
      cy + (p[1] - cy) * (hh > 0 ? Math.max(0.1, (hh - amt) / hh) : 1),
    ];
    const rings = bevelZ > 0 ? [
      loop.map((p) => { const q = inset(p, bevelIn); return ptFn([q[0], q[1], z0]); }),
      loop.map((p) => ptFn([p[0], p[1], z0 + bevelZ])),
      loop.map((p) => ptFn([p[0], p[1], z1 - bevelZ])),
      loop.map((p) => { const q = inset(p, bevelIn); return ptFn([q[0], q[1], z1]); }),
    ] : [
      loop.map((p) => ptFn([p[0], p[1], z0])),
      loop.map((p) => ptFn([p[0], p[1], z1])),
    ];
    const midC = ptFn([cx, cy, (z0 + z1) * 0.5]);
    for (let rIdx = 0; rIdx < rings.length - 1; rIdx++) {
      const A = rings[rIdx], B = rings[rIdx + 1];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const p0 = A[i], p1 = A[j], p2 = B[j], p3 = B[i];
        let g = vCross(vSub(p1, p0), vSub(p3, p0));
        const mid = vScale(vAdd(vAdd(p0, p1), vAdd(p2, p3)), 0.25);
        if (vDot(g, vSub(mid, midC)) < 0) g = vScale(g, -1);
        pushQuadOriented(p0, p1, p2, p3, vNorm(g), [i / n, rIdx / rings.length], [j / n, rIdx / rings.length], [j / n, (rIdx + 1) / rings.length], [i / n, (rIdx + 1) / rings.length]);
      }
    }
    // Back cap (-Z)
    const backC = ptFn([cx, cy, z0]), nBack = vNorm(nFn([0, 0, -1]));
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const g = vCross(vSub(rings[0][i], backC), vSub(rings[0][j], backC));
      if (vDot(g, nBack) >= 0) pushTri(backC, rings[0][i], rings[0][j], nBack, nBack, nBack, [0.5, 0.5], [i / n, 0], [j / n, 0]);
      else pushTri(backC, rings[0][j], rings[0][i], nBack, nBack, nBack, [0.5, 0.5], [j / n, 0], [i / n, 0]);
    }
    // Front cap (+Z)
    const topR = rings[rings.length - 1];
    const frontC = ptFn([cx, cy, z1]), nFront = vNorm(nFn([0, 0, 1]));
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const g = vCross(vSub(topR[i], frontC), vSub(topR[j], frontC));
      if (vDot(g, nFront) >= 0) pushTri(frontC, topR[i], topR[j], nFront, nFront, nFront, [0.5, 0.5], [i / n, 1], [j / n, 1]);
      else pushTri(frontC, topR[j], topR[i], nFront, nFront, nFront, [0.5, 0.5], [j / n, 1], [i / n, 1]);
    }
  }

  // Rounded-corner slab in XZ plane (extruded along Y, great for monitor base & keyboard chassis)
  function addRoundedSlabXZ(x0, z0, x1, z1, y0, y1, r, bevel = 0.002, ptFn = (p) => p, nFn = (n) => n) {
    const loop = roundedRect2D(x0, z0, x1, z1, r, 6);
    const cx = (x0 + x1) * 0.5, cz = (z0 + z1) * 0.5;
    const hw = (x1 - x0) * 0.5, hz = (z1 - z0) * 0.5;
    const n = loop.length;
    const inset = (p, amt) => [
      cx + (p[0] - cx) * (hw > 0 ? Math.max(0.1, (hw - amt) / hw) : 1),
      cz + (p[1] - cz) * (hz > 0 ? Math.max(0.1, (hz - amt) / hz) : 1),
    ];
    const rings = bevel > 0 ? [
      loop.map((p) => { const q = inset(p, bevel); return ptFn([q[0], y0, q[1]]); }),
      loop.map((p) => ptFn([p[0], y0 + bevel, p[1]])),
      loop.map((p) => ptFn([p[0], y1 - bevel, p[1]])),
      loop.map((p) => { const q = inset(p, bevel); return ptFn([q[0], y1, q[1]]); }),
    ] : [
      loop.map((p) => ptFn([p[0], y0, p[1]])),
      loop.map((p) => ptFn([p[0], y1, p[1]])),
    ];
    const midC = ptFn([cx, (y0 + y1) * 0.5, cz]);
    for (let rIdx = 0; rIdx < rings.length - 1; rIdx++) {
      const A = rings[rIdx], B = rings[rIdx + 1];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const p0 = A[i], p1 = A[j], p2 = B[j], p3 = B[i];
        let g = vCross(vSub(p1, p0), vSub(p3, p0));
        const mid = vScale(vAdd(vAdd(p0, p1), vAdd(p2, p3)), 0.25);
        if (vDot(g, vSub(mid, midC)) < 0) g = vScale(g, -1);
        pushQuadOriented(p0, p1, p2, p3, vNorm(g), [i / n, rIdx / rings.length], [j / n, rIdx / rings.length], [j / n, (rIdx + 1) / rings.length], [i / n, (rIdx + 1) / rings.length]);
      }
    }
    const topR = rings[rings.length - 1], topC = ptFn([cx, y1, cz]), nUp = vNorm(nFn([0, 1, 0]));
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const g = vCross(vSub(topR[i], topC), vSub(topR[j], topC));
      if (vDot(g, nUp) >= 0) pushTri(topC, topR[i], topR[j], nUp, nUp, nUp, [0.5, 0.5], [i / n, 1], [j / n, 1]);
      else pushTri(topC, topR[j], topR[i], nUp, nUp, nUp, [0.5, 0.5], [j / n, 1], [i / n, 1]);
    }
    const botR = rings[0], botC = ptFn([cx, y0, cz]), nDn = vNorm(nFn([0, -1, 0]));
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const g = vCross(vSub(botR[i], botC), vSub(botR[j], botC));
      if (vDot(g, nDn) >= 0) pushTri(botC, botR[i], botR[j], nDn, nDn, nDn, [0.5, 0.5], [i / n, 0], [j / n, 0]);
      else pushTri(botC, botR[j], botR[i], nDn, nDn, nDn, [0.5, 0.5], [j / n, 0], [i / n, 0]);
    }
  }

  // Smooth cylinder between two 3D points (scroll wheel, rubber feet, pivot barrel)
  function addSegmentCylinder(p0, p1, r0, r1, segs = 16) {
    const axis = vSub(p1, p0);
    const len = Math.hypot(axis[0], axis[1], axis[2]);
    if (len < 1e-6) return;
    const dir = vScale(axis, 1 / len);
    const ref = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const t1 = vNorm(vCross(dir, ref));
    const t2 = vNorm(vCross(dir, t1));
    const ring0 = [], ring1 = [], radNs = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const rd = vAdd(vScale(t1, Math.cos(a)), vScale(t2, Math.sin(a)));
      ring0.push(vAdd(p0, vScale(rd, r0)));
      ring1.push(vAdd(p1, vScale(rd, r1)));
      radNs.push(rd);
    }
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const base = positions.length / 3;
      const a = ring0[i], b = ring0[j], c = ring1[j], d = ring1[i];
      positions.push(...a, ...b, ...c, ...d);
      normals.push(...radNs[i], ...radNs[j], ...radNs[j], ...radNs[i]);
      uvs.push(i / segs, 0, (i + 1) / segs, 0, (i + 1) / segs, 1, i / segs, 1);
      const g = vCross(vSub(b, a), vSub(c, a));
      if (vDot(g, radNs[i]) >= 0) indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      else indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
    const n0 = vScale(dir, -1);
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const g0 = vCross(vSub(ring0[i], p0), vSub(ring0[j], p0));
      if (vDot(g0, n0) >= 0) pushTri(p0, ring0[i], ring0[j], n0, n0, n0, [0.5, 0.5], [0, 0], [1, 0]);
      else pushTri(p0, ring0[j], ring0[i], n0, n0, n0, [0.5, 0.5], [1, 0], [0, 0]);
      const g1 = vCross(vSub(ring1[i], p1), vSub(ring1[j], p1));
      if (vDot(g1, dir) >= 0) pushTri(p1, ring1[i], ring1[j], dir, dir, dir, [0.5, 0.5], [0, 1], [1, 1]);
      else pushTri(p1, ring1[j], ring1[i], dir, dir, dir, [0.5, 0.5], [1, 1], [0, 1]);
    }
  }

  // Smooth sculpted ergonomic wireless mouse dome resting dead-flush on y0
  function addErgonomicMouse(cx, y0, cz, halfW, halfL, maxH) {
    const segs = 28;
    const rings = [];
    const stations = [
      { s: 1.00, h: 0.000 },
      { s: 0.99, h: 0.008 },
      { s: 0.91, h: 0.017 },
      { s: 0.77, h: 0.025 },
      { s: 0.56, h: 0.031 },
      { s: 0.30, h: 0.035 },
      { s: 0.08, h: maxH },
    ];
    for (const st of stations) {
      const ring = [];
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        // Slightly fuller palm arch toward receptionist (+Z) and sleek tapered front (-Z)
        const rearBoost = sa > 0 ? 1.0 + 0.14 * sa * (1 - st.s * 0.45) : 1.0 - 0.08 * (-sa) * (1 - st.s * 0.5);
        const hBias = sa > 0 ? 1.05 : 0.88 - 0.12 * (-sa);
        const x = cx + ca * halfW * st.s;
        const z = cz + sa * halfL * st.s;
        const y = y0 + st.h * Math.min(1.0, rearBoost * hBias);
        ring.push([x, y, z]);
      }
      rings.push(ring);
    }
    const baseVert = positions.length / 3;
    const accN = Array.from({ length: rings.length * segs }, () => [0, 0, 0]);
    for (let r = 0; r < rings.length; r++) {
      for (let i = 0; i < segs; i++) {
        const p = rings[r][i];
        positions.push(p[0], p[1], p[2]);
        normals.push(0, 1, 0);
        uvs.push(i / segs, r / (rings.length - 1));
      }
    }
    const centerIn = [cx, y0 + 0.008, cz];
    for (let r = 0; r < rings.length - 1; r++) {
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        const i0 = r * segs + i, i1 = r * segs + j, i2 = (r + 1) * segs + j, i3 = (r + 1) * segs + i;
        const p0 = rings[r][i], p1 = rings[r][j], p2 = rings[r + 1][j], p3 = rings[r + 1][i];
        const mid = vScale(vAdd(vAdd(p0, p1), vAdd(p2, p3)), 0.25);
        const ref = r >= rings.length - 2 ? [0, 1, 0] : vNorm(vSub(mid, centerIn));
        let g = vCross(vSub(p1, p0), vSub(p2, p0));
        if (vDot(g, ref) >= 0) indices.push(baseVert + i0, baseVert + i1, baseVert + i2, baseVert + i0, baseVert + i2, baseVert + i3);
        else { indices.push(baseVert + i0, baseVert + i2, baseVert + i1, baseVert + i0, baseVert + i3, baseVert + i2); g = vScale(g, -1); }
        const gn = vNorm(g);
        for (const vi of [i0, i1, i2, i3]) {
          accN[vi][0] += gn[0]; accN[vi][1] += gn[1]; accN[vi][2] += gn[2];
        }
      }
    }
    for (let vi = 0; vi < rings.length * segs; vi++) {
      const nn = vNorm(accN[vi]);
      normals[(baseVert + vi) * 3] = nn[0];
      normals[(baseVert + vi) * 3 + 1] = nn[1];
      normals[(baseVert + vi) * 3 + 2] = nn[2];
    }
    // Top cap
    const topR = rings[rings.length - 1], topC = [cx, y0 + maxH, cz + 0.004];
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const g = vCross(vSub(topR[i], topC), vSub(topR[j], topC));
      if (g[1] >= 0) pushTri(topC, topR[i], topR[j], [0, 1, 0], [0, 1, 0], [0, 1, 0], [0.5, 0.5], [0, 1], [1, 1]);
      else pushTri(topC, topR[j], topR[i], [0, 1, 0], [0, 1, 0], [0, 1, 0], [0.5, 0.5], [1, 1], [0, 1]);
    }
    // Flat bottom on desk y0
    const botR = rings[0], botC = [cx, y0, cz];
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const g = vCross(vSub(botR[i], botC), vSub(botR[j], botC));
      if (g[1] <= 0) pushTri(botC, botR[i], botR[j], [0, -1, 0], [0, -1, 0], [0, -1, 0], [0.5, 0.5], [0, 0], [1, 0]);
      else pushTri(botC, botR[j], botR[i], [0, -1, 0], [0, -1, 0], [0, -1, 0], [0.5, 0.5], [1, 0], [0, 0]);
    }
  }

  return { positions, normals, uvs, indices, addBox, addScreenQuadFacingPlusZ, addRoundedPanelXY, addRoundedSlabXZ, addSegmentCylinder, addErgonomicMouse };
}

function roundedRect2D(x0, y0, x1, y1, r, cornerSegs = 6) {
  const cx = (x0 + x1) * 0.5, cy = (y0 + y1) * 0.5;
  const hw = (x1 - x0) * 0.5, hy = (y1 - y0) * 0.5;
  const rad = Math.max(0.001, Math.min(r, hw - 0.001, hy - 0.001));
  const corners = [
    { cx: cx + hw - rad, cy: cy + hy - rad, a0: 0, a1: Math.PI * 0.5 },
    { cx: cx - hw + rad, cy: cy + hy - rad, a0: Math.PI * 0.5, a1: Math.PI },
    { cx: cx - hw + rad, cy: cy - hy + rad, a0: Math.PI, a1: Math.PI * 1.5 },
    { cx: cx + hw - rad, cy: cy - hy + rad, a0: Math.PI * 1.5, a1: Math.PI * 2 },
  ];
  const pts = [];
  for (let ci = 0; ci < 4; ci++) {
    const c = corners[ci];
    for (let s = 0; s <= cornerSegs; s++) {
      const a = c.a0 + (s / cornerSegs) * (c.a1 - c.a0);
      pts.push([c.cx + rad * Math.cos(a), c.cy + rad * Math.sin(a)]);
    }
  }
  return pts;
}

function buildWorkstationMeshes() {
  const { topY, centerX, standZ, keyboardZ, mouseX, mouseZ } = DESK;

  const housingB = createBuilder();
  const displayB = createBuilder();
  const standB = createBuilder();
  const baseB = createBuilder();
  const keyboardB = createBuilder();
  const mouseB = createBuilder();

  // ---- 1. MONITOR BASE (solid weighted rectangular beveled slab flush on y = 0.772 m) ----
  const baseW = 0.238, baseD = 0.194, baseH = 0.009;
  baseB.addRoundedSlabXZ(
    centerX - baseW * 0.5, standZ - baseD * 0.52,
    centerX + baseW * 0.5, standZ + baseD * 0.48,
    topY, topY + baseH, 0.018, 0.002,
  );

  // ---- 2. ADJUSTABLE MONITOR STAND NECK & VESA MOUNT ----
  const monCenterY = topY + 0.300; // Center of 27" screen at y = 1.072 m
  const neckBotZ = standZ - 0.062;
  const neckTopZ = standZ - 0.044;
  // Lower collar anchored physically on top of base slab
  standB.addBox(centerX - 0.032, topY + baseH - 0.001, neckBotZ - 0.016, centerX + 0.032, topY + baseH + 0.016, neckBotZ + 0.018);
  // Twin slim brushed-aluminum vertical side rails forming an authentic cable pass-through window
  const neckTiltPt = ([x, y, z]) => {
    const t = (y - (topY + baseH)) / 0.295;
    return [x, y, z + t * (neckTopZ - neckBotZ)];
  };
  standB.addBox(centerX - 0.030, topY + baseH + 0.008, neckBotZ - 0.008, centerX - 0.013, monCenterY + 0.012, neckBotZ + 0.010, neckTiltPt);
  standB.addBox(centerX + 0.013, topY + baseH + 0.008, neckBotZ - 0.008, centerX + 0.030, monCenterY + 0.012, neckBotZ + 0.010, neckTiltPt);
  // Cross bridge & top cap closing the cable slot
  standB.addBox(centerX - 0.030, monCenterY - 0.030, neckBotZ - 0.008, centerX + 0.030, monCenterY + 0.025, neckBotZ + 0.012, neckTiltPt);
  standB.addBox(centerX - 0.030, topY + baseH + 0.042, neckBotZ - 0.008, centerX + 0.030, topY + baseH + 0.062, neckBotZ + 0.010, neckTiltPt);
  // Horizontal cylindrical pivot knuckle & VESA mounting arm reaching squarely into monitor rear housing
  const vesaZ = neckTopZ + 0.016;
  standB.addSegmentCylinder([centerX - 0.022, monCenterY, neckTopZ + 0.006], [centerX + 0.022, monCenterY, neckTopZ + 0.006], 0.013, 0.013, 16);
  standB.addBox(centerX - 0.042, monCenterY - 0.042, vesaZ - 0.016, centerX + 0.042, monCenterY + 0.042, vesaZ + 0.038);

  // ---- 3. REALISTIC 27" ULTRA-SLIM BEZEL MONITOR HOUSING & DISPLAY GLASS ----
  // Tilted gently backward (+4° so front glass looks slightly up toward seated receptionist eyes)
  const monW = 0.614; // Authentic 27" widescreen width (614 mm)
  const monH = 0.362; // Authentic 16:9 height + slim bottom chin (362 mm)
  const monZ = vesaZ + 0.036; // Front screen plane facing +Z toward receptionist
  const tilt = (-4 * Math.PI) / 180; // Top leans slightly toward -Z (away from receptionist)
  const cosT = Math.cos(tilt), sinT = Math.sin(tilt);
  const monPt = ([x, y, z]) => {
    const dy = y - monCenterY;
    const dz = z - monZ;
    return [x, monCenterY + dy * cosT - dz * sinT, monZ + dy * sinT + dz * cosT];
  };
  const monN = ([nx, ny, nz]) => [nx, ny * cosT - nz * sinT, ny * sinT + nz * cosT];

  // Outer ultra-slim rounded panel housing (tapers from 11 mm perimeter bezel frame)
  housingB.addRoundedPanelXY(
    centerX - monW * 0.5, monCenterY - monH * 0.5,
    centerX + monW * 0.5, monCenterY + monH * 0.5,
    monZ - 0.014, monZ,
    0.008, 0.002, 0.003,
    monPt, monN,
  );
  // Subtle contoured center rear electronics housing bump (receives VESA mount arm seamlessly!)
  housingB.addRoundedPanelXY(
    centerX - monW * 0.32, monCenterY - monH * 0.33,
    centerX + monW * 0.32, monCenterY + monH * 0.28,
    monZ - 0.030, monZ - 0.012,
    0.022, 0.006, 0.012,
    monPt, monN,
  );
  // Raised ultra-slim matte black bezel lip framing the active LCD glass area
  const bezSide = 0.0065, bezTop = 0.0065, bezBot = 0.018;
  housingB.addBox(centerX - monW * 0.5, monCenterY + monH * 0.5 - bezTop, monZ - 0.001, centerX + monW * 0.5, monCenterY + monH * 0.5, monZ + 0.0022, monPt, monN);
  housingB.addBox(centerX - monW * 0.5, monCenterY - monH * 0.5, monZ - 0.001, centerX + monW * 0.5, monCenterY - monH * 0.5 + bezBot, monZ + 0.0022, monPt, monN);
  housingB.addBox(centerX - monW * 0.5, monCenterY - monH * 0.5, monZ - 0.001, centerX - monW * 0.5 + bezSide, monCenterY + monH * 0.5, monZ + 0.0022, monPt, monN);
  housingB.addBox(centerX + monW * 0.5 - bezSide, monCenterY - monH * 0.5, monZ - 0.001, centerX + monW * 0.5, monCenterY + monH * 0.5, monZ + 0.0022, monPt, monN);

  // Active 16:9 reflective glass display surface (sits cleanly 1 mm behind front bezel lip!)
  displayB.addScreenQuadFacingPlusZ(
    centerX - monW * 0.5 + bezSide,
    monCenterY - monH * 0.5 + bezBot,
    centerX + monW * 0.5 - bezSide,
    monCenterY + monH * 0.5 - bezTop,
    monZ + 0.0008,
    monPt, monN,
  );

  // ---- 4. SLIM WIRELESS BLACK KEYBOARD (flush on y = 0.772 m, individual low-profile key rows!) ----
  const kbW = 0.432, kbD = 0.128;
  const kbX0 = centerX - 0.015 - kbW * 0.5;
  const kbX1 = centerX - 0.015 + kbW * 0.5;
  const kbZ0 = keyboardZ - kbD * 0.5; // Rear edge (toward monitor, slightly raised wedge!)
  const kbZ1 = keyboardZ + kbD * 0.5; // Front edge (toward receptionist)

  // Ergonomic wedged anodized chassis resting flush on desk (y = 0.772 .. 0.788 rear / 0.780 front)
  keyboardB.addRoundedSlabXZ(kbX0, kbZ0, kbX1, kbZ1, topY, topY + 0.0085, 0.008, 0.0018);
  // Subtle angled rear riser bar resting flush on desk for natural typing slope
  keyboardB.addRoundedSlabXZ(kbX0 + 0.008, kbZ0 + 0.002, kbX1 - 0.008, kbZ0 + 0.032, topY, topY + 0.0155, 0.006, 0.002);

  // Slight typing slope helper for placing keycaps directly on top of the angled chassis
  const keyTopY = (z) => {
    const t = Math.max(0, Math.min(1, (kbZ1 - z) / kbD));
    return topY + 0.008 + t * 0.007;
  };
  const addKeyRow = (xStart, zCenter, keyDepth, widths, gap = 0.003) => {
    let x = xStart;
    for (const kw of widths) {
      const ky0 = keyTopY(zCenter) - 0.002;
      keyboardB.addBox(x, ky0, zCenter - keyDepth * 0.5, x + kw, ky0 + 0.0052, zCenter + keyDepth * 0.5);
      x += kw + gap;
    }
  };
  const unit = 0.0165, kGap = 0.0028, rowGap = 0.0035, rowD = 0.0155;
  const kStart = kbX0 + 0.014;
  // Function row (compact slim keys)
  addKeyRow(kStart, kbZ0 + 0.016, 0.010, [0.022, ...Array(12).fill(0.0155), 0.018, 0.018, 0.018, 0.018], 0.0036);
  // Number row + nav/numpad hint
  addKeyRow(kStart, kbZ0 + 0.034, rowD, [...Array(13).fill(unit), 0.032, ...Array(4).fill(unit)], kGap);
  // QWERTY row
  addKeyRow(kStart, kbZ0 + 0.034 + (rowD + rowGap), rowD, [0.024, ...Array(12).fill(unit), 0.0245, ...Array(4).fill(unit)], kGap);
  // ASDF row
  addKeyRow(kStart, kbZ0 + 0.034 + 2 * (rowD + rowGap), rowD, [0.029, ...Array(11).fill(unit), 0.0388, ...Array(4).fill(unit)], kGap);
  // ZXCV row
  addKeyRow(kStart, kbZ0 + 0.034 + 3 * (rowD + rowGap), rowD, [0.038, ...Array(10).fill(unit), 0.049, ...Array(4).fill(unit)], kGap);
  // Spacebar & modifier row
  addKeyRow(kStart, kbZ0 + 0.034 + 4 * (rowD + rowGap), rowD, [0.023, 0.021, 0.023, 0.118, 0.022, 0.021, 0.021, 0.023, 0.022, 0.022, 0.022, 0.022], kGap);

  // ---- 5. ERGONOMIC WIRELESS OPTICAL MOUSE (flush on y = 0.772 m, natural right-hand position!) ----
  mouseB.addErgonomicMouse(mouseX, topY, mouseZ, 0.031, 0.056, 0.036);
  // Precision scroll wheel recessed cleanly along center top ridge
  mouseB.addSegmentCylinder(
    [mouseX - 0.0032, topY + 0.0265, mouseZ - 0.026],
    [mouseX + 0.0032, topY + 0.0265, mouseZ - 0.026],
    0.0068, 0.0068, 16,
  );

  return [
    { name: 'Reception Monitor Base', mat: 'Reception monitor stand metal', builder: baseB },
    { name: 'Reception Monitor Stand', mat: 'Reception monitor stand metal', builder: standB },
    { name: 'Reception Monitor Housing', mat: 'Reception monitor charcoal housing', builder: housingB },
    { name: 'Reception Monitor Display', mat: 'Reception monitor display glass', builder: displayB },
    { name: 'Reception Wireless Keyboard', mat: 'Reception keyboard matte black', builder: keyboardB },
    { name: 'Reception Wireless Mouse', mat: 'Reception mouse matte black', builder: mouseB },
  ];
}

function ensureMaterial(gltf, name, matDef) {
  let idx = (gltf.materials || []).findIndex((m) => m?.name === name);
  if (idx >= 0) return idx;
  idx = gltf.materials.length;
  gltf.materials.push({ name, ...matDef });
  return idx;
}

function ensurePcMaterials(gltf) {
  return {
    'Reception monitor charcoal housing': ensureMaterial(gltf, 'Reception monitor charcoal housing', {
      pbrMetallicRoughness: { baseColorFactor: [0.025, 0.027, 0.030, 1.0], metallicFactor: 0.12, roughnessFactor: 0.56 },
      doubleSided: false,
    }),
    'Reception monitor display glass': ensureMaterial(gltf, 'Reception monitor display glass', {
      pbrMetallicRoughness: { baseColorFactor: [0.92, 0.95, 0.98, 1.0], metallicFactor: 0.04, roughnessFactor: 0.10 },
      emissiveFactor: [0.22, 0.28, 0.34],
      extensions: { KHR_materials_clearcoat: { clearcoatFactor: 1.0, clearcoatRoughnessFactor: 0.05 } },
      doubleSided: false,
    }),
    'Reception monitor stand metal': ensureMaterial(gltf, 'Reception monitor stand metal', {
      pbrMetallicRoughness: { baseColorFactor: [0.18, 0.19, 0.21, 1.0], metallicFactor: 0.88, roughnessFactor: 0.32 },
      doubleSided: false,
    }),
    'Reception keyboard matte black': ensureMaterial(gltf, 'Reception keyboard matte black', {
      pbrMetallicRoughness: { baseColorFactor: [0.022, 0.024, 0.026, 1.0], metallicFactor: 0.10, roughnessFactor: 0.62 },
      doubleSided: false,
    }),
    'Reception mouse matte black': ensureMaterial(gltf, 'Reception mouse matte black', {
      pbrMetallicRoughness: { baseColorFactor: [0.026, 0.028, 0.031, 1.0], metallicFactor: 0.08, roughnessFactor: 0.44 },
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

function updateGlb(filePath) {
  const { gltf, bin } = readGlb(filePath);
  const removed = removeNodesByName(gltf, OLD_PC_NODES);
  gltf.extensionsUsed = gltf.extensionsUsed || [];
  if (!gltf.extensionsUsed.includes('KHR_materials_clearcoat')) {
    gltf.extensionsUsed.push('KHR_materials_clearcoat');
  }
  const matMap = ensurePcMaterials(gltf);
  const binChunks = [bin];
  let curLen = bin.length;
  const parts = buildWorkstationMeshes();
  let newTris = 0;
  for (const part of parts) {
    const res = appendGeometryMesh(gltf, binChunks, curLen, part.builder, part.name, matMap[part.mat]);
    curLen = res.curLen;
    newTris += res.triCount;
  }
  const finalBin = Buffer.concat(binChunks);
  gltf.buffers[0].byteLength = finalBin.length;
  const out = writeGlb(filePath, gltf, finalBin);
  return { file: path.relative(ROOT, filePath), bytes: out.length, sha256: sha256Short(out), removedCount: removed.length, newNodes: parts.length, newTris };
}

const counterStats = updateGlb(COUNTER_GLB);
const monoStats = updateGlb(MONO_GLB);

touchAsset('counter_reception');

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
console.log(JSON.stringify({ counterStats, monoStats, totalModularGlbBytes: totalBytes, validation }, null, 2));
if (!validation.ok) process.exit(1);

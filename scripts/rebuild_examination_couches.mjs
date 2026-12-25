import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// Exact positions, footprints & orientations of all 8 doctor-room examination couches
// (matching original Examination couch lower frame bounds exactly, 1.68 m x 0.62 m)
const COUCHES = [
  {
    id: 'medical_room_01',
    file: 'models/attachments/medical_equipment/medical_room_01.glb',
    cx: 5.840, cz: -3.140, headDir: '+X',
    stepLo: [5.580, -2.805], stepHi: [6.000, -2.495],
    oldNodes: [
      'Adjustable examination backrest',
      'Anti-slip examination step',
      'Clean disposable head sheet',
      'Clinical examination steel frame',
      'Examination couch lower frame',
      'Sage examination cushion',
    ],
  },
  {
    id: 'medical_room_02',
    file: 'models/attachments/medical_equipment/medical_room_02.glb',
    cx: 1.860, cz: -3.140, headDir: '-X',
    stepLo: [1.700, -2.805], stepHi: [2.120, -2.495],
    oldNodes: [
      'Adjustable examination backrest.001',
      'Anti-slip examination step.001',
      'Clean disposable head sheet.001',
      'Clinical examination steel frame.001',
      'Examination couch lower frame.001',
      'Sage examination cushion.001',
    ],
  },
  {
    id: 'medical_room_03',
    file: 'models/attachments/medical_equipment/medical_room_03.glb',
    cx: 11.800, cz: -1.210, headDir: '+Z',
    stepLo: [11.155, -1.470], stepHi: [11.465, -1.050],
    oldNodes: [
      'Expanded Adjustable examination backrest',
      'Expanded Anti-slip examination step',
      'Expanded Clean disposable head sheet',
      'Expanded Clinical examination steel frame',
      'Expanded Examination couch lower frame',
      'Expanded Sage examination cushion',
    ],
  },
  {
    id: 'medical_room_04',
    file: 'models/attachments/medical_equipment/medical_room_04.glb',
    cx: 8.180, cz: -7.120, headDir: '+Z',
    stepLo: [8.505, -7.330], stepHi: [8.815, -6.910],
    oldNodes: [
      'Expanded Adjustable examination backrest.001',
      'Expanded Anti-slip examination step.001',
      'Expanded Clean disposable head sheet.001',
      'Expanded Clinical examination steel frame.001',
      'Expanded Examination couch lower frame.001',
      'Expanded Sage examination cushion.001',
    ],
  },
  {
    id: 'medical_room_05',
    file: 'models/attachments/medical_equipment/medical_room_05.glb',
    cx: 10.169, cz: -13.806, headDir: '+X',
    stepLo: [9.910, -13.568], stepHi: [10.330, -13.258],
    oldNodes: [
      'Expanded Adjustable examination backrest.002',
      'Expanded Anti-slip examination step.002',
      'Expanded Clean disposable head sheet.002',
      'Expanded Clinical examination steel frame.002',
      'Expanded Examination couch lower frame.002',
      'Expanded Sage examination cushion.002',
    ],
  },
  {
    id: 'medical_room_06',
    file: 'models/attachments/medical_equipment/medical_room_06.glb',
    cx: 10.169, cz: -16.881, headDir: '+X',
    stepLo: [9.910, -16.629], stepHi: [10.330, -16.319],
    oldNodes: [
      'Expanded Adjustable examination backrest.003',
      'Expanded Anti-slip examination step.003',
      'Expanded Clean disposable head sheet.003',
      'Expanded Clinical examination steel frame.003',
      'Expanded Examination couch lower frame.003',
      'Expanded Sage examination cushion.003',
    ],
  },
  {
    id: 'medical_room_07',
    file: 'models/attachments/medical_equipment/medical_room_07.glb',
    cx: -2.451, cz: -13.806, headDir: '+X',
    stepLo: [-2.710, -13.568], stepHi: [-2.290, -13.258],
    oldNodes: [
      'Expanded Adjustable examination backrest.004',
      'Expanded Anti-slip examination step.004',
      'Expanded Clean disposable head sheet.004',
      'Expanded Clinical examination steel frame.004',
      'Expanded Examination couch lower frame.004',
      'Expanded Sage examination cushion.004',
    ],
  },
  {
    id: 'medical_room_08',
    file: 'models/attachments/medical_equipment/medical_room_08.glb',
    cx: -2.451, cz: -16.881, headDir: '+X',
    stepLo: [-2.710, -16.629], stepHi: [-2.290, -16.319],
    oldNodes: [
      'Expanded Adjustable examination backrest.005',
      'Expanded Anti-slip examination step.005',
      'Expanded Clean disposable head sheet.005',
      'Expanded Clinical examination steel frame.005',
      'Expanded Examination couch lower frame.005',
      'Expanded Sage examination cushion.005',
    ],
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
const vAdd = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vSub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vScale = (v, s) => [v[0] * s, v[1] * s, v[2] * s];
const vCross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vDot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vNorm = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

// Proper right-handed local (u, y, w) -> world (x, y, z) transform (det = +1)
// u: -foot .. +head, y: height above floor (0 = floor), w: lateral width across couch
function makeXform(couch) {
  const { cx, cz, headDir } = couch;
  return (u, y, w) => {
    if (headDir === '+X') return [cx + u, y, cz + w];
    if (headDir === '-X') return [cx - u, y, cz - w];
    if (headDir === '+Z') return [cx - w, y, cz + u];
    return [cx + w, y, cz - u];
  };
}
function makeXformN(couch) {
  const { headDir } = couch;
  return (nu, ny, nw) => {
    if (headDir === '+X') return [nu, ny, nw];
    if (headDir === '-X') return [-nu, ny, -nw];
    if (headDir === '+Z') return [-nw, ny, nu];
    return [nw, ny, -nu];
  };
}

// Local frame builder producing mathematically oriented outward normals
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

  // Axis-aligned box in local (u, y, w) space (optionally mapped via postPt/postN for tilted backrest)
  function addBox(u0, y0, w0, u1, y1, w1, ptFn = (p) => p, nFn = (n) => n) {
    const P = (u, y, w) => ptFn([u, y, w]);
    const N = (n) => vNorm(nFn(n));
    pushQuadOriented(P(u0, y0, w0), P(u1, y0, w0), P(u1, y0, w1), P(u0, y0, w1), N([0, -1, 0]), [0, 0], [1, 0], [1, 1], [0, 1]);
    pushQuadOriented(P(u0, y1, w1), P(u1, y1, w1), P(u1, y1, w0), P(u0, y1, w0), N([0, 1, 0]), [0, 0], [1, 0], [1, 1], [0, 1]);
    pushQuadOriented(P(u0, y0, w0), P(u0, y0, w1), P(u0, y1, w1), P(u0, y1, w0), N([-1, 0, 0]), [0, 0], [1, 0], [1, 1], [0, 1]);
    pushQuadOriented(P(u1, y0, w1), P(u1, y0, w0), P(u1, y1, w0), P(u1, y1, w1), N([1, 0, 0]), [0, 0], [1, 0], [1, 1], [0, 1]);
    pushQuadOriented(P(u1, y0, w0), P(u0, y0, w0), P(u0, y1, w0), P(u1, y1, w0), N([0, 0, -1]), [0, 0], [1, 0], [1, 1], [0, 1]);
    pushQuadOriented(P(u0, y0, w1), P(u1, y0, w1), P(u1, y1, w1), P(u0, y1, w1), N([0, 0, 1]), [0, 0], [1, 0], [1, 1], [0, 1]);
  }

  // Smooth cylinder between ANY two 3D points p0 -> p1
  function addSegmentCylinder(p0, p1, r0, r1, segs = 16, cap0 = true, cap1 = true) {
    const axis = vSub(p1, p0);
    const len = Math.hypot(axis[0], axis[1], axis[2]);
    if (len < 1e-6) return;
    const dir = vScale(axis, 1 / len);
    const ref = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const t1 = vNorm(vCross(dir, ref));
    const t2 = vNorm(vCross(dir, t1));
    const slope = (r0 - r1) / len;
    const ring0 = [];
    const ring1 = [];
    const radNs = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const radDir = vAdd(vScale(t1, ca), vScale(t2, sa));
      ring0.push(vAdd(p0, vScale(radDir, r0)));
      ring1.push(vAdd(p1, vScale(radDir, r1)));
      radNs.push(vNorm(vAdd(radDir, vScale(dir, slope))));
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
    if (cap0 && r0 > 0) {
      const n0 = vScale(dir, -1);
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        const g = vCross(vSub(ring0[i], p0), vSub(ring0[j], p0));
        if (vDot(g, n0) >= 0) pushTri(p0, ring0[i], ring0[j], n0, n0, n0, [0.5, 0.5], [0, 0], [1, 0]);
        else pushTri(p0, ring0[j], ring0[i], n0, n0, n0, [0.5, 0.5], [1, 0], [0, 0]);
      }
    }
    if (cap1 && r1 > 0) {
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        const g = vCross(vSub(ring1[i], p1), vSub(ring1[j], p1));
        if (vDot(g, dir) >= 0) pushTri(p1, ring1[i], ring1[j], dir, dir, dir, [0.5, 0.5], [0, 1], [1, 1]);
        else pushTri(p1, ring1[j], ring1[i], dir, dir, dir, [0.5, 0.5], [1, 1], [0, 1]);
      }
    }
  }

  // Smooth upholstered cushion prism with rounded vertical corners, softly pillowed top foam crown,
  // rounded top/bottom edges, and optional subtle piping ring builder output.
  function addUpholsteredSection(u0, u1, w0, w1, yBot, thick, cornerR, crown = 0.010, ptFn = (p) => p, nFn = (n) => n) {
    const cu = (u0 + u1) * 0.5;
    const cw = (w0 + w1) * 0.5;
    const hw = (u1 - u0) * 0.5;
    const hz = (w1 - w0) * 0.5;
    const loop = roundedRectLoop(u0, w0, u1, w1, cornerR, 6);
    const n = loop.length;

    // Cross-section profile stations (inset fraction, local Y above yBot, crown weight)
    // Gives flat bottom on steel frame + rounded lower roll + plump straight sides + soft rounded top shoulder + cushioned crown!
    const stations = [
      { inset: 0.022, dy: 0.000, cw: 0.0 },
      { inset: 0.006, dy: 0.009, cw: 0.0 },
      { inset: 0.000, dy: 0.024, cw: 0.0 },
      { inset: 0.000, dy: thick - 0.028, cw: 0.0 },
      { inset: 0.006, dy: thick - 0.011, cw: 0.0 },
      { inset: 0.022, dy: thick - 0.001, cw: 0.25 },
      { inset: 0.056, dy: thick + crown * 0.65, cw: 0.72 },
      { inset: 0.115, dy: thick + crown, cw: 1.0 },
    ];

    const insetPoint = ([u, w], insetAmt) => {
      const du = u - cu, dw = w - cw;
      const sx = hw > 0 ? Math.max(0.1, (hw - insetAmt) / hw) : 1;
      const sz = hz > 0 ? Math.max(0.1, (hz - insetAmt) / hz) : 1;
      return [cu + du * sx, cw + dw * sz];
    };

    const rings = stations.map((st) => loop.map((p) => {
      const [iu, iw] = insetPoint(p, st.inset);
      return ptFn([iu, yBot + st.dy, iw]);
    }));

    const baseVert = positions.length / 3;
    const numR = rings.length;
    const accN = Array.from({ length: numR * n }, () => [0, 0, 0]);
    for (let r = 0; r < numR; r++) {
      for (let i = 0; i < n; i++) {
        const p = rings[r][i];
        positions.push(p[0], p[1], p[2]);
        normals.push(0, 1, 0);
        uvs.push(i / n * 2.2, r / (numR - 1));
      }
    }
    const centerMidLocal = ptFn([cu, yBot + thick * 0.45, cw]);
    const upDirW = vNorm(nFn([0, 1, 0]));
    for (let r = 0; r < numR - 1; r++) {
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const i0 = r * n + i, i1 = r * n + j, i2 = (r + 1) * n + j, i3 = (r + 1) * n + i;
        const p0 = rings[r][i], p1 = rings[r][j], p2 = rings[r + 1][j], p3 = rings[r + 1][i];
        const mid = vScale(vAdd(vAdd(p0, p1), vAdd(p2, p3)), 0.25);
        const ref = r >= numR - 3 ? upDirW : vNorm(vSub(mid, centerMidLocal));
        let g = vCross(vSub(p1, p0), vSub(p2, p0));
        if (Math.hypot(g[0], g[1], g[2]) < 1e-10) g = vCross(vSub(p2, p0), vSub(p3, p0));
        if (vDot(g, ref) >= 0) {
          indices.push(baseVert + i0, baseVert + i1, baseVert + i2, baseVert + i0, baseVert + i2, baseVert + i3);
        } else {
          indices.push(baseVert + i0, baseVert + i2, baseVert + i1, baseVert + i0, baseVert + i3, baseVert + i2);
          g = vScale(g, -1);
        }
        const gn = vNorm(g);
        for (const vi of [i0, i1, i2, i3]) {
          accN[vi][0] += gn[0]; accN[vi][1] += gn[1]; accN[vi][2] += gn[2];
        }
      }
    }
    for (let vi = 0; vi < numR * n; vi++) {
      const nn = vNorm(accN[vi]);
      normals[(baseVert + vi) * 3] = nn[0];
      normals[(baseVert + vi) * 3 + 1] = nn[1];
      normals[(baseVert + vi) * 3 + 2] = nn[2];
    }

    // Flat top cushion cap (+Y in local frame)
    const topRing = rings[numR - 1];
    const topC = ptFn([cu, yBot + thick + crown + 0.002, cw]);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const g = vCross(vSub(topRing[i], topC), vSub(topRing[j], topC));
      if (vDot(g, upDirW) >= 0) pushTri(topC, topRing[i], topRing[j], upDirW, upDirW, upDirW, [0.5, 0.5], [i / n, 1], [j / n, 1]);
      else pushTri(topC, topRing[j], topRing[i], upDirW, upDirW, upDirW, [0.5, 0.5], [j / n, 1], [i / n, 1]);
    }

    // Flat bottom resting cleanly on steel deck (-Y in local frame)
    const botRing = rings[0];
    const botC = ptFn([cu, yBot, cw]);
    const dnDirW = vScale(upDirW, -1);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const g = vCross(vSub(botRing[i], botC), vSub(botRing[j], botC));
      if (vDot(g, dnDirW) >= 0) pushTri(botC, botRing[i], botRing[j], dnDirW, dnDirW, dnDirW, [0.5, 0.5], [i / n, 0], [j / n, 0]);
      else pushTri(botC, botRing[j], botRing[i], dnDirW, dnDirW, dnDirW, [0.5, 0.5], [j / n, 0], [i / n, 0]);
    }

    // Return perimeter welt/piping loop coordinates for stitching bead
    return {
      topSeam: loop.map((p) => {
        const [iu, iw] = insetPoint(p, 0.011);
        return ptFn([iu, yBot + thick - 0.006, iw]);
      }),
      botSeam: loop.map((p) => {
        const [iu, iw] = insetPoint(p, 0.010);
        return ptFn([iu, yBot + 0.009, iw]);
      }),
    };
  }

  // Thin continuous upholstery piping/stitch bead following a closed 3D point loop
  function addPipingLoop(loop3d, radius = 0.0042) {
    for (let i = 0; i < loop3d.length; i++) {
      addSegmentCylinder(loop3d[i], loop3d[(i + 1) % loop3d.length], radius, radius, 8, false, false);
    }
  }

  return { positions, normals, uvs, indices, addBox, addSegmentCylinder, addUpholsteredSection, addPipingLoop };
}

function roundedRectLoop(u0, w0, u1, w1, r, cornerSegs = 6) {
  const cu = (u0 + u1) * 0.5, cw = (w0 + w1) * 0.5;
  const hw = (u1 - u0) * 0.5, hz = (w1 - w0) * 0.5;
  const rad = Math.max(0.005, Math.min(r, hw - 0.005, hz - 0.005));
  const corners = [
    { cu: cu + hw - rad, cw: cw + hz - rad, a0: 0, a1: Math.PI * 0.5 },
    { cu: cu - hw + rad, cw: cw + hz - rad, a0: Math.PI * 0.5, a1: Math.PI },
    { cu: cu - hw + rad, cw: cw - hz + rad, a0: Math.PI, a1: Math.PI * 1.5 },
    { cu: cu + hw - rad, cw: cw - hz + rad, a0: Math.PI * 1.5, a1: Math.PI * 2 },
  ];
  const pts = [];
  for (let ci = 0; ci < 4; ci++) {
    const c = corners[ci];
    for (let s = 0; s <= cornerSegs; s++) {
      const a = c.a0 + (s / cornerSegs) * (c.a1 - c.a0);
      pts.push([c.cu + rad * Math.cos(a), c.cw + rad * Math.sin(a)]);
    }
    const nx = corners[(ci + 1) % 4];
    const p0 = [c.cu + rad * Math.cos(c.a1), c.cw + rad * Math.sin(c.a1)];
    const p1 = [nx.cu + rad * Math.cos(nx.a0), nx.cw + rad * Math.sin(nx.a0)];
    for (const f of [0.25, 0.5, 0.75]) {
      pts.push([p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f]);
    }
  }
  return pts;
}

function buildCouchMeshes(couch) {
  const xform = makeXform(couch);
  const xformN = makeXformN(couch);

  const leatherB = createBuilder();
  const seamB = createBuilder();
  const steelB = createBuilder();
  const blackB = createBuilder();
  const paperB = createBuilder();
  const treadB = createBuilder();

  // ---- 1. BRUSHED STAINLESS-STEEL TUBULAR FRAME (exact 1.68 m x 0.62 m footprint, grounded y = 0.000) ----
  const legU = 0.725;
  const legW = 0.242;
  const legHalf = 0.021; // 42 x 42 mm square stainless legs
  const frameBotY = 0.596;
  const frameTopY = 0.640; // Mattress sits dead-flush at y = 0.640

  // 4 legs + non-slip rubber leveling feet planted solidly on floor y = 0.000
  for (const su of [-1, 1]) {
    for (const sw of [-1, 1]) {
      const lu = su * legU, lw = sw * legW;
      // Rubber leveling foot glide (y = 0.000 .. 0.022)
      blackB.addSegmentCylinder([lu, 0.000, lw], [lu, 0.022, lw], 0.027, 0.024, 16, true, true);
      // Stainless ferrule ring above glide
      steelB.addSegmentCylinder([lu, 0.022, lw], [lu, 0.032, lw], 0.023, 0.023, 16, true, true);
      // Sturdy square brushed stainless leg welded straight up into upper apron rail
      steelB.addBox(lu - legHalf, 0.024, lw - legHalf, lu + legHalf, frameBotY + 0.004, lw + legHalf);
    }
  }

  // Welded lower H-stretcher braces (y = 0.195 .. 0.227)
  const brBot = 0.195, brTop = 0.227, brHalf = 0.015;
  steelB.addBox(-legU - legHalf, brBot, -legW - brHalf, -legU + legHalf, brTop, legW + brHalf); // foot cross
  steelB.addBox(legU - legHalf, brBot, -legW - brHalf, legU + legHalf, brTop, legW + brHalf);   // head cross
  steelB.addBox(-legU, brBot, -legW - brHalf, legU, brTop, -legW + brHalf);                      // side rail -W
  steelB.addBox(-legU, brBot, legW - brHalf, legU, brTop, legW + brHalf);                        // side rail +W
  steelB.addBox(-brHalf, brBot, -legW, brHalf, brTop, legW);                                     // center cross brace

  // Upper welded perimeter frame (y = 0.596 .. 0.640, inset 18 mm inside mattress edge)
  const frU0 = -0.805, frU1 = 0.805, frW0 = -0.292, frW1 = 0.292, railT = 0.040;
  steelB.addBox(frU0, frameBotY, frW0, frU1, frameTopY, frW0 + railT); // side rail -W
  steelB.addBox(frU0, frameBotY, frW1 - railT, frU1, frameTopY, frW1); // side rail +W
  steelB.addBox(frU0, frameBotY, frW0, frU0 + railT, frameTopY, frW1); // foot end rail
  steelB.addBox(frU1 - railT, frameBotY, frW0, frU1, frameTopY, frW1); // head end rail
  // Mid transverse deck support beams + steel sub-deck pan supporting the main mattress continuously
  steelB.addBox(-0.28, frameBotY + 0.004, frW0 + railT, -0.24, frameTopY, frW1 - railT);
  steelB.addBox(0.24, frameBotY + 0.004, frW0 + railT, 0.28, frameTopY, frW1 - railT);
  steelB.addBox(-0.790, frameTopY - 0.016, -0.275, 0.265, frameTopY, 0.275); // solid support pan under main mattress

  // ---- 2. MAIN CONTINUOUS UPHOLSTERED MATTRESS (u = -0.840 .. +0.272, width = 0.620, y = 0.640 .. 0.738) ----
  const matThick = 0.088;
  const matY = frameTopY; // 0.640 dead-flush on frame!
  const hingeU = 0.270;
  const mainSeams = leatherB.addUpholsteredSection(-0.840, hingeU, -0.310, 0.310, matY, matThick, 0.032, 0.010);
  seamB.addPipingLoop(mainSeams.topSeam, 0.0042);
  seamB.addPipingLoop(mainSeams.botSeam, 0.0038);

  // ---- 3. INTEGRATED ADJUSTABLE RECLINING BACKREST (22° incline, seamless hinge crease at u = 0.270!) ----
  // Pivot at (hingeU, matY + 0.024) so the lower rounded bolster rolls seamlessly right into the main mattress!
  const tiltDeg = 22;
  const tilt = (tiltDeg * Math.PI) / 180;
  const cosT = Math.cos(tilt), sinT = Math.sin(tilt);
  const pivU = hingeU;
  const pivY = matY + 0.012;

  const backPt = ([u, y, w]) => {
    const du = u - pivU;
    const dy = y - pivY;
    return [pivU + du * cosT - dy * sinT, pivY + du * sinT + dy * cosT, w];
  };
  const backN = ([nu, ny, nw]) => [nu * cosT - ny * sinT, nu * sinT + ny * cosT, nw];

  // Start slightly overlapping at u = hingeU - 0.018 so at 22° tilt the seam closes with ZERO floating gap!
  const backLen = 0.575;
  const backSeams = leatherB.addUpholsteredSection(
    hingeU - 0.018, hingeU + backLen, -0.310, 0.310,
    matY, matThick, 0.032, 0.010,
    backPt, backN,
  );
  seamB.addPipingLoop(backSeams.topSeam, 0.0042);
  seamB.addPipingLoop(backSeams.botSeam, 0.0038);

  // Rigid brushed-steel backrest sub-frame pan bolted directly to underside of backrest
  steelB.addBox(hingeU + 0.006, matY - 0.014, -0.275, hingeU + backLen - 0.030, matY + 0.002, 0.275, backPt, backN);

  // Twin mechanical barrel hinges + mounting brackets at w = ±0.255 uniting upper frame & tilted backrest pan
  for (const sgn of [-1, 1]) {
    const hw = sgn * 0.255;
    steelB.addSegmentCylinder([hingeU, matY - 0.008, hw - 0.032], [hingeU, matY - 0.008, hw + 0.032], 0.016, 0.016, 16, true, true);
    blackB.addSegmentCylinder([hingeU, matY - 0.008, hw - 0.036], [hingeU, matY - 0.008, hw + 0.036], 0.008, 0.008, 12, true, true);
    // Twin diagonal gas-spring / ratchet support struts from frame rail to backrest pan underside
    const pBot = [hingeU + 0.145, frameTopY - 0.010, hw];
    const pTop = backPt([hingeU + 0.345, matY - 0.016, hw]);
    const pMid = vAdd(pBot, vScale(vSub(pTop, pBot), 0.56));
    steelB.addBox(pBot[0] - 0.018, frameTopY - 0.022, hw - 0.014, pBot[0] + 0.018, frameTopY + 0.002, hw + 0.014);
    blackB.addSegmentCylinder(pBot, pMid, 0.011, 0.011, 12, true, true); // gas cylinder body
    steelB.addSegmentCylinder(pMid, pTop, 0.0055, 0.0055, 12, false, true); // chrome piston rod
    blackB.addSegmentCylinder(vAdd(pTop, [0, 0, -0.014]), vAdd(pTop, [0, 0, 0.014]), 0.010, 0.010, 10, true, true); // clevis pin
  }

  // ---- 4. MEDICAL PAPER-ROLL HOLDER + FLUSH DISPOSABLE HEADREST SHEET ----
  // Slung cleanly below the head end of the steel frame
  const rollU = 0.775, rollY = 0.515;
  for (const sgn of [-1, 1]) {
    const rw = sgn * 0.275;
    steelB.addSegmentCylinder([rollU, frameBotY, rw], [rollU, rollY, rw], 0.007, 0.007, 10, true, true);
  }
  steelB.addSegmentCylinder([rollU, rollY, -0.285], [rollU, rollY, 0.285], 0.007, 0.007, 12, true, true);
  paperB.addSegmentCylinder([rollU, rollY, -0.255], [rollU, rollY, 0.255], 0.044, 0.044, 24, true, true);

  // Thin crisp disposable paper sheet hugging flush along the curved upper headrest surface (zero floating gap!)
  const sheetY0 = matY + matThick + 0.0125;
  paperB.addBox(hingeU + 0.245, sheetY0, -0.245, hingeU + 0.505, sheetY0 + 0.0025, 0.245, backPt, backN);

  // ---- 5. TRANSFORM COUCH PARTS TO WORLD ----
  const applyWorld = (b) => {
    for (let i = 0; i < b.positions.length; i += 3) {
      const [wx, wy, wz] = xform(b.positions[i], b.positions[i + 1], b.positions[i + 2]);
      b.positions[i] = wx; b.positions[i + 1] = wy; b.positions[i + 2] = wz;
    }
    for (let i = 0; i < b.normals.length; i += 3) {
      const [nx, ny, nz] = xformN(b.normals[i], b.normals[i + 1], b.normals[i + 2]);
      b.normals[i] = nx; b.normals[i + 1] = ny; b.normals[i + 2] = nz;
    }
    return b;
  };

  // ---- 6. GROUNDED SINGLE-TIER ANTI-SLIP EXAMINATION STEP (exact original X/Z footprint, y = 0.000!) ----
  const sBSteel = createBuilder();
  const sBBlack = createBuilder();
  const sBTread = createBuilder();
  const sx0 = couch.stepLo[0], sz0 = couch.stepLo[1];
  const sx1 = couch.stepHi[0], sz1 = couch.stepHi[1];
  const inset = 0.022;
  const stepH = 0.205;
  for (const px of [sx0 + inset, sx1 - inset]) {
    for (const pz of [sz0 + inset, sz1 - inset]) {
      sBBlack.addSegmentCylinder([px, 0.000, pz], [px, 0.016, pz], 0.016, 0.014, 12, true, true);
      sBSteel.addSegmentCylinder([px, 0.016, pz], [px, stepH - 0.018, pz], 0.012, 0.012, 12, false, true);
    }
  }
  // Welded steel apron frame around step top
  sBSteel.addBox(sx0, stepH - 0.024, sz0, sx1, stepH - 0.004, sz1);
  // Anti-slip rubber tread pad on top
  sBTread.addBox(sx0 + 0.010, stepH - 0.004, sz0 + 0.010, sx1 - 0.010, stepH + 0.006, sz1 - 0.010);

  // Merge step steel/rubber directly into matching couch builders (already in world space!)
  const mergeWorldBuilder = (dst, src) => {
    const off = dst.positions.length / 3;
    dst.positions.push(...src.positions);
    dst.normals.push(...src.normals);
    dst.uvs.push(...src.uvs);
    for (const idx of src.indices) dst.indices.push(off + idx);
  };

  applyWorld(leatherB);
  applyWorld(seamB);
  applyWorld(steelB);
  applyWorld(blackB);
  applyWorld(paperB);
  applyWorld(treadB);

  mergeWorldBuilder(steelB, sBSteel);
  mergeWorldBuilder(blackB, sBBlack);
  mergeWorldBuilder(treadB, sBTread);

  return [
    { suffix: 'Exam Couch PU Mattress', mat: 'Exam couch beige PU leather', builder: leatherB },
    { suffix: 'Exam Couch Stitched Piping', mat: 'Exam couch stitching piping', builder: seamB },
    { suffix: 'Exam Couch Steel Frame', mat: 'Exam couch brushed stainless', builder: steelB },
    { suffix: 'Exam Couch Hardware & Feet', mat: 'Exam couch matte black hardware', builder: blackB },
    { suffix: 'Exam Couch Paper Roll & Sheet', mat: 'Exam couch disposable paper', builder: paperB },
    { suffix: 'Exam Step Anti-Slip Tread', mat: 'Exam step anti-slip tread', builder: treadB },
  ];
}

function ensureMaterial(gltf, name, matDef) {
  let idx = (gltf.materials || []).findIndex((m) => m?.name === name);
  if (idx >= 0) return idx;
  idx = gltf.materials.length;
  gltf.materials.push({ name, ...matDef });
  return idx;
}

function ensureCouchMaterials(gltf) {
  return {
    'Exam couch beige PU leather': ensureMaterial(gltf, 'Exam couch beige PU leather', {
      pbrMetallicRoughness: { baseColorFactor: [0.47, 0.37, 0.28, 1.0], metallicFactor: 0.0, roughnessFactor: 0.62 },
      extensions: { KHR_materials_clearcoat: { clearcoatFactor: 0.08, clearcoatRoughnessFactor: 0.55 } },
      doubleSided: false,
    }),
    'Exam couch stitching piping': ensureMaterial(gltf, 'Exam couch stitching piping', {
      pbrMetallicRoughness: { baseColorFactor: [0.26, 0.20, 0.15, 1.0], metallicFactor: 0.0, roughnessFactor: 0.74 },
      doubleSided: false,
    }),
    'Exam couch brushed stainless': ensureMaterial(gltf, 'Exam couch brushed stainless', {
      pbrMetallicRoughness: { baseColorFactor: [0.64, 0.66, 0.69, 1.0], metallicFactor: 0.92, roughnessFactor: 0.28 },
      doubleSided: false,
    }),
    'Exam couch matte black hardware': ensureMaterial(gltf, 'Exam couch matte black hardware', {
      pbrMetallicRoughness: { baseColorFactor: [0.018, 0.019, 0.021, 1.0], metallicFactor: 0.18, roughnessFactor: 0.78 },
      doubleSided: false,
    }),
    'Exam couch disposable paper': ensureMaterial(gltf, 'Exam couch disposable paper', {
      pbrMetallicRoughness: { baseColorFactor: [0.89, 0.88, 0.85, 1.0], metallicFactor: 0.0, roughnessFactor: 0.92 },
      doubleSided: false,
    }),
    'Exam step anti-slip tread': ensureMaterial(gltf, 'Exam step anti-slip tread', {
      pbrMetallicRoughness: { baseColorFactor: [0.04, 0.045, 0.05, 1.0], metallicFactor: 0.05, roughnessFactor: 0.86 },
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

function updateGlbForCouches(filePath, targetCouches) {
  const { gltf, bin } = readGlb(filePath);
  const removeSet = new Set();
  for (const c of targetCouches) for (const nm of c.oldNodes) removeSet.add(nm);
  const removed = removeNodesByName(gltf, removeSet);

  gltf.extensionsUsed = gltf.extensionsUsed || [];
  if (!gltf.extensionsUsed.includes('KHR_materials_clearcoat')) {
    gltf.extensionsUsed.push('KHR_materials_clearcoat');
  }
  const matMap = ensureCouchMaterials(gltf);
  const binChunks = [bin];
  let curLen = bin.length;
  let newTris = 0;
  let newNodes = 0;

  for (const c of targetCouches) {
    const label = c.id.replace('medical_room_', 'Room ');
    const parts = buildCouchMeshes(c);
    for (const part of parts) {
      const res = appendGeometryMesh(gltf, binChunks, curLen, part.builder, `${label} ${part.suffix}`, matMap[part.mat]);
      curLen = res.curLen;
      newTris += res.triCount;
      newNodes++;
    }
  }

  const finalBin = Buffer.concat(binChunks);
  gltf.buffers[0].byteLength = finalBin.length;
  const out = writeGlb(filePath, gltf, finalBin);
  return { file: path.relative(ROOT, filePath), bytes: out.length, sha256: sha256Short(out), removedCount: removed.length, newNodes, newTris };
}

const modularStats = [];
for (const c of COUCHES) {
  modularStats.push(updateGlbForCouches(path.join(ROOT, c.file), [c]));
  touchAsset(c.id);
}
const monoStats = updateGlbForCouches(MONO_GLB, COUCHES);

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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const LOUNGE_GLB = path.join(ROOT, 'models/attachments/furniture/furniture_lounge.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const FLOOR_Y = 0.005; // Exact topY of Expanded east upper wing floor (Doctor Hall)
const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// Exact positions, orientations, and footprints of all 3 sofas in furniture_lounge.glb
// Local sofa frame:
//   X ∈ [-1.060, +1.060] (2.120 m total width, 3 full-size seats)
//   Z ∈ [-0.350, +0.350] (0.700 m total depth; -Z = back wall side, +Z = seat front)
//   Y ∈ [0.000, ~0.895] (shifted up by FLOOR_Y = 0.005 so glides rest flush on floor!)
const LOUNGE_SOFAS = [
  // East sofa (right side looking from south door): back at x=-0.150, front facing -X toward coffee table
  { id: 'East', cx: -0.500, cz: -2.320, yawRad: -Math.PI / 2 },
  // West sofa (left side looking from south door): back at x=-4.410, front facing +X toward coffee table
  { id: 'West', cx: -4.060, cz: -2.320, yawRad: Math.PI / 2 },
  // North/Top sofa (north wall): back at z=-0.170, front facing -Z toward coffee table
  { id: 'North', cx: -2.280, cz: -0.520, yawRad: Math.PI },
];

// Monolith export retains pre-layout 2 lounge sofas; upgrade them in-place at their exact locations
const MONO_SOFAS = [
  { id: 'East', cx: -0.673, cz: -2.5495, yawRad: -Math.PI / 2 },
  { id: 'West', cx: -3.936, cz: -2.5495, yawRad: Math.PI / 2 },
];

const OLD_SOFA_NODE_RE = /^Doctor lounge (top )?(sofa stage|supportive back|upholstered seat|rounded armrest)(\.\d+)?$/i;
const NEW_SOFA_NODE_RE = /^Doctor Lounge Sofa (East|West|North) /i;

// ---------------------------------------------------------------------------
// 1. Pure-Node Seamless PNG Encoder & Procedural Photorealistic PBR Textures
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function encodePngRgb(w, h, rgbBytes) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 3)] = 0;
    rgbBytes.copy(raw, y * (1 + w * 3) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function hash2(x, y, seed = 0) {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smoothNoiseTile(u, v, period, seed) {
  const x = u * period;
  const y = v * period;
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const sx = xf * xf * (3 - 2 * xf);
  const sy = yf * yf * (3 - 2 * yf);
  const x0 = ((xi % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y0 = ((yi % period) + period) % period;
  const y1 = (y0 + 1) % period;
  const a = hash2(x0, y0, seed), b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed), d = hash2(x1, y1, seed);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}

function heightToNormalPng(size, height, strength) {
  const rgb = Buffer.alloc(size * size * 3);
  const at = (x, y) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const nx = -dx, ny = dy, nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);
      const o = (y * size + x) * 3;
      rgb[o] = Math.round(((nx * inv) * 0.5 + 0.5) * 255);
      rgb[o + 1] = Math.round(((ny * inv) * 0.5 + 0.5) * 255);
      rgb[o + 2] = Math.round(((nz * inv) * 0.5 + 0.5) * 255);
    }
  }
  return encodePngRgb(size, size, rgb);
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function generateTextures() {
  const S = 512;

  // --- A. Commercial-grade warm beige/taupe woven upholstery (#A18D78 base) ---
  const fabHeight = new Float32Array(S * S);
  const fabAlbedo = Buffer.alloc(S * S * 3);
  const fabMR = Buffer.alloc(S * S * 3); // glTF metallicRoughness: G=roughness, B=metallic

  // Base sRGB matches original Doctor lounge cleanable matte upholstery [161, 141, 120]
  const baseR = 161, baseG = 141, baseB = 120;

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      // 2x2 basket / twill weave yarn geometry (64 yarns per tile -> realistic crisp texture at ~0.35m/tile)
      const freq = 64;
      const gx = u * freq;
      const gy = v * freq;
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      const fx = gx - ix;
      const fy = gy - iy;

      const over = ((ix + iy) & 1) === 0;
      const warpArch = Math.sin(fx * Math.PI);
      const weftArch = Math.sin(fy * Math.PI);

      // Subtle yarn twist & per-yarn slub tone variation
      const yarnToneX = 0.94 + 0.12 * hash2(ix % freq, 17, 101);
      const yarnToneY = 0.94 + 0.12 * hash2(iy % freq, 53, 202);
      const warpH = 0.25 + 0.65 * Math.pow(warpArch, 0.72) * (0.90 + 0.10 * Math.sin(gy * Math.PI * 2 + fx * 3));
      const weftH = 0.25 + 0.65 * Math.pow(weftArch, 0.72) * (0.90 + 0.10 * Math.sin(gx * Math.PI * 2 + fy * 3));

      const weaveH = over
        ? Math.max(warpH * 0.98, weftH * 0.45)
        : Math.max(weftH * 0.98, warpH * 0.45);
      const yarnTone = over ? yarnToneX : yarnToneY;

      // Broad organic tonal mottling (natural upholstery nap / slight dye lot softness)
      const mottle = 0.55 * smoothNoiseTile(u, v, 4, 11)
        + 0.30 * smoothNoiseTile(u, v, 8, 23)
        + 0.15 * smoothNoiseTile(u, v, 16, 37);
      const micro = hash2(x, y, 77);

      const h = clamp01(weaveH * 0.78 + mottle * 0.16 + micro * 0.06);
      fabHeight[y * S + x] = h;

      // Soft ambient occlusion inside weave valleys + natural warm taupe variation
      const shade = 0.80 + 0.24 * weaveH;
      const tone = shade * yarnTone * (0.93 + 0.14 * mottle) * (0.97 + 0.05 * micro);
      const o = (y * S + x) * 3;
      fabAlbedo[o] = Math.min(255, Math.max(0, Math.round(baseR * tone)));
      fabAlbedo[o + 1] = Math.min(255, Math.max(0, Math.round(baseG * tone)));
      fabAlbedo[o + 2] = Math.min(255, Math.max(0, Math.round(baseB * tone)));

      // High matte commercial-fabric roughness (0.80 .. 0.95), zero metalness
      const rough = clamp01(0.94 - weaveH * 0.12 - (mottle - 0.5) * 0.06);
      fabMR[o] = 255;
      fabMR[o + 1] = Math.round(rough * 255);
      fabMR[o + 2] = 0;
    }
  }

  // --- B. Dark coffee-brown / espresso stained walnut wood (for lower plinth & legs) ---
  const woodHeight = new Float32Array(S * S);
  const woodAlbedo = Buffer.alloc(S * S * 3);
  const woodMR = Buffer.alloc(S * S * 3);

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const warp = smoothNoiseTile(u, v, 4, 301) * 0.18 + smoothNoiseTile(u, v, 8, 307) * 0.06;
      const ring = Math.sin((v * 22 + warp * 10) * Math.PI * 2) * 0.5 + 0.5;
      const fine = smoothNoiseTile(u, v * 4, 12, 313);
      const pore = hash2(x, Math.floor(y * 0.5), 317) > 0.93 ? -0.35 : 0;
      const grain = clamp01(ring * 0.58 + fine * 0.34 + 0.18 + pore * 0.5);
      woodHeight[y * S + x] = grain;

      // Rich dark coffee-brown espresso walnut (#302119 to #523A2C)
      const o = (y * S + x) * 3;
      woodAlbedo[o] = Math.round(46 + grain * 36);
      woodAlbedo[o + 1] = Math.round(31 + grain * 26);
      woodAlbedo[o + 2] = Math.round(23 + grain * 20);

      // Satin-matte furniture lacquer (roughness 0.38 .. 0.56)
      const rough = clamp01(0.55 - grain * 0.15 + (pore < 0 ? 0.12 : 0));
      woodMR[o] = 255;
      woodMR[o + 1] = Math.round(rough * 255);
      woodMR[o + 2] = 0;
    }
  }

  return {
    fabricAlbedoPng: encodePngRgb(S, S, fabAlbedo),
    fabricNormalPng: heightToNormalPng(S, fabHeight, 3.4),
    fabricMRPng: encodePngRgb(S, S, fabMR),
    woodAlbedoPng: encodePngRgb(S, S, woodAlbedo),
    woodNormalPng: heightToNormalPng(S, woodHeight, 2.2),
    woodMRPng: encodePngRgb(S, S, woodMR),
  };
}

// ---------------------------------------------------------------------------
// 2. High-Craft Procedural Geometry Builder (with smooth normals & UVs)
// ---------------------------------------------------------------------------
class MeshBuilder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.uv = [];
    this.idx = [];
  }

  // Transform & append another MeshBuilder into this one
  transformAndMerge(src, fn) {
    const base = this.pos.length / 3;
    for (let i = 0; i < src.pos.length; i += 3) {
      const p = fn.pos(src.pos[i], src.pos[i + 1], src.pos[i + 2]);
      const n = fn.nrm(src.nrm[i], src.nrm[i + 1], src.nrm[i + 2]);
      const nl = Math.hypot(n[0], n[1], n[2]) || 1;
      this.pos.push(p[0], p[1], p[2]);
      this.nrm.push(n[0] / nl, n[1] / nl, n[2] / nl);
    }
    for (let i = 0; i < src.uv.length; i++) this.uv.push(src.uv[i]);
    for (let i = 0; i < src.idx.length; i++) this.idx.push(base + src.idx[i]);
  }

  recomputeSmoothNormals() {
    const nVerts = this.pos.length / 3;
    this.nrm = new Array(nVerts * 3).fill(0);
    for (let i = 0; i < this.idx.length; i += 3) {
      const a = this.idx[i], b = this.idx[i + 1], c = this.idx[i + 2];
      const ax = this.pos[a * 3], ay = this.pos[a * 3 + 1], az = this.pos[a * 3 + 2];
      const e1x = this.pos[b * 3] - ax, e1y = this.pos[b * 3 + 1] - ay, e1z = this.pos[b * 3 + 2] - az;
      const e2x = this.pos[c * 3] - ax, e2y = this.pos[c * 3 + 1] - ay, e2z = this.pos[c * 3 + 2] - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      this.nrm[a * 3] += nx; this.nrm[a * 3 + 1] += ny; this.nrm[a * 3 + 2] += nz;
      this.nrm[b * 3] += nx; this.nrm[b * 3 + 1] += ny; this.nrm[b * 3 + 2] += nz;
      this.nrm[c * 3] += nx; this.nrm[c * 3 + 1] += ny; this.nrm[c * 3 + 2] += nz;
    }
    for (let i = 0; i < nVerts; i++) {
      const nx = this.nrm[i * 3], ny = this.nrm[i * 3 + 1], nz = this.nrm[i * 3 + 2];
      const l = Math.hypot(nx, ny, nz) || 1;
      this.nrm[i * 3] = nx / l; this.nrm[i * 3 + 1] = ny / l; this.nrm[i * 3 + 2] = nz / l;
    }
  }

  // Smooth rounded/beveled box with optional sculpted cushion displacement + box-projected UVs
  // Guarantees outward CCW winding and organic soft cushion edges (NO primitive sharp boxes!)
  addSculptedBox({
    cx, cy, cz, sx, sy, sz,
    nx = 18, ny = 8, nz = 14,
    bevel = 0.032,
    uvScale = 2.8,
    sculpt = null,
    mergeSmooth = true,
  }) {
    const temp = new MeshBuilder();
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const r = Math.min(bevel, hx * 0.85, hy * 0.85, hz * 0.85);
    const ix = Math.max(0.0001, hx - r);
    const iy = Math.max(0.0001, hy - r);
    const iz = Math.max(0.0001, hz - r);

    const projectPoint = (px, py, pz) => {
      // Exact rounded-box SDF projection for silky smooth pillowed bevels!
      const qx = Math.max(-ix, Math.min(ix, px));
      const qy = Math.max(-iy, Math.min(iy, py));
      const qz = Math.max(-iz, Math.min(iz, pz));
      let dx = px - qx, dy = py - qy, dz = pz - qz;
      const dl = Math.hypot(dx, dy, dz);
      let outX, outY, outZ;
      if (dl > 1e-6) {
        outX = qx + (dx / dl) * r;
        outY = qy + (dy / dl) * r;
        outZ = qz + (dz / dl) * r;
      } else {
        outX = px; outY = py; outZ = pz;
      }
      if (sculpt) {
        const res = sculpt(outX, outY, outZ, outX / hx, outY / hy, outZ / hz);
        outX = res[0]; outY = res[1]; outZ = res[2];
      }
      return [cx + outX, cy + outY, cz + outZ];
    };

    const addFace = (uSteps, vSteps, evalFn, uvFn) => {
      const base = temp.pos.length / 3;
      for (let iv = 0; iv <= vSteps; iv++) {
        const tv = iv / vSteps;
        for (let iu = 0; iu <= uSteps; iu++) {
          const tu = iu / uSteps;
          const [px, py, pz] = evalFn(tu, tv);
          const p = projectPoint(px, py, pz);
          temp.pos.push(p[0], p[1], p[2]);
          temp.nrm.push(0, 1, 0);
          const [u, v] = uvFn(px, py, pz);
          temp.uv.push(u * uvScale, v * uvScale);
        }
      }
      const stride = uSteps + 1;
      for (let iv = 0; iv < vSteps; iv++) {
        for (let iu = 0; iu < uSteps; iu++) {
          const a = base + iv * stride + iu;
          const b = a + 1;
          const c = a + stride + 1;
          const d = a + stride;
          temp.idx.push(a, b, c, a, c, d);
        }
      }
    };

    // Parameterize cube faces with guaranteed outward CCW winding (checked right-hand rule!)
    // +Y top (u: +X, v: -Z) -> dP/du × dP/dv = (+1,0,0)×(0,0,-1) = (0,+1,0)
    addFace(nx, nz, (u, v) => [-hx + u * sx, hy, hz - v * sz], (x, y, z) => [x, z]);
    // -Y bottom (u: +X, v: +Z) -> (+1,0,0)×(0,0,+1) = (0,-1,0)
    addFace(nx, nz, (u, v) => [-hx + u * sx, -hy, -hz + v * sz], (x, y, z) => [x, z]);
    // +Z front (u: +X, v: +Y) -> (+1,0,0)×(0,+1,0) = (0,0,+1)
    addFace(nx, ny, (u, v) => [-hx + u * sx, -hy + v * sy, hz], (x, y, z) => [x, y]);
    // -Z back (u: -X, v: +Y) -> (-1,0,0)×(0,+1,0) = (0,0,-1)
    addFace(nx, ny, (u, v) => [hx - u * sx, -hy + v * sy, -hz], (x, y, z) => [x, y]);
    // +X right (u: -Z, v: +Y) -> (0,0,-1)×(0,+1,0) = (+1,0,0)
    addFace(nz, ny, (u, v) => [hx, -hy + v * sy, hz - u * sz], (x, y, z) => [z, y]);
    // -X left (u: +Z, v: +Y) -> (0,0,+1)×(0,+1,0) = (-1,0,0)
    addFace(nz, ny, (u, v) => [-hx, -hy + v * sy, -hz + u * sz], (x, y, z) => [z, y]);

    temp.recomputeSmoothNormals();

    if (mergeSmooth) {
      // Weld coincident vertex positions along cube face seams for zero hard crease lines!
      const map = new Map();
      const acc = [];
      for (let i = 0; i < temp.pos.length / 3; i++) {
        const key = `${Math.round(temp.pos[i * 3] * 10000)},${Math.round(temp.pos[i * 3 + 1] * 10000)},${Math.round(temp.pos[i * 3 + 2] * 10000)}`;
        let sum = map.get(key);
        if (!sum) { sum = [0, 0, 0]; map.set(key, sum); }
        sum[0] += temp.nrm[i * 3];
        sum[1] += temp.nrm[i * 3 + 1];
        sum[2] += temp.nrm[i * 3 + 2];
        acc[i] = sum;
      }
      for (let i = 0; i < acc.length; i++) {
        const s = acc[i];
        const l = Math.hypot(s[0], s[1], s[2]) || 1;
        temp.nrm[i * 3] = s[0] / l;
        temp.nrm[i * 3 + 1] = s[1] / l;
        temp.nrm[i * 3 + 2] = s[2] / l;
      }
    }

    const base = this.pos.length / 3;
    this.pos.push(...temp.pos);
    this.nrm.push(...temp.nrm);
    this.uv.push(...temp.uv);
    for (const id of temp.idx) this.idx.push(base + id);
  }

  // Smooth circular tube swept along a closed or open 3D polyline (for upholstery piping cords!)
  addTube(points, radius, radialSegs = 8, closed = true, uvScale = 6) {
    const nPts = points.length;
    if (nPts < 2) return;
    const rings = closed ? nPts + 1 : nPts;
    const base = this.pos.length / 3;

    const getPt = (i) => points[((i % nPts) + nPts) % nPts];
    let dist = 0;
    let prevT = null, prevN = null;

    for (let i = 0; i < rings; i++) {
      const p = getPt(i);
      const pPrev = closed ? getPt(i - 1) : getPt(Math.max(0, i - 1));
      const pNext = closed ? getPt(i + 1) : getPt(Math.min(nPts - 1, i + 1));
      let tx = pNext[0] - pPrev[0], ty = pNext[1] - pPrev[1], tz = pNext[2] - pPrev[2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;

      let nx, ny, nz;
      if (!prevN) {
        const ref = Math.abs(ty) < 0.85 ? [0, 1, 0] : [1, 0, 0];
        nx = ty * ref[2] - tz * ref[1];
        ny = tz * ref[0] - tx * ref[2];
        nz = tx * ref[1] - ty * ref[0];
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
      } else {
        // Parallel transport frame avoids twisting along rounded cushion corners
        const dot = prevN[0] * tx + prevN[1] * ty + prevN[2] * tz;
        nx = prevN[0] - dot * tx;
        ny = prevN[1] - dot * ty;
        nz = prevN[2] - dot * tz;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
      }
      prevT = [tx, ty, tz];
      prevN = [nx, ny, nz];
      const bx = ty * nz - tz * ny;
      const by = tz * nx - tx * nz;
      const bz = tx * ny - ty * nx;

      if (i > 0) {
        const pp = getPt(i - 1);
        dist += Math.hypot(p[0] - pp[0], p[1] - pp[1], p[2] - pp[2]);
      }

      for (let j = 0; j <= radialSegs; j++) {
        const a = (j / radialSegs) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const dx = nx * ca + bx * sa;
        const dy = ny * ca + by * sa;
        const dz = nz * ca + bz * sa;
        this.pos.push(p[0] + dx * radius, p[1] + dy * radius, p[2] + dz * radius);
        this.nrm.push(dx, dy, dz);
        this.uv.push(dist * uvScale, j / radialSegs);
      }
    }

    const stride = radialSegs + 1;
    for (let i = 0; i < rings - 1; i++) {
      for (let j = 0; j < radialSegs; j++) {
        const a = base + i * stride + j;
        const b = a + 1;
        const c = a + stride + 1;
        const d = a + stride;
        // Outward CCW winding: cross(b-a, c-a) aligns with outward radial normal
        this.idx.push(a, b, c, a, c, d);
      }
    }
  }

  // Tapered lathed cylinder along Y (with optional slight tilt from base to top)
  addTaperedLeg(x0, y0, z0, x1, y1, z1, rBot, rTop, segs = 20, capBot = true, capTop = true) {
    const base = this.pos.length / 3;
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const h = Math.hypot(dx, dy, dz) || 1;
    const slope = (rBot - rTop) / h;

    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const nl = Math.hypot(ca, slope, sa) || 1;
      const nx = ca / nl, ny = slope / nl, nz = sa / nl;
      // Bottom vertex
      this.pos.push(x0 + ca * rBot, y0, z0 + sa * rBot);
      this.nrm.push(nx, ny, nz);
      this.uv.push(i / segs, 0);
      // Top vertex
      this.pos.push(x1 + ca * rTop, y1, z1 + sa * rTop);
      this.nrm.push(nx, ny, nz);
      this.uv.push(i / segs, h * 3);
    }
    for (let i = 0; i < segs; i++) {
      const b0 = base + i * 2;
      const t0 = b0 + 1;
      const b1 = b0 + 2;
      const t1 = b0 + 3;
      this.idx.push(b0, t0, t1, b0, t1, b1);
    }
    if (capBot) {
      const cIdx = this.pos.length / 3;
      this.pos.push(x0, y0, z0); this.nrm.push(0, -1, 0); this.uv.push(0.5, 0.5);
      const sIdx = this.pos.length / 3;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        this.pos.push(x0 + Math.cos(a) * rBot, y0, z0 + Math.sin(a) * rBot);
        this.nrm.push(0, -1, 0);
        this.uv.push(0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a));
      }
      for (let i = 0; i < segs; i++) this.idx.push(cIdx, sIdx + i, sIdx + i + 1);
    }
    if (capTop) {
      const cIdx = this.pos.length / 3;
      this.pos.push(x1, y1, z1); this.nrm.push(0, 1, 0); this.uv.push(0.5, 0.5);
      const sIdx = this.pos.length / 3;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        this.pos.push(x1 + Math.cos(a) * rTop, y1, z1 + Math.sin(a) * rTop);
        this.nrm.push(0, 1, 0);
        this.uv.push(0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a));
      }
      for (let i = 0; i < segs; i++) this.idx.push(cIdx, sIdx + i + 1, sIdx + i);
    }
  }

  // Smooth rounded-rectangle perimeter loop helper for crisp upholstery piping seams
  static roundedRectLoop(ptsFn, uMin, uMax, vMin, vMax, r, cornerSegs = 5) {
    const cr = Math.min(r, (uMax - uMin) * 0.45, (vMax - vMin) * 0.45);
    const corners = [
      { cu: uMax - cr, cv: vMax - cr, a0: 0, a1: Math.PI / 2 },
      { cu: uMin + cr, cv: vMax - cr, a0: Math.PI / 2, a1: Math.PI },
      { cu: uMin + cr, cv: vMin + cr, a0: Math.PI, a1: Math.PI * 1.5 },
      { cu: uMax - cr, cv: vMin + cr, a0: Math.PI * 1.5, a1: Math.PI * 2 },
    ];
    const loop = [];
    for (const c of corners) {
      for (let i = 0; i <= cornerSegs; i++) {
        const a = c.a0 + (i / cornerSegs) * (c.a1 - c.a0);
        loop.push(ptsFn(c.cu + Math.cos(a) * cr, c.cv + Math.sin(a) * cr));
      }
    }
    return loop;
  }

  // Fine discrete saddle-stitch dashes along a 3D line/curve
  addStitchLine(points, dashLen = 0.011, gapLen = 0.008, radius = 0.0017) {
    for (let s = 0; s < points.length - 1; s++) {
      const a = points[s], b = points[s + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const step = dashLen + gapLen;
      const count = Math.floor(len / step);
      for (let i = 0; i < count; i++) {
        const t0 = (i * step) / len;
        const t1 = Math.min(1, (i * step + dashLen) / len);
        this.addTube([
          [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0, a[2] + (b[2] - a[2]) * t0],
          [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1, a[2] + (b[2] - a[2]) * t1],
        ], radius, 4, false, 1);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Build One Complete Premium 3-Seat Lounge Sofa in Local Space
//    Width X: [-1.060, +1.060] = 2.120 m
//    Depth Z: [-0.350, +0.350] = 0.700 m (+Z = front facing room, -Z = back)
//    Floor Y: 0.000 (translated by +FLOOR_Y = 0.005 m in world!)
// ---------------------------------------------------------------------------
function buildLocalSofaParts() {
  const baseWood = new MeshBuilder();
  const ferrules = new MeshBuilder();
  const glides = new MeshBuilder();
  const deck = new MeshBuilder();
  const upholstery = new MeshBuilder();
  const piping = new MeshBuilder();
  const stitching = new MeshBuilder();

  // --- A. Solid Dark Coffee-Brown / Espresso Walnut Lower Base & 6 Legs ---
  // Main structural lower plinth fascia rail (clean beveled edge, grounded cleanly onto legs)
  // Slightly inset from cushion front overhang for refined modern architectural silhouette
  baseWood.addSculptedBox({
    cx: 0, cy: 0.190, cz: -0.015,
    sx: 2.096, sy: 0.106, sz: 0.654,
    nx: 18, ny: 5, nz: 8,
    bevel: 0.014,
    uvScale: 1.4,
  });

  // Recessed darker shadow-reveal trim strip separating walnut plinth from upholstered deck
  baseWood.addSculptedBox({
    cx: 0, cy: 0.244, cz: -0.016,
    sx: 2.078, sy: 0.014, sz: 0.638,
    nx: 8, ny: 2, nz: 4,
    bevel: 0.004,
    uvScale: 1.4,
  });

  // 4 outer tapered walnut legs (subtle architectural outward splay ~4°) + brass ferrules + floor glides
  const cornerLegs = [
    { tx: -0.940, tz: 0.242, bx: -0.962, bz: 0.262 },
    { tx: 0.940, tz: 0.242, bx: 0.962, bz: 0.262 },
    { tx: -0.940, tz: -0.272, bx: -0.962, bz: -0.292 },
    { tx: 0.940, tz: -0.272, bx: 0.962, bz: -0.292 },
  ];
  for (const l of cornerLegs) {
    // Non-marking rubber glide touching FLOOR_Y = 0.000 exactly
    glides.addTaperedLeg(l.bx, 0.000, l.bz, l.bx, 0.008, l.bz, 0.016, 0.018, 16, true, false);
    // Satin champagne-bronze metal ferrule collar
    const fx = l.bx + (l.tx - l.bx) * 0.24;
    const fz = l.bz + (l.tz - l.bz) * 0.24;
    ferrules.addTaperedLeg(l.bx, 0.007, l.bz, fx, 0.036, fz, 0.0185, 0.0205, 18, false, true);
    // Solid turned dark coffee-brown walnut leg up into plinth bracket
    baseWood.addTaperedLeg(fx, 0.034, fz, l.tx, 0.144, l.tz, 0.020, 0.029, 20, false, true);
    // Mounting plate block beneath plinth rail
    baseWood.addSculptedBox({
      cx: l.tx, cy: 0.138, cz: l.tz,
      sx: 0.088, sy: 0.016, sz: 0.088,
      nx: 4, ny: 2, nz: 4,
      bevel: 0.004,
      uvScale: 2,
    });
  }
  // 2 recessed central support legs for commercial 3-seat structural load integrity
  for (const cx of [-0.0, 0.0]) {
    for (const cz of [0.180, -0.210]) {
      glides.addTaperedLeg(cx, 0.000, cz, cx, 0.008, cz, 0.015, 0.016, 14, true, false);
      baseWood.addTaperedLeg(cx, 0.007, cz, cx, 0.144, cz, 0.017, 0.023, 16, false, true);
    }
  }

  // --- B. Upholstered Seat Suspension Deck (dark-taupe cambric/platform beneath cushions) ---
  deck.addSculptedBox({
    cx: 0, cy: 0.270, cz: -0.012,
    sx: 1.816, sy: 0.048, sz: 0.630,
    nx: 12, ny: 3, nz: 6,
    bevel: 0.012,
    uvScale: 2.2,
  });

  // --- C. Full-Width Contoured Rear Backrest Shell (finished on all sides!) ---
  upholstery.addSculptedBox({
    cx: 0, cy: 0.506, cz: -0.285,
    sx: 2.116, sy: 0.526, sz: 0.128,
    nx: 22, ny: 10, nz: 6,
    bevel: 0.036,
    uvScale: 2.4,
    sculpt: (px, py, pz, nx, ny, nz) => {
      // Gentle ergonomic backward sweep on top + soft subtle rounding along rear face
      const lean = (ny * 0.5 + 0.5) * -0.026;
      const rearCrown = nz < -0.5 ? -0.006 * (1 - nx * nx) * (1 - ny * ny) : 0;
      return [px, py, pz + lean + rearCrown];
    },
  });
  // Tailored piping along rear shell top ridge
  const rearTopPts = [];
  for (let i = 0; i <= 16; i++) {
    const x = -1.015 + (i / 16) * 2.030;
    rearTopPts.push([x, 0.766, -0.310]);
  }
  piping.addTube(rearTopPts, 0.0055, 8, false, 6);

  // Subtle vertical seam channels on back face dividing into 3 balanced bays
  for (const sx of [-0.300, 0.300]) {
    stitching.addStitchLine([
      [sx, 0.275, -0.350],
      [sx, 0.506, -0.365],
      [sx, 0.735, -0.369],
    ], 0.014, 0.010, 0.0020);
  }

  // --- D. Left & Right Smooth Rounded Armrests (seated seamlessly onto walnut base!) ---
  for (const side of [-1, 1]) {
    const armCx = side * 0.978; // outer face at ±1.060 m, inner face at ±0.896 m
    const armW = 0.164;
    const armBot = 0.242;
    const armTop = 0.648;
    const armSy = armTop - armBot;
    const armCy = (armBot + armTop) / 2;
    const armCz = -0.012;
    const armSz = 0.668;

    upholstery.addSculptedBox({
      cx: armCx, cy: armCy, cz: armCz,
      sx: armW, sy: armSy, sz: armSz,
      nx: 12, ny: 12, nz: 16,
      bevel: 0.048,
      uvScale: 2.6,
      sculpt: (px, py, pz, nx, ny, nz) => {
        const yT = ny * 0.5 + 0.5; // 0 bottom .. 1 top
        const zT = nz * 0.5 + 0.5; // 0 rear .. 1 front
        // Gentle plush outward flare near the armrest top edge (classic tailored sofa profile)
        const outerFlare = (side * nx > 0.2) ? side * Math.pow(yT, 1.4) * 0.016 : 0;
        // Soft waterfall top slope (slightly taller at rear meeting back shell, relaxing toward front)
        const topSlope = yT > 0.55 ? (1 - zT) * 0.022 * (yT - 0.55) / 0.45 : 0;
        // Subtle inward pillowing on top bolster center
        const topPlush = yT > 0.75 ? Math.sin(zT * Math.PI) * (1 - nx * nx * 0.8) * 0.010 : 0;
        return [px + outerFlare, py + topSlope + topPlush, pz];
      },
    });

    // Outer & inner side perimeter piping cords tracing the sculpted armrest edge!
    for (const faceSide of [-1, 1]) {
      const fx = armCx + faceSide * (armW / 2 - 0.008);
      const flare = (faceSide === side) ? 0.013 : 0.002;
      const loop = MeshBuilder.roundedRectLoop(
        (z, y) => {
          const yT = (y - armBot) / armSy;
          const zT = (z - (armCz - armSz / 2)) / armSz;
          const topSlope = yT > 0.65 ? (1 - zT) * 0.018 * (yT - 0.65) / 0.35 : 0;
          return [fx + faceSide * flare * Math.pow(Math.max(0, yT), 1.4), y + topSlope, z];
        },
        armCz - armSz / 2 + 0.020,
        armCz + armSz / 2 - 0.020,
        armBot + 0.020,
        armTop - 0.016,
        0.044,
        6,
      );
      piping.addTube(loop, 0.0058, 8, true, 6);
    }

    // Fine saddle-stitch accent along top front waterfall crest of armrest
    const stitchPts = [];
    for (let i = 0; i <= 14; i++) {
      const u = i / 14;
      stitchPts.push([armCx + side * 0.004, armTop - 0.018 + (1 - u) * 0.018, -0.22 + u * 0.49]);
    }
    stitching.addStitchLine(stitchPts, 0.012, 0.008, 0.0016);
  }

  // --- E. Three Individually Sculpted Seat Cushions (inner bay 1.792 m = 3 × 0.592 m + 2 × 8 mm seam gaps) ---
  const seatCount = 3;
  const innerBay = 1.792;
  const seamGap = 0.008;
  const cushW = (innerBay - seamGap * (seatCount - 1)) / seatCount; // 0.592 m
  const seatSy = 0.168;
  const seatCy = 0.372; // bottom ≈ 0.288 m (flush on deck 0.294), top crown peaks ≈ 0.474 m!
  const seatCz = 0.068; // rear at -0.220, front overhangs plinth slightly at +0.350 m
  const seatSz = 0.568;

  for (let i = 0; i < seatCount; i++) {
    const cx = -innerBay / 2 + cushW / 2 + i * (cushW + seamGap);
    upholstery.addSculptedBox({
      cx, cy: seatCy, cz: seatCz,
      sx: cushW, sy: seatSy, sz: seatSz,
      nx: 20, ny: 8, nz: 18,
      bevel: 0.044,
      uvScale: 2.8,
      sculpt: (px, py, pz, nx, ny, nz) => {
        const ax = Math.max(0, 1 - nx * nx);
        const az = Math.max(0, 1 - nz * nz);
        const dome = Math.pow(ax * az, 0.65);
        // Natural plush upholstery crown (+18 mm center lift) + tiny ergonomic sit-zone softness
        const sitDip = ny > 0.3 ? -0.005 * Math.exp(-((nx * nx) * 3.0 + ((nz - 0.12) ** 2) * 3.5)) : 0;
        const crownY = ny > 0 ? (0.018 * dome + sitDip) : -0.005 * dome;
        // Subtle natural side puffiness at cushion equator
        const puffX = Math.sign(nx) * 0.005 * (1 - ny * ny) * az;
        const puffZ = nz > 0.2 ? 0.008 * (1 - ny * ny) * ax : 0;
        // Gentle front waterfall softening downward at very front edge
        const waterfall = (nz > 0.72 && ny > 0) ? -0.007 * ((nz - 0.72) / 0.28) ** 2 : 0;
        return [px + puffX, py + crownY + waterfall, pz + puffZ];
      },
    });

    // Top perimeter tailored welt piping cord
    const topLoop = MeshBuilder.roundedRectLoop(
      (x, z) => {
        const nx = (x - cx) / (cushW / 2);
        const nz = (z - seatCz) / (seatSz / 2);
        const dome = Math.pow(Math.max(0, 1 - nx * nx) * Math.max(0, 1 - nz * nz), 0.65);
        return [x, seatCy + seatSy / 2 - 0.018 + 0.008 * dome, z];
      },
      cx - cushW / 2 + 0.014,
      cx + cushW / 2 - 0.014,
      seatCz - seatSz / 2 + 0.016,
      seatCz + seatSz / 2 - 0.010,
      0.038,
      5,
    );
    piping.addTube(topLoop, 0.0062, 8, true, 6);

    // Bottom front & side perimeter welt piping cord
    const botLoop = MeshBuilder.roundedRectLoop(
      (x, z) => [x, seatCy - seatSy / 2 + 0.018, z],
      cx - cushW / 2 + 0.014,
      cx + cushW / 2 - 0.014,
      seatCz - seatSz / 2 + 0.016,
      seatCz + seatSz / 2 - 0.010,
      0.038,
      5,
    );
    piping.addTube(botLoop, 0.0056, 8, true, 6);

    // Subtle double saddle-stitch accent along seat front waterfall edge
    stitching.addStitchLine([
      [cx - cushW * 0.41, seatCy + seatSy / 2 - 0.012, seatCz + seatSz / 2 - 0.022],
      [cx, seatCy + seatSy / 2 - 0.002, seatCz + seatSz / 2 - 0.018],
      [cx + cushW * 0.41, seatCy + seatSy / 2 - 0.012, seatCz + seatSz / 2 - 0.022],
    ], 0.012, 0.008, 0.0017);
  }

  // --- F. Three Individually Sculpted, Angled Ergonomic Back Cushions ---
  const backTilt = -0.195; // ~11.2° comfortable recline backward into back shell
  const ct = Math.cos(backTilt), st = Math.sin(backTilt);
  const backSy = 0.456;
  const backSz = 0.168;
  const backPivotY = 0.652; // bottom tucks down neatly at ~0.43 m behind seat cushions, crest peaks at ~0.885 m
  const backPivotZ = -0.190;

  for (let i = 0; i < seatCount; i++) {
    const cx = -innerBay / 2 + cushW / 2 + i * (cushW + seamGap);
    const localBack = new MeshBuilder();
    localBack.addSculptedBox({
      cx: 0, cy: 0, cz: 0,
      sx: cushW - 0.004, sy: backSy, sz: backSz,
      nx: 20, ny: 16, nz: 8,
      bevel: 0.052,
      uvScale: 2.8,
      sculpt: (px, py, pz, nx, ny, nz) => {
        const ax = Math.max(0, 1 - nx * nx);
        const ay = Math.max(0, 1 - ny * ny);
        const plump = Math.pow(ax * ay, 0.62);
        // Ergonomic lower lumbar fullness + gentle upper taper
        const lumbar = (nz > 0) ? Math.exp(-((ny + 0.34) ** 2) * 3.8) * 0.026 * ax : 0;
        const upperTaper = ny > 0.25 ? -(ny - 0.25) * 0.032 : 0;
        // Tasteful horizontal pull-seam crease across the lower-third for luxury hospitality tailoring
        const crease = (nz > 0.25) ? -0.011 * Math.exp(-((ny + 0.20) ** 2) * 95) * Math.pow(ax, 0.4) : 0;
        // Subtle twin tufted pull dimples along horizontal seam (gentle, realistic — no exaggerated wrinkles!)
        const dimpleL = (nz > 0.25) ? -0.010 * Math.exp(-(((nx + 0.42) ** 2) * 28 + ((ny + 0.20) ** 2) * 85)) : 0;
        const dimpleR = (nz > 0.25) ? -0.010 * Math.exp(-(((nx - 0.42) ** 2) * 28 + ((ny + 0.20) ** 2) * 85)) : 0;
        const crownZ = nz > 0 ? (0.024 * plump + lumbar + crease + dimpleL + dimpleR) : -0.006 * plump;
        const puffX = Math.sign(nx) * 0.006 * (1 - nz * nz) * ay;
        const topRound = ny > 0.6 ? -0.006 * ((ny - 0.6) / 0.4) ** 2 * (1 - ax) : 0;
        return [px + puffX, py + topRound, pz + crownZ + upperTaper];
      },
    });

    upholstery.transformAndMerge(localBack, {
      pos: (x, y, z) => [cx + x, backPivotY + y * ct - z * st, backPivotZ + y * st + z * ct],
      nrm: (x, y, z) => [x, y * ct - z * st, y * st + z * ct],
    });

    // Front face perimeter piping welt cord around each back cushion
    const localPipe = new MeshBuilder();
    const backLoop = MeshBuilder.roundedRectLoop(
      (x, y) => {
        const nx = x / ((cushW - 0.004) / 2);
        const ny = y / (backSy / 2);
        const upperTaper = ny > 0.25 ? -(ny - 0.25) * 0.032 : 0;
        return [x, y, backSz / 2 - 0.022 + upperTaper];
      },
      -(cushW - 0.004) / 2 + 0.018,
      (cushW - 0.004) / 2 - 0.018,
      -backSy / 2 + 0.020,
      backSy / 2 - 0.018,
      0.044,
      5,
    );
    localPipe.addTube(backLoop, 0.0062, 8, true, 6);
    piping.transformAndMerge(localPipe, {
      pos: (x, y, z) => [cx + x, backPivotY + y * ct - z * st, backPivotZ + y * st + z * ct],
      nrm: (x, y, z) => [x, y * ct - z * st, y * st + z * ct],
    });

    // Horizontal lumbar tailored pull-seam stitch line across each back cushion
    const localStitch = new MeshBuilder();
    const seamPts = [];
    for (let k = 0; k <= 14; k++) {
      const u = k / 14;
      const nx = -0.82 + u * 1.64;
      const x = nx * ((cushW - 0.004) / 2);
      const ax = Math.max(0, 1 - nx * nx);
      const plump = Math.pow(ax * (1 - 0.04), 0.62);
      const lumbar = Math.exp(-((-0.20 + 0.34) ** 2) * 3.8) * 0.026 * ax;
      const crease = -0.011 * Math.pow(ax, 0.4);
      const dimple = -0.008 * (Math.exp(-(((nx + 0.42) ** 2) * 28)) + Math.exp(-(((nx - 0.42) ** 2) * 28)));
      const z = backSz / 2 + 0.024 * plump + lumbar + crease + dimple + 0.0015;
      seamPts.push([x, -backSy * 0.10, z]);
    }
    localStitch.addStitchLine(seamPts, 0.011, 0.007, 0.0017);
    stitching.transformAndMerge(localStitch, {
      pos: (x, y, z) => [cx + x, backPivotY + y * ct - z * st, backPivotZ + y * st + z * ct],
      nrm: (x, y, z) => [x, y * ct - z * st, y * st + z * ct],
    });
  }

  return { baseWood, ferrules, glides, deck, upholstery, piping, stitching };
}

function transformMeshBuilderWorld(src, cx, cz, yawRad) {
  const out = new MeshBuilder();
  const c = Math.cos(yawRad), s = Math.sin(yawRad);
  out.transformAndMerge(src, {
    pos: (x, y, z) => [cx + x * c + z * s, FLOOR_Y + y, cz - x * s + z * c],
    nrm: (x, y, z) => [x * c + z * s, y, -x * s + z * c],
  });
  return out;
}

// ---------------------------------------------------------------------------
// 4. GLB Reader / Writer & Asset Patching
// ---------------------------------------------------------------------------
function parseGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`Invalid GLB magic: ${filePath}`);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binOff = 20 + jsonLen;
  const binLen = buf.readUInt32LE(binOff);
  const bin = buf.subarray(binOff + 8, binOff + 8 + binLen);
  return { json, bin };
}

function writeGlb(filePath, json, binChunks) {
  const totalBin = binChunks.reduce((s, b) => s + b.length, 0);
  const binPad = (4 - (totalBin % 4)) % 4;
  const binBuf = Buffer.concat([...binChunks, Buffer.alloc(binPad)]);
  json.buffers[0].byteLength = binBuf.length;

  const jsonRaw = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonBuf = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);

  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + binBuf.length, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonBuf.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4);

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binBuf.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4);

  const out = Buffer.concat([header, jsonHdr, jsonBuf, binHdr, binBuf]);
  fs.writeFileSync(filePath, out);
  return out;
}

function patchGlbWithSofas(filePath, sofas, localParts, textures, assetId) {
  const { json, bin } = parseGlb(filePath);
  const chunks = [Buffer.from(bin)];
  let offset = bin.length;

  const pushBuf = (buf) => {
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
    const start = offset;
    chunks.push(buf);
    offset += buf.length;
    return start;
  };

  const addBufferView = (buf, target) => {
    const byteOffset = pushBuf(buf);
    const bv = { buffer: 0, byteOffset, byteLength: buf.length };
    if (target !== undefined) bv.target = target;
    json.bufferViews.push(bv);
    return json.bufferViews.length - 1;
  };

  const addAccessor = (typedArr, type, componentType, target) => {
    const bvIdx = addBufferView(Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength), target);
    const comp = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    const count = typedArr.length / comp;
    const acc = { bufferView: bvIdx, componentType, count, type };
    if (type === 'VEC3' && target === 34962) {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) {
        const v = typedArr[i * 3 + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
      acc.min = min;
      acc.max = max;
    }
    return json.accessors.push(acc) - 1;
  };

  const addEmbeddedTexture = (pngBuf, name) => {
    json.samplers = json.samplers || [];
    json.images = json.images || [];
    json.textures = json.textures || [];
    const existingTex = json.textures.findIndex((t) => t.name === name);
    const bvIdx = addBufferView(pngBuf);
    if (existingTex >= 0) {
      const imgIdx = json.textures[existingTex].source;
      json.images[imgIdx] = { name, bufferView: bvIdx, mimeType: 'image/png' };
      return existingTex;
    }
    const samplerIdx = json.samplers.push({
      magFilter: 9729, // LINEAR
      minFilter: 9987, // LINEAR_MIPMAP_LINEAR
      wrapS: 10497, // REPEAT
      wrapT: 10497,
    }) - 1;
    const imgIdx = json.images.push({ name, bufferView: bvIdx, mimeType: 'image/png' }) - 1;
    return json.textures.push({ name, sampler: samplerIdx, source: imgIdx }) - 1;
  };

  const ensureMat = (name, def) => {
    json.materials = json.materials || [];
    const idx = json.materials.findIndex((m) => m.name === name);
    if (idx >= 0) { json.materials[idx] = { name, ...def }; return idx; }
    return json.materials.push({ name, ...def }) - 1;
  };

  // Register KHR_materials_sheen extension if not already declared
  json.extensionsUsed = json.extensionsUsed || [];
  if (!json.extensionsUsed.includes('KHR_materials_sheen')) {
    json.extensionsUsed.push('KHR_materials_sheen');
  }

  // Embed real procedural seamless PBR textures into this GLB
  const fabAlbTex = addEmbeddedTexture(textures.fabricAlbedoPng, 'sofa_fabric_albedo');
  const fabNrmTex = addEmbeddedTexture(textures.fabricNormalPng, 'sofa_fabric_normal');
  const fabMrTex = addEmbeddedTexture(textures.fabricMRPng, 'sofa_fabric_roughness');
  const woodAlbTex = addEmbeddedTexture(textures.woodAlbedoPng, 'sofa_espresso_wood_albedo');
  const woodNrmTex = addEmbeddedTexture(textures.woodNormalPng, 'sofa_espresso_wood_normal');
  const woodMrTex = addEmbeddedTexture(textures.woodMRPng, 'sofa_espresso_wood_roughness');

  const mats = {
    upholstery: ensureMat('Hospital sofa warm beige woven upholstery', {
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: fabAlbTex },
        metallicRoughnessTexture: { index: fabMrTex },
        metallicFactor: 0.0,
        roughnessFactor: 1.0,
      },
      normalTexture: { index: fabNrmTex, scale: 0.85 },
      extensions: {
        KHR_materials_sheen: {
          sheenColorFactor: [0.68, 0.61, 0.54],
          sheenRoughnessFactor: 0.66,
        },
      },
    }),
    piping: ensureMat('Hospital sofa tailored piping welt', {
      pbrMetallicRoughness: {
        baseColorFactor: [0.215, 0.155, 0.112, 1],
        baseColorTexture: { index: fabAlbTex },
        metallicFactor: 0.0,
        roughnessFactor: 0.84,
      },
      normalTexture: { index: fabNrmTex, scale: 0.55 },
      extensions: {
        KHR_materials_sheen: {
          sheenColorFactor: [0.46, 0.40, 0.34],
          sheenRoughnessFactor: 0.72,
        },
      },
    }),
    stitching: ensureMat('Hospital sofa saddle stitch thread', {
      pbrMetallicRoughness: {
        baseColorFactor: [0.56, 0.48, 0.39, 1],
        metallicFactor: 0.0,
        roughnessFactor: 0.86,
      },
    }),
    deck: ensureMat('Hospital sofa suspension deck cloth', {
      pbrMetallicRoughness: {
        baseColorFactor: [0.16, 0.12, 0.095, 1],
        metallicFactor: 0.0,
        roughnessFactor: 0.94,
      },
    }),
    baseWood: ensureMat('Hospital sofa dark coffee walnut base', {
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: woodAlbTex },
        metallicRoughnessTexture: { index: woodMrTex },
        metallicFactor: 0.0,
        roughnessFactor: 1.0,
      },
      normalTexture: { index: woodNrmTex, scale: 0.65 },
    }),
    ferrules: ensureMat('Hospital sofa satin bronze foot ferrules', {
      pbrMetallicRoughness: {
        baseColorFactor: [0.58, 0.47, 0.34, 1],
        metallicFactor: 0.86,
        roughnessFactor: 0.28,
      },
    }),
    glides: ensureMat('Hospital sofa non-marking floor glides', {
      pbrMetallicRoughness: {
        baseColorFactor: [0.032, 0.034, 0.038, 1],
        metallicFactor: 0.0,
        roughnessFactor: 0.88,
      },
    }),
  };

  // Remove old primitive boxy sofas & any prior run of upgraded sofas (idempotent)
  const scene = json.scenes[json.scene ?? 0];
  const removeIds = new Set();
  for (let i = 0; i < json.nodes.length; i++) {
    const nm = json.nodes[i].name || '';
    if (OLD_SOFA_NODE_RE.test(nm) || NEW_SOFA_NODE_RE.test(nm)) {
      removeIds.add(i);
    }
  }
  scene.nodes = (scene.nodes || []).filter((id) => !removeIds.has(id));
  for (const n of json.nodes) if (n.children) n.children = n.children.filter((id) => !removeIds.has(id));
  for (const id of removeIds) {
    delete json.nodes[id].mesh;
    delete json.nodes[id].children;
  }

  const addMesh = (name, mb, matIdx) => {
    const posAcc = addAccessor(new Float32Array(mb.pos), 'VEC3', 5126, 34962);
    const nrmAcc = addAccessor(new Float32Array(mb.nrm), 'VEC3', 5126, 34962);
    const uvAcc = addAccessor(new Float32Array(mb.uv), 'VEC2', 5126, 34962);
    const idxAcc = addAccessor(new Uint32Array(mb.idx), 'SCALAR', 5125, 34963);
    const meshIdx = json.meshes.push({
      name,
      primitives: [{ attributes: { POSITION: posAcc, NORMAL: nrmAcc, TEXCOORD_0: uvAcc }, indices: idxAcc, material: matIdx, mode: 4 }],
    }) - 1;
    const nodeIdx = json.nodes.push({ name, mesh: meshIdx }) - 1;
    return { nodeIdx, tris: mb.idx.length / 3 };
  };

  // Build world-transformed composite sofa groups for every sofa location
  const partDefs = [
    ['Base', 'baseWood', mats.baseWood],
    ['Ferrules', 'ferrules', mats.ferrules],
    ['Glides', 'glides', mats.glides],
    ['Deck', 'deck', mats.deck],
    ['Upholstery', 'upholstery', mats.upholstery],
    ['Piping', 'piping', mats.piping],
    ['Stitching', 'stitching', mats.stitching],
  ];

  let addedNodes = 0;
  let addedTris = 0;
  const sofaBounds = [];

  for (const sofa of sofas) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const [label, key, matIdx] of partDefs) {
      const worldMb = transformMeshBuilderWorld(localParts[key], sofa.cx, sofa.cz, sofa.yawRad);
      for (let i = 0; i < worldMb.pos.length; i += 3) {
        const x = worldMb.pos[i], y = worldMb.pos[i + 1], z = worldMb.pos[i + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      const res = addMesh(`Doctor Lounge Sofa ${sofa.id} ${label}`, worldMb, matIdx);
      scene.nodes.push(res.nodeIdx);
      addedNodes++;
      addedTris += res.tris;
    }
    sofaBounds.push({
      id: sofa.id,
      min: [+minX.toFixed(3), +minY.toFixed(3), +minZ.toFixed(3)],
      max: [+maxX.toFixed(3), +maxY.toFixed(3), +maxZ.toFixed(3)],
      size: [+(maxX - minX).toFixed(3), +(maxY - minY).toFixed(3), +(maxZ - minZ).toFixed(3)],
    });
  }

  const out = writeGlb(filePath, json, chunks);
  if (assetId) touchAsset(assetId);
  return {
    file: path.relative(ROOT, filePath),
    bytes: out.length,
    sha256: sha256Short(out),
    removedOldNodes: removeIds.size,
    addedNodes,
    addedTris,
    sofaBounds,
  };
}

const textures = generateTextures();
const localParts = buildLocalSofaParts();

const loungeStats = patchGlbWithSofas(LOUNGE_GLB, LOUNGE_SOFAS, localParts, textures, 'furniture_lounge');
const monoStats = patchGlbWithSofas(MONO_GLB, MONO_SOFAS, localParts, textures, null);

// Update total modular GLB byte count in scene.json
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
console.log(JSON.stringify({
  textureBytes: {
    fabricAlbedo: textures.fabricAlbedoPng.length,
    fabricNormal: textures.fabricNormalPng.length,
    fabricMR: textures.fabricMRPng.length,
    woodAlbedo: textures.woodAlbedoPng.length,
    woodNormal: textures.woodNormalPng.length,
    woodMR: textures.woodMRPng.length,
  },
  loungeStats,
  monoStats,
  validation,
}, null, 2));
if (!validation.ok) process.exit(1);

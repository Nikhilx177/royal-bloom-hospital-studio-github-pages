import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const ROOM_01_GLB = path.join(ROOT, 'models/attachments/furniture/furniture_room_01.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const FLOOR_Y = 0.005; // Exact topY of Clinical resilient sheet finish.001 in Room 1
const DESK_TOP_Y = 0.780; // Ergonomic luxury consultation desk height
const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// Exact preserved positions & orientations!
// Local desk frame:
//   X ∈ [-0.765, +0.765] (1.530 m length; -X = sculpted curved C-loop leg side = visitor's RIGHT!)
//   Z ∈ [-0.390, +0.390] (0.780 m depth; +Z = visitor-facing fluted walnut front, -Z = doctor knee well)
//   Y ∈ [0.000, 0.780] (shifted by +FLOOR_Y in world!)
// Local chair frame:
//   Front (+Z) faces the desk; backrest is at -Z.
const MODULAR_POSE = {
  desk: { cx: 6.080, cz: -1.085, yawRad: -Math.PI / 2 }, // +Z -> -X (visitor), -X -> +Z (right C-loop)
  chair: { cx: 6.860, cz: -1.085, yawRad: -Math.PI / 2 }, // +Z -> -X (facing desk & visitors)
};
const MONO_POSE = {
  desk: { cx: 5.800, cz: -1.260, yawRad: Math.PI }, // +Z -> -Z (visitor)
  chair: { cx: 5.800, cz: -0.480, yawRad: Math.PI }, // +Z -> -Z (facing desk)
};

// Strictly targets ONLY Room 1 desk, old monitor/keyboard/mouse, and doctor's chair
// NEVER touches the 2 visitor chairs (`Consultation visitor | clinical guest chair*`)!
const OLD_R01_DESK_RE = /^(Consultation desk|Desk modesty panel|Desk support|Drawer pedestal|Drawer pull(\.00[12])?|Consultation sealed fine desk ribs\.0(1[89]|2\d|3[0-5])|Computer monitor\.002|Keyboard\.002|Mouse\.002|Monitor base\.002|Monitor support\.002)$/i;
const OLD_R01_CHAIR_RE = /^Staff ergonomic task chair 111$/i;
const NEW_R01_NODE_RE = /^Room 01 (Desk|Exec Chair|Laptop) /i;

// ---------------------------------------------------------------------------
// 1. Pure-Node Seamless PNG Encoder & Procedural PBR Textures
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
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const pngChunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
};
function encodePng(w, h, channels, bytes) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = channels === 4 ? 6 : 2;
  const row = 1 + w * channels;
  const raw = Buffer.alloc(h * row);
  for (let y = 0; y < h; y++) {
    raw[y * row] = 0;
    bytes.copy(raw, y * row + 1, y * w * channels, (y + 1) * w * channels);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
function hash2(x, y, seed = 0) {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function smoothNoise(u, v, period, seed) {
  const x = u * period, y = v * period;
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
  const x0 = ((xi % period) + period) % period, x1 = (x0 + 1) % period;
  const y0 = ((yi % period) + period) % period, y1 = (y0 + 1) % period;
  const a = hash2(x0, y0, seed), b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed), d = hash2(x1, y1, seed);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}
function heightToNormalPng(size, h, strength) {
  const rgb = Buffer.alloc(size * size * 3);
  const at = (x, y) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
    const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
    const inv = 1 / Math.hypot(-dx, dy, 1);
    const o = (y * size + x) * 3;
    rgb[o] = Math.round(((-dx * inv) * 0.5 + 0.5) * 255);
    rgb[o + 1] = Math.round(((dy * inv) * 0.5 + 0.5) * 255);
    rgb[o + 2] = Math.round((inv * 0.5 + 0.5) * 255);
  }
  return encodePng(size, size, 3, rgb);
}

function generateTextures() {
  const S = 512;

  // A. Natural warm honey-walnut / coffee-brown VERTICAL timber grain (for fluted desk slats!)
  const walH = new Float32Array(S * S);
  const walAlb = Buffer.alloc(S * S * 3);
  const walMR = Buffer.alloc(S * S * 3);
  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const warp = smoothNoise(u, v, 3, 19) * 0.16 + smoothNoise(u, v, 6, 31) * 0.05;
      const ring = Math.sin((u * 16 + warp * 9) * Math.PI * 2) * 0.5 + 0.5;
      const cathedral = Math.sin((u * 5 + Math.sin(v * Math.PI * 2) * 0.45 + warp * 4) * Math.PI * 2) * 0.5 + 0.5;
      const streak = smoothNoise(u * 4, v, 10, 47);
      const pore = hash2(Math.floor(x * 0.7), y, 61) > 0.94 ? -0.32 : 0;
      const g = clamp01(ring * 0.44 + cathedral * 0.24 + streak * 0.26 + 0.14 + pore * 0.45);
      walH[y * S + x] = g;
      const o = (y * S + x) * 3;
      // Rich warm golden walnut matching reference image (#6B4626 .. #B27B47)
      walAlb[o] = Math.round(98 + g * 80);
      walAlb[o + 1] = Math.round(62 + g * 58);
      walAlb[o + 2] = Math.round(33 + g * 36);
      // Satin architectural oil finish (roughness 0.38 .. 0.56)
      const rough = clamp01(0.56 - g * 0.16 + (pore < 0 ? 0.12 : 0));
      walMR[o] = 255; walMR[o + 1] = Math.round(rough * 255); walMR[o + 2] = 0;
    }
  }

  // B. Warm ivory solid-surface Corian micro-mineral texture (subtle honed satin finish, zero plastic look!)
  const corH = new Float32Array(S * S);
  const corAlb = Buffer.alloc(S * S * 3);
  const corMR = Buffer.alloc(S * S * 3);
  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const cloud = smoothNoise(u, v, 4, 83) * 0.55 + smoothNoise(u, v, 12, 89) * 0.30 + hash2(x, y, 97) * 0.15;
      const fleck = hash2(x, y, 103) > 0.992 ? -0.10 : (hash2(x, y, 107) > 0.994 ? 0.08 : 0);
      corH[y * S + x] = clamp01(0.5 + (cloud - 0.5) * 0.25 + fleck * 0.4);
      const t = 0.96 + cloud * 0.04 + fleck * 0.08;
      const o = (y * S + x) * 3;
      // Warm alabaster ivory (#F3EFE8)
      corAlb[o] = Math.min(255, Math.round(244 * t));
      corAlb[o + 1] = Math.min(255, Math.round(239 * t));
      corAlb[o + 2] = Math.min(255, Math.round(232 * t));
      const rough = clamp01(0.32 + (1 - cloud) * 0.09);
      corMR[o] = 255; corMR[o + 1] = Math.round(rough * 255); corMR[o + 2] = 0;
    }
  }

  // C. Dark coffee-brown full-grain pebbled executive leather (for doctor's chair!)
  const lthH = new Float32Array(S * S);
  const lthAlb = Buffer.alloc(S * S * 3);
  const lthMR = Buffer.alloc(S * S * 3);
  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      // Soft multi-scale cellular pebble + natural hide mottling
      const n1 = smoothNoise(u, v, 48, 127);
      const n2 = smoothNoise(u, v, 96, 131);
      const macro = smoothNoise(u, v, 5, 137) * 0.65 + smoothNoise(u, v, 10, 139) * 0.35;
      const grain = clamp01(n1 * 0.52 + n2 * 0.30 + macro * 0.18);
      lthH[y * S + x] = grain;
      const shade = 0.84 + 0.24 * grain + (macro - 0.5) * 0.14;
      const o = (y * S + x) * 3;
      // Rich dark coffee-brown leather (#4F3728 base)
      lthAlb[o] = Math.min(255, Math.round(84 * shade));
      lthAlb[o + 1] = Math.min(255, Math.round(58 * shade));
      lthAlb[o + 2] = Math.min(255, Math.round(42 * shade));
      // Supple semi-matte full-grain leather sheen (roughness 0.44 .. 0.64)
      const rough = clamp01(0.62 - grain * 0.16);
      lthMR[o] = 255; lthMR[o + 1] = Math.round(rough * 255); lthMR[o + 2] = 0;
    }
  }

  // D. Warm golden LED vertical wash glow gradient PNG (RGBA, transparent bottom -> warm golden top)
  const gW = 64, gH = 128;
  const glowBytes = Buffer.alloc(gW * gH * 4);
  for (let y = 0; y < gH; y++) {
    const t = y / (gH - 1); // 0 = top (bright LED strip), 1 = bottom (fades to 0)
    const falloff = Math.pow(1 - t, 2.35);
    for (let x = 0; x < gW; x++) {
      const o = (y * gW + x) * 4;
      glowBytes[o] = 255;
      glowBytes[o + 1] = Math.round(182 + 48 * falloff);
      glowBytes[o + 2] = Math.round(78 + 75 * falloff);
      glowBytes[o + 3] = Math.round(falloff * 148);
    }
  }

  // E. Subtle radial soft contact shadow PNG (RGBA)
  const shS = 128;
  const shBytes = Buffer.alloc(shS * shS * 4);
  for (let y = 0; y < shS; y++) for (let x = 0; x < shS; x++) {
    const dx = (x / (shS - 1)) * 2 - 1;
    const dy = (y / (shS - 1)) * 2 - 1;
    const r = Math.hypot(dx, dy);
    const a = r >= 1 ? 0 : Math.pow(1 - r, 2.0) * 115;
    const o = (y * shS + x) * 4;
    shBytes[o] = 22; shBytes[o + 1] = 18; shBytes[o + 2] = 14; shBytes[o + 3] = Math.round(a);
  }

  // F. Crisp slim laptop clinical consultation UI display PNG (512×320 RGB)
  const sW = 512, sH = 320;
  const scr = Buffer.alloc(sW * sH * 3);
  const fillRect = (x0, y0, x1, y1, r, g, b) => {
    for (let y = Math.max(0, y0); y < Math.min(sH, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(sW, x1); x++) {
        const o = (y * sW + x) * 3;
        scr[o] = r; scr[o + 1] = g; scr[o + 2] = b;
      }
    }
  };
  // Clean calm healthcare software UI background
  fillRect(0, 0, sW, sH, 244, 243, 240);
  // Left dark-sage sidebar
  fillRect(0, 0, 108, sH, 38, 60, 56);
  // Sidebar brand accent & nav bars
  fillRect(16, 18, 92, 34, 194, 159, 108);
  for (let i = 0; i < 6; i++) {
    const ny = 58 + i * 32;
    fillRect(16, ny, 92, ny + 18, i === 1 ? 66 : 50, i === 1 ? 94 : 74, i === 1 ? 88 : 69);
    fillRect(24, ny + 6, 78, ny + 12, i === 1 ? 236 : 165, i === 1 ? 234 : 178, i === 1 ? 228 : 174);
  }
  // Top header bar
  fillRect(108, 0, sW, 44, 255, 255, 255);
  fillRect(108, 43, sW, 44, 224, 220, 212);
  fillRect(128, 16, 258, 28, 64, 72, 68);
  fillRect(420, 14, 492, 30, 82, 118, 106);
  // 3 KPI summary cards
  for (let i = 0; i < 3; i++) {
    const cx0 = 124 + i * 124;
    fillRect(cx0, 58, cx0 + 112, 114, 255, 255, 255);
    fillRect(cx0, 58, cx0 + 112, 61, i === 0 ? 88 : i === 1 ? 182 : 118, i === 0 ? 128 : i === 1 ? 142 : 134, i === 0 ? 114 : i === 1 ? 88 : 148);
    fillRect(cx0 + 14, 72, cx0 + 70, 80, 152, 150, 144);
    fillRect(cx0 + 14, 88, cx0 + 62, 104, 48, 56, 52);
  }
  // Main consultation notes & vitals card
  fillRect(124, 128, 360, 304, 255, 255, 255);
  fillRect(140, 144, 256, 154, 52, 66, 62);
  for (let r = 0; r < 6; r++) {
    const ly = 172 + r * 20;
    fillRect(140, ly, 344, ly + 1, 232, 229, 223);
    fillRect(140, ly - 10, 210 + ((r * 37) % 100), ly - 4, 168, 166, 160);
  }
  // Right vitals ECG / trend panel
  fillRect(374, 128, 496, 304, 255, 255, 255);
  fillRect(388, 144, 464, 154, 58, 76, 70);
  // Subtle green clinical waveform
  for (let x = 392; x < 482; x++) {
    const t = (x - 392) / 90;
    let wy = 212 + Math.sin(t * Math.PI * 6) * 6;
    const p = (t * 3) % 1;
    if (p > 0.44 && p < 0.50) wy -= Math.sin(((p - 0.44) / 0.06) * Math.PI) * 30;
    else if (p >= 0.50 && p < 0.55) wy += Math.sin(((p - 0.50) / 0.05) * Math.PI) * 10;
    fillRect(x, Math.round(wy) - 1, x + 1, Math.round(wy) + 2, 74, 146, 124);
  }
  // Vitals mini bars
  fillRect(388, 252, 482, 260, 230, 226, 218);
  fillRect(388, 252, 456, 260, 92, 138, 122);
  fillRect(388, 272, 482, 280, 230, 226, 218);
  fillRect(388, 272, 440, 280, 186, 148, 98);

  return {
    walnutAlbedoPng: encodePng(S, S, 3, walAlb),
    walnutNormalPng: heightToNormalPng(S, walH, 2.8),
    walnutMRPng: encodePng(S, S, 3, walMR),
    corianAlbedoPng: encodePng(S, S, 3, corAlb),
    corianNormalPng: heightToNormalPng(S, corH, 1.0),
    corianMRPng: encodePng(S, S, 3, corMR),
    leatherAlbedoPng: encodePng(S, S, 3, lthAlb),
    leatherNormalPng: heightToNormalPng(S, lthH, 2.6),
    leatherMRPng: encodePng(S, S, 3, lthMR),
    ledGlowPng: encodePng(gW, gH, 4, glowBytes),
    contactShadowPng: encodePng(shS, shS, 4, shBytes),
    laptopScreenPng: encodePng(sW, sH, 3, scr),
  };
}

// ---------------------------------------------------------------------------
// 2. Smooth Procedural MeshBuilder (Guaranteed Outward CCW Winding!)
// ---------------------------------------------------------------------------
class MeshBuilder {
  constructor() { this.pos = []; this.nrm = []; this.uv = []; this.idx = []; }

  addQuad(p0, p1, p2, p3, normal, uvs) {
    const base = this.pos.length / 3;
    for (let i = 0; i < 4; i++) {
      const p = [p0, p1, p2, p3][i];
      this.pos.push(p[0], p[1], p[2]);
      this.nrm.push(normal[0], normal[1], normal[2]);
      this.uv.push(uvs[i][0], uvs[i][1]);
    }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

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
    const nv = this.pos.length / 3;
    this.nrm = new Array(nv * 3).fill(0);
    for (let i = 0; i < this.idx.length; i += 3) {
      const a = this.idx[i], b = this.idx[i + 1], c = this.idx[i + 2];
      const ax = this.pos[a * 3], ay = this.pos[a * 3 + 1], az = this.pos[a * 3 + 2];
      const e1x = this.pos[b * 3] - ax, e1y = this.pos[b * 3 + 1] - ay, e1z = this.pos[b * 3 + 2] - az;
      const e2x = this.pos[c * 3] - ax, e2y = this.pos[c * 3 + 1] - ay, e2z = this.pos[c * 3 + 2] - az;
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      this.nrm[a * 3] += nx; this.nrm[a * 3 + 1] += ny; this.nrm[a * 3 + 2] += nz;
      this.nrm[b * 3] += nx; this.nrm[b * 3 + 1] += ny; this.nrm[b * 3 + 2] += nz;
      this.nrm[c * 3] += nx; this.nrm[c * 3 + 1] += ny; this.nrm[c * 3 + 2] += nz;
    }
    for (let i = 0; i < nv; i++) {
      const l = Math.hypot(this.nrm[i * 3], this.nrm[i * 3 + 1], this.nrm[i * 3 + 2]) || 1;
      this.nrm[i * 3] /= l; this.nrm[i * 3 + 1] /= l; this.nrm[i * 3 + 2] /= l;
    }
  }

  addSculptedBox({ cx, cy, cz, sx, sy, sz, nx = 10, ny = 6, nz = 10, bevel = 0.015, uvScale = 2.0, sculpt = null }) {
    const temp = new MeshBuilder();
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const r = Math.min(bevel, hx * 0.85, hy * 0.85, hz * 0.85);
    const ix = Math.max(0.0001, hx - r), iy = Math.max(0.0001, hy - r), iz = Math.max(0.0001, hz - r);
    const proj = (px, py, pz) => {
      const qx = Math.max(-ix, Math.min(ix, px)), qy = Math.max(-iy, Math.min(iy, py)), qz = Math.max(-iz, Math.min(iz, pz));
      const dx = px - qx, dy = py - qy, dz = pz - qz;
      const dl = Math.hypot(dx, dy, dz);
      let ox = dl > 1e-6 ? qx + (dx / dl) * r : px;
      let oy = dl > 1e-6 ? qy + (dy / dl) * r : py;
      let oz = dl > 1e-6 ? qz + (dz / dl) * r : pz;
      if (sculpt) [ox, oy, oz] = sculpt(ox, oy, oz, ox / hx, oy / hy, oz / hz);
      return [cx + ox, cy + oy, cz + oz];
    };
    const addFace = (us, vs, ef, uf) => {
      const base = temp.pos.length / 3;
      for (let iv = 0; iv <= vs; iv++) for (let iu = 0; iu <= us; iu++) {
        const [px, py, pz] = ef(iu / us, iv / vs);
        const p = proj(px, py, pz);
        temp.pos.push(p[0], p[1], p[2]); temp.nrm.push(0, 1, 0);
        const [u, v] = uf(px, py, pz);
        temp.uv.push(u * uvScale, v * uvScale);
      }
      const st = us + 1;
      for (let iv = 0; iv < vs; iv++) for (let iu = 0; iu < us; iu++) {
        const a = base + iv * st + iu;
        temp.idx.push(a, a + 1, a + st + 1, a, a + st + 1, a + st);
      }
    };
    addFace(nx, nz, (u, v) => [-hx + u * sx, hy, hz - v * sz], (x, y, z) => [x, z]);
    addFace(nx, nz, (u, v) => [-hx + u * sx, -hy, -hz + v * sz], (x, y, z) => [x, z]);
    addFace(nx, ny, (u, v) => [-hx + u * sx, -hy + v * sy, hz], (x, y, z) => [x, y]);
    addFace(nx, ny, (u, v) => [hx - u * sx, -hy + v * sy, -hz], (x, y, z) => [x, y]);
    addFace(nz, ny, (u, v) => [hx, -hy + v * sy, hz - u * sz], (x, y, z) => [z, y]);
    addFace(nz, ny, (u, v) => [-hx, -hy + v * sy, -hz + u * sz], (x, y, z) => [z, y]);
    temp.recomputeSmoothNormals();
    const map = new Map();
    const acc = [];
    for (let i = 0; i < temp.pos.length / 3; i++) {
      const k = `${Math.round(temp.pos[i * 3] * 10000)},${Math.round(temp.pos[i * 3 + 1] * 10000)},${Math.round(temp.pos[i * 3 + 2] * 10000)}`;
      let s = map.get(k); if (!s) { s = [0, 0, 0]; map.set(k, s); }
      s[0] += temp.nrm[i * 3]; s[1] += temp.nrm[i * 3 + 1]; s[2] += temp.nrm[i * 3 + 2];
      acc[i] = s;
    }
    for (let i = 0; i < acc.length; i++) {
      const s = acc[i], l = Math.hypot(s[0], s[1], s[2]) || 1;
      temp.nrm[i * 3] = s[0] / l; temp.nrm[i * 3 + 1] = s[1] / l; temp.nrm[i * 3 + 2] = s[2] / l;
    }
    const base = this.pos.length / 3;
    this.pos.push(...temp.pos); this.nrm.push(...temp.nrm); this.uv.push(...temp.uv);
    for (const id of temp.idx) this.idx.push(base + id);
  }

  // Extrude a closed 2D polygon profile (CCW in XY plane!) along Z from z0 to z1 with crisp chamfered bevel!
  addExtrudedProfileZ(profile2D, z0, z1, bevel = 0.010, uvScale = 1.2) {
    // Ensure profile2D is CCW in XY (positive signed area)
    let area = 0;
    for (let i = 0; i < profile2D.length; i++) {
      const a = profile2D[i], b = profile2D[(i + 1) % profile2D.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    const pts = area >= 0 ? profile2D : [...profile2D].reverse();
    const n = pts.length;

    // Outward 2D normal per vertex (for small front/back chamfer ring)
    const vn = pts.map((_, i) => {
      const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n];
      const d1 = [p1[0] - p0[0], p1[1] - p0[1]], l1 = Math.hypot(d1[0], d1[1]) || 1;
      const d2 = [p2[0] - p1[0], p2[1] - p1[1]], l2 = Math.hypot(d2[0], d2[1]) || 1;
      // Right-hand outward normal for CCW polygon edge (dx, dy) is (dy, -dx)
      const n1 = [d1[1] / l1, -d1[0] / l1];
      const n2 = [d2[1] / l2, -d2[0] / l2];
      let nx = n1[0] + n2[0], ny = n1[1] + n2[1];
      const nl = Math.hypot(nx, ny) || 1;
      return [nx / nl, ny / nl];
    });

    const b = Math.min(bevel, (z1 - z0) * 0.25);
    // 4 rings along Z: back-inset, back-full, front-full, front-inset
    const rings = [
      { z: z0, off: -b },
      { z: z0 + b, off: 0 },
      { z: z1 - b, off: 0 },
      { z: z1, off: -b },
    ];
    const rPts = rings.map((rg) => pts.map((p, i) => [p[0] + vn[i][0] * rg.off, p[1] + vn[i][1] * rg.off, rg.z]));

    // Side ribbon strips connecting rings 0->1->2->3 (guaranteed outward CCW!)
    let sDist = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const edgeLen = Math.hypot(pts[j][0] - pts[i][0], pts[j][1] - pts[i][1]);
      for (let r = 0; r < rings.length - 1; r++) {
        const p0 = rPts[r][i], p1 = rPts[r][j], p2 = rPts[r + 1][j], p3 = rPts[r + 1][i];
        // Cross(p1-p0, p3-p0) points outward? Check: edge along CCW (+e), ring step (+Z) -> e × +Z = (ey, -ex, 0) = OUTWARD!
        const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        const e2 = [p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]];
        let nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        this.addQuad(p0, p1, p2, p3, [nx, ny, nz], [
          [sDist * uvScale, rings[r].z * uvScale],
          [(sDist + edgeLen) * uvScale, rings[r].z * uvScale],
          [(sDist + edgeLen) * uvScale, rings[r + 1].z * uvScale],
          [sDist * uvScale, rings[r + 1].z * uvScale],
        ]);
      }
      sDist += edgeLen;
    }

    // Ear-free simple fan triangulation along a clean curved ribbon: build front (+Z) & back (-Z) caps using strip pairing!
    // NOTE: Profile is strictly a single open C-ribbon (top -> right outer curve -> floor -> inner floor -> inner right curve -> underside).
    // Even safer: pass explicit stripCount! See addWaterfallShell below for exact quad-strip capping with 0 concave fan bugs!
  }

  // Build silky-smooth solid curved waterfall C-loop ribbon (outerPts[k] paired with innerPts[k]!)
  // Zero concave triangulation bugs, 100% outward CCW winding on every single quad!
  addRibbonExtrudeZ(outerPts, innerPts, z0, z1, bevel = 0.010, uvScale = 1.2) {
    const N = outerPts.length;
    const b = Math.min(bevel, (z1 - z0) * 0.18);
    // Helper: push beveled front (+Z) & back (-Z) faces via quad strip between outer & inner rails
    const pushSide = (z, sign, insetSign) => {
      const base = this.pos.length / 3;
      for (let i = 0; i < N; i++) {
        const o = outerPts[i], inP = innerPts[i];
        const vx = o[0] - inP[0], vy = o[1] - inP[1], vl = Math.hypot(vx, vy) || 1;
        const ox = o[0] - (vx / vl) * (insetSign ? b : 0);
        const oy = o[1] - (vy / vl) * (insetSign ? b : 0);
        const ix = inP[0] + (vx / vl) * (insetSign ? b : 0);
        const iy = inP[1] + (vy / vl) * (insetSign ? b : 0);
        this.pos.push(ox, oy, z); this.nrm.push(0, 0, sign); this.uv.push(ox * uvScale, oy * uvScale);
        this.pos.push(ix, iy, z); this.nrm.push(0, 0, sign); this.uv.push(ix * uvScale, iy * uvScale);
      }
      for (let i = 0; i < N - 1; i++) {
        const a = base + i * 2, c = a + 1, d = a + 2, e = a + 3;
        // Verify orientation dynamically using geometric cross product!
        const pA = [this.pos[a * 3], this.pos[a * 3 + 1], this.pos[a * 3 + 2]];
        const pC = [this.pos[c * 3], this.pos[c * 3 + 1], this.pos[c * 3 + 2]];
        const pD = [this.pos[d * 3], this.pos[d * 3 + 1], this.pos[d * 3 + 2]];
        const e1 = [pD[0] - pA[0], pD[1] - pA[1], 0], e2 = [pC[0] - pA[0], pC[1] - pA[1], 0];
        const cz = e1[0] * e2[1] - e1[1] * e2[0];
        if (cz * sign >= 0) this.idx.push(a, d, e, a, e, c);
        else this.idx.push(a, c, e, a, e, d);
      }
    };
    const pushChamfer = (rail, opp, zA, zB, insetA, insetB) => {
      let dist = 0;
      for (let i = 0; i < N - 1; i++) {
        const r0 = rail[i], o0 = opp[i], r1 = rail[i + 1], o1 = opp[i + 1];
        const d0 = [r0[0] - o0[0], r0[1] - o0[1]], l0 = Math.hypot(d0[0], d0[1]) || 1;
        const d1 = [r1[0] - o1[0], r1[1] - o1[1]], l1 = Math.hypot(d1[0], d1[1]) || 1;
        const p0 = [r0[0] - (d0[0] / l0) * insetA, r0[1] - (d0[1] / l0) * insetA, zA];
        const p1 = [r1[0] - (d1[0] / l1) * insetA, r1[1] - (d1[1] / l1) * insetA, zA];
        const p2 = [r1[0] - (d1[0] / l1) * insetB, r1[1] - (d1[1] / l1) * insetB, zB];
        const p3 = [r0[0] - (d0[0] / l0) * insetB, r0[1] - (d0[1] / l0) * insetB, zB];
        // Compute geometric normal and guarantee it points outward along (d0+d1)
        const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        const e2 = [p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]];
        let nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
        const avgOut = [(d0[0] / l0 + d1[0] / l1) * 0.5, (d0[1] / l0 + d1[1] / l1) * 0.5];
        if (nx * avgOut[0] + ny * avgOut[1] < 0) {
          nx = -nx; ny = -ny; nz = -nz;
          const el = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
          const nl = Math.hypot(nx, ny, nz) || 1;
          this.addQuad(p0, p3, p2, p1, [nx / nl, ny / nl, nz / nl], [[dist * uvScale, zA * uvScale], [dist * uvScale, zB * uvScale], [(dist + el) * uvScale, zB * uvScale], [(dist + el) * uvScale, zA * uvScale]]);
          dist += el;
        } else {
          const el = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
          const nl = Math.hypot(nx, ny, nz) || 1;
          this.addQuad(p0, p1, p2, p3, [nx / nl, ny / nl, nz / nl], [[dist * uvScale, zA * uvScale], [(dist + el) * uvScale, zA * uvScale], [(dist + el) * uvScale, zB * uvScale], [dist * uvScale, zB * uvScale]]);
          dist += el;
        }
      }
    };
    const pushEndCap = (i, signDir) => {
      const o = outerPts[i], inP = innerPts[i];
      const d = [o[0] - inP[0], o[1] - inP[1]], dl = Math.hypot(d[0], d[1]) || 1;
      const pA = [o[0], o[1], z0 + b], pB = [inP[0], inP[1], z0 + b], pC = [inP[0], inP[1], z1 - b], pD = [o[0], o[1], z1 - b];
      const e1 = [pB[0] - pA[0], pB[1] - pA[1], 0], e2 = [pD[0] - pA[0], pD[1] - pA[1], pD[2] - pA[2]];
      let nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
      const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      if (nx * signDir[0] + ny * signDir[1] < 0) {
        this.addQuad(pA, pD, pC, pB, [-nx, -ny, -nz], [[0, z0], [0, z1], [dl, z1], [dl, z0]]);
      } else {
        this.addQuad(pA, pB, pC, pD, [nx, ny, nz], [[0, z0], [dl, z0], [dl, z1], [0, z1]]);
      }
    };

    pushSide(z1, +1, true);
    pushSide(z0, -1, true);
    pushChamfer(outerPts, innerPts, z0, z0 + b, b, 0);
    pushChamfer(outerPts, innerPts, z0 + b, z1 - b, 0, 0);
    pushChamfer(outerPts, innerPts, z1 - b, z1, 0, b);
    pushChamfer(innerPts, outerPts, z0, z0 + b, b, 0);
    pushChamfer(innerPts, outerPts, z0 + b, z1 - b, 0, 0);
    pushChamfer(innerPts, outerPts, z1 - b, z1, 0, b);

    // Flat end caps cleanly sealing both open ends of the waterfall ribbon
    const dir0 = [outerPts[0][0] - outerPts[1][0], outerPts[0][1] - outerPts[1][1]];
    const dirN = [outerPts[N - 1][0] - outerPts[N - 2][0], outerPts[N - 1][1] - outerPts[N - 2][1]];
    pushEndCap(0, dir0);
    pushEndCap(N - 1, dirN);
  }

  addCylinder(x0, y0, z0, x1, y1, z1, r0, r1 = r0, segs = 20, cap0 = true, cap1 = true) {
    // Generalized cylinder between arbitrary 3D points (parallel-transport frame, outward CCW!)
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const len = Math.hypot(dx, dy, dz) || 1;
    const tx = dx / len, ty = dy / len, tz = dz / len;
    const ref = Math.abs(ty) < 0.85 ? [0, 1, 0] : [1, 0, 0];
    let ux = ty * ref[2] - tz * ref[1], uy = tz * ref[0] - tx * ref[2], uz = tx * ref[1] - ty * ref[0];
    const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
    const vx = ty * uz - tz * uy, vy = tz * ux - tx * uz, vz = tx * uy - ty * ux;
    const base = this.pos.length / 3;
    const slope = (r0 - r1) / len;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const rx = ux * ca + vx * sa, ry = uy * ca + vy * sa, rz = uz * ca + vz * sa;
      const nl = Math.hypot(rx, ry, rz, slope) || 1;
      const nx = (rx + tx * slope) / nl, ny = (ry + ty * slope) / nl, nz = (rz + tz * slope) / nl;
      this.pos.push(x0 + rx * r0, y0 + ry * r0, z0 + rz * r0); this.nrm.push(nx, ny, nz); this.uv.push(i / segs, 0);
      this.pos.push(x1 + rx * r1, y1 + ry * r1, z1 + rz * r1); this.nrm.push(nx, ny, nz); this.uv.push(i / segs, len * 3);
    }
    for (let i = 0; i < segs; i++) {
      const b0 = base + i * 2;
      this.idx.push(b0, b0 + 2, b0 + 3, b0, b0 + 3, b0 + 1);
    }
    if (cap0) {
      const cIdx = this.pos.length / 3;
      this.pos.push(x0, y0, z0); this.nrm.push(-tx, -ty, -tz); this.uv.push(0.5, 0.5);
      const sIdx = this.pos.length / 3;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        this.pos.push(x0 + (ux * ca + vx * sa) * r0, y0 + (uy * ca + vy * sa) * r0, z0 + (uz * ca + vz * sa) * r0);
        this.nrm.push(-tx, -ty, -tz); this.uv.push(0.5 + 0.5 * ca, 0.5 + 0.5 * sa);
      }
      for (let i = 0; i < segs; i++) this.idx.push(cIdx, sIdx + i + 1, sIdx + i);
    }
    if (cap1) {
      const cIdx = this.pos.length / 3;
      this.pos.push(x1, y1, z1); this.nrm.push(tx, ty, tz); this.uv.push(0.5, 0.5);
      const sIdx = this.pos.length / 3;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        this.pos.push(x1 + (ux * ca + vx * sa) * r1, y1 + (uy * ca + vy * sa) * r1, z1 + (uz * ca + vz * sa) * r1);
        this.nrm.push(tx, ty, tz); this.uv.push(0.5 + 0.5 * ca, 0.5 + 0.5 * sa);
      }
      for (let i = 0; i < segs; i++) this.idx.push(cIdx, sIdx + i, sIdx + i + 1);
    }
  }

  addTube(points, radius, radialSegs = 8, closed = true, uvScale = 6) {
    const nPts = points.length; if (nPts < 2) return;
    const rings = closed ? nPts + 1 : nPts;
    const base = this.pos.length / 3;
    const getPt = (i) => points[((i % nPts) + nPts) % nPts];
    let dist = 0, prevN = null;
    for (let i = 0; i < rings; i++) {
      const p = getPt(i);
      const pp = closed ? getPt(i - 1) : getPt(Math.max(0, i - 1));
      const pn = closed ? getPt(i + 1) : getPt(Math.min(nPts - 1, i + 1));
      let tx = pn[0] - pp[0], ty = pn[1] - pp[1], tz = pn[2] - pp[2];
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      let nx, ny, nz;
      if (!prevN) {
        const ref = Math.abs(ty) < 0.85 ? [0, 1, 0] : [1, 0, 0];
        nx = ty * ref[2] - tz * ref[1]; ny = tz * ref[0] - tx * ref[2]; nz = tx * ref[1] - ty * ref[0];
        const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      } else {
        const d = prevN[0] * tx + prevN[1] * ty + prevN[2] * tz;
        nx = prevN[0] - d * tx; ny = prevN[1] - d * ty; nz = prevN[2] - d * tz;
        const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      }
      prevN = [nx, ny, nz];
      const bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
      if (i > 0) dist += Math.hypot(p[0] - pp[0], p[1] - pp[1], p[2] - pp[2]);
      for (let j = 0; j <= radialSegs; j++) {
        const a = (j / radialSegs) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        const rx = nx * ca + bx * sa, ry = ny * ca + by * sa, rz = nz * ca + bz * sa;
        this.pos.push(p[0] + rx * radius, p[1] + ry * radius, p[2] + rz * radius);
        this.nrm.push(rx, ry, rz); this.uv.push(dist * uvScale, j / radialSegs);
      }
    }
    const st = radialSegs + 1;
    for (let i = 0; i < rings - 1; i++) for (let j = 0; j < radialSegs; j++) {
      const a = base + i * st + j;
      this.idx.push(a, a + 1, a + st + 1, a, a + st + 1, a + st);
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Build Local Ivory & Walnut Waterfall Desk (matching reference image!)
//    Local X ∈ [-0.765, +0.765] (1.530 m), Z ∈ [-0.390, +0.390] (0.780 m)
//    +Z = visitor-facing front, -X = sculpted curved C-loop waterfall leg (visitor's RIGHT)
// ---------------------------------------------------------------------------
function buildDeskParts() {
  const ivory = new MeshBuilder();
  const walnut = new MeshBuilder();
  const walnutCore = new MeshBuilder();
  const brass = new MeshBuilder();
  const ledStrip = new MeshBuilder();
  const ledGlow = new MeshBuilder();
  const hardware = new MeshBuilder();

  // --- A. Sculpted Monolithic Warm-Ivory Corian Waterfall Shell (Top + Curved Right C-Loop!) ---
  const T = 0.064; // Solid 64 mm architectural Corian thickness!
  const outerPts = [];
  const innerPts = [];

  // 1. Flat countertop from left nose (+0.765) rightward to top bend start (-0.545)
  const topSteps = 10;
  for (let i = 0; i <= topSteps; i++) {
    const x = 0.765 + (-0.545 - 0.765) * (i / topSteps);
    outerPts.push([x, DESK_TOP_Y]);
    innerPts.push([x, DESK_TOP_Y - T]);
  }
  // 2. Graceful curved top-right shoulder arch (R_outer = 0.195, R_inner = 0.131, sweeping down to tapered outer leg!)
  const archTopSegs = 14;
  for (let i = 1; i <= archTopSegs; i++) {
    const a = Math.PI / 2 + (i / archTopSegs) * (Math.PI / 2 + 0.14); // slight graceful outward rake (~8°!)
    outerPts.push([-0.545 + Math.cos(a) * 0.195, (DESK_TOP_Y - 0.195) + Math.sin(a) * 0.195]);
    innerPts.push([-0.545 + Math.cos(a) * 0.131, (DESK_TOP_Y - 0.195) + Math.sin(a) * 0.131]);
  }
  // 3. Gently raked right-side outer leg down to floor curve
  const legOuterX = -0.765, legInnerX = -0.765 + T;
  const botBendY = 0.185;
  outerPts.push([-0.762, 0.38]);
  innerPts.push([-0.762 + T, 0.38]);
  // 4. Smooth bottom-right C-loop floor return curve (R_outer = 0.185, R_inner = 0.121)
  const archBotSegs = 14;
  for (let i = 0; i <= archBotSegs; i++) {
    const a = Math.PI + 0.08 + (i / archBotSegs) * (Math.PI / 2 - 0.08);
    outerPts.push([-0.580 + Math.cos(a) * 0.185, botBendY + Math.sin(a) * 0.185]);
    innerPts.push([-0.580 + Math.cos(a) * 0.121, botBendY + Math.sin(a) * 0.121]);
  }
  // 5. Horizontal bottom return foot resting flush on floor (y = 0.000 .. 0.064 m)
  outerPts.push([-0.340, 0.000]);
  innerPts.push([-0.340, T]);

  ivory.addRibbonExtrudeZ(outerPts, innerPts, -0.390, 0.390, 0.014, 0.8);

  // Subtle rounded overhang lip cap on left edge (+0.765) for soft bullnose elegance
  ivory.addSculptedBox({
    cx: 0.735, cy: DESK_TOP_Y - T / 2, cz: 0,
    sx: 0.060, sy: T, sz: 0.780,
    nx: 6, ny: 6, nz: 8,
    bevel: 0.020,
    uvScale: 0.8,
  });

  // --- B. Recessed Brushed-Brass Plinth Toe-Kick (y = 0.000 .. 0.056 m, grounded flush!) ---
  brass.addSculptedBox({
    cx: 0.155, cy: 0.028, cz: 0.015,
    sx: 1.070, sy: 0.056, sz: 0.625,
    nx: 8, ny: 3, nz: 4,
    bevel: 0.006,
    uvScale: 1.5,
  });

  // --- C. Dark-Walnut Slatted Backing Core & Structural Return Wall (conceals LED seams!) ---
  // Front backing panel directly behind the vertical fluted slats
  walnutCore.addSculptedBox({
    cx: 0.065, cy: 0.386, cz: 0.278,
    sx: 1.240, sy: 0.660, sz: 0.044,
    nx: 6, ny: 4, nz: 2,
    bevel: 0.004,
    uvScale: 1.2,
  });
  // Left rounded structural end drum wrapping cleanly around (+0.685, z ∈ [-0.30, +0.29])
  walnutCore.addSculptedBox({
    cx: 0.685, cy: 0.386, cz: -0.005,
    sx: 0.062, sy: 0.660, sz: 0.590,
    nx: 4, ny: 4, nz: 6,
    bevel: 0.014,
    uvScale: 1.2,
  });
  // Right recessed inner cheek wall curving cleanly inside the C-loop leg
  walnutCore.addSculptedBox({
    cx: -0.585, cy: 0.386, cz: 0.010,
    sx: 0.064, sy: 0.654, sz: 0.600,
    nx: 4, ny: 4, nz: 6,
    bevel: 0.012,
    uvScale: 1.2,
  });

  // --- D. Crisp Vertical Coffee-Brown Walnut Fluted Slats (Front Facade + Curved Left Corner!) ---
  // 36 distinct beveled vertical slats across the front (+Z) from x = -0.545 to x = +0.690
  const slatCount = 36;
  const slatStart = -0.545;
  const slatEnd = 0.690;
  const slatPitch = (slatEnd - slatStart) / (slatCount - 1);
  const slatW = slatPitch * 0.68; // ~24 mm slat, ~11 mm shadow flute!
  for (let i = 0; i < slatCount; i++) {
    const sx = slatStart + i * slatPitch;
    // Slight height follow inside the top-right curve so slats tuck cleanly under the ivory arch!
    const topY = DESK_TOP_Y - T - 0.004;
    const botY = 0.056;
    walnut.addSculptedBox({
      cx: sx, cy: (topY + botY) / 2, cz: 0.312,
      sx: slatW, sy: topY - botY, sz: 0.032,
      nx: 3, ny: 6, nz: 3,
      bevel: 0.0055,
      uvScale: 1.3,
    });
  }
  // Curved left-corner vertical wrap slats (smoothly wrapping 90° around left edge!)
  const wrapCount = 6;
  const wR = 0.068;
  for (let i = 1; i <= wrapCount; i++) {
    const a = (i / wrapCount) * (Math.PI / 2);
    const wx = 0.690 + Math.sin(a) * wR;
    const wz = (0.312 - wR) + Math.cos(a) * wR;
    const localSlat = new MeshBuilder();
    localSlat.addSculptedBox({
      cx: 0, cy: (DESK_TOP_Y - T - 0.004 + 0.056) / 2, cz: 0,
      sx: 0.022, sy: DESK_TOP_Y - T - 0.060, sz: 0.026,
      nx: 2, ny: 4, nz: 2, bevel: 0.005, uvScale: 1.3,
    });
    const ca = Math.cos(a), sa = Math.sin(a);
    walnut.transformAndMerge(localSlat, {
      pos: (x, y, z) => [wx + x * ca + z * sa, y, wz - x * sa + z * ca],
      nrm: (x, y, z) => [x * ca + z * sa, y, -x * sa + z * ca],
    });
  }

  // --- E. Integrated Right-Side Doctor Storage Pedestal (3 Flush Soft-Close Drawers on -Z Doctor Side!) ---
  ivory.addSculptedBox({
    cx: -0.440, cy: 0.390, cz: -0.015,
    sx: 0.320, sy: 0.648, sz: 0.560,
    nx: 6, ny: 6, nz: 6,
    bevel: 0.010,
    uvScale: 1.0,
  });
  // 3 sleek flush walnut drawer faces on doctor side (-Z) with recessed dark-bronze shadow finger pulls
  for (let d = 0; d < 3; d++) {
    const dh = 0.194;
    const dy = 0.175 + d * 0.214;
    walnut.addSculptedBox({
      cx: -0.440, cy: dy, cz: -0.302,
      sx: 0.292, sy: dh, sz: 0.022,
      nx: 4, ny: 4, nz: 2,
      bevel: 0.004,
      uvScale: 1.4,
    });
    // Slim recessed satin-bronze finger pull rail along top edge of each drawer
    brass.addSculptedBox({
      cx: -0.440, cy: dy + dh / 2 - 0.012, cz: -0.312,
      sx: 0.110, sy: 0.009, sz: 0.014,
      nx: 2, ny: 2, nz: 2,
      bevel: 0.002,
      uvScale: 2,
    });
  }
  // Matte-ivory modesty back lining inside doctor knee well
  ivory.addSculptedBox({
    cx: 0.200, cy: 0.390, cz: 0.248,
    sx: 0.960, sy: 0.648, sz: 0.024,
    nx: 6, ny: 4, nz: 2,
    bevel: 0.005,
    uvScale: 1.0,
  });
  // Brushed gunmetal cable grommet recessed into ivory countertop for clean cord management
  hardware.addCylinder(0.460, DESK_TOP_Y - 0.006, -0.180, 0.460, DESK_TOP_Y + 0.002, -0.180, 0.028, 0.028, 20);

  // --- F. Integrated Warm Golden LED Cove Lighting Strips + Soft Vertical Wash Glow! ---
  // 1. Under-countertop horizontal LED diffuser bar (front +Z)
  ledStrip.addSculptedBox({
    cx: 0.070, cy: DESK_TOP_Y - T - 0.006, cz: 0.336,
    sx: 1.270, sy: 0.010, sz: 0.016,
    nx: 4, ny: 2, nz: 2, bevel: 0.003,
  });
  // 2. Bottom toe-kick warm LED strip above brushed-brass plinth
  ledStrip.addSculptedBox({
    cx: 0.155, cy: 0.058, cz: 0.326,
    sx: 1.060, sy: 0.008, sz: 0.012,
    nx: 4, ny: 2, nz: 2, bevel: 0.002,
  });
  // 3. Curved C-loop inner cove LED tube hugging inside arch of right waterfall leg!
  const covePts = innerPts.slice(10).map((p) => [p[0] + 0.006, p[1], 0.326]);
  ledStrip.addTube(covePts, 0.008, 8, false, 4);

  // Soft vertical golden wash glow ribbon floating 2 mm in front of fluted slats (top downward fade!)
  ledGlow.addQuad(
    [-0.560, DESK_TOP_Y - T - 0.195, 0.331],
    [0.710, DESK_TOP_Y - T - 0.195, 0.331],
    [0.710, DESK_TOP_Y - T - 0.002, 0.331],
    [-0.560, DESK_TOP_Y - T - 0.002, 0.331],
    [0, 0, 1],
    [[0, 1], [1, 1], [1, 0], [0, 0]],
  );
  // Soft toe-kick upward golden glow strip
  ledGlow.addQuad(
    [-0.360, 0.056, 0.331],
    [0.680, 0.056, 0.331],
    [0.680, 0.145, 0.331],
    [-0.360, 0.145, 0.331],
    [0, 0, 1],
    [[0, 0], [1, 0], [1, 1], [0, 1]],
  );
  // Soft right-side curved cove inner glow band
  ledGlow.addQuad(
    [-0.645, 0.065, 0.332],
    [-0.540, 0.065, 0.332],
    [-0.540, DESK_TOP_Y - T - 0.002, 0.332],
    [-0.645, DESK_TOP_Y - T - 0.002, 0.332],
    [0, 0, 1],
    [[0, 0], [0, 1], [0, 1], [0, 0]],
  );

  return { ivory, walnut, walnutCore, brass, ledStrip, ledGlow, hardware };
}

// ---------------------------------------------------------------------------
// 4. Build Realistic Ergonomic Executive Doctor's Chair (Local Space)
//    Front faces +Z (toward desk), grounded flush at Y = 0.000!
// ---------------------------------------------------------------------------
function buildChairParts() {
  const leather = new MeshBuilder();
  const shellWood = new MeshBuilder();
  const chrome = new MeshBuilder();
  const metalDark = new MeshBuilder();
  const stitching = new MeshBuilder();

  // --- A. 5-Star Brushed Die-Cast Aluminum Wheeled Base + 5 Dual-Wheel Casters ---
  const hubY = 0.118;
  const spokeCount = 5;
  chrome.addCylinder(0, 0.072, 0, 0, hubY + 0.022, 0, 0.044, 0.040, 22);
  for (let i = 0; i < spokeCount; i++) {
    const a = (i / spokeCount) * Math.PI * 2 + Math.PI / 5;
    const ca = Math.cos(a), sa = Math.sin(a);
    const tipR = 0.318;
    const tipX = ca * tipR, tipZ = sa * tipR;
    // Graceful curved arched spoke from central hub down to caster socket
    const spokePts = [];
    for (let s = 0; s <= 6; s++) {
      const t = s / 6;
      const r = 0.032 + (tipR - 0.032) * t;
      const y = hubY * (1 - t * 0.34) + Math.sin(t * Math.PI) * 0.012;
      spokePts.push([ca * r, y, sa * r]);
    }
    chrome.addTube(spokePts, 0.017, 10, false, 3);
    // Vertical caster stem socket
    chrome.addCylinder(tipX, 0.052, tipZ, tipX, 0.088, tipZ, 0.014, 0.017, 14);
    // Swivel caster hood & twin bevelled polyurethane wheels touching FLOOR_Y = 0.000!
    const wR = 0.029;
    const wx = tipX - ca * 0.012, wz = tipZ - sa * 0.012;
    const axX = -sa, axZ = ca;
    for (const off of [-0.016, 0.016]) {
      metalDark.addCylinder(
        wx + axX * (off - 0.007), wR, wz + axZ * (off - 0.007),
        wx + axX * (off + 0.007), wR, wz + axZ * (off + 0.007),
        wR, wR, 18,
      );
    }
    // Caster axle pin & hood
    metalDark.addCylinder(
      wx - axX * 0.025, wR, wz - axZ * 0.025,
      wx + axX * 0.025, wR, wz + axZ * 0.025,
      0.007, 0.007, 10,
    );
    metalDark.addCylinder(wx, wR + 0.006, wz, tipX, 0.058, tipZ, 0.014, 0.012, 12);
  }

  // --- B. Telescoping Pneumatic Gas Lift & Synchronized Tilt Mechanism ---
  metalDark.addCylinder(0, 0.132, 0, 0, 0.255, 0, 0.026, 0.024, 18);
  chrome.addCylinder(0, 0.250, 0, 0, 0.408, 0, 0.016, 0.016, 16);
  // Under-seat machined steel tilt control chassis
  metalDark.addSculptedBox({
    cx: 0, cy: 0.418, cz: -0.015,
    sx: 0.220, sy: 0.054, sz: 0.260,
    nx: 6, ny: 3, nz: 6, bevel: 0.010,
  });
  // Tension knob & height-adjustment lever paddle
  metalDark.addCylinder(0, 0.352, 0.045, 0, 0.408, 0.045, 0.024, 0.018, 16);
  chrome.addCylinder(0.105, 0.410, 0.010, 0.245, 0.402, 0.028, 0.005, 0.005, 10);
  metalDark.addSculptedBox({
    cx: 0.262, cy: 0.401, cz: 0.030, sx: 0.044, sy: 0.011, sz: 0.032, nx: 2, ny: 2, nz: 2, bevel: 0.004,
  });

  // --- C. Contoured Plush Seat Cushion (y = 0.440 .. 0.525 m) ---
  leather.addSculptedBox({
    cx: 0, cy: 0.480, cz: 0.020,
    sx: 0.520, sy: 0.088, sz: 0.495,
    nx: 18, ny: 8, nz: 16,
    bevel: 0.032,
    uvScale: 2.8,
    sculpt: (px, py, pz, nx, ny, nz) => {
      const ax = Math.max(0, 1 - nx * nx), az = Math.max(0, 1 - nz * nz);
      // Soft side bolsters + ergonomic thigh scoop + waterfall front edge drop
      const bolster = ny > 0.2 ? 0.012 * Math.pow(nx * nx, 1.3) * az : 0;
      const scoop = ny > 0.2 ? -0.008 * Math.exp(-((nx * nx) * 2.5 + ((nz + 0.08) ** 2) * 2.2)) : 0;
      const topW = clamp01(ny * 2.5);
      const wfW = topW * topW * (3 - 2 * topW);
      const waterfall = nz > 0.65 ? -0.024 * wfW * ((nz - 0.65) / 0.35) ** 2 : 0;
      return [px, py + bolster + scoop + waterfall, pz];
    },
  });
  // Thin molded coffee-walnut under-seat pan rim
  shellWood.addSculptedBox({
    cx: 0, cy: 0.442, cz: 0.012,
    sx: 0.492, sy: 0.024, sz: 0.460,
    nx: 12, ny: 3, nz: 10, bevel: 0.010, uvScale: 1.4,
  });

  // Seat perimeter contrast double-stitch piping seam
  const seatLoop = [];
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const x = Math.sign(Math.cos(a)) * Math.pow(Math.abs(Math.cos(a)), 0.42) * 0.246;
    const z = 0.020 + Math.sign(Math.sin(a)) * Math.pow(Math.abs(Math.sin(a)), 0.42) * 0.232;
    const wf = z > 0.16 ? -0.016 * ((z - 0.16) / 0.10) ** 2 : 0;
    seatLoop.push([x, 0.514 + wf, z]);
  }
  stitching.addTube(seatLoop, 0.0032, 6, true, 6);

  // --- D. Tall Contoured Ergonomic Backrest + Molded Walnut Rear Shell (y = 0.50 .. 1.185 m) ---
  const backTilt = -0.15; // gentle 8.6° ergonomic executive recline
  const ct = Math.cos(backTilt), st = Math.sin(backTilt);
  const bPivotY = 0.840, bPivotZ = -0.232;
  const xformBack = (src) => {
    const out = new MeshBuilder();
    out.transformAndMerge(src, {
      pos: (x, y, z) => [x, bPivotY + y * ct - z * st, bPivotZ + y * st + z * ct],
      nrm: (x, y, z) => [x, y * ct - z * st, y * st + z * ct],
    });
    return out;
  };

  // Sculpted front leather backrest with S-curve lumbar swell, 4 soft horizontal channel tufts & headrest!
  const backRaw = new MeshBuilder();
  backRaw.addSculptedBox({
    cx: 0, cy: 0, cz: 0.022,
    sx: 0.486, sy: 0.690, sz: 0.088,
    nx: 18, ny: 24, nz: 8,
    bevel: 0.036,
    uvScale: 2.8,
    sculpt: (px, py, pz, nx, ny, nz) => {
      // Elegant subtle hourglass taper near waist, broader shoulders, gentle rounded headrest
      const widthScale = 0.90 + 0.10 * Math.cos(ny * Math.PI * 0.85) - (ny > 0.65 ? (ny - 0.65) * 0.42 : 0);
      // Ergonomic S-curve lumbar support swell (+28 mm around lower-mid back!)
      const lumbar = Math.exp(-((ny + 0.30) ** 2) * 5.2) * 0.028;
      // Soft shoulder cradle & upper headrest cushion forward pitch
      const headrest = ny > 0.58 ? Math.pow((ny - 0.58) / 0.42, 1.3) * 0.030 : 0;
      const sideWrap = nz > 0 ? Math.pow(nx * nx, 1.4) * 0.022 : 0;
      // 3 crisp subtle horizontal channel stitch seams
      let groove = 0;
      if (nz > 0.1) {
        for (const gy of [-0.46, -0.04, 0.42]) {
          groove -= 0.010 * Math.exp(-((ny - gy) ** 2) * 180) * (1 - nx * nx * 0.35);
        }
      }
      return [px * widthScale, py, pz + lumbar + headrest + sideWrap + groove];
    },
  });
  const backWorld = xformBack(backRaw);
  leather.transformAndMerge(backWorld, { pos: (x, y, z) => [x, y, z], nrm: (x, y, z) => [x, y, z] });

  // Horizontal backrest stitch lines inside the 3 subtle channel creases
  const backStitchRaw = new MeshBuilder();
  for (const gy of [-0.46, -0.04, 0.42]) {
    const pts = [];
    for (let k = 0; k <= 12; k++) {
      const nx = -0.82 + (k / 12) * 1.64;
      const ws = 0.90 + 0.10 * Math.cos(gy * Math.PI * 0.85) - (gy > 0.65 ? (gy - 0.65) * 0.42 : 0);
      const lumbar = Math.exp(-((gy + 0.30) ** 2) * 5.2) * 0.028;
      const headrest = gy > 0.58 ? Math.pow((gy - 0.58) / 0.42, 1.3) * 0.030 : 0;
      const sideWrap = Math.pow(nx * nx, 1.4) * 0.022;
      pts.push([nx * 0.243 * ws, gy * 0.345, 0.064 + lumbar + headrest + sideWrap - 0.008]);
    }
    backStitchRaw.addTube(pts, 0.0024, 5, false, 6);
  }
  const bsWorld = xformBack(backStitchRaw);
  stitching.transformAndMerge(bsWorld, { pos: (x, y, z) => [x, y, z], nrm: (x, y, z) => [x, y, z] });

  // Curved molded coffee-walnut veneer outer rear shell backing the backrest
  const shellRaw = new MeshBuilder();
  shellRaw.addSculptedBox({
    cx: 0, cy: 0, cz: -0.028,
    sx: 0.478, sy: 0.674, sz: 0.028,
    nx: 14, ny: 18, nz: 4,
    bevel: 0.012,
    uvScale: 1.4,
    sculpt: (px, py, pz, nx, ny) => {
      const widthScale = 0.90 + 0.10 * Math.cos(ny * Math.PI * 0.85) - (ny > 0.65 ? (ny - 0.65) * 0.42 : 0);
      const lumbar = Math.exp(-((ny + 0.30) ** 2) * 5.2) * 0.024;
      const headrest = ny > 0.58 ? Math.pow((ny - 0.58) / 0.42, 1.3) * 0.024 : 0;
      return [px * widthScale, py, pz + lumbar + headrest];
    },
  });
  const shellWorld = xformBack(shellRaw);
  shellWood.transformAndMerge(shellWorld, { pos: (x, y, z) => [x, y, z], nrm: (x, y, z) => [x, y, z] });

  // Curved brushed-chrome aluminum spine connecting under-seat chassis to backrest shell
  chrome.addTube([
    [0, 0.422, -0.080],
    [0, 0.432, -0.220],
    [0, 0.478, -0.268],
    [0, 0.590, -0.278],
  ], 0.018, 12, false, 3);

  // --- E. Sculpted Curved Aluminum Loop Armrests + Soft Leather Arm Caps (y = 0.655..0.685 m) ---
  for (const side of [-1, 1]) {
    chrome.addTube([
      [side * 0.210, 0.434, 0.005],
      [side * 0.285, 0.455, 0.005],
      [side * 0.296, 0.545, 0.010],
      [side * 0.286, 0.650, 0.015],
    ], 0.013, 10, false, 3);
    leather.addSculptedBox({
      cx: side * 0.284, cy: 0.666, cz: 0.025,
      sx: 0.072, sy: 0.032, sz: 0.276,
      nx: 6, ny: 4, nz: 10, bevel: 0.014, uvScale: 2.8,
    });
  }

  return { leather, shellWood, chrome, metalDark, stitching };
}

// ---------------------------------------------------------------------------
// 5. Build ONE Realistic Premium Slim Laptop (Local Space on Desk Countertop!)
//    Front screen faces -Z (toward the doctor!), lid back faces +Z (visitors)
// ---------------------------------------------------------------------------
function buildLaptopParts() {
  const aluminum = new MeshBuilder();
  const darkKeys = new MeshBuilder();
  const glassBezel = new MeshBuilder();
  const screenUi = new MeshBuilder();
  const shadow = new MeshBuilder();

  const lw = 0.336, ld = 0.232, baseH = 0.011;
  // 4 tiny rubber feet flush at y = 0.000 -> base bottom at y = 0.002 m
  for (const fx of [-0.145, 0.145]) for (const fz of [-0.095, 0.095]) {
    darkKeys.addCylinder(fx, 0.000, fz, fx, 0.003, fz, 0.008, 0.008, 12);
  }
  // Anodized space-gray machined aluminum unibody base
  aluminum.addSculptedBox({
    cx: 0, cy: 0.002 + baseH / 2, cz: 0,
    sx: lw, sy: baseH, sz: ld,
    nx: 10, ny: 3, nz: 8, bevel: 0.0045, uvScale: 2,
  });
  // Subtle recessed dark keyboard well
  darkKeys.addSculptedBox({
    cx: 0, cy: 0.002 + baseH + 0.0002, cz: 0.020,
    sx: 0.288, sy: 0.002, sz: 0.118,
    nx: 4, ny: 2, nz: 4, bevel: 0.001,
  });
  // Real 3D sculpted chiclet keycaps (5 rows!)
  const rows = [
    { z: 0.068, count: 14, h: 0.011 },
    { z: 0.049, count: 14, h: 0.016 },
    { z: 0.029, count: 13, h: 0.016 },
    { z: 0.009, count: 12, h: 0.016 },
    { z: -0.011, count: 10, h: 0.016 },
  ];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const span = 0.276;
    const pitch = span / row.count;
    for (let k = 0; k < row.count; k++) {
      const kx = -span / 2 + pitch * (k + 0.5);
      darkKeys.addSculptedBox({
        cx: kx, cy: 0.002 + baseH + 0.0020, cz: row.z,
        sx: pitch * 0.84, sy: 0.0032, sz: row.h * 0.84,
        nx: 2, ny: 2, nz: 2, bevel: 0.0008,
      });
    }
  }
  // Wide spacebar
  darkKeys.addSculptedBox({
    cx: 0, cy: 0.002 + baseH + 0.0020, cz: -0.030,
    sx: 0.112, sy: 0.0032, sz: 0.014, nx: 2, ny: 2, nz: 2, bevel: 0.0008,
  });
  // Smooth haptic glass trackpad outline on palm rest (facing doctor at -Z)
  glassBezel.addSculptedBox({
    cx: 0, cy: 0.002 + baseH + 0.0002, cz: -0.072,
    sx: 0.124, sy: 0.0012, sz: 0.074,
    nx: 4, ny: 2, nz: 4, bevel: 0.002,
  });

  // Cylindrical machined aluminum hinge barrel along visitor-facing rear edge (+Z = ld/2 - 0.010)
  const hingeY = 0.002 + baseH;
  const hingeZ = ld / 2 - 0.010;
  darkKeys.addCylinder(-0.118, hingeY + 0.003, hingeZ, 0.118, hingeY + 0.003, hingeZ, 0.0055, 0.0055, 16);

  // Slim hinged display lid tilted ergonomically back 18° from vertical (108° open toward doctor -Z!)
  const lidTilt = -0.31; // tilts top toward +Z (away from doctor)
  const ct = Math.cos(lidTilt), st = Math.sin(lidTilt);
  const lidH = 0.222, lidT = 0.0055;
  const lidRawAlu = new MeshBuilder();
  lidRawAlu.addSculptedBox({
    cx: 0, cy: lidH / 2 + 0.003, cz: 0,
    sx: lw, sy: lidH, sz: lidT,
    nx: 10, ny: 8, nz: 3, bevel: 0.0028,
  });
  // Black glass front bezel facing doctor (-Z)
  const lidRawBez = new MeshBuilder();
  lidRawBez.addSculptedBox({
    cx: 0, cy: lidH / 2 + 0.003, cz: -lidT / 2 - 0.0003,
    sx: lw - 0.008, sy: lidH - 0.008, sz: 0.0012,
    nx: 4, ny: 4, nz: 2, bevel: 0.001,
  });
  // Crisp glowing consultation UI screen quad facing doctor (-Z)
  const lidRawScr = new MeshBuilder();
  const sw = lw - 0.022, sh = lidH - 0.026, sY0 = 0.016, sZ = -lidT / 2 - 0.0012;
  lidRawScr.addQuad(
    [sw / 2, sY0, sZ], // bottom-left viewed from -Z looking +Z!
    [-sw / 2, sY0, sZ], // bottom-right
    [-sw / 2, sY0 + sh, sZ], // top-right
    [sw / 2, sY0 + sh, sZ], // top-left
    [0, 0, -1],
    [[0, 1], [1, 1], [1, 0], [0, 0]],
  );

  const xfLid = (mb) => ({
    pos: (x, y, z) => [x, hingeY + y * ct + z * st, hingeZ - y * st + z * ct],
    nrm: (x, y, z) => [x, y * ct + z * st, -y * st + z * ct],
  });
  aluminum.transformAndMerge(lidRawAlu, xfLid(lidRawAlu));
  glassBezel.transformAndMerge(lidRawBez, xfLid(lidRawBez));
  screenUi.transformAndMerge(lidRawScr, xfLid(lidRawScr));

  // Soft contact shadow pad sitting 0.5 mm above ivory countertop directly under laptop base
  shadow.addQuad(
    [-lw * 0.62, 0.0006, ld * 0.64],
    [lw * 0.62, 0.0006, ld * 0.64],
    [lw * 0.62, 0.0006, -ld * 0.64],
    [-lw * 0.62, 0.0006, -ld * 0.64],
    [0, 1, 0],
    [[0, 1], [1, 1], [1, 0], [0, 0]],
  );

  return { aluminum, darkKeys, glassBezel, screenUi, shadow };
}

function xfWorld(src, cx, cz, yawRad, baseY = FLOOR_Y) {
  const out = new MeshBuilder();
  const c = Math.cos(yawRad), s = Math.sin(yawRad);
  out.transformAndMerge(src, {
    pos: (x, y, z) => [cx + x * c + z * s, baseY + y, cz - x * s + z * c],
    nrm: (x, y, z) => [x * c + z * s, y, -x * s + z * c],
  });
  return out;
}

// ---------------------------------------------------------------------------
// 6. GLB Reader / Writer & Non-Destructive Asset Patching (PRESERVES ALL DRACO!)
// ---------------------------------------------------------------------------
function parseGlb(p) {
  const buf = fs.readFileSync(p);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`Invalid GLB: ${p}`);
  const jl = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jl).toString('utf8'));
  const binOff = 20 + jl;
  const binLen = buf.readUInt32LE(binOff);
  return { json, bin: buf.subarray(binOff + 8, binOff + 8 + binLen) };
}
function writeGlb(p, json, chunks) {
  const total = chunks.reduce((s, b) => s + b.length, 0);
  const pad = (4 - (total % 4)) % 4;
  const binBuf = Buffer.concat([...chunks, Buffer.alloc(pad)]);
  json.buffers[0].byteLength = binBuf.length;
  const jr = Buffer.from(JSON.stringify(json), 'utf8');
  const jp = (4 - (jr.length % 4)) % 4;
  const jb = Buffer.concat([jr, Buffer.alloc(jp, 0x20)]);
  const h = Buffer.alloc(12); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(12 + 8 + jb.length + 8 + binBuf.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jb.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(binBuf.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  const out = Buffer.concat([h, jh, jb, bh, binBuf]);
  fs.writeFileSync(p, out);
  return out;
}

function patchGlb(filePath, pose, deskParts, chairParts, laptopParts, textures, assetId) {
  const { json, bin } = parseGlb(filePath);
  const chunks = [Buffer.from(bin)];
  let offset = bin.length;

  const pushBuf = (buf) => {
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
    const start = offset; chunks.push(buf); offset += buf.length; return start;
  };
  const addBv = (buf, target) => {
    const bv = { buffer: 0, byteOffset: pushBuf(buf), byteLength: buf.length };
    if (target !== undefined) bv.target = target;
    return json.bufferViews.push(bv) - 1;
  };
  const addAcc = (typed, type, comp, target) => {
    const bvIdx = addBv(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength), target);
    const k = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    const count = typed.length / k;
    const acc = { bufferView: bvIdx, componentType: comp, count, type };
    if (type === 'VEC3' && target === 34962) {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) {
        const v = typed[i * 3 + c]; if (v < min[c]) min[c] = v; if (v > max[c]) max[c] = v;
      }
      acc.min = min; acc.max = max;
    }
    return json.accessors.push(acc) - 1;
  };
  const addTex = (png, name, repeat = true) => {
    json.samplers = json.samplers || []; json.images = json.images || []; json.textures = json.textures || [];
    const bv = addBv(png);
    const existing = json.textures.findIndex((t) => t.name === name);
    if (existing >= 0) {
      json.images[json.textures[existing].source] = { name, bufferView: bv, mimeType: 'image/png' };
      return existing;
    }
    const wrap = repeat ? 10497 : 33071; // REPEAT vs CLAMP_TO_EDGE
    const sIdx = json.samplers.push({ magFilter: 9729, minFilter: 9987, wrapS: wrap, wrapT: wrap }) - 1;
    const iIdx = json.images.push({ name, bufferView: bv, mimeType: 'image/png' }) - 1;
    return json.textures.push({ name, sampler: sIdx, source: iIdx }) - 1;
  };
  const ensureMat = (name, def) => {
    json.materials = json.materials || [];
    const idx = json.materials.findIndex((m) => m.name === name);
    if (idx >= 0) { json.materials[idx] = { name, ...def }; return idx; }
    return json.materials.push({ name, ...def }) - 1;
  };

  json.extensionsUsed = json.extensionsUsed || [];
  if (!json.extensionsUsed.includes('KHR_materials_sheen')) json.extensionsUsed.push('KHR_materials_sheen');

  const tWalAlb = addTex(textures.walnutAlbedoPng, 'r01_walnut_albedo');
  const tWalNrm = addTex(textures.walnutNormalPng, 'r01_walnut_normal');
  const tWalMR = addTex(textures.walnutMRPng, 'r01_walnut_mr');
  const tCorAlb = addTex(textures.corianAlbedoPng, 'r01_corian_albedo');
  const tCorNrm = addTex(textures.corianNormalPng, 'r01_corian_normal');
  const tCorMR = addTex(textures.corianMRPng, 'r01_corian_mr');
  const tLthAlb = addTex(textures.leatherAlbedoPng, 'r01_leather_albedo');
  const tLthNrm = addTex(textures.leatherNormalPng, 'r01_leather_normal');
  const tLthMR = addTex(textures.leatherMRPng, 'r01_leather_mr');
  const tGlow = addTex(textures.ledGlowPng, 'r01_led_glow', false);
  const tShadow = addTex(textures.contactShadowPng, 'r01_contact_shadow', false);
  const tScreen = addTex(textures.laptopScreenPng, 'r01_laptop_screen', false);

  const mats = {
    ivory: ensureMat('R01 desk warm ivory solid surface', {
      pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: tCorAlb }, metallicRoughnessTexture: { index: tCorMR }, metallicFactor: 0.0, roughnessFactor: 1.0 },
      normalTexture: { index: tCorNrm, scale: 0.35 },
    }),
    walnut: ensureMat('R01 desk natural fluted walnut', {
      pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: tWalAlb }, metallicRoughnessTexture: { index: tWalMR }, metallicFactor: 0.0, roughnessFactor: 1.0 },
      normalTexture: { index: tWalNrm, scale: 0.72 },
    }),
    walnutCore: ensureMat('R01 desk recessed walnut shadow core', {
      pbrMetallicRoughness: { baseColorFactor: [0.34, 0.24, 0.16, 1], baseColorTexture: { index: tWalAlb }, metallicRoughnessTexture: { index: tWalMR }, metallicFactor: 0.0, roughnessFactor: 1.0 },
      normalTexture: { index: tWalNrm, scale: 0.65 },
    }),
    brass: ensureMat('R01 desk brushed champagne brass', {
      pbrMetallicRoughness: { baseColorFactor: [0.68, 0.54, 0.34, 1], metallicFactor: 0.88, roughnessFactor: 0.28 },
    }),
    ledStrip: ensureMat('R01 desk warm LED diffuser', {
      emissiveFactor: [1.0, 0.74, 0.36],
      pbrMetallicRoughness: { baseColorFactor: [1.0, 0.90, 0.72, 1], metallicFactor: 0.0, roughnessFactor: 0.25 },
    }),
    ledGlow: ensureMat('R01 desk warm LED wash glow', {
      alphaMode: 'BLEND',
      doubleSided: true,
      emissiveFactor: [1.0, 0.68, 0.28],
      emissiveTexture: { index: tGlow },
      pbrMetallicRoughness: { baseColorFactor: [1.0, 0.82, 0.48, 0.82], baseColorTexture: { index: tGlow }, metallicFactor: 0.0, roughnessFactor: 0.9 },
    }),
    hardware: ensureMat('R01 brushed gunmetal hardware', {
      pbrMetallicRoughness: { baseColorFactor: [0.22, 0.23, 0.24, 1], metallicFactor: 0.86, roughnessFactor: 0.30 },
    }),
    leather: ensureMat('R01 exec chair coffee brown leather', {
      pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: tLthAlb }, metallicRoughnessTexture: { index: tLthMR }, metallicFactor: 0.0, roughnessFactor: 1.0 },
      normalTexture: { index: tLthNrm, scale: 0.78 },
      extensions: { KHR_materials_sheen: { sheenColorFactor: [0.36, 0.26, 0.19], sheenRoughnessFactor: 0.62 } },
    }),
    stitching: ensureMat('R01 exec chair tan stitching', {
      pbrMetallicRoughness: { baseColorFactor: [0.46, 0.33, 0.22, 1], metallicFactor: 0.0, roughnessFactor: 0.82 },
    }),
    chrome: ensureMat('R01 exec chair brushed aluminum', {
      pbrMetallicRoughness: { baseColorFactor: [0.74, 0.75, 0.77, 1], metallicFactor: 0.92, roughnessFactor: 0.22 },
    }),
    metalDark: ensureMat('R01 exec chair matte graphite metal', {
      pbrMetallicRoughness: { baseColorFactor: [0.055, 0.058, 0.062, 1], metallicFactor: 0.35, roughnessFactor: 0.56 },
    }),
    laptopAlu: ensureMat('R01 laptop space gray aluminum', {
      pbrMetallicRoughness: { baseColorFactor: [0.44, 0.45, 0.47, 1], metallicFactor: 0.88, roughnessFactor: 0.24 },
    }),
    laptopKeys: ensureMat('R01 laptop matte keys', {
      pbrMetallicRoughness: { baseColorFactor: [0.032, 0.034, 0.038, 1], metallicFactor: 0.05, roughnessFactor: 0.58 },
    }),
    laptopGlass: ensureMat('R01 laptop dark bezel glass', {
      pbrMetallicRoughness: { baseColorFactor: [0.015, 0.016, 0.018, 1], metallicFactor: 0.12, roughnessFactor: 0.10 },
    }),
    laptopScreen: ensureMat('R01 laptop consultation UI display', {
      emissiveFactor: [0.48, 0.50, 0.49],
      emissiveTexture: { index: tScreen },
      pbrMetallicRoughness: { baseColorFactor: [0.92, 0.92, 0.92, 1], baseColorTexture: { index: tScreen }, metallicFactor: 0.0, roughnessFactor: 0.16 },
    }),
    shadow: ensureMat('R01 contact shadow decal', {
      alphaMode: 'BLEND',
      pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.65], baseColorTexture: { index: tShadow }, metallicFactor: 0.0, roughnessFactor: 1.0 },
    }),
  };

  // Remove ONLY old Room 1 desk, old monitor/keyboard/mouse, old doctor's task chair (and its children)
  // NEVER touches visitor chairs or ANY other object!
  const scene = json.scenes[json.scene ?? 0];
  const removeIds = new Set();
  const markTree = (idx) => {
    if (removeIds.has(idx)) return;
    removeIds.add(idx);
    for (const ch of json.nodes[idx]?.children || []) markTree(ch);
  };
  for (let i = 0; i < json.nodes.length; i++) {
    const nm = json.nodes[i].name || '';
    if (OLD_R01_DESK_RE.test(nm) || OLD_R01_CHAIR_RE.test(nm) || NEW_R01_NODE_RE.test(nm)) {
      markTree(i);
    }
  }
  scene.nodes = (scene.nodes || []).filter((id) => !removeIds.has(id));
  for (const n of json.nodes) if (n.children) n.children = n.children.filter((id) => !removeIds.has(id));
  for (const id of removeIds) { delete json.nodes[id].mesh; delete json.nodes[id].children; }

  const addMesh = (name, mb, matIdx) => {
    const pAcc = addAcc(new Float32Array(mb.pos), 'VEC3', 5126, 34962);
    const nAcc = addAcc(new Float32Array(mb.nrm), 'VEC3', 5126, 34962);
    const uAcc = addAcc(new Float32Array(mb.uv), 'VEC2', 5126, 34962);
    const iAcc = addAcc(new Uint32Array(mb.idx), 'SCALAR', 5125, 34963);
    const mIdx = json.meshes.push({ name, primitives: [{ attributes: { POSITION: pAcc, NORMAL: nAcc, TEXCOORD_0: uAcc }, indices: iAcc, material: matIdx, mode: 4 }] }) - 1;
    const nIdx = json.nodes.push({ name, mesh: mIdx }) - 1;
    scene.nodes.push(nIdx);
    return mb.idx.length / 3;
  };

  let tris = 0, added = 0;
  const emitGroup = (prefix, parts, map, cx, cz, yaw, baseY) => {
    const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (const [label, key, matIdx] of map) {
      const wmb = xfWorld(parts[key], cx, cz, yaw, baseY);
      for (let i = 0; i < wmb.pos.length; i += 3) for (let c = 0; c < 3; c++) {
        if (wmb.pos[i + c] < bounds.min[c]) bounds.min[c] = wmb.pos[i + c];
        if (wmb.pos[i + c] > bounds.max[c]) bounds.max[c] = wmb.pos[i + c];
      }
      tris += addMesh(`${prefix} ${label}`, wmb, matIdx);
      added++;
    }
    return {
      min: bounds.min.map((v) => +v.toFixed(3)),
      max: bounds.max.map((v) => +v.toFixed(3)),
    };
  };

  const deskBounds = emitGroup('Room 01 Desk', deskParts, [
    ['Ivory Shell', 'ivory', mats.ivory],
    ['Walnut Slats', 'walnut', mats.walnut],
    ['Walnut Core', 'walnutCore', mats.walnutCore],
    ['Brass Plinth', 'brass', mats.brass],
    ['LED Strips', 'ledStrip', mats.ledStrip],
    ['LED Wash Glow', 'ledGlow', mats.ledGlow],
    ['Cable Grommet', 'hardware', mats.hardware],
  ], pose.desk.cx, pose.desk.cz, pose.desk.yawRad, FLOOR_Y);

  const chairBounds = emitGroup('Room 01 Exec Chair', chairParts, [
    ['Leather', 'leather', mats.leather],
    ['Walnut Shell', 'shellWood', mats.walnut],
    ['Brushed Aluminum', 'chrome', mats.chrome],
    ['Graphite Mechanism', 'metalDark', mats.metalDark],
    ['Stitching', 'stitching', mats.stitching],
  ], pose.chair.cx, pose.chair.cz, pose.chair.yawRad, FLOOR_Y);

  // Laptop sits EXACTLY on countertop (FLOOR_Y + DESK_TOP_Y), centered on desk, facing doctor (-Z local)!
  const laptopBounds = emitGroup('Room 01 Laptop', laptopParts, [
    ['Aluminum Body', 'aluminum', mats.laptopAlu],
    ['Keyboard & Feet', 'darkKeys', mats.laptopKeys],
    ['Glass Bezel', 'glassBezel', mats.laptopGlass],
    ['Display UI', 'screenUi', mats.laptopScreen],
    ['Contact Shadow', 'shadow', mats.shadow],
  ], pose.desk.cx, pose.desk.cz, pose.desk.yawRad, FLOOR_Y + DESK_TOP_Y);

  const out = writeGlb(filePath, json, chunks);
  if (assetId) touchAsset(assetId);
  return { file: path.relative(ROOT, filePath), bytes: out.length, sha256: sha256Short(out), removedNodes: removeIds.size, addedNodes: added, totalTris: tris, deskBounds, chairBounds, laptopBounds };
}

const textures = generateTextures();
const deskParts = buildDeskParts();
const chairParts = buildChairParts();
const laptopParts = buildLaptopParts();

const r01Stats = patchGlb(ROOM_01_GLB, MODULAR_POSE, deskParts, chairParts, laptopParts, textures, 'furniture_room_01');
const monoStats = patchGlb(MONO_GLB, MONO_POSE, deskParts, chairParts, laptopParts, textures, null);

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
let totalBytes = 0;
for (const o of manifest.objects || []) {
  const p = path.join(ROOT, 'models', o.path);
  if (fs.existsSync(p)) totalBytes += fs.statSync(p).size;
}
manifest.stats = manifest.stats || {};
manifest.stats.totalModularGlbBytes = totalBytes;
fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);

const validation = validateScene();
console.log(JSON.stringify({ r01Stats, monoStats, validation }, null, 2));
if (!validation.ok) process.exit(1);

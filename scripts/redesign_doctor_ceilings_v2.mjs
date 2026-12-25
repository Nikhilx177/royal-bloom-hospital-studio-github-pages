import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const CEILINGS_GLB = path.join(ROOT, 'models/construction/ceilings.glb');
const LIGHTING_GLB = path.join(ROOT, 'models/attachments/lighting/lighting_fixtures.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// ALL 8 Doctor Rooms + Doctor Hall (Lounge).
// Reception, Lobby, Corridors, Entrance, Washrooms, and Medical Store are strictly EXCLUDED and untouched.
const ROOMS = [
  { id: 'R01', label: 'Doctor Room 01', minX: 3.868, maxX: 7.727, minZ: -3.532, maxZ: -0.115, nx: 4, nz: 4, tile: 0.660, fanR: 0.560 },
  { id: 'R02', label: 'Doctor Room 02', minX: -0.032, maxX: 3.832, minZ: -3.532, maxZ: -0.115, nx: 4, nz: 4, tile: 0.660, fanR: 0.560 },
  { id: 'R03', label: 'Doctor Room 03', minX: 7.790, maxX: 12.199, minZ: -5.008, maxZ: -0.115, nx: 5, nz: 6, tile: 0.660, fanR: 0.560 },
  { id: 'R04', label: 'Doctor Room 04', minX: 7.790, maxX: 12.199, minZ: -8.098, maxZ: -5.098, nx: 6, nz: 4, tile: 0.580, fanR: 0.500 },
  { id: 'R05', label: 'Doctor Room 05', minX: 7.930, maxX: 12.409, minZ: -14.305, maxZ: -11.397, nx: 6, nz: 4, tile: 0.560, fanR: 0.500 },
  { id: 'R06', label: 'Doctor Room 06', minX: 7.930, maxX: 12.409, minZ: -17.395, maxZ: -14.395, nx: 6, nz: 4, tile: 0.580, fanR: 0.500 },
  { id: 'R07', label: 'Doctor Room 07', minX: -4.671, maxX: -0.230, minZ: -14.305, maxZ: -11.397, nx: 6, nz: 4, tile: 0.560, fanR: 0.500 },
  { id: 'R08', label: 'Doctor Room 08', minX: -4.671, maxX: -0.230, minZ: -17.395, maxZ: -14.395, nx: 6, nz: 4, tile: 0.580, fanR: 0.500 },
  { id: 'HALL', label: 'Doctor Hall', minX: -4.496, maxX: -0.113, minZ: -4.984, maxZ: -0.115, nx: 5, nz: 6, tile: 0.660, fanR: 0.560 },
];

// Clearly stepped architectural tray ceiling heights:
// - LOWER outer perimeter border soffit: y = 3.000 m (160 mm architectural step drop!)
//   Clears doors (2.388 m), wall oak laminate (2.935 m), and facade windows (2.750 m).
// - HIGHER central square-grid ceiling: y = 3.160 m (true 1:1 square tiles + clean recessed dark joints).
const SLAB_TOP_Y = 3.190;
const BORDER_BOT_Y = 3.000;
const LIP_H = 0.010;
const LIP_W = 0.022;
const TILE_BOT_Y = 3.160;
const TILE_TOP_Y = 3.176;
const GRID_BOT_Y = 3.164;
const GRID_TOP_Y = 3.180;
const BACKING_BOT_Y = 3.178;
const JOINT_W = 0.016;

// Idempotency matcher
const NEW_NODE_RE = /^(Doctor (R0[1-8]|HALL) Ceiling )/i;

// Remove oversized box-like central HVAC diffusers + poking legacy T-grid / tiles ONLY inside target rooms
const OLD_CEILING_RE = /^(Ceiling perforated 600 mm acoustic tile|Expanded ceiling perforated tile|Ceiling exposed T-grid|Ceiling cross tee|Ceiling main runner|Expanded ceiling T-grid|Ceiling HVAC diffuser frame|Ceiling AC square diffuser dark slot)/i;
const OLD_LED_RE = /^(Ceiling LED panel aluminium surround|Ceiling recessed LED diffuser|Expanded ceiling recessed LED panel)/i;
const SMOKE_DETECTOR_RE = /^Ceiling smoke detector/i;

class MeshBuilder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.uv = [];
    this.idx = [];
  }

  addQuad(p0, p1, p2, p3, normal, uvs) {
    const base = this.pos.length / 3;
    const pts = [p0, p1, p2, p3];
    for (let i = 0; i < 4; i++) {
      this.pos.push(pts[i][0], pts[i][1], pts[i][2]);
      this.nrm.push(normal[0], normal[1], normal[2]);
      this.uv.push(uvs[i][0], uvs[i][1]);
    }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  addBox(minX, maxX, minY, maxY, minZ, maxZ, uvScale = 1) {
    const w = maxX - minX, h = maxY - minY, d = maxZ - minZ;
    // -Y bottom (visible looking up!)
    this.addQuad([minX, minY, minZ], [maxX, minY, minZ], [maxX, minY, maxZ], [minX, minY, maxZ], [0, -1, 0],
      [[0, 0], [w * uvScale, 0], [w * uvScale, d * uvScale], [0, d * uvScale]]);
    // +Y top
    this.addQuad([minX, maxY, maxZ], [maxX, maxY, maxZ], [maxX, maxY, minZ], [minX, maxY, minZ], [0, 1, 0],
      [[0, 0], [w * uvScale, 0], [w * uvScale, d * uvScale], [0, d * uvScale]]);
    // +X right
    this.addQuad([maxX, minY, maxZ], [maxX, minY, minZ], [maxX, maxY, minZ], [maxX, maxY, maxZ], [1, 0, 0],
      [[0, 0], [d * uvScale, 0], [d * uvScale, h * uvScale], [0, h * uvScale]]);
    // -X left
    this.addQuad([minX, minY, minZ], [minX, minY, maxZ], [minX, maxY, maxZ], [minX, maxY, minZ], [-1, 0, 0],
      [[0, 0], [d * uvScale, 0], [d * uvScale, h * uvScale], [0, h * uvScale]]);
    // +Z front
    this.addQuad([minX, minY, maxZ], [maxX, minY, maxZ], [maxX, maxY, maxZ], [minX, maxY, maxZ], [0, 0, 1],
      [[0, 0], [w * uvScale, 0], [w * uvScale, h * uvScale], [0, h * uvScale]]);
    // -Z back
    this.addQuad([maxX, minY, minZ], [minX, minY, minZ], [minX, maxY, minZ], [maxX, maxY, minZ], [0, 0, -1],
      [[0, 0], [w * uvScale, 0], [w * uvScale, h * uvScale], [0, h * uvScale]]);
  }

  addCylinder(cx, cz, y0, y1, rBot, rTop = rBot, segs = 24) {
    const baseRing = this.pos.length / 3;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      this.pos.push(cx + ca * rBot, y0, cz + sa * rBot);
      this.nrm.push(ca, 0, sa);
      this.uv.push(i / segs, 0);
      this.pos.push(cx + ca * rTop, y1, cz + sa * rTop);
      this.nrm.push(ca, 0, sa);
      this.uv.push(i / segs, 1);
    }
    for (let i = 0; i < segs; i++) {
      const b0 = baseRing + i * 2;
      const t0 = b0 + 1;
      const b1 = b0 + 2;
      const t1 = b0 + 3;
      this.idx.push(b0, t0, t1, b0, t1, b1);
    }
    const botCenter = this.pos.length / 3;
    this.pos.push(cx, y0, cz);
    this.nrm.push(0, -1, 0);
    this.uv.push(0.5, 0.5);
    const botStart = this.pos.length / 3;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      this.pos.push(cx + Math.cos(a) * rBot, y0, cz + Math.sin(a) * rBot);
      this.nrm.push(0, -1, 0);
      this.uv.push(0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a));
    }
    for (let i = 0; i < segs; i++) this.idx.push(botCenter, botStart + i, botStart + i + 1);

    const topCenter = this.pos.length / 3;
    this.pos.push(cx, y1, cz);
    this.nrm.push(0, 1, 0);
    this.uv.push(0.5, 0.5);
    const topStart = this.pos.length / 3;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      this.pos.push(cx + Math.cos(a) * rTop, y1, cz + Math.sin(a) * rTop);
      this.nrm.push(0, 1, 0);
      this.uv.push(0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a));
    }
    for (let i = 0; i < segs; i++) this.idx.push(topCenter, topStart + i + 1, topStart + i);
  }

  addFanBlade(cx, cz, yCenter, angleRad, innerR, outerR, width, thickness) {
    const halfW = width / 2;
    const halfT = thickness / 2;
    const pitch = (6 * Math.PI) / 180;
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const ca = Math.cos(angleRad), sa = Math.sin(angleRad);

    const tipR = halfW;
    const rectEnd = outerR - tipR;
    const pts = [[innerR, -halfW * 0.72], [rectEnd, -halfW]];
    const tipSegs = 12;
    for (let i = 0; i <= tipSegs; i++) {
      const a = -Math.PI / 2 + (i / tipSegs) * Math.PI;
      pts.push([rectEnd + Math.cos(a) * tipR, Math.sin(a) * tipR]);
    }
    pts.push([innerR, halfW * 0.72]);

    const xform = (u, v, h) => {
      const vp = v * cp - h * sp;
      const hp = v * sp + h * cp;
      return [cx + u * ca - vp * sa, yCenter + hp, cz + u * sa + vp * ca];
    };
    const rotN = (nx, ny, nz) => {
      const v = nz * cp - ny * sp;
      const h = nz * sp + ny * cp;
      return [nx * ca - v * sa, h, nx * sa + v * ca];
    };

    const n = pts.length;
    const botCenterIdx = this.pos.length / 3;
    const bn = rotN(0, -1, 0);
    this.pos.push(...xform((innerR + outerR) / 2, 0, -halfT));
    this.nrm.push(...bn);
    this.uv.push(0.5, 0.5);
    const botStart = this.pos.length / 3;
    for (let i = 0; i < n; i++) {
      this.pos.push(...xform(pts[i][0], pts[i][1], -halfT));
      this.nrm.push(...bn);
      this.uv.push(i / n, 0);
    }
    for (let i = 0; i < n; i++) {
      this.idx.push(botCenterIdx, botStart + i, botStart + ((i + 1) % n));
    }

    const topCenterIdx = this.pos.length / 3;
    const tn = rotN(0, 1, 0);
    this.pos.push(...xform((innerR + outerR) / 2, 0, halfT));
    this.nrm.push(...tn);
    this.uv.push(0.5, 0.5);
    const topStart = this.pos.length / 3;
    for (let i = 0; i < n; i++) {
      this.pos.push(...xform(pts[i][0], pts[i][1], halfT));
      this.nrm.push(...tn);
      this.uv.push(i / n, 1);
    }
    for (let i = 0; i < n; i++) {
      this.idx.push(topCenterIdx, topStart + ((i + 1) % n), topStart + i);
    }

    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const du = pts[j][0] - pts[i][0];
      const dv = pts[j][1] - pts[i][1];
      const el = Math.hypot(du, dv) || 1;
      const outN = rotN(dv / el, 0, -du / el);
      this.addQuad(
        xform(pts[j][0], pts[j][1], -halfT),
        xform(pts[i][0], pts[i][1], -halfT),
        xform(pts[i][0], pts[i][1], halfT),
        xform(pts[j][0], pts[j][1], halfT),
        outN,
        [[0, 0], [1, 0], [1, 1], [0, 1]],
      );
    }
  }
}

function buildRoomCeiling(room) {
  const cx = (room.minX + room.maxX) / 2;
  const cz = (room.minZ + room.maxZ) / 2;
  const gridW = room.nx * room.tile;
  const gridD = room.nz * room.tile;
  const gMinX = cx - gridW / 2;
  const gMaxX = cx + gridW / 2;
  const gMinZ = cz - gridD / 2;
  const gMaxZ = cz + gridD / 2;

  // 1. Wide, continuous, LOWERED stepped outer perimeter border (y = 3.000 .. 3.190 m)
  // Four exact miter-aligned slabs wrapping flush to all four interior walls.
  const borderB = new MeshBuilder();
  // Front (-Z) and Back (+Z) full-width bands
  borderB.addBox(room.minX, room.maxX, BORDER_BOT_Y, SLAB_TOP_Y, room.minZ, gMinZ, 0.5);
  borderB.addBox(room.minX, room.maxX, BORDER_BOT_Y, SLAB_TOP_Y, gMaxZ, room.maxZ, 0.5);
  // Left (-X) and Right (+X) bands cleanly bridging between front and back bands (zero corner overlap)
  borderB.addBox(room.minX, gMinX, BORDER_BOT_Y, SLAB_TOP_Y, gMinZ, gMaxZ, 0.5);
  borderB.addBox(gMaxX, room.maxX, BORDER_BOT_Y, SLAB_TOP_Y, gMinZ, gMaxZ, 0.5);

  // Subtle architectural stepped inner return lip around the tray opening (single continuous frame)
  borderB.addBox(gMinX - LIP_W, gMaxX + LIP_W, BORDER_BOT_Y - 0.004, BORDER_BOT_Y + LIP_H, gMinZ - LIP_W, gMinZ);
  borderB.addBox(gMinX - LIP_W, gMaxX + LIP_W, BORDER_BOT_Y - 0.004, BORDER_BOT_Y + LIP_H, gMaxZ, gMaxZ + LIP_W);
  borderB.addBox(gMinX - LIP_W, gMinX, BORDER_BOT_Y - 0.004, BORDER_BOT_Y + LIP_H, gMinZ, gMaxZ);
  borderB.addBox(gMaxX, gMaxX + LIP_W, BORDER_BOT_Y - 0.004, BORDER_BOT_Y + LIP_H, gMinZ, gMaxZ);

  // 2. HIGHER recessed dark-grey grid joints + recessed shadow backing (y = 3.164 .. 3.190 m)
  const gridB = new MeshBuilder();
  gridB.addBox(gMinX, gMaxX, BACKING_BOT_Y, SLAB_TOP_Y, gMinZ, gMaxZ, 1);
  for (let ix = 0; ix <= room.nx; ix++) {
    const x = gMinX + ix * room.tile;
    gridB.addBox(x - JOINT_W / 2, x + JOINT_W / 2, GRID_BOT_Y, GRID_TOP_Y, gMinZ - JOINT_W / 2, gMaxZ + JOINT_W / 2);
  }
  for (let iz = 0; iz <= room.nz; iz++) {
    const z = gMinZ + iz * room.tile;
    gridB.addBox(gMinX - JOINT_W / 2, gMaxX + JOINT_W / 2, GRID_BOT_Y, GRID_TOP_Y, z - JOINT_W / 2, z + JOINT_W / 2);
  }

  // 3. HIGHER central TRUE 1:1 SQUARE matte-white acoustic ceiling tiles (y = 3.160 m, 160 mm above border!)
  const tileB = new MeshBuilder();
  const halfJ = JOINT_W / 2;
  for (let ix = 0; ix < room.nx; ix++) {
    for (let iz = 0; iz < room.nz; iz++) {
      const tx0 = gMinX + ix * room.tile + halfJ;
      const tx1 = gMinX + (ix + 1) * room.tile - halfJ;
      const tz0 = gMinZ + iz * room.tile + halfJ;
      const tz1 = gMinZ + (iz + 1) * room.tile - halfJ;
      tileB.addBox(tx0, tx1, TILE_BOT_Y, TILE_TOP_Y, tz0, tz1, 1);
    }
  }

  // 4. Modern white 3-blade ceiling fan centered precisely at geometric center of the ceiling grid
  // Canopy mounts flush against the higher central ceiling at y = 3.160 m.
  const fanB = new MeshBuilder();
  fanB.addCylinder(cx, cz, TILE_BOT_Y - 0.026, TILE_BOT_Y, 0.064, 0.074, 24);
  fanB.addCylinder(cx, cz, 2.948, TILE_BOT_Y - 0.024, 0.014, 0.014, 16);
  fanB.addCylinder(cx, cz, 2.892, 2.950, 0.118, 0.110, 28);
  fanB.addCylinder(cx, cz, 2.874, 2.894, 0.070, 0.098, 28);
  fanB.addCylinder(cx, cz, 2.864, 2.875, 0.044, 0.068, 24);
  for (let b = 0; b < 3; b++) {
    const angle = (b * 120 * Math.PI) / 180 + Math.PI / 6;
    fanB.addFanBlade(cx, cz, 2.918, angle, 0.098, room.fanR, 0.122, 0.014);
  }

  // 5. Symmetrical recessed square LED lights strictly centered in the 4 corner square tiles
  const bezelB = new MeshBuilder();
  const lensB = new MeshBuilder();
  const ledOuter = 0.256;
  const ledFrame = 0.022;
  const ledInner = ledOuter - ledFrame * 2;
  const ledCorners = [
    [0, 0],
    [room.nx - 1, 0],
    [0, room.nz - 1],
    [room.nx - 1, room.nz - 1],
  ];
  for (const [ix, iz] of ledCorners) {
    const lx = gMinX + (ix + 0.5) * room.tile;
    const lz = gMinZ + (iz + 0.5) * room.tile;
    const oH = ledOuter / 2, iH = ledInner / 2;
    const by0 = TILE_BOT_Y - 0.008, by1 = TILE_BOT_Y + 0.004;
    bezelB.addBox(lx - oH, lx + oH, by0, by1, lz - oH, lz - iH);
    bezelB.addBox(lx - oH, lx + oH, by0, by1, lz + iH, lz + oH);
    bezelB.addBox(lx - oH, lx - iH, by0, by1, lz - iH, lz + iH);
    bezelB.addBox(lx + iH, lx + oH, by0, by1, lz - iH, lz + iH);
    lensB.addBox(lx - iH, lx + iH, TILE_BOT_Y - 0.003, TILE_BOT_Y + 0.002, lz - iH, lz + iH);
  }

  return {
    room,
    center: [+cx.toFixed(3), +cz.toFixed(3)],
    gridSize: [+gridW.toFixed(3), +gridD.toFixed(3)],
    borderX: +((room.maxX - room.minX - gridW) / 2).toFixed(3),
    borderZ: +((room.maxZ - room.minZ - gridD) / 2).toFixed(3),
    stepHeight: +(TILE_BOT_Y - BORDER_BOT_Y).toFixed(3),
    borderB,
    gridB,
    tileB,
    fanB,
    bezelB,
    lensB,
  };
}

function parseGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`Invalid GLB: ${filePath}`);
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

function findRoomForPoint(cx, cz) {
  return ROOMS.find((r) => cx >= r.minX - 0.04 && cx <= r.maxX + 0.04 && cz >= r.minZ - 0.04 && cz <= r.maxZ + 0.04) || null;
}

function getNodeCenter(json, node) {
  if (node.mesh === undefined) return null;
  const prim = json.meshes[node.mesh]?.primitives?.[0];
  const acc = prim ? json.accessors[prim.attributes.POSITION] : null;
  if (!acc?.min || !acc?.max) return null;
  const t = node.translation || [0, 0, 0];
  return [
    (acc.min[0] + acc.max[0]) / 2 + t[0],
    (acc.min[1] + acc.max[1]) / 2 + t[1],
    (acc.min[2] + acc.max[2]) / 2 + t[2],
  ];
}

function patchGlb(filePath, builtRooms, includeCeilings, includeLights, assetId) {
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

  const addAccessor = (typedArr, type, componentType, target) => {
    const raw = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
    const byteOffset = pushBuf(raw);
    const bvIdx = json.bufferViews.push({ buffer: 0, byteOffset, byteLength: raw.length, target }) - 1;
    const compCount = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    const count = typedArr.length / compCount;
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

  const ensureMat = (name, props) => {
    if (!json.materials) json.materials = [];
    const idx = json.materials.findIndex((m) => m.name === name);
    if (idx >= 0) { json.materials[idx] = { name, ...props }; return idx; }
    return json.materials.push({ name, ...props }) - 1;
  };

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

  // 1. Remove previous generated Doctor ceiling nodes, oversized box-like HVAC diffusers,
  // and old T-grid / perforated tiles STRICTLY inside the 9 target Doctor Rooms / Doctor Hall.
  // 2. Discreetly relocate any existing round smoke detector flush onto the lowered outer border soffit.
  const scene = json.scenes[json.scene ?? 0];
  const removeIds = new Set();
  const relocatedSmoke = [];

  for (let i = 0; i < json.nodes.length; i++) {
    const n = json.nodes[i];
    const name = n.name || '';
    if (NEW_NODE_RE.test(name)) {
      removeIds.add(i);
      continue;
    }
    const c = getNodeCenter(json, n);
    if (!c || c[1] < 2.95 || c[1] > 3.35) continue;
    const room = findRoomForPoint(c[0], c[2]);
    if (!room) continue;

    if (includeCeilings && SMOKE_DETECTOR_RE.test(name)) {
      // Discreetly integrate smoke detector flush on the lowered white border soffit (away from fan/LEDs)
      const prim = json.meshes[n.mesh]?.primitives?.[0];
      const acc = prim ? json.accessors[prim.attributes.POSITION] : null;
      const topLocalY = acc?.max?.[1] ?? 0;
      const borderCenterX = room.minX + 0.30;
      const borderCenterZ = room.maxZ - 0.24;
      n.translation = [borderCenterX, +(BORDER_BOT_Y - topLocalY).toFixed(4), borderCenterZ];
      relocatedSmoke.push({ name, room: room.id, translation: n.translation });
      continue;
    }

    if (includeCeilings && OLD_CEILING_RE.test(name)) removeIds.add(i);
    if (includeLights && OLD_LED_RE.test(name)) removeIds.add(i);
  }

  scene.nodes = (scene.nodes || []).filter((id) => !removeIds.has(id));
  for (const n of json.nodes) if (n.children) n.children = n.children.filter((id) => !removeIds.has(id));
  // Detach mesh refs on removed items so oversized box fixtures are truly purged
  for (const id of removeIds) {
    delete json.nodes[id].mesh;
    delete json.nodes[id].children;
  }

  let addedNodes = 0, addedTris = 0;
  if (includeCeilings) {
    const borderMat = ensureMat('Doctor ceiling white border', {
      pbrMetallicRoughness: { baseColorFactor: [0.96, 0.96, 0.95, 1], metallicFactor: 0.0, roughnessFactor: 0.80 },
    });
    const gridMat = ensureMat('Doctor ceiling dark grey grid', {
      pbrMetallicRoughness: { baseColorFactor: [0.15, 0.155, 0.165, 1], metallicFactor: 0.14, roughnessFactor: 0.62 },
    });
    const tileMat = ensureMat('Doctor ceiling white square tile', {
      pbrMetallicRoughness: { baseColorFactor: [0.97, 0.97, 0.965, 1], metallicFactor: 0.0, roughnessFactor: 0.86 },
    });
    const fanMat = ensureMat('Doctor ceiling fan white', {
      pbrMetallicRoughness: { baseColorFactor: [0.95, 0.95, 0.945, 1], metallicFactor: 0.08, roughnessFactor: 0.34 },
    });
    for (const r of builtRooms) {
      const parts = [
        addMesh(`Doctor ${r.room.id} Ceiling White Border`, r.borderB, borderMat),
        addMesh(`Doctor ${r.room.id} Ceiling Dark Grey Grid`, r.gridB, gridMat),
        addMesh(`Doctor ${r.room.id} Ceiling Square Tiles`, r.tileB, tileMat),
        addMesh(`Doctor ${r.room.id} Ceiling Fan`, r.fanB, fanMat),
      ];
      for (const p of parts) { scene.nodes.push(p.nodeIdx); addedNodes++; addedTris += p.tris; }
    }
  }
  if (includeLights) {
    const bezelMat = ensureMat('Doctor ceiling led bezel', {
      pbrMetallicRoughness: { baseColorFactor: [0.94, 0.94, 0.93, 1], metallicFactor: 0.1, roughnessFactor: 0.38 },
    });
    const lensMat = ensureMat('Doctor ceiling led lens', {
      emissiveFactor: [0.98, 0.98, 0.96],
      pbrMetallicRoughness: { baseColorFactor: [0.99, 0.99, 0.99, 1], metallicFactor: 0.0, roughnessFactor: 0.18 },
    });
    for (const r of builtRooms) {
      const parts = [
        addMesh(`Doctor ${r.room.id} Ceiling LED Bezels`, r.bezelB, bezelMat),
        addMesh(`Doctor ${r.room.id} Ceiling LED Lenses`, r.lensB, lensMat),
      ];
      for (const p of parts) { scene.nodes.push(p.nodeIdx); addedNodes++; addedTris += p.tris; }
    }
  }

  const out = writeGlb(filePath, json, chunks);
  if (assetId) touchAsset(assetId);
  return {
    file: path.relative(ROOT, filePath),
    bytes: out.length,
    sha256: sha256Short(out),
    removedCount: removeIds.size,
    relocatedSmokeCount: relocatedSmoke.length,
    addedNodes,
    addedTris,
  };
}

const builtRooms = ROOMS.map(buildRoomCeiling);
const ceilStats = patchGlb(CEILINGS_GLB, builtRooms, true, false, 'construction_ceilings');
const lightStats = patchGlb(LIGHTING_GLB, builtRooms, false, true, 'lighting_fixtures');
const monoStats = patchGlb(MONO_GLB, builtRooms, true, true, null);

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
  rooms: builtRooms.map((r) => ({
    id: r.room.id,
    label: r.room.label,
    grid: `${r.room.nx}×${r.room.nz}`,
    tileM: r.room.tile,
    gridSize: r.gridSize,
    borderX: r.borderX,
    borderZ: r.borderZ,
    lowerBorderY: BORDER_BOT_Y,
    upperTileY: TILE_BOT_Y,
    stepHeightM: r.stepHeight,
    fanRadiusM: r.room.fanR,
    center: r.center,
  })),
  ceilStats,
  lightStats,
  monoStats,
  validation,
}, null, 2));
if (!validation.ok) process.exit(1);

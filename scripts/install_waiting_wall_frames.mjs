import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const WALL_PANELS_GLB = path.join(ROOT, 'models/attachments/wall_panels/wall_panels.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// Exact verified coordinates of Double-height west inner wall face (facing -X into lobby)
const WALL_X = 7.700;
const CLEAR_Z_MIN = -17.265; // inner edge of CAD structural column.004
const CLEAR_Z_MAX = -11.385; // inner edge of CAD structural column.003
const CLEAR_Z_CENTER = (CLEAR_Z_MIN + CLEAR_Z_MAX) / 2; // -14.325

// Identical architectural gallery frame dimensions (meters)
const FRAME_W = 0.880; // along Z
const FRAME_H = 1.180; // along Y
const FRAME_D = 0.042; // proud 3D projection into lobby (-X)
const BORDER_W = 0.032; // slim matte-black face width
const RABBET_INSET = 0.006; // subtle stepped inner bezel depth
const GAP_Z = 0.280; // equal horizontal spacing
const CENTER_Y = 1.980; // bottom = 1.390 (0.662m above 0.728m chairs), top = 2.570 (0.739m below lights)

// Verify exact centered horizontal math
const TOTAL_SPAN_Z = 4 * FRAME_W + 3 * GAP_Z; // 4.360 m
const MARGIN_Z = (CLEAR_Z_MAX - CLEAR_Z_MIN - TOTAL_SPAN_Z) / 2; // 0.760 m on each end
const FIRST_CENTER_Z = CLEAR_Z_MIN + MARGIN_Z + FRAME_W / 2; // -16.065 m

const FRAME_SPECS = [
  {
    idx: '01',
    centerZ: FIRST_CENTER_Z + 0 * (FRAME_W + GAP_Z),
    bg: '#f7f4ee',
    matBorder: '#eae4d8',
    accent: '#4e6b62', // calm healthcare sage-teal
    accentSoft: '#d8e2dc',
    gold: '#b59462',
    lines: ['HEALTH', 'IS THE', 'GREATEST', 'WEALTH.'],
    fontSize: 82,
    lineStep: 100,
    caption: 'ROYAL BLOOM  ·  WELLNESS',
    motif: 'leaf',
  },
  {
    idx: '02',
    centerZ: FIRST_CENTER_Z + 1 * (FRAME_W + GAP_Z),
    bg: '#f6f2ec',
    matBorder: '#e8e1d5',
    accent: '#7d6a56', // warm greige-bronze
    accentSoft: '#e5ddd2',
    gold: '#b59462',
    lines: ['YOUR HEALTH', 'IS YOUR', 'GREATEST', 'INVESTMENT.'],
    fontSize: 66,
    lineStep: 86,
    caption: 'ROYAL BLOOM  ·  VITALITY',
    motif: 'pulse',
  },
  {
    idx: '03',
    centerZ: FIRST_CENTER_Z + 2 * (FRAME_W + GAP_Z),
    bg: '#f5f5f0',
    matBorder: '#e5e4da',
    accent: '#5d7360', // muted olive-sage
    accentSoft: '#dce3da',
    gold: '#b59462',
    lines: ['EVERY DAY', 'IS A NEW', 'CHANCE', 'TO HEAL.'],
    fontSize: 72,
    lineStep: 92,
    caption: 'ROYAL BLOOM  ·  RENEWAL',
    motif: 'horizon',
  },
  {
    idx: '04',
    centerZ: FIRST_CENTER_Z + 3 * (FRAME_W + GAP_Z),
    bg: '#f7f3ed',
    matBorder: '#e9e2d7',
    accent: '#3e5356', // serene deep slate-teal
    accentSoft: '#d8e0e1',
    gold: '#b59462',
    lines: ['TAKE CARE', 'OF YOUR BODY.', 'IT’S THE ONLY PLACE', 'YOU HAVE TO LIVE.'],
    fontSize: 54,
    lineStep: 78,
    caption: 'ROYAL BLOOM  ·  MINDFUL CARE',
    motif: 'botanical',
  },
];

// Clean up any previous installation by exact prefix
const OLD_FRAME_RE = /^Waiting Wall (Frame|Backing|Art|Glass|Shadow) 0[1-4]$/;

// -------- High-resolution artwork PNG generation (via ImageMagick convert) --------
function generatePosterPng(spec, outPath) {
  const W = 1024;
  const H = 1400;
  const cx = W / 2;

  const args = [
    '-size', `${W}x${H}`,
    `xc:${spec.bg}`,
    // Subtle outer mat frame
    '-fill', 'none',
    '-stroke', spec.matBorder,
    '-strokewidth', '42',
    '-draw', `rectangle 21,21 ${W - 21},${H - 21}`,
    // Fine inner archival rule
    '-stroke', spec.gold,
    '-strokewidth', '3',
    '-draw', `rectangle 90,94 ${W - 90},${H - 94}`,
    // Delicate inner hairline
    '-stroke', spec.accentSoft,
    '-strokewidth', '2',
    '-draw', `rectangle 108,112 ${W - 108},${H - 112}`,
  ];

  // Calm minimalist healthcare-inspired artwork motif in the upper zone
  if (spec.motif === 'leaf') {
    args.push(
      '-fill', spec.accentSoft, '-stroke', 'none',
      '-draw', `circle ${cx},295 ${cx + 98},295`,
      '-fill', 'none', '-stroke', spec.accent, '-strokewidth', '5',
      '-draw', `path 'M ${cx},375 Q ${cx - 65},300 ${cx},215 Q ${cx + 65},300 ${cx},375 Z'`,
      '-stroke', spec.accent, '-strokewidth', '3.5',
      '-draw', `line ${cx},382 ${cx},232`,
      '-draw', `line ${cx},328 ${cx - 26},302`,
      '-draw', `line ${cx},300 ${cx + 28},274`,
      '-draw', `line ${cx},278 ${cx - 20},258`,
    );
  } else if (spec.motif === 'pulse') {
    args.push(
      '-fill', spec.accentSoft, '-stroke', 'none',
      '-draw', `roundrectangle ${cx - 170},215 ${cx + 170},375 80,80`,
      '-fill', 'none', '-stroke', spec.accent, '-strokewidth', '5.5',
      '-draw', `path 'M ${cx - 125},300 L ${cx - 58},300 L ${cx - 32},248 L ${cx + 4},350 L ${cx + 34},268 L ${cx + 58},300 L ${cx + 125},300'`,
      '-stroke', spec.gold, '-strokewidth', '2.5',
      '-draw', `line ${cx - 75},348 ${cx + 75},348`,
    );
  } else if (spec.motif === 'horizon') {
    args.push(
      '-fill', spec.accentSoft, '-stroke', 'none',
      '-draw', `circle ${cx},302 ${cx + 96},302`,
      '-fill', spec.bg, '-stroke', 'none',
      '-draw', `rectangle ${cx - 120},322 ${cx + 120},415`,
      '-fill', 'none', '-stroke', spec.gold, '-strokewidth', '4',
      '-draw', `arc ${cx - 60},262 ${cx + 60},382 180,360`,
      '-stroke', spec.accent, '-strokewidth', '4.5',
      '-draw', `line ${cx - 128},322 ${cx + 128},322`,
      '-stroke', spec.accent, '-strokewidth', '3',
      '-draw', `line ${cx - 88},346 ${cx + 88},346`,
      '-draw', `line ${cx - 48},370 ${cx + 48},370`,
    );
  } else {
    args.push(
      '-fill', spec.accentSoft, '-stroke', 'none',
      '-draw', `circle ${cx},296 ${cx + 98},296`,
      '-fill', 'none', '-stroke', spec.accent, '-strokewidth', '4.5',
      '-draw', `path 'M ${cx},384 C ${cx},335 ${cx - 4},260 ${cx},214'`,
      '-draw', `path 'M ${cx},338 Q ${cx - 56},316 ${cx - 62},272 Q ${cx - 16},282 ${cx},338 Z'`,
      '-draw', `path 'M ${cx},310 Q ${cx + 56},288 ${cx + 62},246 Q ${cx + 16},256 ${cx},310 Z'`,
      '-stroke', spec.gold, '-strokewidth', '3',
      '-draw', `circle ${cx},214 ${cx + 12},214`,
    );
  }

  // Decorative top rule above typography
  args.push(
    '-fill', spec.gold, '-stroke', 'none',
    '-draw', `rectangle ${cx - 55},452 ${cx + 55},456`,
  );

  // Subtle decorative quote mark
  args.push(
    '-font', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf',
    '-pointsize', '96',
    '-fill', spec.accentSoft,
    '-gravity', 'North',
    '-annotate', '+0+474', '“',
  );

  // Main headline typography (crisp, bold, centered, zero overflow)
  const blockH = (spec.lines.length - 1) * spec.lineStep;
  const startY = Math.round(775 - blockH / 2);
  for (let i = 0; i < spec.lines.length; i++) {
    const y = startY + i * spec.lineStep;
    const isAccentLine =
      (spec.idx === '01' && i >= 2) ||
      (spec.idx === '02' && i >= 2) ||
      (spec.idx === '03' && i >= 2) ||
      (spec.idx === '04' && i >= 2);
    args.push(
      '-font', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf',
      '-pointsize', String(spec.fontSize),
      '-fill', isAccentLine ? spec.accent : '#232628',
      '-gravity', 'North',
      '-annotate', `+0+${y}`, spec.lines[i],
    );
  }

  // Lower divider & calm hospital caption
  args.push(
    '-fill', spec.gold, '-stroke', 'none',
    '-draw', `rectangle ${cx - 48},1135 ${cx + 48},1139`,
    '-font', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '-pointsize', '22',
    '-fill', '#747a7c',
    '-kerning', '4',
    '-gravity', 'North',
    '-annotate', '+0+1198', spec.caption,
    // Small botanical dot footer
    '-fill', spec.accent,
    '-draw', `circle ${cx},1265 ${cx + 5},1265`,
    '-colorspace', 'sRGB',
    '-quality', '95',
    `PNG24:${outPath}`,
  );

  execFileSync('convert', args, { stdio: 'inherit' });
}

function generateShadowPng(outPath) {
  // Soft rectangular contact drop-shadow RGBA texture
  execFileSync('convert', [
    '-size', '256x320',
    'xc:none',
    '-fill', 'rgba(18,18,20,0.48)',
    '-draw', 'roundrectangle 28,28 228,292 6,6',
    '-blur', '0x14',
    `PNG32:${outPath}`,
  ], { stdio: 'inherit' });
}

// -------- Lightweight watertight 3D mesh builder --------
class MeshBuilder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.uv = [];
    this.idx = [];
  }

  addQuad(p0, p1, p2, p3, normal, uvs = [[0, 1], [1, 1], [1, 0], [0, 0]]) {
    const base = this.pos.length / 3;
    const pts = [p0, p1, p2, p3];
    for (let i = 0; i < 4; i++) {
      this.pos.push(pts[i][0], pts[i][1], pts[i][2]);
      this.nrm.push(normal[0], normal[1], normal[2]);
      this.uv.push(uvs[i][0], uvs[i][1]);
    }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  addBox(minX, maxX, minY, maxY, minZ, maxZ) {
    const w = maxX - minX, h = maxY - minY, d = maxZ - minZ;
    // +X face (against wall)
    this.addQuad([maxX, minY, maxZ], [maxX, minY, minZ], [maxX, maxY, minZ], [maxX, maxY, maxZ], [1, 0, 0], [[0, h], [d, h], [d, 0], [0, 0]]);
    // -X face (front facing lobby)
    this.addQuad([minX, minY, minZ], [minX, minY, maxZ], [minX, maxY, maxZ], [minX, maxY, minZ], [-1, 0, 0], [[0, h], [d, h], [d, 0], [0, 0]]);
    // +Y top
    this.addQuad([minX, maxY, maxZ], [maxX, maxY, maxZ], [maxX, maxY, minZ], [minX, maxY, minZ], [0, 1, 0], [[0, d], [w, d], [w, 0], [0, 0]]);
    // -Y bottom
    this.addQuad([minX, minY, minZ], [maxX, minY, minZ], [maxX, minY, maxZ], [minX, minY, maxZ], [0, -1, 0], [[0, d], [w, d], [w, 0], [0, 0]]);
    // +Z right
    this.addQuad([minX, minY, maxZ], [maxX, minY, maxZ], [maxX, maxY, maxZ], [minX, maxY, maxZ], [0, 0, 1], [[0, h], [w, h], [w, 0], [0, 0]]);
    // -Z left
    this.addQuad([maxX, minY, minZ], [minX, minY, minZ], [minX, maxY, minZ], [maxX, maxY, minZ], [0, 0, -1], [[0, h], [w, h], [w, 0], [0, 0]]);
  }
}

function buildFrameGeometry(centerZ) {
  const z0 = centerZ - FRAME_W / 2;
  const z1 = centerZ + FRAME_W / 2;
  const y0 = CENTER_Y - FRAME_H / 2;
  const y1 = CENTER_Y + FRAME_H / 2;

  const frontX = WALL_X - FRAME_D; // 7.658
  const wallX = WALL_X; // 7.700

  // 1. Hollow matte-black 3D perimeter frame (4 solid bars + inner stepped shadow-box lip)
  const frameB = new MeshBuilder();
  const iz0 = z0 + BORDER_W;
  const iz1 = z1 - BORDER_W;
  const iy0 = y0 + BORDER_W;
  const iy1 = y1 - BORDER_W;
  // Top bar
  frameB.addBox(frontX, wallX, iy1, y1, z0, z1);
  // Bottom bar
  frameB.addBox(frontX, wallX, y0, iy0, z0, z1);
  // Left bar (-Z)
  frameB.addBox(frontX, wallX, iy0, iy1, z0, iz0);
  // Right bar (+Z)
  frameB.addBox(frontX, wallX, iy0, iy1, iz1, z1);
  // Subtle recessed inner rabbet collar holding the glass cleanly in place
  const lipW = 0.008;
  const lipBack = frontX + RABBET_INSET + 0.010;
  frameB.addBox(frontX + RABBET_INSET, lipBack, iy1 - lipW, iy1, iz0, iz1);
  frameB.addBox(frontX + RABBET_INSET, lipBack, iy0, iy0 + lipW, iz0, iz1);
  frameB.addBox(frontX + RABBET_INSET, lipBack, iy0 + lipW, iy1 - lipW, iz0, iz0 + lipW);
  frameB.addBox(frontX + RABBET_INSET, lipBack, iy0 + lipW, iy1 - lipW, iz1 - lipW, iz1);

  // 2. Solid backing panel flush against the wall (no gaps, no light leak)
  const backB = new MeshBuilder();
  backB.addBox(wallX - 0.016, wallX, iy0, iy1, iz0, iz1);

  // 3. Printed artwork plane facing -X (u=0 at -Z left, u=1 at +Z right, v=0 at +Y top)
  const artB = new MeshBuilder();
  const artX = WALL_X - 0.024; // 7.676 (deep shadow-box recess behind front bezel 7.658)
  artB.addQuad(
    [artX, iy0, iz0], // bottom-left (-Z)
    [artX, iy0, iz1], // bottom-right (+Z)
    [artX, iy1, iz1], // top-right (+Z)
    [artX, iy1, iz0], // top-left (-Z)
    [-1, 0, 0],
    [[0, 1], [1, 1], [1, 0], [0, 0]],
  );

  // 4. Subtle protective low-glare glass plane seated cleanly inside bezel rabbet
  const glassB = new MeshBuilder();
  const glassX = WALL_X - 0.035; // 7.665 (11mm in front of artwork, 7mm inside front bezel)
  glassB.addQuad(
    [glassX, iy0, iz0],
    [glassX, iy0, iz1],
    [glassX, iy1, iz1],
    [glassX, iy1, iz0],
    [-1, 0, 0],
    [[0, 1], [1, 1], [1, 0], [0, 0]],
  );

  // 5. Soft contact drop shadow plane 2mm off wall (slight offset downward-left for realism)
  const shadowB = new MeshBuilder();
  const shX = WALL_X - 0.002;
  const pad = 0.088;
  shadowB.addQuad(
    [shX, y0 - pad - 0.014, z0 - pad],
    [shX, y0 - pad - 0.014, z1 + pad],
    [shX, y1 + pad - 0.014, z1 + pad],
    [shX, y1 + pad - 0.014, z0 - pad],
    [-1, 0, 0],
    [[0, 1], [1, 1], [1, 0], [0, 0]],
  );

  return { frameB, backB, artB, glassB, shadowB };
}

// -------- GLB binary reader / patcher --------
function parseGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  const magic = buf.readUInt32LE(0);
  if (magic !== 0x46546c67) throw new Error(`Invalid GLB magic in ${filePath}`);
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

function patchGlb(filePath, posterPngs, shadowPng) {
  const { json, bin } = parseGlb(filePath);
  const chunks = [Buffer.from(bin)];
  let offset = bin.length;

  const pushBuffer = (buf) => {
    const pad = (4 - (offset % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      offset += pad;
    }
    const start = offset;
    chunks.push(buf);
    offset += buf.length;
    return start;
  };

  const addBufferView = (buf, target) => {
    const byteOffset = pushBuffer(buf);
    const bv = { buffer: 0, byteOffset, byteLength: buf.length };
    if (target) bv.target = target;
    json.bufferViews.push(bv);
    return json.bufferViews.length - 1;
  };

  const addImageTexture = (pngBuf, name) => {
    const bvIdx = addBufferView(pngBuf);
    if (!json.images) json.images = [];
    if (!json.samplers) json.samplers = [];
    if (!json.textures) json.textures = [];
    json.images.push({ name, mimeType: 'image/png', bufferView: bvIdx });
    const imgIdx = json.images.length - 1;
    json.samplers.push({
      magFilter: 9729, // LINEAR
      minFilter: 9987, // LINEAR_MIPMAP_LINEAR
      wrapS: 33071, // CLAMP_TO_EDGE
      wrapT: 33071,
    });
    const sampIdx = json.samplers.length - 1;
    json.textures.push({ name, sampler: sampIdx, source: imgIdx });
    return json.textures.length - 1;
  };

  const ensureMat = (name, props) => {
    if (!json.materials) json.materials = [];
    const existing = json.materials.findIndex((m) => m.name === name);
    if (existing >= 0) {
      json.materials[existing] = { name, ...props };
      return existing;
    }
    json.materials.push({ name, ...props });
    return json.materials.length - 1;
  };

  const addMesh = (name, mb, matIdx) => {
    const posArr = new Float32Array(mb.pos);
    const nrmArr = new Float32Array(mb.nrm);
    const uvArr = new Float32Array(mb.uv);
    const idxArr = new Uint32Array(mb.idx);

    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < posArr.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = posArr[i + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
    }

    const posBv = addBufferView(Buffer.from(posArr.buffer), 34962);
    const nrmBv = addBufferView(Buffer.from(nrmArr.buffer), 34962);
    const uvBv = addBufferView(Buffer.from(uvArr.buffer), 34962);
    const idxBv = addBufferView(Buffer.from(idxArr.buffer), 34963);

    const posAcc = json.accessors.push({
      bufferView: posBv, componentType: 5126, count: posArr.length / 3, type: 'VEC3', min, max,
    }) - 1;
    const nrmAcc = json.accessors.push({
      bufferView: nrmBv, componentType: 5126, count: nrmArr.length / 3, type: 'VEC3',
    }) - 1;
    const uvAcc = json.accessors.push({
      bufferView: uvBv, componentType: 5126, count: uvArr.length / 3, type: 'VEC2',
    }) - 1;
    const idxAcc = json.accessors.push({
      bufferView: idxBv, componentType: 5125, count: idxArr.length, type: 'SCALAR',
    }) - 1;

    const meshIdx = json.meshes.push({
      name,
      primitives: [{
        attributes: { POSITION: posAcc, NORMAL: nrmAcc, TEXCOORD_0: uvAcc },
        indices: idxAcc,
        material: matIdx,
      }],
    }) - 1;

    const nodeIdx = json.nodes.push({ name, mesh: meshIdx }) - 1;
    return { nodeIdx, tris: idxArr.length / 3 };
  };

  // Remove any previously added Waiting Wall Frame nodes from scene hierarchy (idempotent)
  const sceneIdx = json.scene ?? 0;
  const scene = json.scenes[sceneIdx];
  const oldNodeIds = new Set(
    json.nodes
      .map((n, i) => (OLD_FRAME_RE.test(n.name || '') ? i : -1))
      .filter((i) => i >= 0),
  );
  scene.nodes = (scene.nodes || []).filter((id) => !oldNodeIds.has(id));
  for (const n of json.nodes) {
    if (n.children) n.children = n.children.filter((id) => !oldNodeIds.has(id));
  }

  // Shared materials
  const frameMat = ensureMat('Waiting wall frame matte black', {
    pbrMetallicRoughness: {
      baseColorFactor: [0.025, 0.026, 0.028, 1.0],
      metallicFactor: 0.14,
      roughnessFactor: 0.62,
    },
  });
  const backingMat = ensureMat('Waiting wall backing board', {
    pbrMetallicRoughness: {
      baseColorFactor: [0.08, 0.08, 0.085, 1.0],
      metallicFactor: 0.0,
      roughnessFactor: 0.9,
    },
  });
  const glassMat = ensureMat('Waiting wall protective glass', {
    alphaMode: 'BLEND',
    pbrMetallicRoughness: {
      baseColorFactor: [0.96, 0.98, 0.99, 0.08],
      metallicFactor: 0.05,
      roughnessFactor: 0.06,
    },
  });
  const shadowTexIdx = addImageTexture(shadowPng, 'waiting_wall_contact_shadow.png');
  const shadowMat = ensureMat('Waiting wall contact shadow', {
    alphaMode: 'BLEND',
    pbrMetallicRoughness: {
      baseColorFactor: [1, 1, 1, 0.55],
      baseColorTexture: { index: shadowTexIdx },
      metallicFactor: 0.0,
      roughnessFactor: 1.0,
    },
  });

  // Add all 4 distinct wall-mounted frames
  let addedNodes = 0;
  let addedTris = 0;
  const createdFrames = [];
  for (let i = 0; i < FRAME_SPECS.length; i++) {
    const spec = FRAME_SPECS[i];
    const artTexIdx = addImageTexture(posterPngs[i], `waiting_wall_art_${spec.idx}.png`);
    const artMat = ensureMat(`Waiting wall art print ${spec.idx}`, {
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: artTexIdx },
        metallicFactor: 0.0,
        roughnessFactor: 0.86,
      },
    });

    const { frameB, backB, artB, glassB, shadowB } = buildFrameGeometry(spec.centerZ);
    const parts = [
      addMesh(`Waiting Wall Shadow ${spec.idx}`, shadowB, shadowMat),
      addMesh(`Waiting Wall Backing ${spec.idx}`, backB, backingMat),
      addMesh(`Waiting Wall Art ${spec.idx}`, artB, artMat),
      addMesh(`Waiting Wall Glass ${spec.idx}`, glassB, glassMat),
      addMesh(`Waiting Wall Frame ${spec.idx}`, frameB, frameMat),
    ];
    for (const p of parts) {
      scene.nodes.push(p.nodeIdx);
      addedNodes++;
      addedTris += p.tris;
    }
    createdFrames.push({
      id: spec.idx,
      quote: spec.lines.join(' '),
      centerZ: +spec.centerZ.toFixed(4),
      rangeZ: [+(spec.centerZ - FRAME_W / 2).toFixed(4), +(spec.centerZ + FRAME_W / 2).toFixed(4)],
      rangeY: [+(CENTER_Y - FRAME_H / 2).toFixed(4), +(CENTER_Y + FRAME_H / 2).toFixed(4)],
      rangeX: [+(WALL_X - FRAME_D).toFixed(4), WALL_X],
    });
  }

  const out = writeGlb(filePath, json, chunks);
  return {
    file: path.relative(ROOT, filePath),
    bytes: out.length,
    sha256: sha256Short(out),
    removedOldNodes: oldNodeIds.size,
    addedNodes,
    addedTris,
    frames: createdFrames,
  };
}

// -------- Execute --------
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rbh-frames-'));
try {
  const posterPngs = FRAME_SPECS.map((spec) => {
    const p = path.join(tmpDir, `art_${spec.idx}.png`);
    generatePosterPng(spec, p);
    return fs.readFileSync(p);
  });
  const shadowPath = path.join(tmpDir, 'shadow.png');
  generateShadowPng(shadowPath);
  const shadowPng = fs.readFileSync(shadowPath);

  const wallPanelsStats = patchGlb(WALL_PANELS_GLB, posterPngs, shadowPng);
  const monoStats = patchGlb(MONO_GLB, posterPngs, shadowPng);

  // Update scene manifest
  touchAsset('wall_panels');
  const validation = validateScene();
  console.log(JSON.stringify({
    layout: {
      wallX: WALL_X,
      clearSpanZ: [CLEAR_Z_MIN, CLEAR_Z_MAX],
      clearWidthZ: +(CLEAR_Z_MAX - CLEAR_Z_MIN).toFixed(4),
      centerZ: CLEAR_Z_CENTER,
      frameDims: { width: FRAME_W, height: FRAME_H, depth: FRAME_D, borderWidth: BORDER_W },
      gapZ: GAP_Z,
      marginLeftZ: +MARGIN_Z.toFixed(4),
      marginRightZ: +MARGIN_Z.toFixed(4),
      centerY: CENTER_Y,
      bottomY: +(CENTER_Y - FRAME_H / 2).toFixed(4),
      topY: +(CENTER_Y + FRAME_H / 2).toFixed(4),
    },
    wallPanelsStats,
    monoStats,
    validation,
  }, null, 2));
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

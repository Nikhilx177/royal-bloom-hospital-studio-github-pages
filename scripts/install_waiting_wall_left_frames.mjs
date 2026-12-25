import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const WALL_PANELS_GLB = path.join(ROOT, 'models/attachments/wall_panels/wall_panels.glb');
const MONO_GLB = path.join(ROOT, 'models/Royal Bloom Hospital - Studio.glb');
const MANIFEST_PATH = path.join(ROOT, 'models/scene.json');

const sha256Short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

// Exact verified coordinates of Double-height east inner wall face (facing +X into lobby)
// Directly opposite Double-height west (x = 7.700) where the 4 existing right-side frames sit.
const WALL_X = 0.000;
const CLEAR_Z_MIN = -17.265; // inner edge of CAD structural column.009
const CLEAR_Z_MAX = -11.385; // inner edge of CAD structural column.008
const CLEAR_Z_CENTER = (CLEAR_Z_MIN + CLEAR_Z_MAX) / 2; // -14.325

// Identical dimensions, thickness, alignment, spacing, and height as existing right-side frames
const FRAME_W = 0.880;
const FRAME_H = 1.180;
const FRAME_D = 0.042;
const BORDER_W = 0.032;
const RABBET_INSET = 0.006;
const GAP_Z = 0.280;
const CENTER_Y = 1.980;

const TOTAL_SPAN_Z = 4 * FRAME_W + 3 * GAP_Z; // 4.360 m
const MARGIN_Z = (CLEAR_Z_MAX - CLEAR_Z_MIN - TOTAL_SPAN_Z) / 2; // 0.760 m on each end
const FIRST_CENTER_Z = CLEAR_Z_MIN + MARGIN_Z + FRAME_W / 2; // -16.065 m

// Mirror exact visual sequence cleanly along the wall (each frame matches existing artwork 01–04)
const LEFT_FRAMES = ['01', '02', '03', '04'].map((idx, i) => ({
  idx,
  centerZ: FIRST_CENTER_Z + i * (FRAME_W + GAP_Z),
}));

// Strictly targets ONLY left-side frames (never touches existing right-side Waiting Wall * 01..04!)
const OLD_LEFT_FRAME_RE = /^Waiting Wall Left (Frame|Backing|Art|Glass|Shadow) 0[1-4]$/;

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
    // +X face (front facing lobby)
    this.addQuad([maxX, minY, maxZ], [maxX, minY, minZ], [maxX, maxY, minZ], [maxX, maxY, maxZ], [1, 0, 0], [[0, h], [d, h], [d, 0], [0, 0]]);
    // -X face (against wall)
    this.addQuad([minX, minY, minZ], [minX, minY, maxZ], [minX, maxY, maxZ], [minX, maxY, minZ], [-1, 0, 0], [[0, h], [d, h], [d, 0], [0, 0]]);
    // +Y top
    this.addQuad([minX, maxY, maxZ], [maxX, maxY, maxZ], [maxX, maxY, minZ], [minX, maxY, minZ], [0, 1, 0], [[0, d], [w, d], [w, 0], [0, 0]]);
    // -Y bottom
    this.addQuad([minX, minY, minZ], [maxX, minY, minZ], [maxX, minY, maxZ], [minX, minY, maxZ], [0, -1, 0], [[0, d], [w, d], [w, 0], [0, 0]]);
    // +Z left (looking from lobby toward x=0)
    this.addQuad([minX, minY, maxZ], [maxX, minY, maxZ], [maxX, maxY, maxZ], [minX, maxY, maxZ], [0, 0, 1], [[0, h], [w, h], [w, 0], [0, 0]]);
    // -Z right (looking from lobby toward x=0)
    this.addQuad([maxX, minY, minZ], [minX, minY, minZ], [minX, maxY, minZ], [maxX, maxY, minZ], [0, 0, -1], [[0, h], [w, h], [w, 0], [0, 0]]);
  }
}

function buildLeftFrameGeometry(centerZ) {
  const z0 = centerZ - FRAME_W / 2;
  const z1 = centerZ + FRAME_W / 2;
  const y0 = CENTER_Y - FRAME_H / 2;
  const y1 = CENTER_Y + FRAME_H / 2;

  const wallX = WALL_X; // 0.000
  const frontX = WALL_X + FRAME_D; // 0.042 (proud 3D projection into lobby +X)

  const iz0 = z0 + BORDER_W;
  const iz1 = z1 - BORDER_W;
  const iy0 = y0 + BORDER_W;
  const iy1 = y1 - BORDER_W;

  // 1. Hollow matte-black 3D perimeter frame + recessed inner rabbet collar
  const frameB = new MeshBuilder();
  frameB.addBox(wallX, frontX, iy1, y1, z0, z1); // Top bar
  frameB.addBox(wallX, frontX, y0, iy0, z0, z1); // Bottom bar
  frameB.addBox(wallX, frontX, iy0, iy1, z0, iz0); // Right bar (-Z viewed from +X)
  frameB.addBox(wallX, frontX, iy0, iy1, iz1, z1); // Left bar (+Z viewed from +X)

  const lipW = 0.008;
  const lipBack = frontX - RABBET_INSET - 0.010;
  frameB.addBox(lipBack, frontX - RABBET_INSET, iy1 - lipW, iy1, iz0, iz1);
  frameB.addBox(lipBack, frontX - RABBET_INSET, iy0, iy0 + lipW, iz0, iz1);
  frameB.addBox(lipBack, frontX - RABBET_INSET, iy0 + lipW, iy1 - lipW, iz0, iz0 + lipW);
  frameB.addBox(lipBack, frontX - RABBET_INSET, iy0 + lipW, iy1 - lipW, iz1 - lipW, iz1);

  // 2. Solid backing panel flush against wall (x = 0.000 .. 0.016)
  const backB = new MeshBuilder();
  backB.addBox(wallX, wallX + 0.016, iy0, iy1, iz0, iz1);

  // 3. Artwork plane facing +X (u=0 at +Z left when viewed from lobby, u=1 at -Z right, v=0 at top)
  const artB = new MeshBuilder();
  const artX = WALL_X + 0.024;
  artB.addQuad(
    [artX, iy0, iz1], // bottom-left
    [artX, iy0, iz0], // bottom-right
    [artX, iy1, iz0], // top-right
    [artX, iy1, iz1], // top-left
    [1, 0, 0],
    [[0, 1], [1, 1], [1, 0], [0, 0]],
  );

  // 4. Subtle protective low-glare glass plane seated inside bezel rabbet
  const glassB = new MeshBuilder();
  const glassX = WALL_X + 0.035;
  glassB.addQuad(
    [glassX, iy0, iz1],
    [glassX, iy0, iz0],
    [glassX, iy1, iz0],
    [glassX, iy1, iz1],
    [1, 0, 0],
    [[0, 1], [1, 1], [1, 0], [0, 0]],
  );

  // 5. Soft contact drop shadow plane 2mm off wall facing +X
  const shadowB = new MeshBuilder();
  const shX = WALL_X + 0.002;
  const pad = 0.088;
  shadowB.addQuad(
    [shX, y0 - pad - 0.014, z1 + pad],
    [shX, y0 - pad - 0.014, z0 - pad],
    [shX, y1 + pad - 0.014, z0 - pad],
    [shX, y1 + pad - 0.014, z1 + pad],
    [1, 0, 0],
    [[0, 1], [1, 1], [1, 0], [0, 0]],
  );

  return { frameB, backB, artB, glassB, shadowB };
}

function parseGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`Invalid GLB magic in ${filePath}`);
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

function patchGlb(filePath, sourceGlb = null) {
  const { json, bin } = parseGlb(filePath);
  const chunks = [Buffer.from(bin)];
  let offset = bin.length;

  const pushBuffer = (buf) => {
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
    const start = offset;
    chunks.push(buf);
    offset += buf.length;
    return start;
  };

  const addBufferView = (buf, target) => {
    const byteOffset = pushBuffer(buf);
    const bv = { buffer: 0, byteOffset, byteLength: buf.length };
    if (target !== undefined) bv.target = target;
    json.bufferViews.push(bv);
    return json.bufferViews.length - 1;
  };

  const cloneTextureFromSource = (srcTexIdx) => {
    const srcTex = sourceGlb.json.textures[srcTexIdx];
    const newTex = JSON.parse(JSON.stringify(srcTex));
    if (srcTex.sampler !== undefined && sourceGlb.json.samplers?.[srcTex.sampler]) {
      json.samplers = json.samplers || [];
      newTex.sampler = json.samplers.push(JSON.parse(JSON.stringify(sourceGlb.json.samplers[srcTex.sampler]))) - 1;
    }
    if (srcTex.source !== undefined && sourceGlb.json.images?.[srcTex.source]) {
      const srcImg = sourceGlb.json.images[srcTex.source];
      const newImg = JSON.parse(JSON.stringify(srcImg));
      if (srcImg.bufferView !== undefined) {
        const srcBv = sourceGlb.json.bufferViews[srcImg.bufferView];
        const start = srcBv.byteOffset || 0;
        const imgBytes = Buffer.from(sourceGlb.bin.subarray(start, start + srcBv.byteLength));
        newImg.bufferView = addBufferView(imgBytes);
      }
      json.images = json.images || [];
      newTex.source = json.images.push(newImg) - 1;
    }
    json.textures = json.textures || [];
    return json.textures.push(newTex) - 1;
  };

  const findMat = (name) => {
    json.materials = json.materials || [];
    const idx = json.materials.findIndex((m) => m.name === name);
    if (idx >= 0) return idx;
    if (!sourceGlb) throw new Error(`Required existing material not found in ${filePath}: ${name}`);
    const srcMat = (sourceGlb.json.materials || []).find((m) => m.name === name);
    if (!srcMat) throw new Error(`Required source material not found: ${name}`);
    const cloned = JSON.parse(JSON.stringify(srcMat));
    const remapTexRef = (obj) => {
      if (!obj || typeof obj !== 'object') return;
      if (typeof obj.index === 'number') obj.index = cloneTextureFromSource(obj.index);
    };
    remapTexRef(cloned.pbrMetallicRoughness?.baseColorTexture);
    remapTexRef(cloned.pbrMetallicRoughness?.metallicRoughnessTexture);
    remapTexRef(cloned.normalTexture);
    remapTexRef(cloned.occlusionTexture);
    remapTexRef(cloned.emissiveTexture);
    return json.materials.push(cloned) - 1;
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

    const posAcc = json.accessors.push({ bufferView: posBv, componentType: 5126, count: posArr.length / 3, type: 'VEC3', min, max }) - 1;
    const nrmAcc = json.accessors.push({ bufferView: nrmBv, componentType: 5126, count: nrmArr.length / 3, type: 'VEC3' }) - 1;
    const uvAcc = json.accessors.push({ bufferView: uvBv, componentType: 5126, count: uvArr.length / 2, type: 'VEC2' }) - 1;
    const idxAcc = json.accessors.push({ bufferView: idxBv, componentType: 5125, count: idxArr.length, type: 'SCALAR' }) - 1;

    const meshIdx = json.meshes.push({
      name,
      primitives: [{ attributes: { POSITION: posAcc, NORMAL: nrmAcc, TEXCOORD_0: uvAcc }, indices: idxAcc, material: matIdx }],
    }) - 1;
    const nodeIdx = json.nodes.push({ name, mesh: meshIdx }) - 1;
    return { nodeIdx, tris: idxArr.length / 3 };
  };

  // Remove only previous left-side frames (idempotent); right-side frames remain 100% untouched
  const scene = json.scenes[json.scene ?? 0];
  const oldIds = new Set(
    json.nodes
      .map((n, i) => (OLD_LEFT_FRAME_RE.test(n.name || '') ? i : -1))
      .filter((i) => i >= 0),
  );
  scene.nodes = (scene.nodes || []).filter((id) => !oldIds.has(id));
  for (const n of json.nodes) if (n.children) n.children = n.children.filter((id) => !oldIds.has(id));

  // Reuse EXACT existing materials & high-res artwork textures from right-side frames
  const frameMat = findMat('Waiting wall frame matte black');
  const backingMat = findMat('Waiting wall backing board');
  const glassMat = findMat('Waiting wall protective glass');
  const shadowMat = findMat('Waiting wall contact shadow');

  let addedNodes = 0;
  let addedTris = 0;
  const created = [];

  for (const spec of LEFT_FRAMES) {
    const artMat = findMat(`Waiting wall art print ${spec.idx}`);
    const { frameB, backB, artB, glassB, shadowB } = buildLeftFrameGeometry(spec.centerZ);
    const parts = [
      addMesh(`Waiting Wall Left Shadow ${spec.idx}`, shadowB, shadowMat),
      addMesh(`Waiting Wall Left Backing ${spec.idx}`, backB, backingMat),
      addMesh(`Waiting Wall Left Art ${spec.idx}`, artB, artMat),
      addMesh(`Waiting Wall Left Glass ${spec.idx}`, glassB, glassMat),
      addMesh(`Waiting Wall Left Frame ${spec.idx}`, frameB, frameMat),
    ];
    for (const p of parts) {
      scene.nodes.push(p.nodeIdx);
      addedNodes++;
      addedTris += p.tris;
    }
    created.push({
      id: spec.idx,
      centerZ: +spec.centerZ.toFixed(4),
      rangeZ: [+(spec.centerZ - FRAME_W / 2).toFixed(4), +(spec.centerZ + FRAME_W / 2).toFixed(4)],
      rangeY: [+(CENTER_Y - FRAME_H / 2).toFixed(4), +(CENTER_Y + FRAME_H / 2).toFixed(4)],
      rangeX: [WALL_X, +(WALL_X + FRAME_D).toFixed(4)],
    });
  }

  const out = writeGlb(filePath, json, chunks);
  return { file: path.relative(ROOT, filePath), bytes: out.length, sha256: sha256Short(out), removedOldLeft: oldIds.size, addedNodes, addedTris, created };
}

const sourceWallPanels = parseGlb(WALL_PANELS_GLB);
const wpStats = patchGlb(WALL_PANELS_GLB);
const monoStats = patchGlb(MONO_GLB, sourceWallPanels);
touchAsset('wall_panels');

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
  wallX: WALL_X,
  clearSpanZ: [CLEAR_Z_MIN, CLEAR_Z_MAX],
  centerZ: CLEAR_Z_CENTER,
  marginLeftZ: +MARGIN_Z.toFixed(4),
  marginRightZ: +MARGIN_Z.toFixed(4),
  gapZ: GAP_Z,
  wpStats,
  monoStats,
  validation,
}, null, 2));
if (!validation.ok) process.exit(1);

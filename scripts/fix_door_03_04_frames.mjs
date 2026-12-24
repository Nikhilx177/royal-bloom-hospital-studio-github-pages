import fs from 'node:fs';
import path from 'node:path';
import { touchAsset, validateScene } from './scene_manager.mjs';

const ROOT = process.cwd();
const WALLS_GLB = path.join(ROOT, 'models/construction/walls.glb');
const DOOR_03_GLB = path.join(ROOT, 'models/attachments/doors/door_room_03.glb');
const DOOR_04_GLB = path.join(ROOT, 'models/attachments/doors/door_room_04.glb');

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`Invalid GLB: ${filePath}`);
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
  return out.length;
}

function meshLocalBounds(gltf, meshIdx) {
  const m = gltf.meshes[meshIdx];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of m.primitives || []) {
    const a = gltf.accessors[p.attributes?.POSITION];
    if (a?.min && a?.max) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], a.min[k]);
        max[k] = Math.max(max[k], a.max[k]);
      }
    }
  }
  return { min, max };
}

function fitJamb(node, gltf, zCenter, topY = 2.305) {
  const { min, max } = meshLocalBounds(gltf, node.mesh);
  const localH = max[1] - min[1];
  const scaleY = +(topY / localH).toFixed(6);
  node.scale = [1, scaleY, 1];
  node.translation = [7.745, +(0 - min[1] * scaleY).toFixed(6), +zCenter.toFixed(6)];
}

function fitHeader(node, gltf, zMin, zMax, botY = 2.195, topY = 2.305) {
  // Header local axes: X is span (rotated -90 deg around Y -> world Z), Y is height, Z is thickness (world X)
  const { min, max } = meshLocalBounds(gltf, node.mesh);
  const localSpan = max[0] - min[0];
  const localH = max[1] - min[1];
  const desiredSpan = zMax - zMin;
  const desiredH = topY - botY;
  node.scale = [+(desiredSpan / localSpan).toFixed(6), +(desiredH / localH).toFixed(6), 1];
  node.rotation = [0, -0.7071068, 0, 0.7071068];
  node.translation = [7.745, +((botY + topY) * 0.5).toFixed(6), +((zMin + zMax) * 0.5).toFixed(6)];
}

function fitWallInfill(node, gltf, xMin, xMax, yMin, yMax, zMin, zMax) {
  const { min, max } = meshLocalBounds(gltf, node.mesh);
  const lx = max[0] - min[0];
  const ly = max[1] - min[1];
  const lz = max[2] - min[2];
  node.scale = [
    +((xMax - xMin) / lx).toFixed(6),
    +((yMax - yMin) / ly).toFixed(6),
    +((zMax - zMin) / lz).toFixed(6),
  ];
  node.rotation = [0, 0, 0, 1];
  node.translation = [
    +((xMin + xMax) * 0.5).toFixed(6),
    +((yMin + yMax) * 0.5).toFixed(6),
    +((zMin + zMax) * 0.5).toFixed(6),
  ];
}

// 1. Update walls.glb: ensure portal extensions removed & Wall above door frame - Door 03 spans right opening [-4.485, -3.55]
let wallsReport = {};
{
  const { gltf, bin } = readGlb(WALLS_GLB);
  const removeNames = new Set(['Oak portal jamb', 'Oak portal jamb.001', 'Oak portal header']);
  const removeIndices = new Set();
  const removed = [];
  gltf.nodes.forEach((n, idx) => {
    if (removeNames.has(n.name || '')) {
      removeIndices.add(idx);
      removed.push(n.name);
    }
  });
  if (removeIndices.size > 0) {
    for (const sc of gltf.scenes || []) sc.nodes = (sc.nodes || []).filter((i) => !removeIndices.has(i));
    for (const n of gltf.nodes) if (n.children) n.children = n.children.filter((i) => !removeIndices.has(i));
  }
  const w03 = gltf.nodes.find((n) => n.name === 'Wall above door frame - Door 03');
  if (!w03) throw new Error('Wall above door frame - Door 03 not found');
  fitWallInfill(w03, gltf, 7.7, 7.79, 2.303, 3.2, -4.485, -3.55);
  wallsReport = { removed, wall03: { t: w03.translation, s: w03.scale } };
  writeGlb(WALLS_GLB, gltf, bin);
}

// 2. Door 03 (RIGHT doorway z=[-4.485, -3.60]): exact matching frame height 0..2.305 m, header 2.195..2.305 m, OPEN 90° inward
{
  const { gltf, bin } = readGlb(DOOR_03_GLB);
  const jR = gltf.nodes.find((n) => n.name === 'Expanded doctor door jamb.002');
  const jL = gltf.nodes.find((n) => n.name === 'Expanded doctor door jamb.004');
  const hdr = gltf.nodes.find((n) => n.name === 'Expanded doctor door header.001');
  const hinge = gltf.nodes.find((n) => n.name === 'Expanded door hinge 03');
  fitJamb(jR, gltf, -3.6325, 2.305);
  fitJamb(jL, gltf, -4.4525, 2.305);
  fitHeader(hdr, gltf, -4.485, -3.6, 2.195, 2.305);
  hinge.translation = [7.745, 0, -3.6325];
  hinge.scale = [1, 1, 1];
  hinge.rotation = [0, 0, 0, 1]; // 90 deg inward parallel to right wall (+X)
  writeGlb(DOOR_03_GLB, gltf, bin);
}

// 3. Door 04 (LEFT doorway z=[-6.0, -5.1]): exact symmetric jambs at -6.00 & -5.10, header 2.195..2.305 m, CLOSED 0°
{
  const { gltf, bin } = readGlb(DOOR_04_GLB);
  const jR = gltf.nodes.find((n) => n.name === 'Expanded doctor door jamb.003');
  const jL = gltf.nodes.find((n) => n.name === 'Expanded doctor door jamb.005');
  const hdr = gltf.nodes.find((n) => n.name === 'Expanded doctor door header.002');
  const hinge = gltf.nodes.find((n) => n.name === 'Expanded door hinge 04');
  fitJamb(jR, gltf, -5.1, 2.305);
  fitJamb(jL, gltf, -6.0, 2.305);
  fitHeader(hdr, gltf, -6.045, -5.055, 2.195, 2.305);
  hinge.translation = [7.745, 0, -5.1];
  hinge.scale = [1, 1, 1];
  hinge.rotation = [0, 0.7071068, 0, 0.7071068]; // 0 deg closed flush inside frame
  writeGlb(DOOR_04_GLB, gltf, bin);
}

const tWalls = touchAsset('construction_walls');
const tDoor03 = touchAsset('door_room_03');
const tDoor04 = touchAsset('door_room_04');
const validation = validateScene();

console.log(JSON.stringify({ wallsReport, tWalls, tDoor03, tDoor04, validation }, null, 2));

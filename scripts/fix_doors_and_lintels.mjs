import fs from 'node:fs';
import path from 'node:path';

const GLB_PATH = path.resolve('models/Royal Bloom Hospital - Studio.glb');
const POLICY_PATH = path.resolve('blender/door_policy.json');

function pad4(buf, byteVal = 0) {
  const rem = buf.length % 4;
  if (rem === 0) return buf;
  return Buffer.concat([buf, Buffer.alloc(4 - rem, byteVal)]);
}

function computeRightHandInwardDoorYawDeg(inwardDir, openAngleDeg) {
  const [fx, , fz] = inwardDir;
  // Viewer right vector (outside looking in, glTF Y-up): R = F x UP = (-fz, 0, fx)
  const rx = -fz;
  const rz = fx;
  const a = (openAngleDeg * Math.PI) / 180;
  // Closed door leaf extends from right jamb toward left jamb (-R); inward swing adds +F
  const leafX = -rx * Math.cos(a) + fx * Math.sin(a);
  const leafZ = -rz * Math.cos(a) + fz * Math.sin(a);
  return (Math.atan2(-leafZ, leafX) * 180) / Math.PI;
}

function yawToQuat(yawDeg) {
  const half = ((yawDeg * Math.PI) / 180) * 0.5;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

/**
 * Generates watertight unit-centered 24-vertex box geometry matching glTF right-handed winding
 * with world-meter planar UVs so plaster/paint textures never stretch.
 */
function buildBoxGeometry(sx, sy, sz) {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const faces = [
    // +Z front
    { n: [0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]], uv: [[0, 0], [sx, 0], [sx, sy], [0, sy]] },
    // -Z back
    { n: [0, 0, -1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]], uv: [[0, 0], [sx, 0], [sx, sy], [0, sy]] },
    // +X right
    { n: [1, 0, 0], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]], uv: [[0, 0], [sz, 0], [sz, sy], [0, sy]] },
    // -X left
    { n: [-1, 0, 0], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]], uv: [[0, 0], [sz, 0], [sz, sy], [0, sy]] },
    // +Y top
    { n: [0, 1, 0], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]], uv: [[0, 0], [sx, 0], [sx, sz], [0, sz]] },
    // -Y bottom
    { n: [0, -1, 0], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]], uv: [[0, 0], [sx, 0], [sx, sz], [0, sz]] },
  ];

  const positions = new Float32Array(24 * 3);
  const normals = new Float32Array(24 * 3);
  const uvs = new Float32Array(24 * 2);
  const indices = new Uint16Array(36);

  let vi = 0;
  let ii = 0;
  for (const f of faces) {
    const base = vi;
    for (let k = 0; k < 4; k++) {
      positions[vi * 3 + 0] = f.v[k][0];
      positions[vi * 3 + 1] = f.v[k][1];
      positions[vi * 3 + 2] = f.v[k][2];
      normals[vi * 3 + 0] = f.n[0];
      normals[vi * 3 + 1] = f.n[1];
      normals[vi * 3 + 2] = f.n[2];
      uvs[vi * 2 + 0] = f.uv[k][0];
      uvs[vi * 2 + 1] = f.uv[k][1];
      vi++;
    }
    indices[ii++] = base + 0;
    indices[ii++] = base + 1;
    indices[ii++] = base + 2;
    indices[ii++] = base + 0;
    indices[ii++] = base + 2;
    indices[ii++] = base + 3;
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    min: [-hx, -hy, -hz],
    max: [hx, hy, hz],
  };
}

function appendBytes(binChunks, currentLenRef, typedArray) {
  const raw = Buffer.from(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
  const padded = pad4(raw, 0);
  const offset = currentLenRef.value;
  binChunks.push(padded);
  currentLenRef.value += padded.length;
  return { byteOffset: offset, byteLength: raw.length };
}

function main() {
  const policy = JSON.parse(fs.readFileSync(POLICY_PATH, 'utf8'));
  const glbBuf = fs.readFileSync(GLB_PATH);

  const magic = glbBuf.readUInt32LE(0);
  const version = glbBuf.readUInt32LE(4);
  if (magic !== 0x46546c67 || version !== 2) {
    throw new Error('Invalid GLB v2 header');
  }

  const jsonChunkLen = glbBuf.readUInt32LE(12);
  const jsonChunkType = glbBuf.readUInt32LE(16);
  if (jsonChunkType !== 0x4e4f534a) {
    throw new Error('First GLB chunk is not JSON');
  }
  const gltf = JSON.parse(glbBuf.subarray(20, 20 + jsonChunkLen).toString('utf8'));

  const binHeaderOffset = 20 + jsonChunkLen;
  const binChunkLen = glbBuf.readUInt32LE(binHeaderOffset);
  const binChunkType = glbBuf.readUInt32LE(binHeaderOffset + 4);
  if (binChunkType !== 0x004e4942) {
    throw new Error('Second GLB chunk is not BIN');
  }
  const origBin = glbBuf.subarray(binHeaderOffset + 8, binHeaderOffset + 8 + binChunkLen);

  // 1. Update all 10 room door hinge nodes directly inside the GLB binary
  const openDeg = Number(policy.default_preview_open_angle_deg ?? 18);
  const updatedDoors = [];
  for (const [doorName, spec] of Object.entries(policy.room_doors)) {
    const node = gltf.nodes.find((n) => n.name === doorName);
    if (!node) {
      throw new Error(`Missing door hinge node in GLB: ${doorName}`);
    }
    const yawDeg = computeRightHandInwardDoorYawDeg(spec.inward_dir_gltf, openDeg);
    const full90Deg = computeRightHandInwardDoorYawDeg(spec.inward_dir_gltf, 90);
    node.translation = spec.right_jamb_gltf.map((v) => +Number(v).toFixed(6));
    node.scale = [1, 1, 1];
    node.rotation = yawToQuat(yawDeg).map((v) => +v.toFixed(7));
    updatedDoors.push({ doorName, pos: node.translation, yawDeg: +yawDeg.toFixed(2), full90Deg: +full90Deg.toFixed(2) });
  }

  // 2. Append missing wall-above-door-frame lintel geometry for every room doorway (idempotent)
  const binChunks = [pad4(origBin, 0)];
  const binLenRef = { value: binChunks[0].length };
  const mainScene = gltf.scenes[gltf.scene ?? 0];
  if (!mainScene.nodes) mainScene.nodes = [];

  const createdWalls = [];
  const updatedWalls = [];

  for (const [, spec] of Object.entries(policy.room_doors)) {
    const hw = spec.header_wall_gltf;
    if (!hw) continue;
    const matIdx = gltf.materials.findIndex((m) => m.name === hw.material_name);
    if (matIdx < 0) {
      throw new Error(`Material not found in GLB: ${hw.material_name}`);
    }

    const sx = +(hw.max[0] - hw.min[0]).toFixed(6);
    const sy = +(hw.max[1] - hw.min[1]).toFixed(6);
    const sz = +(hw.max[2] - hw.min[2]).toFixed(6);
    const cx = +((hw.min[0] + hw.max[0]) * 0.5).toFixed(6);
    const cy = +((hw.min[1] + hw.max[1]) * 0.5).toFixed(6);
    const cz = +((hw.min[2] + hw.max[2]) * 0.5).toFixed(6);

    const existingIdx = gltf.nodes.findIndex((n) => n.name === hw.name);
    if (existingIdx >= 0) {
      // Idempotent refresh: update transform & mesh in place
      const existingNode = gltf.nodes[existingIdx];
      existingNode.translation = [cx, cy, cz];
      existingNode.rotation = [0, 0, 0, 1];
      existingNode.scale = [1, 1, 1];
      updatedWalls.push(hw.name);
      continue;
    }

    const geo = buildBoxGeometry(sx, sy, sz);

    const posSlice = appendBytes(binChunks, binLenRef, geo.positions);
    const normSlice = appendBytes(binChunks, binLenRef, geo.normals);
    const uvSlice = appendBytes(binChunks, binLenRef, geo.uvs);
    const idxSlice = appendBytes(binChunks, binLenRef, geo.indices);

    const bvPos = gltf.bufferViews.length;
    gltf.bufferViews.push({ buffer: 0, byteOffset: posSlice.byteOffset, byteLength: posSlice.byteLength, target: 34962 });
    const bvNorm = gltf.bufferViews.length;
    gltf.bufferViews.push({ buffer: 0, byteOffset: normSlice.byteOffset, byteLength: normSlice.byteLength, target: 34962 });
    const bvUv = gltf.bufferViews.length;
    gltf.bufferViews.push({ buffer: 0, byteOffset: uvSlice.byteOffset, byteLength: uvSlice.byteLength, target: 34962 });
    const bvIdx = gltf.bufferViews.length;
    gltf.bufferViews.push({ buffer: 0, byteOffset: idxSlice.byteOffset, byteLength: idxSlice.byteLength, target: 34963 });

    const accPos = gltf.accessors.length;
    gltf.accessors.push({
      bufferView: bvPos,
      componentType: 5126, // FLOAT
      count: 24,
      type: 'VEC3',
      min: geo.min,
      max: geo.max,
    });
    const accNorm = gltf.accessors.length;
    gltf.accessors.push({
      bufferView: bvNorm,
      componentType: 5126,
      count: 24,
      type: 'VEC3',
      min: [-1, -1, -1],
      max: [1, 1, 1],
    });
    const accUv = gltf.accessors.length;
    gltf.accessors.push({
      bufferView: bvUv,
      componentType: 5126,
      count: 24,
      type: 'VEC2',
      min: [0, 0],
      max: [Math.max(sx, sz), Math.max(sy, sz)],
    });
    const accIdx = gltf.accessors.length;
    gltf.accessors.push({
      bufferView: bvIdx,
      componentType: 5123, // UNSIGNED_SHORT
      count: 36,
      type: 'SCALAR',
      min: [0],
      max: [23],
    });

    const meshIdx = gltf.meshes.length;
    gltf.meshes.push({
      name: hw.name,
      primitives: [
        {
          attributes: {
            POSITION: accPos,
            NORMAL: accNorm,
            TEXCOORD_0: accUv,
          },
          indices: accIdx,
          material: matIdx,
          mode: 4,
        },
      ],
    });

    const nodeIdx = gltf.nodes.length;
    gltf.nodes.push({
      name: hw.name,
      mesh: meshIdx,
      translation: [cx, cy, cz],
    });
    mainScene.nodes.push(nodeIdx);
    createdWalls.push({ name: hw.name, center: [cx, cy, cz], size: [sx, sy, sz], matIdx });
  }

  const finalBin = Buffer.concat(binChunks);
  gltf.buffers[0].byteLength = finalBin.length;

  const jsonBuf = pad4(Buffer.from(JSON.stringify(gltf), 'utf8'), 0x20);
  const totalLen = 12 + 8 + jsonBuf.length + 8 + finalBin.length;

  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546c67, 0); // glTF
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // JSON
  jsonBuf.copy(out, 20);
  const binHdrOff = 20 + jsonBuf.length;
  out.writeUInt32LE(finalBin.length, binHdrOff);
  out.writeUInt32LE(0x004e4942, binHdrOff + 4); // BIN
  finalBin.copy(out, binHdrOff + 8);

  const tmpPath = `${GLB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, out);
  fs.renameSync(tmpPath, GLB_PATH);

  console.log(JSON.stringify({
    glb_bytes: out.length,
    updated_doors: updatedDoors,
    created_header_walls: createdWalls,
    refreshed_header_walls: updatedWalls,
  }, null, 2));
}

main();

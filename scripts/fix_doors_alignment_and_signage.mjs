import fs from 'node:fs';
import path from 'node:path';

const GLB_PATH = path.resolve('models/Royal Bloom Hospital - Studio.glb');
const POLICY_PATH = path.resolve('blender/door_policy.json');
const SIGN_DIR = path.resolve('.sign_tmp');

function pad4(buf, byteVal = 0) {
  const rem = buf.length % 4;
  if (rem === 0) return buf;
  return Buffer.concat([buf, Buffer.alloc(4 - rem, byteVal)]);
}

function appendBytes(binChunks, lenRef, dataBuf) {
  const raw = Buffer.isBuffer(dataBuf)
    ? dataBuf
    : Buffer.from(dataBuf.buffer, dataBuf.byteOffset, dataBuf.byteLength);
  const padded = pad4(raw, 0);
  const offset = lenRef.value;
  binChunks.push(padded);
  lenRef.value += padded.length;
  return { byteOffset: offset, byteLength: raw.length };
}

function buildBoxGeometry(sx, sy, sz, unitFaceUv = false) {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const u = (w) => (unitFaceUv ? 1 : w);
  // UV top-left (0,0) matches PNG image orientation in glTF (+Y up)
  const faces = [
    // +Z front (signage face when normal is +Z)
    { n: [0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]], uv: [[0, 1], [u(sx), 1], [u(sx), 0], [0, 0]] },
    // -Z back
    { n: [0, 0, -1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]], uv: [[0, 1], [u(sx), 1], [u(sx), 0], [0, 0]] },
    // +X right
    { n: [1, 0, 0], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]], uv: [[0, 1], [u(sz), 1], [u(sz), 0], [0, 0]] },
    // -X left
    { n: [-1, 0, 0], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]], uv: [[0, 1], [u(sz), 1], [u(sz), 0], [0, 0]] },
    // +Y top
    { n: [0, 1, 0], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]], uv: [[0, 1], [u(sx), 1], [u(sx), 0], [0, 0]] },
    // -Y bottom
    { n: [0, -1, 0], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]], uv: [[0, 1], [u(sx), 1], [u(sx), 0], [0, 0]] },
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
  return { positions, normals, uvs, indices, min: [-hx, -hy, -hz], max: [hx, hy, hz] };
}

function addBoxMesh(gltf, binChunks, lenRef, name, sx, sy, sz, matIdx, unitFaceUv = false) {
  const geo = buildBoxGeometry(sx, sy, sz, unitFaceUv);
  const posS = appendBytes(binChunks, lenRef, geo.positions);
  const nrmS = appendBytes(binChunks, lenRef, geo.normals);
  const uvS = appendBytes(binChunks, lenRef, geo.uvs);
  const idxS = appendBytes(binChunks, lenRef, geo.indices);

  const bvPos = gltf.bufferViews.length;
  gltf.bufferViews.push({ buffer: 0, byteOffset: posS.byteOffset, byteLength: posS.byteLength, target: 34962 });
  const bvNrm = gltf.bufferViews.length;
  gltf.bufferViews.push({ buffer: 0, byteOffset: nrmS.byteOffset, byteLength: nrmS.byteLength, target: 34962 });
  const bvUv = gltf.bufferViews.length;
  gltf.bufferViews.push({ buffer: 0, byteOffset: uvS.byteOffset, byteLength: uvS.byteLength, target: 34962 });
  const bvIdx = gltf.bufferViews.length;
  gltf.bufferViews.push({ buffer: 0, byteOffset: idxS.byteOffset, byteLength: idxS.byteLength, target: 34963 });

  const accPos = gltf.accessors.length;
  gltf.accessors.push({ bufferView: bvPos, componentType: 5126, count: 24, type: 'VEC3', min: geo.min, max: geo.max });
  const accNrm = gltf.accessors.length;
  gltf.accessors.push({ bufferView: bvNrm, componentType: 5126, count: 24, type: 'VEC3', min: [-1, -1, -1], max: [1, 1, 1] });
  const accUv = gltf.accessors.length;
  gltf.accessors.push({ bufferView: bvUv, componentType: 5126, count: 24, type: 'VEC2', min: [0, 0], max: unitFaceUv ? [1, 1] : [Math.max(sx, sz), Math.max(sy, sz)] });
  const accIdx = gltf.accessors.length;
  gltf.accessors.push({ bufferView: bvIdx, componentType: 5123, count: 36, type: 'SCALAR', min: [0], max: [23] });

  const meshIdx = gltf.meshes.length;
  gltf.meshes.push({
    name,
    primitives: [{
      attributes: { POSITION: accPos, NORMAL: accNrm, TEXCOORD_0: accUv },
      indices: accIdx,
      material: matIdx,
      mode: 4,
    }],
  });
  return meshIdx;
}

function normalToQuat(normal) {
  const [nx, , nz] = normal;
  // Default box front face faces +Z; yaw rotates +Z to (sin(y), 0, cos(y))
  const yaw = Math.atan2(nx, nz);
  return [0, Math.sin(yaw * 0.5), 0, Math.cos(yaw * 0.5)];
}

function main() {
  const policy = JSON.parse(fs.readFileSync(POLICY_PATH, 'utf8'));
  const glbBuf = fs.readFileSync(GLB_PATH);

  const jsonChunkLen = glbBuf.readUInt32LE(12);
  const gltf = JSON.parse(glbBuf.subarray(20, 20 + jsonChunkLen).toString('utf8'));
  const binHeaderOffset = 20 + jsonChunkLen;
  const binChunkLen = glbBuf.readUInt32LE(binHeaderOffset);
  const origBin = glbBuf.subarray(binHeaderOffset + 8, binHeaderOffset + 8 + binChunkLen);

  const binChunks = [pad4(origBin, 0)];
  const lenRef = { value: binChunks[0].length };
  const mainScene = gltf.scenes[gltf.scene ?? 0];

  // =========================================================================
  // 1. DOOR LEAF HEIGHT & FRAME ALIGNMENT (all 10 room doors)
  // =========================================================================
  const botClear = Number(policy.door_leaf_alignment_rule?.bottom_clearance_m ?? 0.006);
  const topClear = Number(policy.door_leaf_alignment_rule?.top_clearance_m ?? 0.004);
  const alignedDoors = [];

  for (const [doorName, spec] of Object.entries(policy.room_doors)) {
    const parent = gltf.nodes.find((n) => n.name === doorName);
    if (!parent || !Array.isArray(parent.children)) continue;
    const headerBottom = Number(spec.frame_header_underside_y_m ?? 2.195);
    const leafTop = headerBottom - topClear;
    const leafHeight = leafTop - botClear;
    const leafCenterY = (botClear + leafTop) * 0.5;

    for (const ci of parent.children) {
      const child = gltf.nodes[ci];
      if (!child) continue;
      const cn = child.name || '';
      if (/^Door solid stile(\.\d+)?$/i.test(cn)) {
        // Original stile spans y = 0..2.10 (height 2.10)
        child.translation[1] = +leafCenterY.toFixed(5);
        child.scale = [1, +(leafHeight / 2.1).toFixed(6), 1];
      } else if (/^Upper solid panel(\.\d+)?$/i.test(cn)) {
        // Original upper panel spans y = 1.75..2.10 (height 0.35)
        const newBot = 1.75;
        const newH = leafTop - newBot;
        child.translation[1] = +((newBot + leafTop) * 0.5).toFixed(5);
        child.scale = [1, +(newH / 0.35).toFixed(6), 1];
      } else if (/^Expanded solid door leaf(\.\d+)?$/i.test(cn)) {
        // Original leaf spans y = 0..2.10 (height 2.10)
        child.translation[1] = +leafCenterY.toFixed(5);
        child.scale = [1, +(leafHeight / 2.1).toFixed(6), 1];
      }
    }
    alignedDoors.push({ doorName, headerBottom, leafBottom: botClear, leafTop: +leafTop.toFixed(4) });
  }

  // =========================================================================
  // 2. TRIM / SKIRTING TERMINATION AT DOOR FRAME BOUNDARIES
  // =========================================================================
  const trimmedNodes = [];
  for (const tRule of policy.trim_and_skirting_termination_rule?.trimmed_nodes || []) {
    const node = gltf.nodes.find((n) => n.name === tRule.name);
    if (!node || node.mesh === undefined) continue;
    const origPrim = gltf.meshes[node.mesh]?.primitives?.[0];
    const matIdx = origPrim?.material ?? 0;
    const mn = tRule.new_min;
    const mx = tRule.new_max;
    const sx = +(mx[0] - mn[0]).toFixed(5);
    const sy = +(mx[1] - mn[1]).toFixed(5);
    const sz = +(mx[2] - mn[2]).toFixed(5);
    const cx = +((mn[0] + mx[0]) * 0.5).toFixed(5);
    const cy = +((mn[1] + mx[1]) * 0.5).toFixed(5);
    const cz = +((mn[2] + mx[2]) * 0.5).toFixed(5);

    const newMeshIdx = addBoxMesh(gltf, binChunks, lenRef, `${tRule.name} (trimmed)`, sx, sy, sz, matIdx, false);
    node.mesh = newMeshIdx;
    node.translation = [cx, cy, cz];
    node.rotation = [0, 0, 0, 1];
    node.scale = [1, 1, 1];
    trimmedNodes.push({ name: tRule.name, center: [cx, cy, cz], size: [sx, sy, sz], matIdx });
  }

  // =========================================================================
  // 3. CONSULTATION ROOM DOCTOR NAME & ROOM NUMBER SIGNAGE (ALL 8 ROOMS)
  // =========================================================================
  const [bw, bh, bd] = policy.consultation_signage_rule?.board_size_m || [0.36, 0.16, 0.016];
  const boards = policy.consultation_signage_rule?.boards || [];
  const createdSigns = [];

  if (!gltf.images) gltf.images = [];
  if (!gltf.textures) gltf.textures = [];
  if (!gltf.samplers) gltf.samplers = [];

  const samplerIdx = gltf.samplers.length;
  gltf.samplers.push({
    magFilter: 9729, // LINEAR
    minFilter: 9987, // LINEAR_MIPMAP_LINEAR
    wrapS: 33071,    // CLAMP_TO_EDGE
    wrapT: 33071,    // CLAMP_TO_EDGE
  });

  // Shared anodized bronze/champagne backing plate material
  const frameMatIdx = gltf.materials.length;
  gltf.materials.push({
    name: 'Consultation signage anodized bronze frame',
    pbrMetallicRoughness: {
      baseColorFactor: [0.46, 0.37, 0.25, 1.0],
      metallicFactor: 0.68,
      roughnessFactor: 0.34,
    },
  });
  const backingMeshIdx = addBoxMesh(gltf, binChunks, lenRef, 'Consultation signage backing plate', bw + 0.012, bh + 0.012, bd * 0.72, frameMatIdx, false);

  for (const b of boards) {
    const existingIdx = gltf.nodes.findIndex((n) => n.name === b.name);
    if (existingIdx >= 0) {
      createdSigns.push({ name: b.name, status: 'already_present' });
      continue;
    }

    const pngPath = path.join(SIGN_DIR, `sign_${b.room}.png`);
    const pngBuf = fs.readFileSync(pngPath);
    const imgSlice = appendBytes(binChunks, lenRef, pngBuf);
    const bvImg = gltf.bufferViews.length;
    gltf.bufferViews.push({ buffer: 0, byteOffset: imgSlice.byteOffset, byteLength: imgSlice.byteLength });
    const imgIdx = gltf.images.length;
    gltf.images.push({ name: `consultation_sign_${b.room}`, bufferView: bvImg, mimeType: 'image/png' });
    const texIdx = gltf.textures.length;
    gltf.textures.push({ sampler: samplerIdx, source: imgIdx });

    const faceMatIdx = gltf.materials.length;
    gltf.materials.push({
      name: `Consultation signage face Room ${b.room}`,
      pbrMetallicRoughness: {
        baseColorTexture: { index: texIdx },
        metallicFactor: 0.08,
        roughnessFactor: 0.48,
      },
    });

    const faceMeshIdx = addBoxMesh(gltf, binChunks, lenRef, `${b.name} Face`, bw, bh, bd * 0.45, faceMatIdx, true);

    const backingNodeIdx = gltf.nodes.length;
    gltf.nodes.push({
      name: `${b.name} Frame`,
      mesh: backingMeshIdx,
      translation: [0, 0, -bd * 0.14],
    });
    const faceNodeIdx = gltf.nodes.length;
    gltf.nodes.push({
      name: `${b.name} Face`,
      mesh: faceMeshIdx,
      translation: [0, 0, bd * 0.24],
    });

    const parentNodeIdx = gltf.nodes.length;
    gltf.nodes.push({
      name: b.name,
      translation: b.center,
      rotation: normalToQuat(b.normal).map((v) => +v.toFixed(7)),
      children: [backingNodeIdx, faceNodeIdx],
    });
    mainScene.nodes.push(parentNodeIdx);
    createdSigns.push({ name: b.name, side: b.side, center: b.center, normal: b.normal });
  }

  const finalBin = Buffer.concat(binChunks);
  gltf.buffers[0].byteLength = finalBin.length;
  const jsonBuf = pad4(Buffer.from(JSON.stringify(gltf), 'utf8'), 0x20);
  const totalLen = 12 + 8 + jsonBuf.length + 8 + finalBin.length;

  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBuf.copy(out, 20);
  const binHdrOff = 20 + jsonBuf.length;
  out.writeUInt32LE(finalBin.length, binHdrOff);
  out.writeUInt32LE(0x004e4942, binHdrOff + 4);
  finalBin.copy(out, binHdrOff + 8);

  const tmpPath = `${GLB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, out);
  fs.renameSync(tmpPath, GLB_PATH);

  console.log(JSON.stringify({
    glb_bytes: out.length,
    aligned_doors: alignedDoors,
    trimmed_nodes: trimmedNodes,
    created_signs: createdSigns,
  }, null, 2));
}

main();

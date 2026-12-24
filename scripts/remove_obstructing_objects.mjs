import fs from 'node:fs';
import path from 'node:path';

const GLB_PATH = path.resolve('models/Royal Bloom Hospital - Studio.glb');
const POLICY_PATH = path.resolve('blender/removed_assets_policy.json');

function pad4(buf, byteVal = 0) {
  const rem = buf.length % 4;
  if (rem === 0) return buf;
  return Buffer.concat([buf, Buffer.alloc(4 - rem, byteVal)]);
}

function normalizeName(raw) {
  return (raw || '').replace(/\.\d+$/, '').trim().toLowerCase();
}

function main() {
  const policy = JSON.parse(fs.readFileSync(POLICY_PATH, 'utf8'));
  const bannedSet = new Set();
  for (const grp of policy.removed_object_groups || []) {
    for (const prefix of grp.name_prefixes || []) {
      bannedSet.add(normalizeName(prefix));
    }
  }

  const glbBuf = fs.readFileSync(GLB_PATH);
  const magic = glbBuf.readUInt32LE(0);
  const version = glbBuf.readUInt32LE(4);
  if (magic !== 0x46546c67 || version !== 2) {
    throw new Error('Invalid GLB v2 header');
  }

  const jsonChunkLen = glbBuf.readUInt32LE(12);
  const gltf = JSON.parse(glbBuf.subarray(20, 20 + jsonChunkLen).toString('utf8'));
  const binHeaderOffset = 20 + jsonChunkLen;
  const binChunkLen = glbBuf.readUInt32LE(binHeaderOffset);
  const binBuf = glbBuf.subarray(binHeaderOffset + 8, binHeaderOffset + 8 + binChunkLen);

  // 1. Identify all nodes matching banned names (+ any descendants just in case)
  const removedNodes = new Set();
  const countsByGroup = {};
  gltf.nodes.forEach((node, idx) => {
    const norm = normalizeName(node.name);
    if (bannedSet.has(norm)) {
      removedNodes.add(idx);
      const label = (node.name || '').replace(/\.\d+$/, '').trim();
      countsByGroup[label] = (countsByGroup[label] || 0) + 1;
    }
  });

  // Also include any children owned solely by removed nodes
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const idx of [...removedNodes]) {
      const children = gltf.nodes[idx]?.children || [];
      for (const c of children) {
        if (!removedNodes.has(c)) {
          removedNodes.add(c);
          expanded = true;
        }
      }
    }
  }

  if (removedNodes.size === 0) {
    console.log(JSON.stringify({ status: 'already_clean', removed_nodes: 0, removed_meshes: 0 }, null, 2));
    return;
  }

  // 2. Compact nodes array and remap all references (scenes, children, skins, animations)
  const oldToNewNode = new Int32Array(gltf.nodes.length).fill(-1);
  const newNodes = [];
  for (let i = 0; i < gltf.nodes.length; i++) {
    if (removedNodes.has(i)) continue;
    oldToNewNode[i] = newNodes.length;
    newNodes.push(gltf.nodes[i]);
  }
  for (const node of newNodes) {
    if (Array.isArray(node.children)) {
      const remapped = node.children.map((c) => oldToNewNode[c]).filter((c) => c >= 0);
      if (remapped.length > 0) node.children = remapped;
      else delete node.children;
    }
  }
  if (Array.isArray(gltf.scenes)) {
    for (const scene of gltf.scenes) {
      if (Array.isArray(scene.nodes)) {
        scene.nodes = scene.nodes.map((n) => oldToNewNode[n]).filter((n) => n >= 0);
      }
    }
  }
  if (Array.isArray(gltf.skins)) {
    for (const skin of gltf.skins) {
      if (typeof skin.skeleton === 'number') {
        const mapped = oldToNewNode[skin.skeleton];
        if (mapped >= 0) skin.skeleton = mapped;
        else delete skin.skeleton;
      }
      if (Array.isArray(skin.joints)) {
        skin.joints = skin.joints.map((j) => oldToNewNode[j]).filter((j) => j >= 0);
      }
    }
  }
  if (Array.isArray(gltf.animations)) {
    for (const anim of gltf.animations) {
      if (Array.isArray(anim.channels)) {
        anim.channels = anim.channels.filter((ch) => {
          const oldTarget = ch.target?.node;
          if (typeof oldTarget !== 'number') return true;
          const mapped = oldToNewNode[oldTarget];
          if (mapped < 0) return false;
          ch.target.node = mapped;
          return true;
        });
      }
    }
  }
  gltf.nodes = newNodes;

  // 3. Remove unreferenced meshes whose mesh entries belonged exclusively to deleted nodes
  const usedMeshes = new Set();
  for (const node of gltf.nodes) {
    if (typeof node.mesh === 'number') usedMeshes.add(node.mesh);
  }
  const origMeshCount = (gltf.meshes || []).length;
  const oldToNewMesh = new Int32Array(origMeshCount).fill(-1);
  const newMeshes = [];
  for (let i = 0; i < origMeshCount; i++) {
    if (!usedMeshes.has(i)) continue;
    oldToNewMesh[i] = newMeshes.length;
    newMeshes.push(gltf.meshes[i]);
  }
  for (const node of gltf.nodes) {
    if (typeof node.mesh === 'number') {
      node.mesh = oldToNewMesh[node.mesh];
    }
  }
  gltf.meshes = newMeshes;

  const finalBin = pad4(binBuf, 0);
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
    status: 'removed',
    removed_nodes: removedNodes.size,
    removed_meshes: origMeshCount - newMeshes.length,
    remaining_nodes: gltf.nodes.length,
    remaining_meshes: gltf.meshes.length,
    glb_bytes: out.length,
    counts_by_group: countsByGroup,
  }, null, 2));
}

main();

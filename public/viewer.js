import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

const SCENE_MANIFEST_URL = '/models/scene.json';
const MODELS_BASE_URL = '/models/';
const DRACO_DECODER_PATH = '/vendor/draco/';

// Reusable math helpers outside the render loop (zero per-frame GC)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vForward = new THREE.Vector3();
const _vRight = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _pointer = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();
const _boxTmp = new THREE.Box3();
const _centerTmp = new THREE.Vector3();

// Architectural camera presets: 1.60m human eye height with level horizon (straight verticals)
const CAMERA_PRESETS = {
  lobby: {
    label: 'Lobby',
    pos: [3.85, 1.6, -14.35],
    target: [2.25, 1.6, -7.8],
    lensMm: 24,
    hideCeiling: false,
  },
  baffles: {
    label: 'Ceiling View',
    pos: [3.85, 1.6, -16.45],
    target: [3.85, 4.35, -11.35],
    lensMm: 24,
    hideCeiling: false,
  },
  reception: {
    label: 'Reception',
    pos: [1.68, 1.6, -10.85],
    target: [1.68, 1.6, -6.5],
    lensMm: 28,
    hideCeiling: false,
  },
  entrance: {
    label: 'Entrance',
    pos: [3.85, 1.6, -24.2],
    target: [3.85, 1.6, -15.5],
    lensMm: 24,
    hideCeiling: false,
  },
  consults: {
    label: 'Consults',
    pos: [3.85, 1.6, -6.2],
    target: [3.85, 1.6, -1.2],
    lensMm: 28,
    hideCeiling: false,
  },
  eastWing: {
    label: 'East Wing',
    pos: [1.9, 1.6, -9.75],
    target: [-3.2, 1.6, -9.75],
    lensMm: 26,
    hideCeiling: false,
  },
  westWing: {
    label: 'West Wing',
    pos: [5.75, 1.6, -9.75],
    target: [10.6, 1.6, -9.75],
    lensMm: 26,
    hideCeiling: false,
  },
  floorplan: {
    label: 'Floorplan',
    pos: [3.85, 22.5, -18.5],
    target: [3.85, 0.4, -8.5],
    lensMm: 28,
    hideCeiling: true,
  },
};

// Reference-matched neutral-white hospital illumination: existing ceiling LED panels
// act as the main soft 4100K–4200K light sources, paired with gentle indirect bounce
// so ceilings stay clearly neutral white, furniture has soft grounded contact shadows,
// and walls/floors preserve crisp detail without strong color casts or overexposure.
const LIGHTING_PRESETS = {
  studio: {
    bg: 0xdadfe4,
    skyTop: 0xa1b4c6,
    skyHorizon: 0xe8ecef,
    fog: 0xdfe4e9,
    fogNear: 52,
    fogFar: 160,
    exposureEv: -0.30,
    hemiSky: 0xfffaf2, // Neutral-white 4000K skylight
    hemiGround: 0xe8e4dc, // Soft warm-ivory floor bounce keeps white ceilings bright
    hemiIntensity: 0.78,
    keyColor: 0xfff9f0, // 4000K natural daylight
    keyIntensity: 0.90,
    keyPos: [12, 14, -26],
    fillColor: 0xf4f2ee,
    fillIntensity: 0.24,
    fillPos: [-14, 10, -10],
    rimColor: 0xf7f3ec,
    rimIntensity: 0.16,
    rimPos: [4, 8, 10],
    envIntensity: 0.52,
    practicalScale: 1.0,
    areaScale: 1.0,
    windowScale: 0.85,
    practicalColor: 0xfff9f0,
  },
  warm: {
    bg: 0x9ba8b8,
    skyTop: 0x3b4e66,
    skyHorizon: 0xb7a796,
    fog: 0xb6aea4,
    fogNear: 42,
    fogFar: 130,
    exposureEv: -0.45,
    hemiSky: 0xd2c7ba,
    hemiGround: 0xcbc2b5,
    hemiIntensity: 0.58,
    keyColor: 0xffddb5,
    keyIntensity: 0.82,
    keyPos: [14, 10, -26],
    fillColor: 0xb6c3d1,
    fillIntensity: 0.20,
    fillPos: [-12, 9, -8],
    rimColor: 0xffcf99,
    rimIntensity: 0.20,
    rimPos: [4, 7, 8],
    envIntensity: 0.45,
    practicalScale: 1.12,
    areaScale: 1.05,
    windowScale: 0.40,
    practicalColor: 0xffd8a8,
  },
  bright: {
    bg: 0xe2e7ec,
    skyTop: 0x8fb0cf,
    skyHorizon: 0xedf1f5,
    fog: 0xe5eaee,
    fogNear: 56,
    fogFar: 165,
    exposureEv: -0.05,
    hemiSky: 0xf7f9fc,
    hemiGround: 0xeeece7,
    hemiIntensity: 0.92,
    keyColor: 0xffffff,
    keyIntensity: 1.15,
    keyPos: [10, 16, -26],
    fillColor: 0xeef3f8,
    fillIntensity: 0.32,
    fillPos: [-14, 12, 6],
    rimColor: 0xfafaf8,
    rimIntensity: 0.22,
    rimPos: [4, 9, -24],
    envIntensity: 0.62,
    practicalScale: 1.02,
    areaScale: 0.96,
    windowScale: 1.05,
    practicalColor: 0xfbfdff,
  },
};

function evToExposure(ev) {
  return Math.pow(2, ev);
}

// Compute vertical FOV matching a 36mm full-frame lens at current viewport aspect
function lensToVerticalFov(lensMm, aspect) {
  const safeAspect = Math.max(aspect, 0.5);
  const hFovRad = 2 * Math.atan(36 / (2 * lensMm));
  const vFovRad = 2 * Math.atan(Math.tan(hFovRad / 2) / safeAspect);
  return THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(vFovRad), 28, 72);
}

// Procedural grayscale canvas roughness maps (zero external files, linear data space)
function createNoiseRoughnessMap(size, minVal, maxVal, stretchX = 1, stretchY = 1) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const low = Math.round(THREE.MathUtils.clamp(minVal, 0, 1) * 255);
  const span = Math.round(THREE.MathUtils.clamp(maxVal - minVal, 0.01, 1) * 255);

  // Deterministic pseudo-random field with optional directional brush/grain stretch
  const hash = (x, y) => {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return n - Math.floor(n);
  };

  for (let y = 0; y < size; y++) {
    const sy = Math.floor(y / stretchY);
    for (let x = 0; x < size; x++) {
      const sx = Math.floor(x / stretchX);
      const n1 = hash(sx, sy);
      const n2 = hash(Math.floor(sx * 0.5), Math.floor(sy * 0.5));
      const v = Math.min(255, Math.max(0, low + Math.round((n1 * 0.55 + n2 * 0.45) * span)));
      const idx = (y * size + x) * 4;
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// Procedural natural oak wood grain albedo texture (SRGB, zero external files)
function createOakGrainTexture(baseHex = '#be9b70', grainHex = '#8d6a42', vertical = true) {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);

  const hash = (n) => {
    const x = Math.sin(n * 91.3458) * 47453.5453;
    return x - Math.floor(x);
  };

  for (let i = 0; i < 140; i++) {
    const pos = hash(i + 1) * size;
    const width = 0.6 + hash(i * 3.1 + 7) * 2.8;
    const alpha = 0.05 + hash(i * 5.7 + 3) * 0.14;
    ctx.strokeStyle = grainHex;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width;
    ctx.beginPath();
    if (vertical) {
      ctx.moveTo(pos, 0);
      ctx.bezierCurveTo(
        pos + (hash(i + 11) - 0.5) * 14,
        size * 0.35,
        pos + (hash(i + 23) - 0.5) * 14,
        size * 0.68,
        pos + (hash(i + 31) - 0.5) * 8,
        size,
      );
    } else {
      ctx.moveTo(0, pos);
      ctx.bezierCurveTo(
        size * 0.35,
        pos + (hash(i + 11) - 0.5) * 12,
        size * 0.68,
        pos + (hash(i + 23) - 0.5) * 12,
        size,
        pos + (hash(i + 31) - 0.5) * 6,
      );
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// Procedural seamless natural coffee-brown walnut PBR texture set (albedo SRGB,
// linear satin-matte roughness 0.50–0.70, linear fine grain bump) running horizontally along U.
function createCoffeeWalnutTextures() {
  const w = 1024;
  const h = 512;

  const colCanvas = document.createElement('canvas');
  colCanvas.width = w;
  colCanvas.height = h;
  const cCtx = colCanvas.getContext('2d');

  const rghCanvas = document.createElement('canvas');
  rghCanvas.width = w;
  rghCanvas.height = h;
  const rCtx = rghCanvas.getContext('2d');

  const bmpCanvas = document.createElement('canvas');
  bmpCanvas.width = w;
  bmpCanvas.height = h;
  const bCtx = bmpCanvas.getContext('2d');

  // Neutral coffee-brown walnut base (matches #76685a / #a18d78 furniture — no orange/red/yellow)
  cCtx.fillStyle = '#664f3f';
  cCtx.fillRect(0, 0, w, h);
  rCtx.fillStyle = '#929292'; // ~0.57 satin-matte base
  rCtx.fillRect(0, 0, w, h);
  bCtx.fillStyle = '#888888';
  bCtx.fillRect(0, 0, w, h);

  let seed = 3191;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Broad soft walnut tone bands for authentic natural board character (tileable along X)
  for (let i = 0; i < 48; i++) {
    const y = rand() * h;
    const bh = 8 + rand() * 34;
    const dark = rand() > 0.42;
    const a = (0.04 + rand() * 0.08).toFixed(3);
    cCtx.fillStyle = dark ? `rgba(62, 46, 35, ${a})` : `rgba(122, 98, 80, ${a})`;
    cCtx.fillRect(0, y, w, bh);
    const rv = dark ? Math.round(150 + rand() * 18) : Math.round(134 + rand() * 14);
    rCtx.fillStyle = `rgba(${rv}, ${rv}, ${rv}, 0.35)`;
    rCtx.fillRect(0, y, w, bh);
  }

  // Long subtle periodic wavy grain lines running seamlessly left-to-right along slat length
  for (let i = 0; i < 260; i++) {
    const baseY = rand() * h;
    const amp = 1.2 + rand() * 5.2;
    const freq = Math.floor(1 + rand() * 2) * ((Math.PI * 2) / w);
    const phase = rand() * Math.PI * 2;
    const lw = 0.6 + rand() * 2.2;
    const pick = rand();
    const alpha = 0.08 + rand() * 0.18;

    if (pick < 0.55) {
      cCtx.strokeStyle = `rgba(58, 42, 32, ${alpha.toFixed(3)})`;
      rCtx.strokeStyle = `rgba(170, 170, 170, ${(alpha * 0.85).toFixed(3)})`;
      bCtx.strokeStyle = `rgba(98, 98, 98, ${(alpha * 0.9).toFixed(3)})`;
    } else if (pick < 0.82) {
      cCtx.strokeStyle = `rgba(82, 62, 48, ${alpha.toFixed(3)})`;
      rCtx.strokeStyle = `rgba(148, 148, 148, ${(alpha * 0.65).toFixed(3)})`;
      bCtx.strokeStyle = `rgba(126, 126, 126, ${(alpha * 0.6).toFixed(3)})`;
    } else {
      cCtx.strokeStyle = `rgba(124, 100, 82, ${(alpha * 0.65).toFixed(3)})`;
      rCtx.strokeStyle = `rgba(128, 128, 128, ${(alpha * 0.55).toFixed(3)})`;
      bCtx.strokeStyle = `rgba(156, 156, 156, ${(alpha * 0.55).toFixed(3)})`;
    }

    cCtx.lineWidth = lw;
    rCtx.lineWidth = lw;
    bCtx.lineWidth = lw;

    const trace = (ctx) => {
      ctx.beginPath();
      for (let x = 0; x <= w; x += 16) {
        const y = baseY + Math.sin(x * freq + phase) * amp;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };
    trace(cCtx);
    trace(rCtx);
    trace(bCtx);
  }

  // Whisper-fine longitudinal open walnut wood pores
  for (let i = 0; i < 650; i++) {
    const px = rand() * w;
    const py = rand() * h;
    const pl = 10 + rand() * 38;
    const a = (0.12 + rand() * 0.22).toFixed(3);
    cCtx.fillStyle = `rgba(42, 30, 22, ${a})`;
    cCtx.fillRect(px, py, pl, 1.0);
    rCtx.fillStyle = `rgba(182, 182, 182, ${a})`;
    rCtx.fillRect(px, py, pl, 1.1);
    bCtx.fillStyle = `rgba(74, 74, 74, ${a})`;
    bCtx.fillRect(px, py, pl, 1.1);
  }

  const maxAniso = 8;
  const albedoMap = new THREE.CanvasTexture(colCanvas);
  albedoMap.wrapS = THREE.RepeatWrapping;
  albedoMap.wrapT = THREE.RepeatWrapping;
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.anisotropy = maxAniso;
  albedoMap.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rghCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.anisotropy = maxAniso;
  roughnessMap.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bmpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.anisotropy = maxAniso;
  bumpMap.needsUpdate = true;

  return { albedoMap, roughnessMap, bumpMap };
}

// Smooth non-porous healthcare-grade natural oak finish (#C1A17D) for selected pillars
function createSmoothHealthcareOakTexture() {
  const w = 512;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#C1A17D';
  ctx.fillRect(0, 0, w, h);

  let seed = 4219;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 160; i++) {
    const x = rand() * w;
    const lw = 1.5 + rand() * 5.0;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(208, 182, 148, 0.16)' : 'rgba(164, 134, 100, 0.14)';
    ctx.fillRect(x, 0, lw, h);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 2);
  return tex;
}

// Premium matte beige travertine-look stone finish for the reception feature wall
function createTravertineTexture() {
  const w = 512;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#DCD1BF';
  ctx.fillRect(0, 0, w, h);

  let seed = 7717;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  // Soft horizontal sedimentary travertine strata
  for (let i = 0; i < 190; i++) {
    const y = rand() * h;
    const lh = 0.8 + rand() * 5.5;
    const alpha = 0.04 + rand() * 0.09;
    ctx.fillStyle = rand() > 0.45
      ? `rgba(186, 173, 152, ${alpha.toFixed(3)})`
      : `rgba(232, 224, 210, ${alpha.toFixed(3)})`;
    ctx.fillRect(0, y, w, lh);
  }
  // Hairline natural travertine mineral pores
  for (let i = 0; i < 240; i++) {
    const x = rand() * w;
    const y = rand() * h;
    ctx.fillStyle = 'rgba(158, 146, 128, 0.08)';
    ctx.fillRect(x, y, 4 + rand() * 26, 0.9);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1.5, 1.5);
  return tex;
}

// World-space interior wall shader: warm ivory matte paint (#F4F1EA) above exactly 3 ft (0.9144 m)
// and large-format matte greige vitrified tile cladding (#D2C7B7) from floor to 3 ft with minimal grout.
function createHealthcareWallMaterial() {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.93,
    metalness: 0.0,
    specularIntensity: 0.06,
    clearcoat: 0.0,
    envMapIntensity: 0.04,
  });
  mat.name = 'Healthcare ivory paint & 3ft greige vitrified cladding';
  mat.customProgramCacheKey = () => 'rbh-healthcare-wall-v2';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uIvoryColor = { value: new THREE.Color('#F4F1EA') };
    shader.uniforms.uGreigeA = { value: new THREE.Color('#D2C7B7') };
    shader.uniforms.uGreigeB = { value: new THREE.Color('#CBC0AF') };
    shader.uniforms.uGroutColor = { value: new THREE.Color('#B4A897') };
    shader.uniforms.uDadoHeight = { value: 0.9144 }; // Exactly 3 feet

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRbhWPos;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 rbhWp = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          rbhWp = instanceMatrix * rbhWp;
        #endif
        rbhWp = modelMatrix * rbhWp;
        vRbhWPos = rbhWp.xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vRbhWPos;
        uniform vec3 uIvoryColor;
        uniform vec3 uGreigeA;
        uniform vec3 uGreigeB;
        uniform vec3 uGroutColor;
        uniform float uDadoHeight;
        float rbhWallGrout(vec3 wp) {
          float u = wp.x + wp.z;
          float v = max(wp.y, 0.0);
          float tw = 1.20;
          float th = uDadoHeight * 0.5; // 2 exact courses = 0.9144 m (3 ft)
          float cx = mod(u, tw);
          float cy = mod(v, th);
          float d = min(min(cx, tw - cx), min(cy, th - cy));
          return 1.0 - smoothstep(0.0012, 0.0030, d);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float rbhG = rbhWallGrout(vRbhWPos);
        float rbhU = vRbhWPos.x + vRbhWPos.z;
        float rbhV = max(vRbhWPos.y, 0.0);
        float rbhId = mod(floor(rbhU / 1.20) + floor(rbhV / (uDadoHeight * 0.5)) * 3.0, 2.0);
        float rbhGrain = sin(vRbhWPos.x * 19.0 + vRbhWPos.z * 23.0) * sin(vRbhWPos.y * 17.0) * 0.006;
        vec3 rbhTile = mix(uGreigeA, uGreigeB, rbhId * 0.65) + vec3(rbhGrain);
        vec3 rbhLower = mix(rbhTile, uGroutColor, rbhG * 0.80);
        vec3 rbhUpper = uIvoryColor + vec3(rbhGrain * 0.5);
        float rbhIsUpper = smoothstep(uDadoHeight - 0.002, uDadoHeight + 0.002, vRbhWPos.y);
        float rbhJoint = (1.0 - smoothstep(0.0, 0.0032, abs(vRbhWPos.y - uDadoHeight))) * 0.08;
        diffuseColor.rgb = mix(rbhLower, rbhUpper, rbhIsUpper) * (1.0 - rbhJoint);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float rbhIsUpperR = smoothstep(uDadoHeight - 0.002, uDadoHeight + 0.002, vRbhWPos.y);
        float rbhGR = rbhWallGrout(vRbhWPos);
        float rbhTileR = mix(0.90, 0.95, rbhGR);
        roughnessFactor = mix(rbhTileR, 0.93, rbhIsUpperR);`,
      );
  };
  return mat;
}

// Procedural 4x4 large-format (800x800 mm) glossy white porcelain hospital tile maps
// (albedo SRGB, linear roughness with matte grout joints, subtle recessed bump).
function createWhiteTileTextures() {
  const size = 1024;
  const cells = 4;
  const cellPx = size / cells;
  const groutHalf = 2; // ~2.5 mm crisp architectural grout joint

  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d');

  const rghCanvas = document.createElement('canvas');
  rghCanvas.width = size;
  rghCanvas.height = size;
  const rCtx = rghCanvas.getContext('2d');

  const bmpCanvas = document.createElement('canvas');
  bmpCanvas.width = size;
  bmpCanvas.height = size;
  const bCtx = bmpCanvas.getContext('2d');

  const hash = (n) => {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };

  // Base grout layers
  cCtx.fillStyle = '#b4b0a8';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#c8c8c8'; // ~0.78 matte grout roughness
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#484848'; // recessed seam
  bCtx.fillRect(0, 0, size, size);

  for (let row = 0; row < cells; row++) {
    for (let col = 0; col < cells; col++) {
      const seed = row * cells + col + 1;
      const x0 = col * cellPx + groutHalf;
      const y0 = row * cellPx + groutHalf;
      const w = cellPx - groutHalf * 2;
      const h = cellPx - groutHalf * 2;

      // Clean architectural porcelain white with subtle natural per-tile tone shift
      const v = Math.round(220 + (hash(seed * 7.3) - 0.5) * 10);
      const warm = Math.round((hash(seed * 13.7) - 0.5) * 3);
      cCtx.fillStyle = `rgb(${v + warm}, ${v}, ${v - 2})`;
      cCtx.fillRect(x0, y0, w, h);

      // Soft micro-chamfer edge highlight in bump map
      bCtx.fillStyle = '#a8a8a8';
      bCtx.fillRect(x0, y0, w, h);
      bCtx.fillStyle = '#ececec';
      bCtx.fillRect(x0 + 2, y0 + 2, w - 4, h - 4);

      // Glossy glazed porcelain face roughness (0.09–0.14)
      const rv = Math.round(23 + hash(seed * 19.1) * 12);
      rCtx.fillStyle = `rgb(${rv}, ${rv}, ${rv})`;
      rCtx.fillRect(x0, y0, w, h);

      // Delicate translucent porcelain clouding & whisper-fine mineral flecks
      cCtx.save();
      cCtx.beginPath();
      cCtx.rect(x0, y0, w, h);
      cCtx.clip();
      for (let i = 0; i < 6; i++) {
        const cx = x0 + hash(seed * 31 + i * 5) * w;
        const cy = y0 + hash(seed * 47 + i * 9) * h;
        const rad = 32 + hash(seed * 53 + i * 3) * 58;
        const grad = cCtx.createRadialGradient(cx, cy, 4, cx, cy, rad);
        grad.addColorStop(0, 'rgba(198, 194, 186, 0.09)');
        grad.addColorStop(1, 'rgba(220, 218, 213, 0)');
        cCtx.fillStyle = grad;
        cCtx.fillRect(x0, y0, w, h);
      }
      cCtx.restore();

      // Whisper-light subtle diagonal vein
      cCtx.save();
      cCtx.beginPath();
      cCtx.rect(x0, y0, w, h);
      cCtx.clip();
      cCtx.strokeStyle = 'rgba(182, 178, 170, 0.14)';
      cCtx.lineWidth = 1.6;
      cCtx.beginPath();
      const vy = y0 + hash(seed * 61) * h;
      cCtx.moveTo(x0, vy);
      cCtx.bezierCurveTo(
        x0 + w * 0.35,
        vy + (hash(seed * 71) - 0.5) * 65,
        x0 + w * 0.65,
        vy + (hash(seed * 83) - 0.5) * 65,
        x0 + w,
        vy + (hash(seed * 97) - 0.5) * 90,
      );
      cCtx.stroke();
      cCtx.restore();

      // Tiny glossy sheen micro-variation per tile
      rCtx.fillStyle = 'rgba(42, 42, 42, 0.25)';
      rCtx.fillRect(
        x0 + hash(seed * 23) * (w * 0.5),
        y0 + hash(seed * 29) * (h * 0.5),
        w * 0.35,
        h * 0.35,
      );
    }
  }

  const maxAniso = 8;
  const albedoMap = new THREE.CanvasTexture(colCanvas);
  albedoMap.wrapS = THREE.RepeatWrapping;
  albedoMap.wrapT = THREE.RepeatWrapping;
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.anisotropy = maxAniso;
  albedoMap.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rghCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.anisotropy = maxAniso;
  roughnessMap.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bmpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.anisotropy = maxAniso;
  bumpMap.needsUpdate = true;

  return { albedoMap, roughnessMap, bumpMap };
}

// Detect software WebGL from GPU renderer string (never user agent)
const isSoftwareGl = (() => {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
})();

// DOM references
const viewportEl = document.getElementById('viewport');
const loadingOverlay = document.getElementById('loadingOverlay');
const loadingStatus = document.getElementById('loadingStatus');
const loadingProgress = document.getElementById('loadingProgress');
const retryBtn = document.getElementById('retryBtn');
const dockWrapper = document.getElementById('dockWrapper');
const dockToggle = document.getElementById('dockToggle');
const dockToggleGlyph = document.getElementById('dockToggleGlyph');
const dockToggleLabel = document.getElementById('dockToggleLabel');
const modeOrbitBtn = document.getElementById('modeOrbit');
const modeWalkBtn = document.getElementById('modeWalk');
const walkHint = document.getElementById('walkHint');
const dpadButtons = document.querySelectorAll('.dpad__btn');
const ceilingToggleBtn = document.getElementById('ceilingToggle');
const lensSelect = document.getElementById('lensSelect');
const lightingSelect = document.getElementById('lightingSelect');
const exposureRange = document.getElementById('exposureRange');
const exposureValue = document.getElementById('exposureValue');
const savePngBtn = document.getElementById('savePngBtn');
const resetViewBtn = document.getElementById('resetView');
const inspectorPill = document.getElementById('inspectorPill');
const inspectorName = document.getElementById('inspectorName');
const inspectorMeta = document.getElementById('inspectorMeta');
const inspectorClose = document.getElementById('inspectorClose');
const presetButtons = Array.from(document.querySelectorAll('[data-preset]'));

// Scene & Renderer setup
const scene = new THREE.Scene();
scene.background = new THREE.Color(LIGHTING_PRESETS.studio.bg);
scene.fog = new THREE.Fog(
  LIGHTING_PRESETS.studio.fog,
  LIGHTING_PRESETS.studio.fogNear,
  LIGHTING_PRESETS.studio.fogFar,
);

let activeLensMm = 28;
let currentExposureEv = LIGHTING_PRESETS.studio.exposureEv;

const camera = new THREE.PerspectiveCamera(
  lensToVerticalFov(
    activeLensMm,
    Math.max(window.innerWidth, 1) / Math.max(window.innerHeight, 1),
  ),
  Math.max(window.innerWidth, 1) / Math.max(window.innerHeight, 1),
  0.08,
  200,
);
camera.position.fromArray(CAMERA_PRESETS.lobby.pos);

const renderer = new THREE.WebGLRenderer({
  antialias: !isSoftwareGl,
  powerPreference: 'high-performance',
});
renderer.outputColorSpace = THREE.SRGBColorSpace;
// Use AgX tone mapping (matching Blender Cycles AgX) with -0.5 EV default exposure
renderer.toneMapping =
  THREE.AgXToneMapping !== undefined
    ? THREE.AgXToneMapping
    : THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = evToExposure(currentExposureEv);
renderer.setPixelRatio(
  isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 1.5),
);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = !isSoftwareGl;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// Static architectural scene: bake shadow maps on demand instead of every frame
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
viewportEl.appendChild(renderer.domElement);

// Neutral architectural PMREM environment matching existing 600×600 ceiling LED panels
// and linear bays. Produces crisp, realistic neutral-white reflections on porcelain floors,
// brushed steel, and glass while bouncing clean soft light onto white ceilings.
function createHospitalEnvScene() {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x6e6e6c);

  // Balanced neutral interior enclosure (zero strong color cast)
  const shell = new THREE.Mesh(
    new THREE.BoxGeometry(18, 8, 22),
    new THREE.MeshBasicMaterial({ color: 0x7c7b78, side: THREE.BackSide }),
  );
  envScene.add(shell);

  // Bright neutral floor bounce inside PMREM so downward-facing ceilings read clean white
  const envFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(18, 22),
    new THREE.MeshBasicMaterial({ color: 0xc8c6c1 }),
  );
  envFloor.rotation.x = -Math.PI / 2;
  envFloor.position.y = -3.95;
  envScene.add(envFloor);

  // Clean neutral overcast sky band at the existing front glazing curtain wall (-Z)
  const skyBand = new THREE.Mesh(
    new THREE.PlaneGeometry(10.5, 4.0),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.05, 1.08, 1.12) }),
  );
  skyBand.position.set(0, 0.25, -10.8);
  envScene.add(skyBand);

  // Overhead neutral-white 4200K ceiling LED panel grid cards (natural soft floor reflections!)
  const panelMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(1.95, 1.97, 2.02),
  });
  for (const px of [-4.2, -1.6, 1.6, 4.2]) {
    for (const pz of [-6.0, -2.0, 2.0, 6.0]) {
      const card = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.15), panelMat);
      card.rotation.x = Math.PI / 2;
      card.position.set(px, 3.92, pz);
      envScene.add(card);
    }
  }

  // Linear overhead bay reflection strips matching the double-height ceiling bays
  const bayMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.1, 2.12, 2.16),
  });
  for (const sx of [-2.8, 0.0, 2.8]) {
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 9.0), bayMat);
    strip.rotation.x = Math.PI / 2;
    strip.position.set(sx, 3.93, -3.5);
    envScene.add(strip);
  }

  return envScene;
}

const pmremGenerator = new THREE.PMREMGenerator(renderer);
const envScene = createHospitalEnvScene();
const envTexture = pmremGenerator.fromScene(envScene, 0.025).texture;
scene.environment = envTexture;
scene.environmentIntensity = LIGHTING_PRESETS.studio.envIntensity;
pmremGenerator.dispose();
envScene.traverse((obj) => {
  if (obj.isMesh) {
    obj.geometry?.dispose();
    obj.material?.dispose();
  }
});

// Soft exterior daylight sky gradient dome visible through the curtain wall glazing
const skyDomeGeo = new THREE.SphereGeometry(118, 32, 20);
const skyDomeMat = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  depthWrite: false,
  uniforms: {
    topColor: { value: new THREE.Color(LIGHTING_PRESETS.studio.skyTop) },
    horizonColor: { value: new THREE.Color(LIGHTING_PRESETS.studio.skyHorizon) },
  },
  vertexShader: `
    varying vec3 vWorldPos;
    void main() {
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorldPos = wp.xyz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `,
  fragmentShader: `
    uniform vec3 topColor;
    uniform vec3 horizonColor;
    varying vec3 vWorldPos;
    void main() {
      float h = clamp(normalize(vWorldPos).y * 1.45, 0.0, 1.0);
      vec3 col = mix(horizonColor, topColor, pow(h, 0.65));
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});
const skyDomeMesh = new THREE.Mesh(skyDomeGeo, skyDomeMat);
skyDomeMesh.name = 'Daylight Sky Dome';
scene.add(skyDomeMesh);

// Procedural micro-roughness textures created once (disposed on unload)
const brushedSteelRoughMap = createNoiseRoughnessMap(128, 0.20, 0.34, 16, 1);
const marbleRoughMap = createNoiseRoughnessMap(128, 0.07, 0.16, 3, 3);
const plasterRoughMap = createNoiseRoughnessMap(128, 0.60, 0.82, 2, 2);
const graniteRoughMap = createNoiseRoughnessMap(128, 0.30, 0.48, 1, 1);
const woodRoughMap = createNoiseRoughnessMap(128, 0.34, 0.52, 1, 12);
const leatherGrainRoughMap = createNoiseRoughnessMap(128, 0.58, 0.74, 14, 14);
function createReceptionScreenTexture() {
  const w = 1024;
  const h = 576;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return new THREE.CanvasTexture(canvas);

  const rr = (x, y, rw, rh, r) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + rw - r, y);
    ctx.quadraticCurveTo(x + rw, y, x + rw, y + r);
    ctx.lineTo(x + rw, y + rh - r);
    ctx.quadraticCurveTo(x + rw, y + rh, x + rw - r, y + rh);
    ctx.lineTo(x + r, y + rh);
    ctx.quadraticCurveTo(x, y + rh, x, y + rh - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  };

  // Calm warm-neutral light-mode workspace background
  ctx.fillStyle = '#f3f4f2';
  ctx.fillRect(0, 0, w, h);

  // Left navigation rail
  ctx.fillStyle = '#1f2a2d';
  ctx.fillRect(0, 0, 178, h - 34);
  ctx.fillStyle = '#c5a57a';
  rr(18, 22, 26, 26, 6);
  ctx.fill();
  ctx.fillStyle = '#1f2a2d';
  ctx.fillRect(29, 28, 4, 14);
  ctx.fillRect(24, 33, 14, 4);
  ctx.fillStyle = '#f4f1ea';
  ctx.font = '600 13px sans-serif';
  ctx.fillText('ROYAL BLOOM', 54, 34);
  ctx.fillStyle = '#9aa8aa';
  ctx.font = '400 10px sans-serif';
  ctx.fillText('HOSPITAL OPD', 54, 47);

  const navItems = ['Reception Desk', 'Appointments', 'Token Queue', 'Doctor Rooms', 'Patient Check-In', 'Reports'];
  navItems.forEach((label, idx) => {
    const ny = 88 + idx * 42;
    if (idx === 0) {
      ctx.fillStyle = 'rgba(197, 165, 122, 0.22)';
      rr(12, ny - 18, 154, 32, 7);
      ctx.fill();
      ctx.fillStyle = '#e7cfa9';
    } else {
      ctx.fillStyle = '#b4c0c2';
    }
    ctx.font = idx === 0 ? '600 12px sans-serif' : '400 12px sans-serif';
    ctx.fillText(label, 28, ny + 2);
  });

  // Top header bar
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(178, 0, w - 178, 60);
  ctx.fillStyle = '#e4e5e1';
  ctx.fillRect(178, 60, w - 178, 1);

  ctx.fillStyle = '#22282a';
  ctx.font = '600 18px sans-serif';
  ctx.fillText('OPD Reception Overview', 208, 36);

  ctx.fillStyle = '#f3f4f2';
  rr(660, 16, 210, 28, 14);
  ctx.fill();
  ctx.fillStyle = '#6c7375';
  ctx.font = '400 11px sans-serif';
  ctx.fillText('Search token or room...', 678, 34);

  ctx.fillStyle = '#2d4b4a';
  rr(886, 16, 110, 28, 6);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '600 11px sans-serif';
  ctx.fillText('+ New Check-In', 902, 34);

  // 4 compact summary cards
  const cards = [
    { label: 'Active Consultations', value: '06', sub: 'Rooms 01 – 06 occupied', accent: '#2d4b4a' },
    { label: 'Waiting Lobby', value: '14', sub: 'Avg wait 11 min', accent: '#b08b57' },
    { label: 'Scheduled Today', value: '48', sub: '31 completed', accent: '#4f6d7a' },
    { label: 'Next Available', value: 'R-07', sub: 'Ready for check-in', accent: '#4a7c59' },
  ];
  cards.forEach((c, idx) => {
    const cx = 204 + idx * 202;
    const cy = 84;
    ctx.fillStyle = '#ffffff';
    rr(cx, cy, 188, 92, 10);
    ctx.fill();
    ctx.strokeStyle = '#e5e6e2';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = c.accent;
    rr(cx + 16, cy + 16, 28, 4, 2);
    ctx.fill();

    ctx.fillStyle = '#697173';
    ctx.font = '500 11px sans-serif';
    ctx.fillText(c.label, cx + 16, cy + 38);
    ctx.fillStyle = '#1f2628';
    ctx.font = '600 28px sans-serif';
    ctx.fillText(c.value, cx + 16, cy + 68);
    ctx.fillStyle = '#858d8f';
    ctx.font = '400 10px sans-serif';
    ctx.fillText(c.sub, cx + 16, cy + 83);
  });

  // Main queue table panel
  const tx = 204;
  const ty = 198;
  const tw = 792;
  const th = 318;
  ctx.fillStyle = '#ffffff';
  rr(tx, ty, tw, th, 10);
  ctx.fill();
  ctx.strokeStyle = '#e5e6e2';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = '#22282a';
  ctx.font = '600 14px sans-serif';
  ctx.fillText('Live Appointment Queue', tx + 20, ty + 30);
  ctx.fillStyle = '#828a8c';
  ctx.font = '400 11px sans-serif';
  ctx.fillText('Main Ground Floor · Updated 1 min ago', tx + 195, ty + 29);

  // Table header
  ctx.fillStyle = '#f6f7f5';
  ctx.fillRect(tx + 1, ty + 46, tw - 2, 32);
  ctx.fillStyle = '#626a6c';
  ctx.font = '600 11px sans-serif';
  ctx.fillText('TOKEN', tx + 22, ty + 66);
  ctx.fillText('SLOT', tx + 120, ty + 66);
  ctx.fillText('DEPARTMENT', tx + 230, ty + 66);
  ctx.fillText('ROOM', tx + 430, ty + 66);
  ctx.fillText('STATUS', tx + 575, ty + 66);
  ctx.fillText('TIME', tx + 710, ty + 66);

  const rows = [
    ['OPD-101', 'Morning A', 'Internal Medicine', 'Doctor Room 01', 'In Room', '#e3efe9', '#2b6148', '09:30'],
    ['OPD-102', 'Morning A', 'Family Care', 'Doctor Room 02', 'In Room', '#e3efe9', '#2b6148', '09:40'],
    ['OPD-103', 'Morning A', 'Pediatrics', 'Doctor Room 03', 'Checked In', '#f5eee2', '#8f6a33', '09:50'],
    ['OPD-104', 'Morning B', 'Dermatology', 'Doctor Room 04', 'Waiting', '#edf1f3', '#46616e', '10:00'],
    ['OPD-105', 'Morning B', 'Orthopedics', 'Doctor Room 05', 'Checked In', '#f5eee2', '#8f6a33', '10:15'],
    ['OPD-106', 'Morning B', 'ENT Consultation', 'Doctor Room 06', 'Scheduled', '#f0f1ef', '#5f6668', '10:30'],
  ];
  rows.forEach((row, idx) => {
    const ry = ty + 78 + idx * 38;
    ctx.fillStyle = '#eceee9';
    ctx.fillRect(tx + 18, ry, tw - 36, 1);

    ctx.fillStyle = '#22282a';
    ctx.font = '600 12px sans-serif';
    ctx.fillText(row[0], tx + 22, ry + 24);
    ctx.fillStyle = '#4c5456';
    ctx.font = '400 12px sans-serif';
    ctx.fillText(row[1], tx + 120, ry + 24);
    ctx.fillText(row[2], tx + 230, ry + 24);
    ctx.fillText(row[3], tx + 430, ry + 24);

    ctx.fillStyle = row[5];
    rr(tx + 572, ry + 9, 92, 20, 10);
    ctx.fill();
    ctx.fillStyle = row[6];
    ctx.font = '600 10px sans-serif';
    ctx.fillText(row[4], tx + 586, ry + 23);

    ctx.fillStyle = '#5c6466';
    ctx.font = '400 12px sans-serif';
    ctx.fillText(row[7], tx + 710, ry + 24);
  });

  // Subtle bottom OS taskbar
  ctx.fillStyle = '#182022';
  ctx.fillRect(0, h - 34, w, 34);
  ctx.fillStyle = '#334044';
  rr(w * 0.5 - 66, h - 25, 132, 16, 4);
  ctx.fill();
  ctx.fillStyle = '#b9c4c6';
  ctx.font = '400 10px sans-serif';
  ctx.fillText('09:42 AM', w - 68, h - 13);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 4);
  tex.needsUpdate = true;
  return tex;
}
const receptionScreenTex = createReceptionScreenTexture();
function createDoctorCeilingTileTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#f3f3f0';
    ctx.fillRect(0, 0, size, size);
    // Subtle micro-perforated acoustic pinholes matching the reference square tile finish
    const step = 16;
    ctx.fillStyle = 'rgba(130, 134, 138, 0.24)';
    for (let y = 8; y < size; y += step) {
      for (let x = 8; x < size; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 4);
  tex.needsUpdate = true;
  return tex;
}
const doctorCeilingTileTex = createDoctorCeilingTileTexture();
const oakVerticalTex = createOakGrainTexture('#be9662', '#825c34', true);
const oakHorizontalTex = createOakGrainTexture('#d2b285', '#997445', false);
const coffeeWalnutTex = createCoffeeWalnutTextures();
const whiteTileTex = createWhiteTileTextures();
const smoothOakPillarTex = createSmoothHealthcareOakTexture();
const travertineWallTex = createTravertineTexture();
const healthcareWallMat = createHealthcareWallMaterial();
const cleanWhiteCeilingMat = new THREE.MeshStandardMaterial({
  color: 0xf4f3ef,
  roughness: 0.85,
  metalness: 0.0,
  envMapIntensity: 0.62,
});
cleanWhiteCeilingMat.name = 'Clean white acoustic ceiling';
const cleanIvoryBulkheadMat = new THREE.MeshPhysicalMaterial({
  color: 0xf4f1ea,
  roughness: 0.93,
  metalness: 0.0,
  specularIntensity: 0.06,
  clearcoat: 0.0,
  envMapIntensity: 0.04,
});
cleanIvoryBulkheadMat.name = 'Matte warm-ivory transition bulkhead';
const oakPillarMat = new THREE.MeshStandardMaterial({
  map: smoothOakPillarTex,
  roughness: 0.50,
  metalness: 0.0,
  envMapIntensity: 0.28,
});
oakPillarMat.name = 'Smooth natural oak pillar cladding (#C1A17D)';

// Selected interior waiting-area & corridor junction pillars for subtle oak cladding
// (exterior entrance monumental portal pillars stay 100% original stone!)
const OAK_PILLAR_NAMES = new Set([
  'CAD structural column.002',
  'CAD structural column.003',
  'CAD structural column.007',
  'CAD structural column.008',
]);

// Mixed cool-daylight + warm-interior bounce hemisphere
const hemiLight = new THREE.HemisphereLight(
  LIGHTING_PRESETS.studio.hemiSky,
  LIGHTING_PRESETS.studio.hemiGround,
  LIGHTING_PRESETS.studio.hemiIntensity,
);
hemiLight.position.set(0, 30, 0);
scene.add(hemiLight);

// Soft angled neutral daylight entering through the existing front glass curtain wall
const keyLight = new THREE.DirectionalLight(
  LIGHTING_PRESETS.studio.keyColor,
  LIGHTING_PRESETS.studio.keyIntensity,
);
keyLight.position.fromArray(LIGHTING_PRESETS.studio.keyPos);
keyLight.target.position.set(3.85, 0, -9.0);
keyLight.castShadow = !isSoftwareGl;
keyLight.shadow.mapSize.width = 2048;
keyLight.shadow.mapSize.height = 2048;
keyLight.shadow.camera.near = 2;
keyLight.shadow.camera.far = 70;
keyLight.shadow.camera.left = -18;
keyLight.shadow.camera.right = 18;
keyLight.shadow.camera.top = 18;
keyLight.shadow.camera.bottom = -18;
keyLight.shadow.bias = -0.00025;
keyLight.shadow.normalBias = 0.015;
keyLight.shadow.radius = 4.2;
scene.add(keyLight);
scene.add(keyLight.target);

// Overhead soft ceiling-panel shadow key: ceilings have castShadow=false so this creates
// realistic soft vertical contact shadows directly beneath benches, desks, chairs & counters!
const overheadShadowLight = new THREE.DirectionalLight(0xf9fafc, 0.46);
overheadShadowLight.position.set(3.85, 16, -9.0);
overheadShadowLight.target.position.set(3.85, 0, -9.0);
overheadShadowLight.castShadow = !isSoftwareGl;
overheadShadowLight.shadow.mapSize.width = 1024;
overheadShadowLight.shadow.mapSize.height = 1024;
overheadShadowLight.shadow.camera.near = 2;
overheadShadowLight.shadow.camera.far = 28;
overheadShadowLight.shadow.camera.left = -16;
overheadShadowLight.shadow.camera.right = 16;
overheadShadowLight.shadow.camera.top = 16;
overheadShadowLight.shadow.camera.bottom = -16;
overheadShadowLight.shadow.bias = -0.0003;
overheadShadowLight.shadow.normalBias = 0.02;
overheadShadowLight.shadow.radius = 5.0;
scene.add(overheadShadowLight);
scene.add(overheadShadowLight.target);

// Gentle neutral cross-fill keeping shadows soft & readable without flattening
const fillLight = new THREE.DirectionalLight(
  LIGHTING_PRESETS.studio.fillColor,
  LIGHTING_PRESETS.studio.fillIntensity,
);
fillLight.position.fromArray(LIGHTING_PRESETS.studio.fillPos);
scene.add(fillLight);

// Subtle neutral depth bounce from the rear corridors
const rimLight = new THREE.DirectionalLight(
  LIGHTING_PRESETS.studio.rimColor,
  LIGHTING_PRESETS.studio.rimIntensity,
);
rimLight.position.fromArray(LIGHTING_PRESETS.studio.rimPos);
scene.add(rimLight);

// Neutral-white RectAreaLight panels placed strictly at EXISTING ceiling LED fixtures
// (GPU only; skipped on software WebGL). Delivers smooth, even illumination and controlled
// elongated reflections across the porcelain floor tiles with zero strong color cast.
const areaLights = [];
const windowAreaLights = [];
if (!isSoftwareGl) {
  RectAreaLightUniformsLib.init();

  const ceilingPanelSpecs = [
    // Consolidated double-height linear LED bay light (replaces 3 overlapping strips)
    { pos: [3.85, 5.84, -14.33], rot: [-Math.PI / 2, 0, 0], w: 4.10, h: 5.8, color: 0xf9fbfd, intensity: 1.50 },
    // Consolidated lower reception & OPD corridor 2×4 LED diffuser runs
    { pos: [2.05, 3.12, -7.02], rot: [-Math.PI / 2, 0, 0], w: 0.90, h: 5.20, color: 0xf7f9fc, intensity: 1.45 },
    { pos: [5.65, 3.12, -7.02], rot: [-Math.PI / 2, 0, 0], w: 0.90, h: 5.20, color: 0xf7f9fc, intensity: 1.45 },
    // Consolidated consultation room 1 & 2 recessed LED clusters
    { pos: [3.85, 3.12, -1.81], rot: [-Math.PI / 2, 0, 0], w: 5.40, h: 1.30, color: 0xf8fafc, intensity: 1.15 },
  ];
  for (const s of ceilingPanelSpecs) {
    const rl = new THREE.RectAreaLight(s.color, s.intensity, s.w, s.h);
    rl.position.fromArray(s.pos);
    rl.rotation.set(s.rot[0], s.rot[1], s.rot[2]);
    rl.userData.baseIntensity = s.intensity;
    scene.add(rl);
    areaLights.push(rl);
  }

  // Soft overcast neutral daylight entering through the existing main entrance glazing
  const winLight = new THREE.RectAreaLight(0xeef2f6, 0.95, 6.2, 4.2);
  winLight.position.set(3.85, 2.55, -17.35);
  winLight.rotation.set(0, Math.PI, 0);
  winLight.userData.baseIntensity = 0.95;
  scene.add(winLight);
  windowAreaLights.push(winLight);
}

// Gentle wide-penumbra downlights strictly beneath existing reception recessed ceiling pots
// (no harsh invented side-wall spotlights!)
const spotLights = [
  { pos: [1.337, 3.115, -6.05], target: [1.337, 0.9, -5.35], intensity: 1.45, distance: 6.2, angle: 0.78, color: 0xfff0d6 },
  { pos: [2.216, 3.115, -6.05], target: [2.216, 0.9, -5.35], intensity: 1.45, distance: 6.2, angle: 0.78, color: 0xfff0d6 },
].map((spec) => {
  const sl = new THREE.SpotLight(
    spec.color,
    spec.intensity,
    spec.distance,
    spec.angle,
    1.0,
    1.5,
  );
  sl.position.fromArray(spec.pos);
  sl.target.position.fromArray(spec.target);
  sl.castShadow = false;
  sl.userData.baseIntensity = spec.intensity;
  scene.add(sl);
  scene.add(sl.target);
  return sl;
});

// Soft neutral-white indirect floor-bounce & existing ceiling-fixture pools
// (keeps ceiling grids bright, neutral white, and clearly visible with smooth falloff)
const practicalLights = [
  // Consolidated indirect floor-to-ceiling bounce lifting white ceilings & corridor soffits cleanly
  { pos: [3.85, 2.55, -14.33], baseIntensity: 1.35, distance: 15.0, decay: 1.0, color: 0xf7f9fc },
  { pos: [3.85, 1.65, -7.6], baseIntensity: 1.15, distance: 13.5, decay: 1.0, color: 0xf6f6f4 },
  { pos: [-2.4, 2.15, -9.75], baseIntensity: 1.05, distance: 12.0, decay: 1.0, color: 0xf7f9fc },
  { pos: [9.8, 2.15, -9.75], baseIntensity: 1.05, distance: 12.0, decay: 1.0, color: 0xf7f9fc },
  // Reception counter subtle warm fill
  { pos: [1.35, 1.45, -7.65], baseIntensity: 0.78, distance: 6.5, decay: 1.4, color: 0xfff5e6 },
  // Consultation room 1 & 2 ceiling fills
  { pos: [5.8, 2.88, -1.9], baseIntensity: 0.95, distance: 8.8, decay: 1.4, color: 0xf7f9fc },
  { pos: [1.9, 2.88, -1.9], baseIntensity: 0.95, distance: 8.8, decay: 1.4, color: 0xf7f9fc },
].map((spec) => {
  const pl = new THREE.PointLight(
    spec.color ?? LIGHTING_PRESETS.studio.practicalColor,
    spec.baseIntensity,
    spec.distance,
    spec.decay,
  );
  pl.position.fromArray(spec.pos);
  pl.castShadow = false;
  pl.userData.baseIntensity = spec.baseIntensity;
  pl.userData.fixedColor = spec.color ?? null;
  scene.add(pl);
  return pl;
});

// Subtle sunlit ground bounce plane so the exterior apron stays bright & cohesive
const groundGeo = new THREE.CircleGeometry(95, 64);
const groundMat = new THREE.MeshStandardMaterial({
  color: 0xdcd7ce,
  roughness: 0.90,
  metalness: 0.0,
});
const groundMesh = new THREE.Mesh(groundGeo, groundMat);
groundMesh.rotation.x = -Math.PI / 2;
groundMesh.position.set(3.85, -0.45, -9.0);
groundMesh.receiveShadow = !isSoftwareGl;
groundMesh.name = 'Site Ground Plane';
scene.add(groundMesh);

// OrbitControls
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = !isSoftwareGl;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.56;
controls.minDistance = 0.8;
controls.maxDistance = 48;
controls.target.fromArray(CAMERA_PRESETS.lobby.target);
controls.update();

// App state
let mode = 'orbit';
let activePreset = 'lobby';
let ceilingHidden = false;
let modelRoot = null;
let baffleCeilingGroup = null;
let receptionGroup = null;
const ceilingMeshes = [];
const selectableMeshes = [];
const collidableMeshes = [];
const modelBounds = new THREE.Box3(
  new THREE.Vector3(-7.5, -0.5, -21),
  new THREE.Vector3(14.5, 6.0, 9.5),
);

// Smooth camera transition state (Orbit mode)
const transition = {
  active: false,
  targetPos: new THREE.Vector3(),
  targetLook: new THREE.Vector3(),
};

// ---- FIXED 5-FOOT FIRST-PERSON WALK MODE CONSTANTS ----
const WALK_EYE_HEIGHT = 1.524; // EXACT 5 feet (1524 mm) above finished floor — NEVER modified
const WALK_FOV = 68; // Natural human vertical FOV (65°–75° range, upright horizon)
const WALK_MAX_PITCH = THREE.MathUtils.degToRad(85); // -85° to +85° vertical look
const WALK_SPEED = 1.55; // Realistic indoor human walking speed (~5.6 km/h)
const WALK_RUN_SPEED = 2.65; // Optional Shift brisk walk
const WALK_RADIUS = 0.28; // Natural human shoulder clearance (~56 cm width, clears open doorways cleanly)
const WALK_BOB_AMP_Y = 0.014; // Subtle +/- 14 mm vertical walking rhythm (visual only)
const WALK_SWAY_AMP_X = 0.006; // Subtle +/- 6 mm lateral walking sway (visual only)
const WALK_START_DEFAULT = {
  pos: [3.85, WALK_EYE_HEIGHT, -14.35],
  target: [2.25, WALK_EYE_HEIGHT, -7.8],
};

function wrapAngleRad(a) {
  let r = (a + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

// Walk mode & D-pad navigation state (translation strictly independent of look rotation)
const walkKeys = new Set();
const dpadActive = {
  forward: false,
  backward: false,
  left: false,
  right: false,
};
const dpadVelocity = new THREE.Vector3();
const walkState = {
  dragging: false,
  pointerLocked: false,
  lastX: 0,
  lastY: 0,
  pointerMoved: false,
  pos: new THREE.Vector3(...WALK_START_DEFAULT.pos), // Ground-referenced eye anchor (y ALWAYS = 1.524)
  yaw: 0,
  pitch: 0,
  velocity: new THREE.Vector3(), // Horizontal only (y ALWAYS = 0)
  bobPhase: 0,
  bobWeight: 0,
  bobOffsetY: 0,
  swayOffsetX: 0,
  swayOffsetZ: 0,
  startPos: new THREE.Vector3(...WALK_START_DEFAULT.pos),
  startYaw: 0,
};

// Saved Preview/Orbit camera state restored verbatim when exiting Walk Mode
const savedOrbitState = {
  valid: false,
  pos: new THREE.Vector3(),
  target: new THREE.Vector3(),
  fov: 50,
  lensMm: 28,
  ceilingHidden: false,
};

function computeYawFromLook(fromX, fromZ, toX, toZ) {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  if (Math.hypot(dx, dz) < 1e-5) return 0;
  return wrapAngleRad(Math.atan2(-dx, -dz));
}

function applyWalkCameraTransform() {
  // Purely separates eye position (+ subtle temporary visual bob) from rotation around eye position.
  // Look rotation NEVER mutates walkState.pos, roll is ALWAYS 0, and eye height stays locked at 1.524 m.
  camera.position.set(
    walkState.pos.x + walkState.swayOffsetX,
    WALK_EYE_HEIGHT + walkState.bobOffsetY,
    walkState.pos.z + walkState.swayOffsetZ,
  );
  _euler.set(walkState.pitch, walkState.yaw, 0, 'YXZ');
  camera.quaternion.setFromEuler(_euler);
}

function resetWalkView() {
  walkKeys.clear();
  clearDpadState();
  walkState.pos.set(walkState.startPos.x, WALK_EYE_HEIGHT, walkState.startPos.z);
  walkState.yaw = wrapAngleRad(walkState.startYaw);
  walkState.pitch = 0;
  walkState.velocity.set(0, 0, 0);
  walkState.bobPhase = 0;
  walkState.bobWeight = 0;
  walkState.bobOffsetY = 0;
  walkState.swayOffsetX = 0;
  walkState.swayOffsetZ = 0;
  applyWalkCameraTransform();
  requestRender();
}

const COLLISION_IGNORE_PATTERN =
  /\b(floor|paving|apron|ground|road|curb|sidewalk|landscape|ceiling|soffit|bulkhead|roof|t-grid|acoustic tile|baffle|plenum|led|diffuser|smoke detector|canopy|sky|signage|text|logo|letter|pendant|bulb|rod|shade|cove|plinth light|kick|paper roll|stitched piping|shadow reveals)\b/i;
const _colOrigin = new THREE.Vector3();
const _colDir = new THREE.Vector3();

function isHierarchyVisible(obj) {
  let cur = obj;
  while (cur) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return true;
}

function registerCollidableIfSolid(obj) {
  if (!obj.isMesh || !obj.geometry) return;
  const label = obj.name || obj.parent?.name || '';
  if (COLLISION_IGNORE_PATTERN.test(label)) return;
  _boxTmp.setFromObject(obj);
  if (_boxTmp.isEmpty()) return;
  const height = _boxTmp.max.y - _boxTmp.min.y;
  // Skip flat horizontal floor/ceiling slabs and objects outside human walking band
  if (height < 0.35 && (_boxTmp.max.y < 0.35 || _boxTmp.min.y > 2.0)) return;
  if (_boxTmp.max.y < 0.42 || _boxTmp.min.y > 1.75) return;
  collidableMeshes.push(obj);
}

function isAxisBlocked(originX, originZ, camY, dirX, dirZ, travel, targets, radius = WALK_RADIUS) {
  const probeFar = travel + radius;
  const sampleHeights = camY <= 2.35 ? [0.55, 1.05, 1.48] : [camY];
  const sideOffsets = [0, -0.17, 0.17];
  const prevNear = _raycaster.near;
  const prevFar = _raycaster.far;
  _raycaster.near = 0.01;
  _raycaster.far = probeFar;
  const len = Math.hypot(dirX, dirZ) || 1;
  const ndx = dirX / len;
  const ndz = dirZ / len;
  const perpX = -ndz;
  const perpZ = ndx;
  _colDir.set(ndx, 0, ndz);

  let blocked = false;
  for (let hi = 0; hi < sampleHeights.length && !blocked; hi++) {
    const sy = sampleHeights[hi];
    for (let oi = 0; oi < sideOffsets.length && !blocked; oi++) {
      const off = sideOffsets[oi];
      _colOrigin.set(originX + perpX * off, sy, originZ + perpZ * off);
      _raycaster.set(_colOrigin, _colDir);
      const hits = _raycaster.intersectObjects(targets, false);
      if (hits.length > 0 && hits[0].distance <= probeFar) {
        blocked = true;
      }
    }
  }

  _raycaster.near = prevNear;
  _raycaster.far = prevFar;
  return blocked;
}

function resolveWalkCollision(origin, delta) {
  if (collidableMeshes.length === 0) return;
  if (Math.abs(delta.x) < 1e-5 && Math.abs(delta.z) < 1e-5) return;
  const activeTargets = collidableMeshes.filter(isHierarchyVisible);
  if (activeTargets.length === 0) return;

  const checkY = mode === 'walk' ? WALK_EYE_HEIGHT : origin.y;

  // Slide smoothly along X axis
  if (Math.abs(delta.x) >= 1e-5) {
    const dirX = delta.x > 0 ? 1 : -1;
    if (isAxisBlocked(origin.x, origin.z, checkY, dirX, 0, Math.abs(delta.x), activeTargets)) {
      delta.x = 0;
    }
  }
  // Slide smoothly along Z axis
  const nextX = origin.x + delta.x;
  if (Math.abs(delta.z) >= 1e-5) {
    const dirZ = delta.z > 0 ? 1 : -1;
    if (isAxisBlocked(nextX, origin.z, checkY, 0, dirZ, Math.abs(delta.z), activeTargets)) {
      delta.z = 0;
    }
  }
  // Final diagonal corner guard prevents penetrating sharp glass or column corners
  if (Math.abs(delta.x) >= 1e-5 && Math.abs(delta.z) >= 1e-5) {
    const dist = Math.hypot(delta.x, delta.z);
    if (isAxisBlocked(origin.x, origin.z, checkY, delta.x, delta.z, dist, activeTargets)) {
      delta.x = 0;
      delta.z = 0;
    }
  }
}

function clampHorizontalBounds(pos) {
  pos.x = THREE.MathUtils.clamp(pos.x, modelBounds.min.x - 3, modelBounds.max.x + 3);
  pos.z = THREE.MathUtils.clamp(pos.z, modelBounds.min.z - 8, modelBounds.max.z + 3);
}

function clearDpadState() {
  dpadActive.forward = false;
  dpadActive.backward = false;
  dpadActive.left = false;
  dpadActive.right = false;
  dpadVelocity.set(0, 0, 0);
  for (const btn of dpadButtons) {
    btn.classList.remove('is-pressed');
  }
}

// Render-on-demand scheduler with software WebGL fence pacing
let frameId = 0;
let renderBusy = false;
let renderDirty = false;
let lastFrameTime = performance.now();

function afterDraw(cb) {
  const gl = renderer.getContext();
  if (gl && typeof gl.fenceSync === 'function') {
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        frameId = window.setTimeout(cb, 80);
      }
    };
    frameId = window.setTimeout(poll, 5);
  } else {
    frameId = window.setTimeout(cb, 80);
  }
}

function stepFrame(now) {
  const dt = Math.min(Math.max((now - lastFrameTime) / 1000, 0.001), 0.1);
  lastFrameTime = now;
  let needsMore = false;

  if (mode === 'orbit') {
    if (transition.active) {
      const lambda = isSoftwareGl ? 100 : 7.5;
      camera.position.x = THREE.MathUtils.damp(
        camera.position.x,
        transition.targetPos.x,
        lambda,
        dt,
      );
      camera.position.y = THREE.MathUtils.damp(
        camera.position.y,
        transition.targetPos.y,
        lambda,
        dt,
      );
      camera.position.z = THREE.MathUtils.damp(
        camera.position.z,
        transition.targetPos.z,
        lambda,
        dt,
      );
      controls.target.x = THREE.MathUtils.damp(
        controls.target.x,
        transition.targetLook.x,
        lambda,
        dt,
      );
      controls.target.y = THREE.MathUtils.damp(
        controls.target.y,
        transition.targetLook.y,
        lambda,
        dt,
      );
      controls.target.z = THREE.MathUtils.damp(
        controls.target.z,
        transition.targetLook.z,
        lambda,
        dt,
      );
      const posDist = camera.position.distanceTo(transition.targetPos);
      const lookDist = controls.target.distanceTo(transition.targetLook);
      if (posDist < 0.015 && lookDist < 0.015) {
        camera.position.copy(transition.targetPos);
        controls.target.copy(transition.targetLook);
        transition.active = false;
      } else {
        needsMore = true;
      }
    }
    // Camera-relative D-pad navigation in Orbit mode (preserves OrbitControls completely)
    const dpadForward = (dpadActive.forward ? 1 : 0) - (dpadActive.backward ? 1 : 0);
    const dpadRight = (dpadActive.right ? 1 : 0) - (dpadActive.left ? 1 : 0);
    if (dpadForward !== 0 || dpadRight !== 0 || dpadVelocity.lengthSq() > 0.0004) {
      if (dpadForward !== 0 || dpadRight !== 0) {
        transition.active = false;
      }
      camera.getWorldDirection(_vForward);
      _vForward.y = 0;
      if (_vForward.lengthSq() < 1e-6) _vForward.set(0, 0, -1);
      _vForward.normalize();
      _vRight.crossVectors(_vForward, camera.up).normalize();

      _vA.set(0, 0, 0);
      _vA.addScaledVector(_vForward, dpadForward);
      _vA.addScaledVector(_vRight, dpadRight);
      if (_vA.lengthSq() > 0) _vA.normalize().multiplyScalar(3.1);

      const damp = isSoftwareGl ? 18 : 10;
      dpadVelocity.x = THREE.MathUtils.damp(dpadVelocity.x, _vA.x, damp, dt);
      dpadVelocity.z = THREE.MathUtils.damp(dpadVelocity.z, _vA.z, damp, dt);

      _vB.set(dpadVelocity.x * dt, 0, dpadVelocity.z * dt);
      resolveWalkCollision(camera.position, _vB);
      if (_vB.x === 0) dpadVelocity.x = 0;
      if (_vB.z === 0) dpadVelocity.z = 0;

      const prevX = camera.position.x;
      const prevZ = camera.position.z;
      camera.position.x += _vB.x;
      camera.position.z += _vB.z;
      clampHorizontalBounds(camera.position);
      controls.target.x += camera.position.x - prevX;
      controls.target.z += camera.position.z - prevZ;
      needsMore = true;
    }

    const dampingChanged = controls.update();
    if (controls.enableDamping && dampingChanged) {
      needsMore = true;
    }
  } else {
    // Fixed 5-foot (1524 mm) first-person human walking controller
    const moveForward = THREE.MathUtils.clamp(
      (walkKeys.has('KeyW') || walkKeys.has('ArrowUp') || dpadActive.forward ? 1 : 0) -
        (walkKeys.has('KeyS') || walkKeys.has('ArrowDown') || dpadActive.backward ? 1 : 0),
      -1,
      1,
    );
    const moveRight = THREE.MathUtils.clamp(
      (walkKeys.has('KeyD') || walkKeys.has('ArrowRight') || dpadActive.right ? 1 : 0) -
        (walkKeys.has('KeyA') || walkKeys.has('ArrowLeft') || dpadActive.left ? 1 : 0),
      -1,
      1,
    );
    const isBrisk = walkKeys.has('ShiftLeft') || walkKeys.has('ShiftRight');
    const targetSpeed = isBrisk ? WALK_RUN_SPEED : WALK_SPEED;

    _vForward.set(-Math.sin(walkState.yaw), 0, -Math.cos(walkState.yaw));
    _vRight.set(Math.cos(walkState.yaw), 0, -Math.sin(walkState.yaw));

    _vA.set(0, 0, 0);
    _vA.addScaledVector(_vForward, moveForward);
    _vA.addScaledVector(_vRight, moveRight);
    if (_vA.lengthSq() > 0) _vA.normalize().multiplyScalar(targetSpeed);

    // Smooth human acceleration / deceleration (no teleporting or instant stops)
    const accelDamp = isSoftwareGl ? 16 : 9.5;
    walkState.velocity.x = THREE.MathUtils.damp(walkState.velocity.x, _vA.x, accelDamp, dt);
    walkState.velocity.y = 0; // Eye height NEVER changes
    walkState.velocity.z = THREE.MathUtils.damp(walkState.velocity.z, _vA.z, accelDamp, dt);

    _vB.set(walkState.velocity.x * dt, 0, walkState.velocity.z * dt);
    resolveWalkCollision(walkState.pos, _vB);
    if (_vB.x === 0) walkState.velocity.x = 0;
    if (_vB.z === 0) walkState.velocity.z = 0;

    walkState.pos.x += _vB.x;
    walkState.pos.z += _vB.z;
    walkState.pos.y = WALK_EYE_HEIGHT; // Locked strictly at 1524 mm
    clampHorizontalBounds(walkState.pos);

    // Subtle human head-bob & horizontal sway driven strictly by actual ground speed
    const actualSpeed = Math.hypot(_vB.x, _vB.z) / dt;
    const isMoving = actualSpeed > 0.08;
    const targetBobW = isMoving ? Math.min(1, actualSpeed / WALK_SPEED) : 0;
    walkState.bobWeight = THREE.MathUtils.damp(walkState.bobWeight, targetBobW, isSoftwareGl ? 14 : 8.5, dt);

    if (walkState.bobWeight > 0.004) {
      // Natural step cadence (~1.8 steps/s normal walk, faster on brisk walk)
      const cadence = 6.2 + (actualSpeed / WALK_RUN_SPEED) * 3.8;
      walkState.bobPhase = (walkState.bobPhase + dt * cadence) % (Math.PI * 2);
      const bobY = Math.sin(walkState.bobPhase * 2) * WALK_BOB_AMP_Y * walkState.bobWeight;
      const swayMag = Math.cos(walkState.bobPhase) * WALK_SWAY_AMP_X * walkState.bobWeight;
      walkState.bobOffsetY = THREE.MathUtils.damp(walkState.bobOffsetY, bobY, 16, dt);
      walkState.swayOffsetX = THREE.MathUtils.damp(walkState.swayOffsetX, _vRight.x * swayMag, 16, dt);
      walkState.swayOffsetZ = THREE.MathUtils.damp(walkState.swayOffsetZ, _vRight.z * swayMag, 16, dt);
    } else {
      // Smoothly settle back to EXACTLY 1.524 m when standing still
      walkState.bobOffsetY = THREE.MathUtils.damp(walkState.bobOffsetY, 0, 12, dt);
      walkState.swayOffsetX = THREE.MathUtils.damp(walkState.swayOffsetX, 0, 12, dt);
      walkState.swayOffsetZ = THREE.MathUtils.damp(walkState.swayOffsetZ, 0, 12, dt);
      if (Math.abs(walkState.bobOffsetY) < 0.0002) walkState.bobOffsetY = 0;
      if (Math.abs(walkState.swayOffsetX) < 0.0002) walkState.swayOffsetX = 0;
      if (Math.abs(walkState.swayOffsetZ) < 0.0002) walkState.swayOffsetZ = 0;
    }

    applyWalkCameraTransform();

    if (
      moveForward !== 0 ||
      moveRight !== 0 ||
      walkState.velocity.lengthSq() > 0.0004 ||
      walkState.bobWeight > 0.004 ||
      Math.abs(walkState.bobOffsetY) > 0 ||
      Math.abs(walkState.swayOffsetX) > 0 ||
      Math.abs(walkState.swayOffsetZ) > 0
    ) {
      needsMore = true;
    }
  }

  renderer.render(scene, camera);
  return needsMore;
}

function requestRender() {
  if (renderBusy) {
    renderDirty = true;
    return;
  }
  renderBusy = true;
  frameId = window.requestAnimationFrame((now) => {
    renderDirty = false;
    const needsMore = stepFrame(now);
    const done = () => {
      renderBusy = false;
      if (renderDirty || needsMore) requestRender();
    };
    if (isSoftwareGl) afterDraw(done);
    else done();
  });
}

// Cancel scripted transitions whenever user takes control
controls.addEventListener('start', () => {
  transition.active = false;
});
controls.addEventListener('change', () => {
  if (mode === 'orbit') requestRender();
});

// UI Helpers
function setCeilingHidden(hidden) {
  ceilingHidden = hidden;
  for (const mesh of ceilingMeshes) {
    if (mesh.userData.replacedByBaffle) {
      mesh.visible = false;
    } else {
      mesh.visible = !hidden;
    }
  }
  ceilingToggleBtn.classList.toggle('is-active', hidden);
  ceilingToggleBtn.setAttribute('aria-pressed', String(hidden));
  ceilingToggleBtn.textContent = hidden ? 'Show Ceiling' : 'Hide Ceiling';
  renderer.shadowMap.needsUpdate = true;
  requestRender();
}

function setMode(nextMode, restoreOrbit = true) {
  if (mode === nextMode) return;
  const prevMode = mode;
  mode = nextMode;
  modeOrbitBtn.classList.toggle('is-active', mode === 'orbit');
  modeWalkBtn.classList.toggle('is-active', mode === 'walk');
  controls.enabled = mode === 'orbit';
  walkHint.hidden = mode !== 'walk';
  transition.active = false;
  walkKeys.clear();
  walkState.velocity.set(0, 0, 0);
  walkState.dragging = false;
  walkState.bobWeight = 0;
  walkState.bobOffsetY = 0;
  walkState.swayOffsetX = 0;
  walkState.swayOffsetZ = 0;
  clearDpadState();

  if (mode === 'walk') {
    // Save exact Preview/Orbit camera state so exiting Walk Mode restores it verbatim
    savedOrbitState.valid = true;
    savedOrbitState.pos.copy(camera.position);
    savedOrbitState.target.copy(controls.target);
    savedOrbitState.fov = camera.fov;
    savedOrbitState.lensMm = activeLensMm;
    savedOrbitState.ceilingHidden = ceilingHidden;

    if (ceilingHidden) {
      setCeilingHidden(false);
    }

    // Determine reliable grounded starting pose at EXACTLY 1524 mm (5 ft) eye height
    const isElevatedOrOutside =
      camera.position.y > 3.5 ||
      activePreset === 'floorplan' ||
      camera.position.z < -26 ||
      camera.position.z > 2 ||
      camera.position.x < -7 ||
      camera.position.x > 14;

    if (isElevatedOrOutside) {
      walkState.startPos.set(...WALK_START_DEFAULT.pos);
      walkState.startYaw = computeYawFromLook(
        WALK_START_DEFAULT.pos[0],
        WALK_START_DEFAULT.pos[2],
        WALK_START_DEFAULT.target[0],
        WALK_START_DEFAULT.target[2],
      );
    } else {
      walkState.startPos.set(camera.position.x, WALK_EYE_HEIGHT, camera.position.z);
      camera.getWorldDirection(_vForward);
      walkState.startYaw = wrapAngleRad(Math.atan2(-_vForward.x, -_vForward.z));
    }

    walkState.pos.copy(walkState.startPos);
    walkState.yaw = walkState.startYaw;
    walkState.pitch = 0; // Perfectly upright level horizon on entry
    walkState.bobPhase = 0;

    camera.fov = WALK_FOV;
    camera.updateProjectionMatrix();
    applyWalkCameraTransform();
  } else if (prevMode === 'walk') {
    // Release Pointer Lock cleanly if active
    if (document.pointerLockElement === renderer.domElement && document.exitPointerLock) {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore sandboxed iframe exit errors
      }
    }
    walkState.pointerLocked = false;

    if (restoreOrbit && savedOrbitState.valid) {
      if (savedOrbitState.ceilingHidden !== ceilingHidden) {
        setCeilingHidden(savedOrbitState.ceilingHidden);
      }
      camera.fov = savedOrbitState.fov;
      activeLensMm = savedOrbitState.lensMm;
      camera.updateProjectionMatrix();
      camera.position.copy(savedOrbitState.pos);
      controls.target.copy(savedOrbitState.target);
      controls.update();
    } else {
      camera.fov = lensToVerticalFov(activeLensMm, camera.aspect);
      camera.updateProjectionMatrix();
      _vB.set(0, 0, -4).applyQuaternion(camera.quaternion).add(camera.position);
      controls.target.copy(_vB);
      controls.update();
    }
  }
  requestRender();
}

function setLensFocalLength(lensMm) {
  activeLensMm = THREE.MathUtils.clamp(Number(lensMm) || 28, 24, 35);
  camera.fov = mode === 'walk' ? WALK_FOV : lensToVerticalFov(activeLensMm, camera.aspect);
  camera.updateProjectionMatrix();
  if (lensSelect && Number(lensSelect.value) !== activeLensMm) {
    lensSelect.value = String(activeLensMm);
  }
  requestRender();
}

function setExposureEv(ev) {
  currentExposureEv = THREE.MathUtils.clamp(Number(ev), -1.5, 1.5);
  renderer.toneMappingExposure = evToExposure(currentExposureEv);
  if (exposureRange) exposureRange.value = String(currentExposureEv);
  if (exposureValue) {
    exposureValue.textContent = `${currentExposureEv >= 0 ? '+' : ''}${currentExposureEv.toFixed(2)}`;
  }
  requestRender();
}

function applyPreset(key, immediate = false) {
  const preset = CAMERA_PRESETS[key];
  if (!preset) return;
  activePreset = key;

  for (const btn of presetButtons) {
    btn.classList.toggle('is-active', btn.dataset.preset === key);
  }

  if (typeof preset.hideCeiling === 'boolean' && preset.hideCeiling !== ceilingHidden) {
    setCeilingHidden(preset.hideCeiling);
  }

  if (typeof preset.lensMm === 'number') {
    setLensFocalLength(preset.lensMm);
  }

  if (mode !== 'orbit') {
    setMode('orbit', false);
  }

  if (immediate || isSoftwareGl) {
    transition.active = false;
    camera.position.fromArray(preset.pos);
    controls.target.fromArray(preset.target);
    controls.update();
    requestRender();
  } else {
    transition.targetPos.fromArray(preset.pos);
    transition.targetLook.fromArray(preset.target);
    transition.active = true;
    lastFrameTime = performance.now();
    requestRender();
  }
}

function applyLighting(presetKey) {
  const p = LIGHTING_PRESETS[presetKey] || LIGHTING_PRESETS.studio;
  scene.background.setHex(p.bg);
  scene.fog.color.setHex(p.fog);
  scene.fog.near = p.fogNear;
  scene.fog.far = p.fogFar;
  skyDomeMat.uniforms.topColor.value.setHex(p.skyTop);
  skyDomeMat.uniforms.horizonColor.value.setHex(p.skyHorizon);
  setExposureEv(p.exposureEv);
  scene.environmentIntensity = p.envIntensity;

  hemiLight.color.setHex(p.hemiSky);
  hemiLight.groundColor.setHex(p.hemiGround);
  hemiLight.intensity = p.hemiIntensity;

  keyLight.color.setHex(p.keyColor);
  keyLight.intensity = p.keyIntensity;
  keyLight.position.fromArray(p.keyPos);

  fillLight.color.setHex(p.fillColor);
  fillLight.intensity = p.fillIntensity;
  fillLight.position.fromArray(p.fillPos);

  rimLight.color.setHex(p.rimColor);
  rimLight.intensity = p.rimIntensity;
  rimLight.position.fromArray(p.rimPos);

  for (const pl of practicalLights) {
    pl.color.setHex(pl.userData.fixedColor ?? p.practicalColor);
    pl.intensity = pl.userData.baseIntensity * p.practicalScale;
  }
  for (const sl of spotLights) {
    sl.intensity = sl.userData.baseIntensity * p.practicalScale;
  }
  for (const rl of areaLights) {
    rl.intensity = rl.userData.baseIntensity * (p.areaScale ?? 1.0);
  }
  for (const wl of windowAreaLights) {
    wl.intensity = wl.userData.baseIntensity * (p.windowScale ?? 1.0);
  }

  groundMat.color.setHex(p.bg).offsetHSL(0, 0, -0.05);
  renderer.shadowMap.needsUpdate = true;
  requestRender();
}

function cleanDisplayName(rawName) {
  if (!rawName) return 'Hospital Element';
  return rawName.replace(/\.\d+$/, '').replace(/_/g, ' ').trim();
}

// Classify ceiling/overhead nodes for cutaway floorplan viewing
const CEILING_PATTERN =
  /ceiling|t-grid|acoustic tile|recessed led|led panel|hvac diffuser|ac square diffuser|smoke detector|canopy solid structural slab|canopy recessed/i;

// Exact double-height lobby cavity bounds verified from GLB node coordinates
const DOUBLE_HEIGHT_CAVITY = {
  minX: 0.02,
  maxX: 7.68,
  minZ: -17.48,
  maxZ: -11.18,
  plenumY: 6.175,
  baffleBottomY: 5.93,
  baffleHeight: 0.175,
  baffleWidth: 0.052,
  bafflePitch: 0.138,
  ledBaysX: [1.92, 3.85, 5.78],
};

function isOldDoubleHeightCeilingNode(label, center) {
  if (center.y < 5.55 || center.y > 6.32) return false;
  if (
    center.x < DOUBLE_HEIGHT_CAVITY.minX - 0.12 ||
    center.x > DOUBLE_HEIGHT_CAVITY.maxX + 0.12 ||
    center.z < DOUBLE_HEIGHT_CAVITY.minZ - 0.12 ||
    center.z > DOUBLE_HEIGHT_CAVITY.maxZ + 0.12
  ) {
    return false;
  }
  return CEILING_PATTERN.test(label);
}

// Build composite architectural linear baffle ceiling with dark acoustic plenum,
// satin aluminum slats, cross carrier rails, and 3 integrated continuous linear LED strips
// with dark spacer coupler bridges matching the user's reference photo.
function buildDoubleHeightBaffleCeiling() {
  if (baffleCeilingGroup) {
    scene.remove(baffleCeilingGroup);
    baffleCeilingGroup.traverse((child) => {
      if (child.isMesh) {
        child.geometry?.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m?.dispose());
        } else {
          child.material?.dispose();
        }
      }
    });
    baffleCeilingGroup = null;
  }

  const group = new THREE.Group();
  group.name = 'Double-Height Linear Baffle Ceiling';

  const {
    minX,
    maxX,
    minZ,
    maxZ,
    plenumY,
    baffleBottomY,
    baffleHeight,
    baffleWidth,
    bafflePitch,
    ledBaysX,
  } = DOUBLE_HEIGHT_CAVITY;

  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const centerX = (minX + maxX) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;
  const baffleCenterY = baffleBottomY + baffleHeight * 0.5;

  // 1. Clean architectural neutral-white acoustic plenum deck (never dark/black!)
  const plenumGeo = new THREE.PlaneGeometry(spanX + 0.04, spanZ + 0.04);
  const plenumMat = new THREE.MeshStandardMaterial({
    color: 0xeae9e6,
    roughness: 0.86,
    metalness: 0.02,
    envMapIntensity: 0.62,
    side: THREE.DoubleSide,
  });
  plenumMat.name = 'Double-height off-white acoustic plenum';
  const plenumMesh = new THREE.Mesh(plenumGeo, plenumMat);
  plenumMesh.rotation.x = Math.PI / 2;
  plenumMesh.position.set(centerX, plenumY, centerZ);
  plenumMesh.receiveShadow = !isSoftwareGl;
  plenumMesh.name = 'Double-Height Acoustic Plenum';
  group.add(plenumMesh);

  // Subtle light architectural perimeter trim & cross rails framing the ceiling cleanly
  const valanceMat = new THREE.MeshStandardMaterial({
    color: 0xd0ccc4,
    roughness: 0.65,
    metalness: 0.14,
    envMapIntensity: 0.42,
  });
  valanceMat.name = 'Double-height baffle perimeter trim';
  const sideRailGeo = new THREE.BoxGeometry(0.035, 0.22, spanZ);
  const endRailGeo = new THREE.BoxGeometry(spanX, 0.22, 0.035);
  const railLeft = new THREE.Mesh(sideRailGeo, valanceMat);
  railLeft.position.set(minX + 0.015, baffleCenterY + 0.05, centerZ);
  const railRight = new THREE.Mesh(sideRailGeo, valanceMat);
  railRight.position.set(maxX - 0.015, baffleCenterY + 0.05, centerZ);
  const railFront = new THREE.Mesh(endRailGeo, valanceMat);
  railFront.position.set(centerX, baffleCenterY + 0.05, minZ + 0.015);
  const railBack = new THREE.Mesh(endRailGeo, valanceMat);
  railBack.position.set(centerX, baffleCenterY + 0.05, maxZ - 0.015);
  group.add(railLeft, railRight, railFront, railBack);

  // 2. Transverse light suspension carrier rails tucked above the baffles
  const carrierCount = 5;
  const carrierGeo = new THREE.BoxGeometry(spanX - 0.04, 0.038, 0.032);
  const carrierMesh = new THREE.InstancedMesh(carrierGeo, valanceMat, carrierCount);
  carrierMesh.name = 'Baffle Suspension Carrier Rail';
  const _m = new THREE.Matrix4();
  for (let i = 0; i < carrierCount; i++) {
    const z = minZ + 0.55 + ((spanZ - 1.1) * i) / (carrierCount - 1);
    _m.makeTranslation(centerX, baffleBottomY + baffleHeight + 0.025, z);
    carrierMesh.setMatrixAt(i, _m);
  }
  carrierMesh.instanceMatrix.needsUpdate = true;
  carrierMesh.computeBoundingSphere();
  group.add(carrierMesh);

  // 3. Parallel linear ceiling slats in realistic satin-matte coffee-brown walnut wood
  //    (exact original count, positions, width, height, length, and spacing preserved!)
  const bafflePositions = [];
  for (let x = minX + 0.085; x <= maxX - 0.085; x += bafflePitch) {
    // Clear the bay center cleanly wherever a linear LED housing sits
    const collidesLed = ledBaysX.some((lx) => Math.abs(x - lx) < 0.095);
    if (!collidesLed) bafflePositions.push(x);
  }

  const baffleLen = spanZ - 0.04;
  const baffleGeo = new THREE.BoxGeometry(baffleWidth, baffleHeight, baffleLen);
  // Remap UVs so U always runs along each slat's Z length (both sides and bottom face!)
  // at natural physical board scale (1 repeat / 2.2 m along length, 0.28 m across width/height).
  {
    const posAttr = baffleGeo.attributes.position;
    const normAttr = baffleGeo.attributes.normal;
    const uvAttr = baffleGeo.attributes.uv;
    for (let vi = 0; vi < posAttr.count; vi++) {
      const px = posAttr.getX(vi);
      const py = posAttr.getY(vi);
      const pz = posAttr.getZ(vi);
      const nx = Math.abs(normAttr.getX(vi));
      const ny = Math.abs(normAttr.getY(vi));
      if (nx > 0.5) {
        // Side faces (+X / -X): grain follows Z length
        uvAttr.setXY(vi, (pz + baffleLen * 0.5) / 2.2, (py + baffleHeight * 0.5) / 0.28);
      } else if (ny > 0.5) {
        // Underside & top faces (-Y / +Y): grain follows Z length (never sideways!)
        uvAttr.setXY(vi, (pz + baffleLen * 0.5) / 2.2, (px + baffleWidth * 0.5) / 0.28);
      } else {
        // End caps (+Z / -Z)
        uvAttr.setXY(vi, (px + baffleWidth * 0.5) / 0.28, (py + baffleHeight * 0.5) / 0.28);
      }
    }
    uvAttr.needsUpdate = true;
  }

  const baffleMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: coffeeWalnutTex.albedoMap,
    roughnessMap: coffeeWalnutTex.roughnessMap,
    bumpMap: coffeeWalnutTex.bumpMap,
    bumpScale: 0.0022,
    metalness: 0.0,
    roughness: 1.0,
    envMapIntensity: 0.28,
  });
  baffleMat.name = 'Coffee-brown natural walnut ceiling slat';
  const baffleInst = new THREE.InstancedMesh(
    baffleGeo,
    baffleMat,
    bafflePositions.length,
  );
  baffleInst.name = 'Coffee-Brown Walnut Ceiling Slat';
  // Keep overhead slats shadow-free so interior daylight reaches the floor evenly
  baffleInst.castShadow = false;
  baffleInst.receiveShadow = !isSoftwareGl;

  const _tint = new THREE.Color();
  for (let i = 0; i < bafflePositions.length; i++) {
    _m.makeTranslation(bafflePositions[i], baffleCenterY, centerZ);
    baffleInst.setMatrixAt(i, _m);
    // Subtle natural walnut board-to-board tonal variation (neutral coffee-brown)
    const h = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
    const tone = 0.90 + (h - Math.floor(h)) * 0.16;
    _tint.setRGB(tone, tone * 0.99, tone * 0.97, THREE.SRGBColorSpace);
    baffleInst.setColorAt(i, _tint);
  }
  baffleInst.instanceMatrix.needsUpdate = true;
  if (baffleInst.instanceColor) baffleInst.instanceColor.needsUpdate = true;
  baffleInst.computeBoundingSphere();
  group.add(baffleInst);

  // 4. Three integrated continuous linear LED light channels with light-grey spacer couplers
  const housingWidth = 0.118;
  const diffuserWidth = 0.082;
  const ledY = baffleBottomY + 0.012;
  const segmentCount = 4;
  const gapBetweenSegments = 0.11;
  const usableZ = spanZ - 0.24;
  const segLen =
    (usableZ - gapBetweenSegments * (segmentCount - 1)) / segmentCount;

  const flangeGeo = new THREE.BoxGeometry(0.018, 0.145, spanZ - 0.04);
  const flangeMat = new THREE.MeshStandardMaterial({
    color: 0xd6d2cc,
    metalness: 0.30,
    roughness: 0.38,
    envMapIntensity: 0.45,
  });
  flangeMat.name = 'Linear LED aluminium channel housing';

  const diffuserGeo = new THREE.BoxGeometry(diffuserWidth, 0.022, segLen);
  const diffuserMat = new THREE.MeshStandardMaterial({
    color: 0xf7faff,
    emissive: 0xf7faff,
    emissiveIntensity: 1.50,
    roughness: 0.24,
    metalness: 0.0,
  });
  diffuserMat.name = 'Linear LED neutral-white recessed diffuser';

  const bridgeGeo = new THREE.BoxGeometry(diffuserWidth + 0.01, 0.042, gapBetweenSegments);
  const bridgeMat = new THREE.MeshStandardMaterial({
    color: 0x9c9892,
    metalness: 0.32,
    roughness: 0.48,
  });
  bridgeMat.name = 'Linear LED slate-grey spacer coupler';

  const flangeInst = new THREE.InstancedMesh(flangeGeo, flangeMat, ledBaysX.length * 2);
  flangeInst.name = 'Linear LED Channel Trim';
  const diffuserInst = new THREE.InstancedMesh(
    diffuserGeo,
    diffuserMat,
    ledBaysX.length * segmentCount,
  );
  diffuserInst.name = 'Linear LED 4200K Light Strip';
  const bridgeInst = new THREE.InstancedMesh(
    bridgeGeo,
    bridgeMat,
    ledBaysX.length * (segmentCount - 1),
  );
  bridgeInst.name = 'Linear LED Dark Spacer Coupler';

  let fi = 0;
  let di = 0;
  let bi = 0;
  for (const lx of ledBaysX) {
    // Left & right slim aluminium side walls of the linear LED channel
    _m.makeTranslation(lx - (housingWidth * 0.5 - 0.009), baffleCenterY - 0.012, centerZ);
    flangeInst.setMatrixAt(fi++, _m);
    _m.makeTranslation(lx + (housingWidth * 0.5 - 0.009), baffleCenterY - 0.012, centerZ);
    flangeInst.setMatrixAt(fi++, _m);

    // Segmented continuous LED diffusers + dark intermediate couplers
    const startZ = minZ + 0.12 + segLen * 0.5;
    for (let s = 0; s < segmentCount; s++) {
      const sz = startZ + s * (segLen + gapBetweenSegments);
      _m.makeTranslation(lx, ledY, sz);
      diffuserInst.setMatrixAt(di++, _m);

      if (s < segmentCount - 1) {
        const bz = sz + segLen * 0.5 + gapBetweenSegments * 0.5;
        _m.makeTranslation(lx, ledY + 0.01, bz);
        bridgeInst.setMatrixAt(bi++, _m);
      }
    }
  }
  flangeInst.instanceMatrix.needsUpdate = true;
  flangeInst.computeBoundingSphere();
  diffuserInst.instanceMatrix.needsUpdate = true;
  diffuserInst.computeBoundingSphere();
  bridgeInst.instanceMatrix.needsUpdate = true;
  bridgeInst.computeBoundingSphere();

  group.add(flangeInst, diffuserInst, bridgeInst);
  scene.add(group);
  baffleCeilingGroup = group;

  // Register every baffle ceiling mesh so Hide Ceiling / Floorplan hides it cleanly
  group.traverse((child) => {
    if (child.isMesh) {
      ceilingMeshes.push(child);
      selectableMeshes.push(child);
    }
  });
}

// Old GLB reception desk, branding elements & duplicate right-side monitor replaced by the mirrored curved design
const OLD_RECEPTION_PATTERN =
  /^(Reception curved Corian fascia|Reception continuous Corian worktop|Reception recessed timber toe kick|Reception timber fluting base|Accessible desk rear panel|Accessible reception solid surface|Accessible side panel|RECEPTION|Reception succulent|Branding curved timber panel|Branding sealed fluted timber|Reception peach stone backdrop|Staff lower worktop|Computer monitor|Keyboard|Monitor base|Monitor support|Mouse)$/i;

// Remove decorative wall panels, cladding, artwork, planters, and lounge seating/table outside
// reception and functional service counters so walls stay simple painted plaster.
const DECORATIVE_REMOVAL_PATTERN =
  /^(Waiting vertical timber feature|Waiting textured mineral wall field|Sage cleanable wall cladding|Expanded washable wall protection|Consultation wood laminate upper wall|Consultation inset accent panel|Consultation ceiling timber profile|Stone panel fine joint|Framed acoustic art|Matte art backing|Natural floor planter|potted_plant_02_(dirt|leaves|pot)|potted_plant_04_(dirt|ground|plant|pot)|Doctor lounge sofa stage|Doctor lounge coffee table|Doctor lounge table base|Doctor lounge shared storage)(\.\d+)?$/i;

// Permanent Door Opening Rule (applies to current and all future 3D models):
// Every room entrance door hinges on the RIGHT jamb when viewed from outside looking in,
// and swings inward toward the right-hand side so that at 90° open the leaf rests parallel
// to the interior right-side wall. Normalized to scale (1,1,1) to fix mirrored exports;
// exterior main entrance doors stay untouched for safety/egress clearance.
const PERMANENT_DOOR_RULE_OPEN_DEG = 18;

function computeRightHandInwardDoorYawDeg(inwardDir, openAngleDeg = PERMANENT_DOOR_RULE_OPEN_DEG) {
  const [fx, , fz] = inwardDir;
  // Viewer right vector (outside looking in, Y-up): R = F x UP = (-fz, 0, fx)
  const rx = -fz;
  const rz = fx;
  const a = THREE.MathUtils.degToRad(openAngleDeg);
  // Closed door runs from right jamb toward left jamb (-R); inward swing adds +F
  const leafX = -rx * Math.cos(a) + fx * Math.sin(a);
  const leafZ = -rz * Math.cos(a) + fz * Math.sin(a);
  return THREE.MathUtils.radToDeg(Math.atan2(-leafZ, leafX));
}

function makeDoorRule(pos, inwardDir, openAngleDeg = PERMANENT_DOOR_RULE_OPEN_DEG) {
  return {
    pos,
    inwardDir,
    closedYawDeg: computeRightHandInwardDoorYawDeg(inwardDir, 0),
    yawDeg: computeRightHandInwardDoorYawDeg(inwardDir, openAngleDeg),
    fullOpenYawDeg: computeRightHandInwardDoorYawDeg(inwardDir, 90),
  };
}

const ROOM_DOOR_RULES = {
  'Doctor door hinge 1': makeDoorRule([3.894, 0, -3.55], [0, 0, 1]),
  'Doctor door hinge 2': makeDoorRule([2.904, 0, -3.55], [0, 0, 1]),
  'Expanded door hinge 03': makeDoorRule([7.745, 0, -3.6325], [1, 0, 0], 90),
  'Expanded door hinge 04': makeDoorRule([7.745, 0, -5.1], [1, 0, 0], 0),
  'Expanded door hinge 05': makeDoorRule([12.454, 0, -14.305], [-1, 0, 0]),
  'Expanded door hinge 06': makeDoorRule([12.454, 0, -15.295], [-1, 0, 0]),
  'Expanded door hinge 07': makeDoorRule([-4.721, 0, -13.405], [1, 0, 0]),
  'Expanded door hinge 08': makeDoorRule([-4.721, 0, -14.395], [1, 0, 0]),
  'Expanded door hinge Lounge': makeDoorRule([-0.05, 0, -4.5], [-1, 0, 0]),
  'Expanded door hinge Store': makeDoorRule([-4.19, 0, -8.213], [0, 0, 1]),
};

// Procedural soft 3000K LED cove gradient glow texture (zero dots, smooth architectural wash)
function createLedGlowGradientTexture(direction = 'vertical') {
  const canvas = document.createElement('canvas');
  canvas.width = direction === 'vertical' ? 64 : 256;
  canvas.height = direction === 'vertical' ? 256 : 64;
  const ctx = canvas.getContext('2d');
  const grad =
    direction === 'vertical'
      ? ctx.createLinearGradient(0, 0, 0, canvas.height)
      : ctx.createLinearGradient(canvas.width, 0, 0, 0);
  grad.addColorStop(0.0, 'rgba(255, 232, 184, 0.85)');
  grad.addColorStop(0.28, 'rgba(255, 214, 148, 0.48)');
  grad.addColorStop(0.62, 'rgba(255, 200, 128, 0.16)');
  grad.addColorStop(1.0, 'rgba(255, 195, 120, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Re-project wood UVs cleanly so grain follows real board direction across curved corners
function applyWoodUvs(geo, mode = 'vertical') {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const ny = Math.abs(norm.getY(i));
    if (mode === 'vertical') {
      if (ny < 0.6) {
        uv[i * 2] = (px + pz) / 0.85;
        uv[i * 2 + 1] = py / 0.90;
      } else {
        uv[i * 2] = px / 0.85;
        uv[i * 2 + 1] = pz / 0.90;
      }
    } else {
      // Horizontal wood grain running strictly along desk width (X)
      if (ny > 0.6) {
        uv[i * 2] = px / 1.35;
        uv[i * 2 + 1] = pz / 0.62;
      } else {
        uv[i * 2] = (px + pz * 0.35) / 1.35;
        uv[i * 2 + 1] = py / 0.42;
      }
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

// Build mirrored curved warm-ivory & natural oak reception desk matching the user's attached
// reference image (wood wing on viewer LEFT / +X, floating curved cream fascia center-to-RIGHT / -X)
// while preserving Royal Bloom Hospital signage, walls, backdrop, and ergonomic staff workstation.
function buildSignatureReception() {
  if (receptionGroup) {
    scene.remove(receptionGroup);
    receptionGroup.traverse((child) => {
      if (child.isMesh) {
        child.geometry?.dispose();
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const m of mats) {
          if (m?.userData?.localMap) m.map?.dispose?.();
          m?.dispose?.();
        }
      }
    });
    receptionGroup = null;
  }

  const group = new THREE.Group();
  group.name = 'Signature Curved Reception';

  // --- Materials tuned for AgX -0.30 EV (warm creamy ivory + natural warm oak) ---
  const ivoryMat = new THREE.MeshPhysicalMaterial({
    color: 0xd9cbb6, // Warm creamy ivory / soft linen beige (never grey or cold white)
    roughness: 0.64,
    metalness: 0.0,
    specularIntensity: 0.14,
    clearcoat: 0.06,
    clearcoatRoughness: 0.42,
    envMapIntensity: 0.14,
  });
  ivoryMat.name = 'Warm ivory satin-matte solid surface';

  const plinthIvoryMat = new THREE.MeshPhysicalMaterial({
    color: 0xd1c2ac,
    roughness: 0.68,
    metalness: 0.0,
    specularIntensity: 0.12,
    clearcoat: 0.04,
    clearcoatRoughness: 0.48,
    envMapIntensity: 0.12,
  });
  plinthIvoryMat.name = 'Warm ivory integrated reception base';

  const oakVertMat = new THREE.MeshStandardMaterial({
    map: oakVerticalTex,
    color: 0xf4eadb,
    roughness: 0.56,
    roughnessMap: woodRoughMap,
    metalness: 0.0,
    envMapIntensity: 0.30,
  });
  oakVertMat.name = 'Natural warm oak vertical veneer';

  const oakHorizMat = new THREE.MeshStandardMaterial({
    map: oakHorizontalTex,
    color: 0xf4eadb,
    roughness: 0.52,
    roughnessMap: woodRoughMap,
    metalness: 0.0,
    envMapIntensity: 0.32,
  });
  oakHorizMat.name = 'Natural warm oak horizontal slab';

  const backdropMat = new THREE.MeshStandardMaterial({
    map: travertineWallTex,
    color: 0xf2ece1,
    roughness: 1.0,
    roughnessMap: plasterRoughMap,
    metalness: 0.0,
    envMapIntensity: 0.14,
  });
  backdropMat.name = 'Matte beige travertine reception feature wall';

  // Soft 3000K warm-white LED diffuser (zero exposed dots, gentle architectural luminance)
  const coveLedMat = new THREE.MeshStandardMaterial({
    color: 0xfff3dc,
    emissive: 0xffd592,
    emissiveIntensity: 1.35,
    roughness: 0.35,
    metalness: 0.0,
  });
  coveLedMat.name = 'Warm 3000K indirect LED cove diffuser';

  const backdropLedMat = new THREE.MeshStandardMaterial({
    color: 0xfff8ec,
    emissive: 0xfff2dc,
    emissiveIntensity: 1.05,
    roughness: 0.25,
    metalness: 0.0,
  });
  backdropLedMat.name = 'Subtle recessed backdrop cove LED';

  const glowVertTex = createLedGlowGradientTexture('vertical');
  const glowHorizTex = createLedGlowGradientTexture('horizontal');
  const glowWashVertMat = new THREE.MeshBasicMaterial({
    map: glowVertTex,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  glowWashVertMat.name = 'Warm 3000K indirect LED wall wash';
  glowWashVertMat.userData.localMap = true;
  const glowWashHorizMat = new THREE.MeshBasicMaterial({
    map: glowHorizTex,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  glowWashHorizMat.name = 'Warm 3000K indirect LED riser wash';
  glowWashHorizMat.userData.localMap = true;

  const brassMat = new THREE.MeshStandardMaterial({
    color: 0x8a7558,
    metalness: 0.85,
    roughness: 0.30,
  });
  brassMat.name = 'Brushed antique bronze pendant';

  const darkRodMat = new THREE.MeshStandardMaterial({
    color: 0x202224,
    metalness: 0.55,
    roughness: 0.42,
  });
  darkRodMat.name = 'Matte black pendant rod';

  // ---- 1. Existing warm beige feature backdrop wall (strictly preserved behind ROYAL BLOOM signage) ----
  const wallShape = new THREE.Shape();
  wallShape.moveTo(0.42, 0.0);
  wallShape.lineTo(3.26, 0.0);
  wallShape.lineTo(3.26, 2.74);
  wallShape.quadraticCurveTo(3.26, 3.08, 2.92, 3.08);
  wallShape.lineTo(0.42, 3.08);
  wallShape.closePath();

  const wallGeo = new THREE.ExtrudeGeometry(wallShape, {
    depth: 0.055,
    bevelEnabled: true,
    bevelThickness: 0.012,
    bevelSize: 0.01,
    bevelSegments: 3,
    curveSegments: 24,
  });
  const backdropMesh = new THREE.Mesh(wallGeo, backdropMat);
  backdropMesh.position.set(0, 0, -5.145);
  backdropMesh.receiveShadow = !isSoftwareGl;
  backdropMesh.castShadow = !isSoftwareGl;
  backdropMesh.name = 'Reception Warm Beige Cove Wall';
  group.add(backdropMesh);

  const coveTop = new THREE.Mesh(new THREE.BoxGeometry(2.58, 0.032, 0.028), backdropLedMat);
  coveTop.position.set(1.71, 3.095, -5.115);
  coveTop.name = 'Reception Cove LED Top';
  const coveRight = new THREE.Mesh(new THREE.BoxGeometry(0.032, 3.06, 0.028), backdropLedMat);
  coveRight.position.set(0.405, 1.54, -5.115);
  coveRight.name = 'Reception Cove LED Side';
  const coveLeft = new THREE.Mesh(new THREE.BoxGeometry(0.032, 2.74, 0.028), backdropLedMat);
  coveLeft.position.set(3.27, 1.37, -5.115);
  coveLeft.name = 'Reception Cove LED Left';
  group.add(coveTop, coveRight, coveLeft);

  // 4 minimal recessed ceiling downlights aligned above the reception desk
  const potGeo = new THREE.CylinderGeometry(0.042, 0.042, 0.014, 16);
  const potMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xfff1d6,
    emissiveIntensity: 1.9,
    roughness: 0.25,
  });
  for (const [px, pz] of [
    [1.18, -6.05],
    [1.38, -6.05],
    [2.12, -6.05],
    [2.32, -6.05],
  ]) {
    const pot = new THREE.Mesh(potGeo, potMat);
    pot.position.set(px, 3.21, pz);
    pot.name = 'Reception Ceiling Downlight';
    group.add(pot);
  }

  // ---- 2. MIRRORED RECEPTION COUNTER DIMENSIONS (viewer stands at -Z looking +Z) ----
  // Viewer LEFT = +X (wood wing), Viewer RIGHT = -X (curved cream fascia & L-return)
  const frontZ = -7.94;
  const plinthBackZ = -7.24;
  const mainH = 1.07; // Tall floating cream counter height
  const plinthH = 0.145; // Illuminated shadow-gap reveal height
  const woodPedH = 0.78; // Left wood pedestal height
  const slabThick = 0.072; // Overhanging oak countertop thickness
  const slabTopY = woodPedH + slabThick; // 0.852 m
  const fasciaLeftX = 2.28; // Left edge of floating cream fascia
  const curveCenterX = 0.44; // Outer-right curve center X
  const curveCenterZ = -7.58; // Outer-right curve center Z
  const outerR = 0.36; // Outer fascia radius (tangent X=0.08, Z=-7.94)
  const innerR = 0.20; // Inner fascia wall radius (16 cm solid wall thickness)
  const plinthR = 0.28; // Recessed base radius (8 cm shadow recess)
  const leftFilletR = 0.24; // Signature sweeping bottom-left rounded corner radius

  // ---- 3. Integrated continuous warm-ivory lower base / plinth (flush on floor y=0) ----
  // Recessed 8 cm behind the floating front fascia to house the indirect 3000K LED cove
  const plinthFlat = new THREE.Mesh(
    new THREE.BoxGeometry(2.42 - curveCenterX, plinthH, plinthBackZ - (frontZ + 0.08)),
    plinthIvoryMat,
  );
  plinthFlat.position.set(
    (2.42 + curveCenterX) * 0.5,
    plinthH * 0.5,
    (plinthBackZ + (frontZ + 0.08)) * 0.5,
  );
  plinthFlat.receiveShadow = !isSoftwareGl;
  plinthFlat.name = 'Reception Integrated Lower Base';
  group.add(plinthFlat);

  // Curved outer-right recessed base quarter-cylinder (matches fascia curve concentrically)
  const plinthCurveShape = new THREE.Shape();
  plinthCurveShape.moveTo(0, 0);
  plinthCurveShape.lineTo(0, -plinthR);
  plinthCurveShape.absarc(0, 0, plinthR, -Math.PI / 2, -Math.PI, true);
  plinthCurveShape.lineTo(0, 0);
  plinthCurveShape.closePath();
  const plinthCurveGeo = new THREE.ExtrudeGeometry(plinthCurveShape, {
    depth: plinthH,
    bevelEnabled: false,
    curveSegments: 28,
  });
  plinthCurveGeo.rotateX(Math.PI / 2);
  const plinthCurveMesh = new THREE.Mesh(plinthCurveGeo, plinthIvoryMat);
  plinthCurveMesh.position.set(curveCenterX, plinthH, curveCenterZ);
  plinthCurveMesh.receiveShadow = !isSoftwareGl;
  plinthCurveMesh.name = 'Reception Curved Lower Base';
  group.add(plinthCurveMesh);

  // Right-return recessed base block connecting smoothly behind the L-return wing
  const plinthReturn = new THREE.Mesh(
    new THREE.BoxGeometry(0.18, plinthH, 0.52),
    plinthIvoryMat,
  );
  plinthReturn.position.set(0.25, plinthH * 0.5, curveCenterZ + 0.26);
  plinthReturn.receiveShadow = !isSoftwareGl;
  plinthReturn.name = 'Reception Lower Base Return';
  group.add(plinthReturn);

  // Vertical recessed cream riser wall between the left wood pedestal (x=2.42) and floating fascia (x=2.28)
  const leftRiser = new THREE.Mesh(
    new THREE.BoxGeometry(0.30, woodPedH + 0.08, 0.62),
    plinthIvoryMat,
  );
  leftRiser.position.set(2.27, (woodPedH + 0.08) * 0.5, (frontZ + 0.08 + plinthBackZ) * 0.5);
  leftRiser.receiveShadow = !isSoftwareGl;
  leftRiser.name = 'Reception Recessed Left Riser';
  group.add(leftRiser);

  // ---- 4. Floating warm-ivory curved front fascia + seamless outer-right L-return ----
  // Flat front facade with signature sweeping rounded bottom-left corner (radius 0.24 m)
  const facadeShape = new THREE.Shape();
  facadeShape.moveTo(curveCenterX, plinthH);
  facadeShape.lineTo(fasciaLeftX - leftFilletR, plinthH);
  facadeShape.absarc(
    fasciaLeftX - leftFilletR,
    plinthH + leftFilletR,
    leftFilletR,
    -Math.PI / 2,
    0,
    false,
  );
  facadeShape.lineTo(fasciaLeftX, mainH - 0.012);
  facadeShape.lineTo(curveCenterX, mainH - 0.012);
  facadeShape.closePath();

  const facadeGeo = new THREE.ExtrudeGeometry(facadeShape, {
    depth: 0.144,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 4,
    curveSegments: 32,
  });
  const facadeMesh = new THREE.Mesh(facadeGeo, ivoryMat);
  facadeMesh.position.set(0, 0, frontZ + 0.008); // Front face sits cleanly at frontZ = -7.94
  facadeMesh.castShadow = !isSoftwareGl;
  facadeMesh.receiveShadow = !isSoftwareGl;
  facadeMesh.name = 'Reception Floating Curved Ivory Fascia';
  group.add(facadeMesh);

  // Seamless 90° curved outer-right vertical corner shell (tangent to front fascia & right return)
  const cornerArcShape = new THREE.Shape();
  cornerArcShape.absarc(0, 0, outerR, -Math.PI / 2, -Math.PI, true);
  cornerArcShape.lineTo(-innerR, 0);
  cornerArcShape.absarc(0, 0, innerR, -Math.PI, -Math.PI / 2, false);
  cornerArcShape.closePath();
  const cornerArcGeo = new THREE.ExtrudeGeometry(cornerArcShape, {
    depth: mainH - plinthH,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.004,
    bevelSegments: 3,
    curveSegments: 32,
  });
  cornerArcGeo.rotateX(Math.PI / 2);
  const cornerArcMesh = new THREE.Mesh(cornerArcGeo, ivoryMat);
  cornerArcMesh.position.set(curveCenterX, mainH - 0.004, curveCenterZ);
  cornerArcMesh.castShadow = !isSoftwareGl;
  cornerArcMesh.receiveShadow = !isSoftwareGl;
  cornerArcMesh.name = 'Reception Curved Right Corner';
  group.add(cornerArcMesh);

  // Smooth straight outer-right return wing continuing backward along X = 0.08
  const returnWing = new THREE.Mesh(
    new THREE.BoxGeometry(outerR - innerR, mainH - plinthH, 0.52),
    ivoryMat,
  );
  returnWing.position.set(
    curveCenterX - (outerR + innerR) * 0.5,
    (mainH + plinthH) * 0.5,
    curveCenterZ + 0.26,
  );
  returnWing.castShadow = !isSoftwareGl;
  returnWing.receiveShadow = !isSoftwareGl;
  returnWing.name = 'Reception Curved Right Return Wing';
  group.add(returnWing);

  // Smooth top coping rim capping the flat fascia section cleanly (zero step!)
  const topCoping = new THREE.Mesh(
    new THREE.BoxGeometry(fasciaLeftX - curveCenterX + 0.008, 0.022, 0.16),
    ivoryMat,
  );
  topCoping.position.set(
    (fasciaLeftX + curveCenterX) * 0.5,
    mainH - 0.009,
    frontZ + 0.08,
  );
  topCoping.receiveShadow = !isSoftwareGl;
  topCoping.name = 'Reception Top Coping Cap';
  group.add(topCoping);

  // ---- 5. Warm continuous 3000K indirect LED cove lighting (zero exposed dots!) ----
  const ledY = plinthH + 0.006;
  const ledZ = frontZ + 0.084;
  // Build continuous 3D path following horizontal bottom -> left fillet arc -> vertical riser
  const covePoints = [];
  // Right straight section back to curve
  covePoints.push(new THREE.Vector3(curveCenterX - plinthR, ledY, curveCenterZ + 0.42));
  covePoints.push(new THREE.Vector3(curveCenterX - plinthR, ledY, curveCenterZ));
  for (let s = 1; s <= 12; s++) {
    const a = -Math.PI + (s / 12) * (Math.PI / 2);
    covePoints.push(
      new THREE.Vector3(
        curveCenterX + Math.cos(a) * plinthR,
        ledY,
        curveCenterZ + Math.sin(a) * plinthR,
      ),
    );
  }
  covePoints.push(new THREE.Vector3(fasciaLeftX - leftFilletR, ledY, ledZ));
  for (let s = 1; s <= 12; s++) {
    const a = -Math.PI / 2 + (s / 12) * (Math.PI / 2);
    covePoints.push(
      new THREE.Vector3(
        fasciaLeftX - leftFilletR + Math.cos(a) * (leftFilletR + 0.004),
        plinthH + leftFilletR + Math.sin(a) * (leftFilletR + 0.004),
        ledZ,
      ),
    );
  }
  covePoints.push(new THREE.Vector3(fasciaLeftX + 0.004, woodPedH, ledZ));

  const coveCurve = new THREE.CatmullRomCurve3(covePoints, false, 'centripetal', 0.25);
  const coveTube = new THREE.Mesh(
    new THREE.TubeGeometry(coveCurve, 96, 0.015, 8, false),
    coveLedMat,
  );
  coveTube.name = 'Reception Warm 3000K LED Cove';
  group.add(coveTube);

  // Soft diffused gradient wash strips across the recessed cream base & left riser
  const washBottom = new THREE.Mesh(
    new THREE.PlaneGeometry(2.42 - curveCenterX, plinthH),
    glowWashVertMat,
  );
  washBottom.position.set((2.42 + curveCenterX) * 0.5, plinthH * 0.5, frontZ + 0.077);
  washBottom.rotation.y = Math.PI;
  washBottom.name = 'Reception Base LED Glow Wash';
  group.add(washBottom);

  const washCurveGeo = new THREE.CylinderGeometry(
    plinthR + 0.003,
    plinthR + 0.003,
    plinthH,
    24,
    1,
    true,
    Math.PI,
    Math.PI * 0.5,
  );
  const washCurve = new THREE.Mesh(washCurveGeo, glowWashVertMat);
  washCurve.position.set(curveCenterX, plinthH * 0.5, curveCenterZ);
  washCurve.name = 'Reception Curved Base LED Wash';
  group.add(washCurve);

  const washRiser = new THREE.Mesh(
    new THREE.PlaneGeometry(0.16, woodPedH - plinthH),
    glowWashHorizMat,
  );
  washRiser.position.set(2.35, (woodPedH + plinthH) * 0.5, frontZ + 0.077);
  washRiser.rotation.y = Math.PI;
  washRiser.name = 'Reception Left Riser LED Glow Wash';
  group.add(washRiser);

  // ---- 6. LEFT solid natural warm oak curved support pedestal (+X = viewer LEFT) ----
  const pedLeftX = 3.22;
  const pedRightX = 2.42;
  const pedFrontZ = frontZ;
  const pedBackZ = -7.24;
  const pedDepth = pedBackZ - pedFrontZ; // 0.70 m
  const pedR = 0.28;

  const pedShape = new THREE.Shape();
  pedShape.moveTo(pedRightX, 0);
  pedShape.lineTo(pedLeftX - pedR, 0);
  pedShape.quadraticCurveTo(pedLeftX, 0, pedLeftX, pedR);
  pedShape.lineTo(pedLeftX, pedDepth - pedR);
  pedShape.quadraticCurveTo(pedLeftX, pedDepth, pedLeftX - pedR, pedDepth);
  pedShape.lineTo(pedRightX, pedDepth);
  pedShape.closePath();

  const pedGeo = new THREE.ExtrudeGeometry(pedShape, {
    depth: woodPedH,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.004,
    bevelSegments: 2,
    curveSegments: 28,
  });
  pedGeo.rotateX(Math.PI / 2);
  applyWoodUvs(pedGeo, 'vertical');
  const pedMesh = new THREE.Mesh(pedGeo, oakVertMat);
  pedMesh.position.set(0, woodPedH, pedFrontZ);
  pedMesh.castShadow = !isSoftwareGl;
  pedMesh.receiveShadow = !isSoftwareGl;
  pedMesh.name = 'Reception Left Oak Support Pedestal';
  group.add(pedMesh);

  // ---- 7. Interlocking overhanging horizontal natural oak countertop + floating fascia bar ----
  const slabLeftX = 3.28; // Overhangs pedestal cleanly by 6 cm on outer-left
  const slabBarRightX = 1.24; // Cantilevers ~50% across the tall cream fascia (matches reference!)
  const slabFrontZ = -8.00;
  const slabBackZ = -7.20;
  const slabDepth = slabBackZ - slabFrontZ; // 0.80 m
  const slabR = 0.30;

  // Main rounded-corner left oak desk slab (x: 2.38 .. 3.28)
  const deskSlabShape = new THREE.Shape();
  deskSlabShape.moveTo(2.38, 0);
  deskSlabShape.lineTo(slabLeftX - slabR, 0);
  deskSlabShape.quadraticCurveTo(slabLeftX, 0, slabLeftX, slabR);
  deskSlabShape.lineTo(slabLeftX, slabDepth - slabR);
  deskSlabShape.quadraticCurveTo(slabLeftX, slabDepth, slabLeftX - slabR, slabDepth);
  deskSlabShape.lineTo(2.38, slabDepth);
  deskSlabShape.closePath();

  const deskSlabGeo = new THREE.ExtrudeGeometry(deskSlabShape, {
    depth: slabThick - 0.012,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.005,
    bevelSegments: 3,
    curveSegments: 28,
  });
  deskSlabGeo.rotateX(Math.PI / 2);
  applyWoodUvs(deskSlabGeo, 'horizontal');
  const deskSlabMesh = new THREE.Mesh(deskSlabGeo, oakHorizMat);
  deskSlabMesh.position.set(0, slabTopY - 0.006, slabFrontZ);
  deskSlabMesh.castShadow = !isSoftwareGl;
  deskSlabMesh.receiveShadow = !isSoftwareGl;
  deskSlabMesh.name = 'Reception Left Oak Countertop';
  group.add(deskSlabMesh);

  // Seamless proud cantilevered oak fascia rail extending rightward across the cream front panel
  const railGeo = new THREE.BoxGeometry(2.40 - slabBarRightX, slabThick, 0.115);
  applyWoodUvs(railGeo, 'horizontal');
  const railMesh = new THREE.Mesh(railGeo, oakHorizMat);
  railMesh.position.set(
    (2.40 + slabBarRightX) * 0.5,
    woodPedH + slabThick * 0.5,
    frontZ - 0.012,
  );
  railMesh.castShadow = !isSoftwareGl;
  railMesh.receiveShadow = !isSoftwareGl;
  railMesh.name = 'Reception Cantilevered Oak Fascia Bar';
  group.add(railMesh);

  // ---- 8. Functional internal staff workstation behind the tall cream counter ----
  // Practical 0.74 m desk height with deep unobstructed knee clearance / legroom underneath
  const worktopMesh = new THREE.Mesh(
    new THREE.BoxGeometry(2.14, 0.044, 0.86),
    ivoryMat,
  );
  worktopMesh.position.set(1.31, 0.75, -7.32);
  worktopMesh.castShadow = !isSoftwareGl;
  worktopMesh.receiveShadow = !isSoftwareGl;
  worktopMesh.name = 'Reception Staff Worktop';
  group.add(worktopMesh);

  // Modesty panel & concealed cable management apron on the inner side of the left wing
  const modestyPanel = new THREE.Mesh(
    new THREE.BoxGeometry(0.04, 0.71, 0.62),
    plinthIvoryMat,
  );
  modestyPanel.position.set(2.40, 0.355, -7.25);
  modestyPanel.receiveShadow = !isSoftwareGl;
  modestyPanel.name = 'Reception Internal Support Panel';
  group.add(modestyPanel);

  // ---- 9. Minimalist saucer pendant lamp centered cleanly inside the dark gap between walnut ceiling slats ----
  const pX = 2.8016;
  const pZ = -7.62;
  const canopy = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.018, 20), darkRodMat);
  canopy.position.set(pX, 3.168, pZ);
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0055, 1.50, 10), darkRodMat);
  rod.position.set(pX, 2.42, pZ);
  const shadePts = [
    new THREE.Vector2(0.015, 0.055),
    new THREE.Vector2(0.06, 0.032),
    new THREE.Vector2(0.145, 0.008),
    new THREE.Vector2(0.155, 0.0),
    new THREE.Vector2(0.08, -0.008),
    new THREE.Vector2(0.01, -0.012),
  ];
  const shade = new THREE.Mesh(new THREE.LatheGeometry(shadePts, 32), brassMat);
  shade.position.set(pX, 1.67, pZ);
  shade.castShadow = !isSoftwareGl;
  const bulb = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.018, 18), coveLedMat);
  bulb.position.set(pX, 1.655, pZ);
  canopy.name = 'Pendant Canopy';
  rod.name = 'Pendant Drop Rod';
  shade.name = 'Pendant Saucer Shade';
  bulb.name = 'Pendant Warm Diffuser';
  group.add(canopy, rod, shade, bulb);

  scene.add(group);
  receptionGroup = group;
  group.updateMatrixWorld(true);
  group.traverse((child) => {
    if (child.isMesh) {
      selectableMeshes.push(child);
      registerCollidableIfSolid(child);
    }
  });
}

function classifyModel(root) {
  ceilingMeshes.length = 0;
  selectableMeshes.length = 0;
  collidableMeshes.length = 0;
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  root.updateMatrixWorld(true);
  modelBounds.setFromObject(root);

  root.traverse((obj) => {
    // Normalize room door hinge group nodes (must run before isMesh guard)
    const doorRule =
      ROOM_DOOR_RULES[obj.name] || ROOM_DOOR_RULES[obj.name.replace(/_/g, ' ')];
    if (doorRule) {
      obj.position.set(doorRule.pos[0], doorRule.pos[1], doorRule.pos[2]);
      obj.scale.set(1, 1, 1);
      obj.rotation.set(0, THREE.MathUtils.degToRad(doorRule.yawDeg), 0);
      obj.updateMatrixWorld(true);
    }

    if (!obj.isMesh) return;

    const label = obj.name || obj.parent?.name || '';
    obj.receiveShadow = !isSoftwareGl;
    // CRITICAL: Never let roofs, ceilings, bulkheads, or glazing cast opaque black shadows
    // over the enclosed interior — let natural daylight flood the OPD while furniture & walls
    // cast crisp grounded contact shadows!
    obj.castShadow =
      !isSoftwareGl &&
      !/floor|slab|roof|ceiling|soffit|bulkhead|t-grid|acoustic tile|baffle|plenum|glass|glazing|lens|led|diffuser|canopy|panel|sky|waiting wall shadow/i.test(
        label,
      );

    const materials = Array.isArray(obj.material)
      ? obj.material
      : [obj.material];
    for (const mat of materials) {
      if (!mat) continue;
      const mname = (mat.name || '').toLowerCase();

      // Upgrade once per unique shared material datablock
      if (!mat.userData.rbhUpgraded) {
        mat.userData.rbhUpgraded = true;

        // 1. Cap BOTH untextured AND textured bright albedos so walls/floors/ceilings
        // keep rich photographic tone & texture instead of blowing out under AgX!
        if (mat.color) {
          if (mat.map) {
            if (mname.includes('plaster') || mname.includes('wall cladding')) {
              mat.color.setHex(0xb3a99b); // Warm greige putty multiplier over white plaster map
            } else if (mname.includes('ceiling') || mname.includes('acoustic')) {
              mat.color.setHex(0xede9e2); // Clean architectural off-white ceilings (never dark!)
            } else if (
              mname.includes('marble floor') ||
              mname.includes('ivory marble') ||
              mname.includes('resilient clinical floor')
            ) {
              // Crisp white porcelain tile albedo already carries balanced architectural white
              mat.color.setHex(0xffffff);
            } else if (mname.includes('paving') || mname.includes('stone cladding')) {
              mat.color.setHex(0xb2aba2);
            } else if (mname.includes('oak') || mname.includes('timber')) {
              mat.color.setHex(0xdfd1bb);
            } else {
              mat.color.multiplyScalar(0.84);
            }
          } else {
            const lum =
              0.2126 * mat.color.r +
              0.7152 * mat.color.g +
              0.0722 * mat.color.b;
            const cap =
              mname.includes('ceiling') || mname.includes('t-grid')
                ? 0.86
                : mname.includes('enamel') ||
                    mname.includes('solid surface') ||
                    mname.includes('ivory acrylic')
                  ? 0.56
                  : 0.62;
            if (lum > cap && lum > 0) {
              mat.color.multiplyScalar(cap / lum);
            }
          }
        }

        // 2. Soft neutral-white 4100K–4200K ceiling LED panels (crisp white, zero bloom/cast)
        if (mat.emissive && mat.emissiveIntensity > 0.05) {
          if (mname.includes('600 mm recessed clinical led')) {
            mat.emissive.setHex(0xf7faff);
            mat.emissiveIntensity = 1.55;
          } else if (mname.includes('canopy recessed led')) {
            mat.emissive.setHex(0xf7f8fa);
            mat.emissiveIntensity = 1.45;
          } else if (mname.includes('architectural profile')) {
            mat.emissive.setHex(0xfff4e0);
            mat.emissiveIntensity = 1.25;
          } else {
            mat.emissiveIntensity = Math.min(mat.emissiveIntensity, 1.55);
          }
        }

        // 3. Physically calibrated PBR properties + crisp matte-wall vs glossy-floor contrast
        // Reception workstation handlers MUST run before generic glass/steel checks.
        if (mname.includes('reception monitor display glass')) {
          mat.color.setHex(0xffffff);
          mat.map = receptionScreenTex;
          mat.emissive.setHex(0xffffff);
          mat.emissiveMap = receptionScreenTex;
          mat.emissiveIntensity = 0.42;
          mat.roughnessMap = null;
          mat.roughness = 0.10;
          mat.metalness = 0.04;
          if (typeof mat.clearcoat === 'number') {
            mat.clearcoat = 1.0;
            mat.clearcoatRoughness = 0.05;
          }
          mat.transparent = false;
          mat.envMapIntensity = 0.65;
        } else if (mname.includes('reception monitor charcoal housing')) {
          mat.color.setHex(0x26282c);
          mat.roughnessMap = null;
          mat.roughness = 0.54;
          mat.metalness = 0.12;
          mat.envMapIntensity = 0.18;
        } else if (mname.includes('reception monitor stand metal')) {
          mat.color.setHex(0x3b3e44);
          mat.roughnessMap = null;
          mat.roughness = 0.30;
          mat.metalness = 0.88;
          mat.envMapIntensity = 0.72;
        } else if (mname.includes('reception keyboard matte black')) {
          mat.color.setHex(0x202226);
          mat.roughnessMap = null;
          mat.roughness = 0.62;
          mat.metalness = 0.10;
          mat.envMapIntensity = 0.14;
        } else if (mname.includes('reception mouse matte black')) {
          mat.color.setHex(0x24262a);
          mat.roughnessMap = null;
          mat.roughness = 0.44;
          mat.metalness = 0.08;
          mat.envMapIntensity = 0.18;
        } else if (mname.includes('waiting wall frame matte black')) {
          mat.color.setHex(0x18191b);
          mat.roughnessMap = null;
          mat.roughness = 0.58;
          mat.metalness = 0.16;
          mat.envMapIntensity = 0.18;
        } else if (mname.includes('waiting wall backing board')) {
          mat.color.setHex(0x1b1c1f);
          mat.roughnessMap = null;
          mat.roughness = 0.90;
          mat.metalness = 0.0;
          mat.envMapIntensity = 0.05;
        } else if (mname.includes('waiting wall art print')) {
          // Crisp low-glare archival museum poster preserving embedded PNG typography
          mat.color.setHex(0xffffff);
          mat.roughnessMap = null;
          mat.roughness = 0.86;
          mat.metalness = 0.0;
          mat.envMapIntensity = 0.12;
          if (mat.map) {
            mat.map.colorSpace = THREE.SRGBColorSpace;
            mat.map.anisotropy = maxAniso;
          }
          mat.transparent = false;
        } else if (mname.includes('waiting wall protective glass')) {
          // Ultra-subtle museum anti-glare protective glass (zero haze over text)
          mat.color.setHex(0xffffff);
          if ('transmission' in mat) mat.transmission = 0;
          if ('thickness' in mat) mat.thickness = 0;
          mat.transparent = true;
          mat.opacity = 0.07;
          mat.depthWrite = false;
          mat.roughness = 0.06;
          mat.metalness = 0.05;
          if (typeof mat.clearcoat === 'number') {
            mat.clearcoat = 1.0;
            mat.clearcoatRoughness = 0.04;
          }
          mat.envMapIntensity = 0.85;
        } else if (mname.includes('waiting wall contact shadow')) {
          mat.transparent = true;
          mat.opacity = 0.52;
          mat.depthWrite = false;
          mat.roughness = 1.0;
          mat.metalness = 0.0;
          mat.envMapIntensity = 0.0;
        } else if (mname.includes('satin frosted glass 3ft')) {
          // Physically split bottom 3 ft (914.4 mm) translucent satin-frosted privacy glass
          if ('transmission' in mat) mat.transmission = 0;
          if ('thickness' in mat) mat.thickness = 0;
          mat.color.setHex(0xf1f4f6);
          mat.roughnessMap = null;
          mat.transparent = true;
          mat.opacity = 0.56;
          mat.depthWrite = false;
          mat.side = THREE.DoubleSide;
          mat.roughness = 0.44;
          mat.metalness = 0.0;
          if (typeof mat.clearcoat === 'number') {
            mat.clearcoat = 0.16;
            mat.clearcoatRoughness = 0.42;
          }
          mat.envMapIntensity = 0.65;
        } else if (
          mname.includes('clear glazing') ||
          mname.includes('cool gray architectural glass') ||
          mname.includes('frosted vision glazing') ||
          mname.includes('silicone glazing')
        ) {
          const isFrosted = mname.includes('frosted');
          const isSilicone = mname.includes('silicone');
          const isTinted = mname.includes('cool gray');
          const isEdge = mname.includes('edge');
          // Use single-pass physically reflective transparent glass instead of
          // full-scene multi-pass transmission (eliminates 2x scene render every frame!)
          if ('transmission' in mat) mat.transmission = 0;
          if ('thickness' in mat) mat.thickness = 0;
          mat.transparent = true;
          mat.depthWrite = false;
          mat.side = THREE.DoubleSide;
          if (isSilicone) {
            mat.opacity = 0.22;
            mat.roughness = 0.14;
            mat.envMapIntensity = 0.85;
          } else if (isEdge) {
            mat.opacity = 0.42;
            mat.roughness = 0.08;
            mat.envMapIntensity = 1.25;
          } else if (isFrosted) {
            mat.opacity = 0.46;
            mat.roughness = 0.28;
            mat.envMapIntensity = 1.0;
          } else if (isTinted) {
            mat.opacity = 0.28;
            mat.roughness = 0.05;
            mat.envMapIntensity = 1.35;
          } else {
            mat.opacity = 0.16;
            mat.roughness = 0.04;
            mat.metalness = 0.04;
            if (typeof mat.ior === 'number') mat.ior = 1.52;
            if (typeof mat.reflectivity === 'number') mat.reflectivity = 0.9;
            if (typeof mat.clearcoat === 'number') {
              mat.clearcoat = 1.0;
              mat.clearcoatRoughness = 0.04;
            }
            mat.envMapIntensity = 1.45;
          }
          // Enforce the global 3 ft (914.4 mm) satin-frosted bottom band on any remaining
          // Draco-compressed architectural glass (main entrance doors, curtain wall, facade windows)
          // so every glass panel across the entire hospital shares one razor-sharp horizontal line.
          if (!isSilicone && !mat.userData.rbhFrost3ftApplied) {
            mat.userData.rbhFrost3ftApplied = true;
            mat.customProgramCacheKey = () => 'rbh-frosted-3ft-v1';
            mat.onBeforeCompile = (shader) => {
              shader.vertexShader = shader.vertexShader
                .replace(
                  '#include <common>',
                  '#include <common>\nvarying float vRbhWorldY;',
                )
                .replace(
                  '#include <project_vertex>',
                  `#include <project_vertex>
                  #ifdef USE_INSTANCING
                    vec4 rbhWp = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
                  #else
                    vec4 rbhWp = modelMatrix * vec4(transformed, 1.0);
                  #endif
                  vRbhWorldY = rbhWp.y;`,
                );
              shader.fragmentShader = shader.fragmentShader
                .replace(
                  '#include <common>',
                  '#include <common>\nvarying float vRbhWorldY;',
                )
                .replace(
                  '#include <color_fragment>',
                  `#include <color_fragment>
                  float rbhFrost3ft = 1.0 - smoothstep(0.9134, 0.9154, vRbhWorldY);
                  vec3 rbhFrostLinear = vec3(0.86, 0.89, 0.91);
                  diffuseColor.rgb = mix(diffuseColor.rgb, rbhFrostLinear, rbhFrost3ft * 0.90);
                  diffuseColor.a = mix(diffuseColor.a, 0.56, rbhFrost3ft);`,
                )
                .replace(
                  '#include <roughnessmap_fragment>',
                  `#include <roughnessmap_fragment>
                  roughnessFactor = mix(roughnessFactor, 0.44, rbhFrost3ft);`,
                );
            };
          }
        } else if (mname.includes('stainless steel') || mname.includes('brushed steel')) {
          mat.metalness = 0.94;
          if (!mat.roughnessMap) {
            mat.roughnessMap = brushedSteelRoughMap;
            mat.roughness = 1.0;
          } else {
            mat.roughness = 0.24;
          }
          mat.envMapIntensity = 1.2;
        } else if (
          mname.includes('marble floor') ||
          mname.includes('ivory marble') ||
          mname.includes('resilient clinical floor')
        ) {
          // Glossy white large-format porcelain tiles (800x800 mm) mirroring ceiling LEDs & sky!
          mat.color.setHex(0xffffff);
          mat.map = whiteTileTex.albedoMap;
          mat.roughnessMap = whiteTileTex.roughnessMap;
          mat.roughness = 1.0;
          mat.normalMap = null;
          mat.aoMap = null;
          mat.bumpMap = whiteTileTex.bumpMap;
          mat.bumpScale = 0.008;
          mat.metalness = 0.02;
          if (typeof mat.clearcoat === 'number') {
            mat.clearcoat = 0.44;
            mat.clearcoatRoughness = 0.13;
          }
          mat.envMapIntensity = 0.90;
        } else if (mname.includes('granite')) {
          if (!mat.roughnessMap) {
            mat.roughnessMap = graniteRoughMap;
            mat.roughness = 1.0;
          } else {
            mat.roughness = mname.includes('polished') ? 0.26 : 0.50;
          }
          mat.envMapIntensity = 0.72;
        } else if (mname.includes('oak') || mname.includes('timber') || mname.includes('wood')) {
          if (!mat.roughnessMap) {
            mat.roughnessMap = woodRoughMap;
            mat.roughness = 1.0;
          } else {
            mat.roughness = 0.42;
          }
          mat.envMapIntensity = 0.46;
        } else if (mname.includes('washbasin glazed ceramic')) {
          // Smooth vitreous china glazed white porcelain with subtle clearcoat sheen
          mat.color.setHex(0xfaf9f6);
          mat.roughnessMap = null;
          mat.roughness = 0.08;
          mat.metalness = 0.0;
          if (typeof mat.clearcoat === 'number') {
            mat.clearcoat = 1.0;
            mat.clearcoatRoughness = 0.05;
          }
          mat.envMapIntensity = 0.72;
        } else if (mname.includes('washbasin polished chrome')) {
          // Realistic sanitary chrome without harsh blown-out glare
          mat.color.setHex(0xe4e6e9);
          mat.roughnessMap = null;
          mat.metalness = 1.0;
          mat.roughness = 0.14;
          mat.envMapIntensity = 0.95;
        } else if (mname.includes('washbasin dark drain interior')) {
          mat.color.setHex(0x161719);
          mat.roughnessMap = null;
          mat.metalness = 0.15;
          mat.roughness = 0.88;
          mat.envMapIntensity = 0.04;
        } else if (mname.includes('washbasin vanity warm ivory')) {
          // Satin-matte moisture-resistant warm ivory cabinet finish matching reference photo
          mat.color.setHex(0xe0d6c6);
          mat.roughnessMap = null;
          mat.metalness = 0.0;
          mat.roughness = 0.48;
          if (typeof mat.clearcoat === 'number') mat.clearcoat = 0.0;
          mat.envMapIntensity = 0.18;
        } else if (mname.includes('washbasin vanity countertop')) {
          mat.color.setHex(0xede6da);
          mat.roughnessMap = null;
          mat.metalness = 0.0;
          mat.roughness = 0.28;
          if (typeof mat.clearcoat === 'number') {
            mat.clearcoat = 0.22;
            mat.clearcoatRoughness = 0.18;
          }
          mat.envMapIntensity = 0.28;
        } else if (mname.includes('washbasin vanity taupe plinth')) {
          mat.color.setHex(0x6b5d51);
          mat.roughnessMap = null;
          mat.metalness = 0.0;
          mat.roughness = 0.68;
          mat.envMapIntensity = 0.12;
        } else if (mname.includes('washbasin plumbing pvc')) {
          mat.color.setHex(0xbcc0c4);
          mat.roughnessMap = null;
          mat.metalness = 0.35;
          mat.roughness = 0.38;
          mat.envMapIntensity = 0.35;
        } else if (mname.includes('exam couch beige pu leather')) {
          // Warm beige/taupe medical-grade matte PU leather with subtle micro-grain (zero plastic gloss)
          mat.color.setHex(0xb8a590);
          mat.roughnessMap = leatherGrainRoughMap;
          mat.bumpMap = leatherGrainRoughMap;
          mat.bumpScale = 0.0014;
          mat.roughness = 1.0;
          mat.metalness = 0.0;
          if (typeof mat.clearcoat === 'number') {
            mat.clearcoat = 0.08;
            mat.clearcoatRoughness = 0.55;
          }
          mat.envMapIntensity = 0.14;
        } else if (mname.includes('exam couch stitching piping')) {
          mat.color.setHex(0x8c7a66);
          mat.roughnessMap = null;
          mat.roughness = 0.76;
          mat.metalness = 0.0;
          mat.envMapIntensity = 0.08;
        } else if (mname.includes('exam couch brushed stainless')) {
          mat.color.setHex(0xcfd3d7);
          mat.metalness = 0.92;
          mat.roughnessMap = brushedSteelRoughMap;
          mat.roughness = 1.0;
          mat.envMapIntensity = 0.95;
        } else if (mname.includes('exam couch matte black hardware')) {
          mat.color.setHex(0x1e2022);
          mat.roughnessMap = null;
          mat.metalness = 0.18;
          mat.roughness = 0.78;
          mat.envMapIntensity = 0.12;
        } else if (mname.includes('exam couch disposable paper')) {
          mat.color.setHex(0xf2f0eb);
          mat.roughnessMap = plasterRoughMap;
          mat.roughness = 1.0;
          mat.metalness = 0.0;
          mat.envMapIntensity = 0.06;
        } else if (mname.includes('exam step anti-slip tread')) {
          mat.color.setHex(0x2f3337);
          mat.roughnessMap = graniteRoughMap;
          mat.roughness = 1.0;
          mat.metalness = 0.05;
          mat.envMapIntensity = 0.08;
        } else if (
          mname.includes('solid surface') ||
          mname.includes('ivory acrylic') ||
          mname.includes('corian')
        ) {
          mat.roughness = 0.24;
          if (typeof mat.clearcoat === 'number') {
            mat.clearcoat = 0.28;
            mat.clearcoatRoughness = 0.14;
          }
          mat.envMapIntensity = 0.30;
        } else if (mname.includes('doctor ceiling white square tile')) {
          mat.color.setHex(0xffffff);
          mat.map = doctorCeilingTileTex;
          mat.roughnessMap = null;
          mat.roughness = 0.86;
          mat.metalness = 0.0;
          mat.envMapIntensity = 0.56;
        } else if (mname.includes('doctor ceiling dark grey grid')) {
          mat.color.setHex(0x3b3e42);
          mat.roughnessMap = null;
          mat.roughness = 0.58;
          mat.metalness = 0.18;
          mat.envMapIntensity = 0.18;
        } else if (mname.includes('doctor ceiling white border')) {
          mat.color.setHex(0xf4f4f1);
          mat.roughnessMap = null;
          mat.roughness = 0.82;
          mat.metalness = 0.0;
          mat.envMapIntensity = 0.58;
        } else if (mname.includes('doctor ceiling fan white')) {
          mat.color.setHex(0xf6f6f3);
          mat.roughnessMap = null;
          mat.roughness = 0.34;
          mat.metalness = 0.06;
          mat.envMapIntensity = 0.42;
        } else if (mname.includes('doctor ceiling led bezel')) {
          mat.color.setHex(0xf0f0ed);
          mat.roughnessMap = null;
          mat.roughness = 0.38;
          mat.metalness = 0.12;
          mat.envMapIntensity = 0.45;
        } else if (mname.includes('doctor ceiling led lens')) {
          mat.color.setHex(0xfdfdfb);
          mat.emissive.setHex(0xfbf8f1);
          mat.emissiveIntensity = 1.55;
          mat.roughness = 0.18;
          mat.metalness = 0.0;
        } else if (mname.includes('reception walnut ceiling slat')) {
          // Rich coffee-brown natural walnut grain running along each 3D slat's length
          mat.color.setHex(0xffffff);
          mat.map = coffeeWalnutTex.albedoMap;
          mat.roughnessMap = coffeeWalnutTex.roughnessMap;
          mat.bumpMap = coffeeWalnutTex.bumpMap;
          mat.bumpScale = 0.0022;
          mat.roughness = 1.0;
          mat.metalness = 0.0;
          mat.envMapIntensity = 0.28;
        } else if (mname.includes('reception dark acoustic backing')) {
          // Deep matte charcoal acoustic felt backing for crisp slat depth
          mat.color.setHex(0x1b1a19);
          mat.roughnessMap = null;
          mat.roughness = 0.94;
          mat.metalness = 0.0;
          mat.envMapIntensity = 0.03;
        } else if (mname.includes('reception spotlight black bezel')) {
          mat.color.setHex(0x1c1d20);
          mat.roughness = 0.34;
          mat.metalness = 0.72;
          mat.envMapIntensity = 0.65;
        } else if (mname.includes('reception spotlight warm lens')) {
          mat.color.setHex(0xfff5e4);
          mat.emissive.setHex(0xffe4b8);
          mat.emissiveIntensity = 2.6;
          mat.roughness = 0.18;
          mat.metalness = 0.0;
        } else if (
          mname.includes('ceiling') ||
          mname.includes('acoustic') ||
          mname.includes('t-grid')
        ) {
          if (!mat.roughnessMap) {
            mat.roughnessMap = plasterRoughMap;
            mat.roughness = 1.0;
          } else {
            mat.roughness = 0.78;
          }
          // Clean neutral indirect bounce reflectivity so ceilings stay bright white
          mat.envMapIntensity = 0.62;
        } else if (
          mname.includes('plaster') ||
          mname.includes('wall panel') ||
          mname.includes('wall protection') ||
          mname.includes('wall cladding') ||
          mname.includes('mineral wall') ||
          mname.includes('limestone') ||
          mname.includes('travertine') ||
          mname.includes('cocoa wall') ||
          mname.includes('white enamel')
        ) {
          if (mname.includes('enamel')) {
            if (!mat.roughnessMap) {
              mat.roughnessMap = plasterRoughMap;
              mat.roughness = 1.0;
            } else {
              mat.roughness = 0.40;
            }
            mat.envMapIntensity = 0.16;
          } else {
            // Premium non-reflective matte walls: eliminate glossy hotspots and white light streaks
            mat.roughnessMap = null;
            mat.roughness = 0.92;
            mat.metalness = 0.0;
            if (typeof mat.specularIntensity === 'number') mat.specularIntensity = 0.06;
            if (typeof mat.clearcoat === 'number') mat.clearcoat = 0.0;
            mat.envMapIntensity = 0.04;
          }
        } else if (mname.includes('aluminium') || mname.includes('graphite trim')) {
          mat.metalness = Math.max(mat.metalness || 0, 0.65);
          mat.roughness = 0.34;
          mat.envMapIntensity = 0.95;
        }

        // Fallback guard: disable any remaining GLB transmission pass so every frame stays fast
        if (mat.transmission && mat.transmission > 0.05) {
          mat.transmission = 0;
          if ('thickness' in mat) mat.thickness = 0;
          mat.transparent = true;
          mat.opacity = Math.min(mat.opacity || 0.22, 0.28);
          mat.depthWrite = false;
        }

        if (mat.map) {
          mat.map.anisotropy = maxAniso;
          mat.map.colorSpace = THREE.SRGBColorSpace;
        }
        if (mat.normalMap) mat.normalMap.anisotropy = maxAniso;
        if (mat.roughnessMap) mat.roughnessMap.anisotropy = maxAniso;
        if (mat.bumpMap) mat.bumpMap.anisotropy = maxAniso;
        mat.needsUpdate = true;
      }
    }

    // Re-project horizontal interior floor mesh UVs to true world-space 800x800 mm tiles
    // (4 tiles per texture repeat => divide world meters by 3.2 m)
    const isInteriorFloor = materials.some((m) => {
      const mn = (m?.name || '').toLowerCase();
      return (
        mn.includes('marble floor') ||
        mn.includes('ivory marble') ||
        mn.includes('resilient clinical floor')
      );
    });
    if (isInteriorFloor && obj.geometry?.attributes?.position && !obj.userData.rbhTileUv) {
      obj.userData.rbhTileUv = true;
      obj.geometry = obj.geometry.clone();
      const posAttr = obj.geometry.attributes.position;
      const uvArr = new Float32Array(posAttr.count * 2);
      const sheetMeters = 3.2; // 4 x 0.80 m tiles
      for (let vi = 0; vi < posAttr.count; vi++) {
        _vA.fromBufferAttribute(posAttr, vi).applyMatrix4(obj.matrixWorld);
        uvArr[vi * 2] = _vA.x / sheetMeters;
        uvArr[vi * 2 + 1] = _vA.z / sheetMeters;
      }
      obj.geometry.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    }

    // Check if mesh sits in the ceiling plane so floor/desk trim is never hidden
    if (CEILING_PATTERN.test(label) && obj.geometry) {
      _boxTmp.setFromObject(obj);
      _boxTmp.getCenter(_centerTmp);
      if (_centerTmp.y > 2.65) {
        if (isOldDoubleHeightCeilingNode(label, _centerTmp)) {
          obj.userData.replacedByBaffle = true;
          obj.visible = false;
        }
        ceilingMeshes.push(obj);
      }
    }

    // Hide old boxy reception desk & branding panel replaced by the mirrored curved oak/ivory reception
    if (OLD_RECEPTION_PATTERN.test(label) || DECORATIVE_REMOVAL_PATTERN.test(label)) {
      obj.visible = false;
      return;
    }

    // Premium Indian healthcare finish system (strictly preserves all geometry/positions!):
    // 1. Selected interior junction pillars -> smooth non-porous natural oak cladding (#C1A17D)
    if (OAK_PILLAR_NAMES.has(obj.name)) {
      obj.material = oakPillarMat;
    } else if (/^CAD structural column(\.\d+)?$/i.test(obj.name)) {
      // Remaining interior columns blend seamlessly with warm ivory + 3 ft greige cladding
      obj.material = healthcareWallMat;
    } else if (/^Double-height transition bulkhead$/i.test(obj.name)) {
      // Seamless matte warm-ivory plaster matching the surrounding upper double-height walls
      obj.material = cleanIvoryBulkheadMat;
    } else if (
      /ceiling slab/i.test(obj.name) &&
      materials.some((m) => (m?.name || '').toLowerCase().includes('warm ivory washable plaster'))
    ) {
      // Prevent expanded ceiling slabs (which share the plaster material) from getting dado tiles
      obj.material = cleanWhiteCeilingMat;
    } else if (
      !/ceiling|floor|slab|bulkhead|facade upper wall|monumental portal|entrance porch|curtain wall/i.test(
        obj.name,
      ) &&
      materials.some((m) => (m?.name || '').toLowerCase().includes('warm ivory washable plaster'))
    ) {
      // Apply seamless warm ivory (#F4F1EA) + exact 3 ft matte greige tile (#D2C7B7) on interior walls
      // (Wall-above-door-frame lintels sit above 2.30 m, so they stay pure #F4F1EA matching the upper wall.)
      _boxTmp.setFromObject(obj);
      if (
        /^Wall[_\s]+above[_\s]+door[_\s]+frame/i.test(obj.name) ||
        (_boxTmp.min.y <= 0.15 && _boxTmp.max.y >= 0.80)
      ) {
        obj.material = healthcareWallMat;
      }
    }

    selectableMeshes.push(obj);
    registerCollidableIfSolid(obj);
  });

  // Mount the new architectural linear baffle ceiling inside the double-height lobby
  buildDoubleHeightBaffleCeiling();

  // Mount the signature curved ivory & natural oak reception desk + cove wall
  buildSignatureReception();

  // Ground plane slightly below the model's real bottom slab
  groundMesh.position.set(
    (modelBounds.min.x + modelBounds.max.x) * 0.5,
    modelBounds.min.y - 0.08,
    (modelBounds.min.z + modelBounds.max.z) * 0.5,
  );
}

// Click-to-inspect (only raycasts on pointer click, zero per-frame cost)
let pointerDownPos = { x: 0, y: 0 };

renderer.domElement.addEventListener('pointerdown', (e) => {
  pointerDownPos.x = e.clientX;
  pointerDownPos.y = e.clientY;
  if (mode === 'walk') {
    walkState.dragging = true;
    walkState.lastX = e.clientX;
    walkState.lastY = e.clientY;
    walkState.pointerMoved = false;
    renderer.domElement.setPointerCapture(e.pointerId);
  }
});

renderer.domElement.addEventListener('pointermove', (e) => {
  if (mode !== 'walk') return;
  let dx = 0;
  let dy = 0;
  if (walkState.pointerLocked) {
    dx = e.movementX || 0;
    dy = e.movementY || 0;
  } else if (walkState.dragging) {
    dx = e.clientX - walkState.lastX;
    dy = e.clientY - walkState.lastY;
    walkState.lastX = e.clientX;
    walkState.lastY = e.clientY;
  } else {
    return;
  }
  if (Math.abs(dx) + Math.abs(dy) > 2) {
    walkState.pointerMoved = true;
  }
  const sens = walkState.pointerLocked ? 0.0022 : 0.0038;
  // Pure rotation around eye position: NEVER alters walkState.pos or eye height!
  walkState.yaw = wrapAngleRad(walkState.yaw - dx * sens);
  walkState.pitch = THREE.MathUtils.clamp(
    walkState.pitch - dy * sens,
    -WALK_MAX_PITCH,
    WALK_MAX_PITCH,
  );
  applyWalkCameraTransform();
  requestRender();
});

document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === renderer.domElement;
  walkState.pointerLocked = locked;
  if (!locked) {
    walkState.dragging = false;
  }
});

renderer.domElement.addEventListener('pointerup', (e) => {
  if (mode === 'walk' && walkState.dragging) {
    walkState.dragging = false;
    if (renderer.domElement.hasPointerCapture(e.pointerId)) {
      renderer.domElement.releasePointerCapture(e.pointerId);
    }
  }
  const dist = Math.hypot(
    e.clientX - pointerDownPos.x,
    e.clientY - pointerDownPos.y,
  );
  if (dist > 6 || !modelRoot) return;

  // In Walk Mode, a clean click optionally engages smooth FPS pointer lock (with drag fallback)
  if (mode === 'walk' && !walkState.pointerLocked && renderer.domElement.requestPointerLock) {
    try {
      const p = renderer.domElement.requestPointerLock();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      // Sandboxed iframe may disallow pointer lock; drag-to-look stays active seamlessly
    }
  }

  const rect = renderer.domElement.getBoundingClientRect();
  _pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  _pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  _raycaster.setFromCamera(_pointer, camera);

  const visibleTargets = selectableMeshes.filter((m) => m.visible);
  const hits = _raycaster.intersectObjects(visibleTargets, false);
  if (hits.length > 0) {
    const obj = hits[0].object;
    const rawName = obj.name || obj.parent?.name || 'Hospital Element';
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const matLabel = mat?.name ? cleanDisplayName(mat.name) : 'Standard surface';
    inspectorName.textContent = cleanDisplayName(rawName);
    inspectorMeta.textContent = matLabel;
    inspectorPill.hidden = false;
  } else {
    inspectorPill.hidden = true;
  }
});

// Keyboard navigation
window.addEventListener('keydown', (e) => {
  if (
    document.activeElement &&
    ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)
  ) {
    return;
  }
  if (e.code === 'KeyH') {
    toggleDock();
    return;
  }
  if (e.code === 'KeyR') {
    if (mode === 'walk') resetWalkView();
    else applyPreset(activePreset);
    return;
  }
  if (mode === 'walk') {
    if (e.code === 'Escape') {
      walkKeys.clear();
      walkState.dragging = false;
      if (document.pointerLockElement === renderer.domElement && document.exitPointerLock) {
        try {
          document.exitPointerLock();
        } catch {
          // Ignore
        }
      }
      return;
    }
    if (
      [
        'KeyW',
        'KeyA',
        'KeyS',
        'KeyD',
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
        'ShiftLeft',
        'ShiftRight',
      ].includes(e.code)
    ) {
      e.preventDefault();
      walkKeys.add(e.code);
      lastFrameTime = performance.now();
      requestRender();
    }
  }
});

window.addEventListener('keyup', (e) => {
  walkKeys.delete(e.code);
});

// D-pad continuous press-and-hold navigation (desktop mouse + mobile touch)
for (const btn of dpadButtons) {
  const dir = btn.dataset.dir;
  if (!dir || !(dir in dpadActive)) continue;

  const stopPress = (e) => {
    dpadActive[dir] = false;
    btn.classList.remove('is-pressed');
    if (e?.pointerId !== undefined && btn.hasPointerCapture(e.pointerId)) {
      btn.releasePointerCapture(e.pointerId);
    }
  };

  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    btn.setPointerCapture(e.pointerId);
    dpadActive[dir] = true;
    btn.classList.add('is-pressed');
    transition.active = false;
    lastFrameTime = performance.now();
    requestRender();
  });
  btn.addEventListener('pointerup', stopPress);
  btn.addEventListener('pointercancel', stopPress);
  btn.addEventListener('lostpointercapture', () => {
    dpadActive[dir] = false;
    btn.classList.remove('is-pressed');
  });
}

function clearWalkInputs() {
  clearDpadState();
  walkKeys.clear();
  walkState.dragging = false;
}
window.addEventListener('blur', clearWalkInputs);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearWalkInputs();
});

// Dock collapse / expand
function toggleDock() {
  const collapsed = dockWrapper.classList.toggle('is-collapsed');
  dockToggle.setAttribute('aria-expanded', String(!collapsed));
  dockToggleGlyph.innerHTML = collapsed ? '&#9652;' : '&#9662;';
  dockToggleLabel.textContent = collapsed ? 'Show Controls' : 'Hide Controls';
}

dockToggle.addEventListener('click', toggleDock);
modeOrbitBtn.addEventListener('click', () => setMode('orbit'));
modeWalkBtn.addEventListener('click', () => setMode('walk'));
ceilingToggleBtn.addEventListener('click', () => setCeilingHidden(!ceilingHidden));
lensSelect.addEventListener('change', (e) => setLensFocalLength(e.target.value));
lightingSelect.addEventListener('change', (e) => applyLighting(e.target.value));
exposureRange.addEventListener('input', (e) => setExposureEv(e.target.value));
savePngBtn.addEventListener('click', () => {
  renderer.render(scene, camera);
  const link = document.createElement('a');
  link.download = `royal-bloom-${activePreset}-${activeLensMm}mm.png`;
  link.href = renderer.domElement.toDataURL('image/png');
  link.click();
});
resetViewBtn.addEventListener('click', () => {
  if (mode === 'walk') resetWalkView();
  else applyPreset(activePreset);
});
inspectorClose.addEventListener('click', () => {
  inspectorPill.hidden = true;
});
retryBtn.addEventListener('click', () => loadHospitalModel());

for (const btn of presetButtons) {
  btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
}

// Responsive resize (keep full-frame lens angle accurate in Orbit, fixed human FOV in Walk)
window.addEventListener('resize', () => {
  const w = Math.max(window.innerWidth, 1);
  const h = Math.max(window.innerHeight, 1);
  camera.aspect = w / h;
  camera.fov = mode === 'walk' ? WALK_FOV : lensToVerticalFov(activeLensMm, camera.aspect);
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  requestRender();
});

// Model loader (Draco compressed glTF with embedded WebP PBR textures)
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath(DRACO_DECODER_PATH);
dracoLoader.preload();

const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(dracoLoader);

const assetGltfCache = new Map();
const modularObjectMap = new Map();
let activeManifest = null;
let activeMaterialLib = new Map();

function buildAssetUrl(relPath, version, hash) {
  const encoded = relPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const params = new URLSearchParams();
  if (version !== undefined) params.set('v', String(version));
  if (hash) params.set('h', String(hash));
  const qs = params.toString();
  return `${MODELS_BASE_URL}${encoded}${qs ? `?${qs}` : ''}`;
}

function loadGlbCached(url) {
  if (assetGltfCache.has(url)) return assetGltfCache.get(url);
  const promise = new Promise((resolve, reject) => {
    gltfLoader.load(url, resolve, undefined, reject);
  });
  assetGltfCache.set(url, promise);
  return promise;
}

function normMatKey(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function applyMaterialOverridesToNode(group, entry) {
  const overrides = entry.materialOverrides;
  if (!overrides || Object.keys(overrides).length === 0) return;
  const ovKeys = Object.keys(overrides);
  group.traverse((child) => {
    if (!child.isMesh || !child.material) return;
    const mats = Array.isArray(child.material) ? child.material : [child.material];
    let changed = false;
    const next = mats.map((mat) => {
      const matNorm = normMatKey(mat.name);
      const matchKey =
        ovKeys.find((k) => {
          if (k === '*') return true;
          const libMat = activeMaterialLib.get(k);
          const libNorm = libMat ? normMatKey(libMat.name) : '';
          const kNorm = normMatKey(k.replace(/^mat_/, ''));
          return k === mat.name || kNorm === matNorm || (libNorm && libNorm === matNorm);
        }) || null;
      if (!matchKey) return mat;
      const ov = overrides[matchKey];
      const cloned = mat.clone();
      cloned.userData = { ...(mat.userData || {}), overriddenBy: entry.id, materialId: matchKey };
      if (ov.color && cloned.color) cloned.color.set(ov.color);
      if (ov.roughness !== undefined && 'roughness' in cloned) cloned.roughness = ov.roughness;
      if (ov.metalness !== undefined && 'metalness' in cloned) cloned.metalness = ov.metalness;
      if (ov.opacity !== undefined && 'opacity' in cloned) {
        cloned.opacity = ov.opacity;
        cloned.transparent = ov.opacity < 1;
      }
      if (ov.emissive && cloned.emissive) cloned.emissive.set(ov.emissive);
      if (ov.emissiveIntensity !== undefined && 'emissiveIntensity' in cloned) {
        cloned.emissiveIntensity = ov.emissiveIntensity;
      }
      cloned.needsUpdate = true;
      changed = true;
      return cloned;
    });
    if (changed) child.material = Array.isArray(child.material) ? next : next[0];
  });
}

function wrapModularEntry(entry, gltfScene) {
  const wrapper = new THREE.Group();
  wrapper.name = `MOD_${entry.id}`;
  wrapper.userData = {
    objectId: entry.id,
    assetId: entry.assetId,
    roomId: entry.roomId,
    category: entry.category,
    parentId: entry.parent,
    attachmentPoint: entry.attachmentPoint,
    collidable: entry.collidable !== false,
    version: entry.version,
    hash: entry.hash,
    constraints: entry.constraints || {},
  };

  if (Array.isArray(entry.position)) {
    wrapper.position.set(entry.position[0], entry.position[1], entry.position[2]);
  }
  if (Array.isArray(entry.rotation) && entry.rotation.length === 4) {
    wrapper.quaternion.set(entry.rotation[0], entry.rotation[1], entry.rotation[2], entry.rotation[3]);
  }
  if (Array.isArray(entry.scale)) {
    wrapper.scale.set(entry.scale[0], entry.scale[1], entry.scale[2]);
  }
  wrapper.visible = entry.visible !== false;

  const instanceRoot = gltfScene.clone(true);
  instanceRoot.traverse((child) => {
    child.userData = {
      ...(child.userData || {}),
      objectId: entry.id,
      assetId: entry.assetId,
      roomId: entry.roomId,
      category: entry.category,
    };
  });
  wrapper.add(instanceRoot);
  return wrapper;
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const runners = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) runners.push(next());
  await Promise.all(runners);
  return results;
}

async function loadHospitalModel() {
  retryBtn.hidden = true;
  loadingOverlay.classList.remove('is-hidden');
  loadingStatus.textContent = 'Loading scene manifest…';
  loadingProgress.style.width = '5%';

  try {
    const manifestResp = await fetch(`${SCENE_MANIFEST_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!manifestResp.ok) throw new Error(`Manifest HTTP ${manifestResp.status}`);
    const manifest = await manifestResp.json();
    activeManifest = manifest;

    // Load reusable material library metadata (read-only)
    if (manifest.libraries?.materials) {
      const matResp = await fetch(
        `${MODELS_BASE_URL}${manifest.libraries.materials}?t=${Date.now()}`,
        { cache: 'no-store' },
      );
      if (matResp.ok) {
        const matJson = await matResp.json();
        activeMaterialLib = new Map((matJson.materials || []).map((m) => [m.id, m]));
      }
    }

    const entries = (manifest.objects || []).filter((o) => o.path);
    const total = entries.length;
    let completed = 0;

    if (modelRoot) {
      scene.remove(modelRoot);
    }
    modularObjectMap.clear();
    const assembledRoot = new THREE.Group();
    assembledRoot.name = 'Royal_Bloom_Hospital_Modular_Scene';

    // Load unique assets with bounded concurrency (cached across shared instances)
    const wrappers = await runWithConcurrency(entries, 8, async (entry) => {
      const url = buildAssetUrl(entry.path, entry.version, entry.hash);
      const gltf = await loadGlbCached(url);
      const wrapper = wrapModularEntry(entry, gltf.scene);
      completed++;
      const pct = Math.min(94, 10 + Math.round((completed / Math.max(1, total)) * 84));
      loadingProgress.style.width = `${pct}%`;
      loadingStatus.textContent = `Loading modular assets (${completed}/${total})…`;
      return { entry, wrapper };
    });

    for (const { entry, wrapper } of wrappers) {
      modularObjectMap.set(entry.id, wrapper);
      assembledRoot.add(wrapper);
    }

    modelRoot = assembledRoot;
    scene.add(modelRoot);
    classifyModel(modelRoot);

    // Apply explicit per-object material overrides from scene.json AFTER default styling
    for (const { entry, wrapper } of wrappers) {
      applyMaterialOverridesToNode(wrapper, entry);
    }

    loadingStatus.textContent = 'Preparing scene…';
    loadingProgress.style.width = '100%';

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    renderer.shadowMap.needsUpdate = true;
    applyPreset('lobby', true);
    loadingOverlay.classList.add('is-hidden');
  } catch (err) {
    console.error('Failed to assemble modular Royal Bloom Hospital scene:', err);
    loadingStatus.textContent =
      'Unable to load the modular 3D scene. Check your connection and retry.';
    loadingProgress.style.width = '0%';
    retryBtn.hidden = false;
  }
}

// Programmatic read-only incremental asset refresh helper (used by automated validation, no UI)
async function refreshModularAsset(objectId) {
  if (!modelRoot) return false;
  const manifestResp = await fetch(`${SCENE_MANIFEST_URL}?t=${Date.now()}`, { cache: 'no-store' });
  if (!manifestResp.ok) return false;
  const manifest = await manifestResp.json();
  activeManifest = manifest;
  const entry = (manifest.objects || []).find((o) => o.id === objectId);
  if (!entry) return false;

  const url = buildAssetUrl(entry.path, entry.version, entry.hash);
  assetGltfCache.delete(url);
  const gltf = await loadGlbCached(url);

  const prev = modularObjectMap.get(objectId);
  if (prev) {
    modelRoot.remove(prev);
    // Remove only this asset's collision proxies before reclassifying
    for (let i = collidableMeshes.length - 1; i >= 0; i--) {
      if (collidableMeshes[i]?.userData?.objectId === objectId) {
        collidableMeshes.splice(i, 1);
      }
    }
  }
  const wrapper = wrapModularEntry(entry, gltf.scene);
  modularObjectMap.set(objectId, wrapper);
  modelRoot.add(wrapper);
  classifyModel(modelRoot);
  applyMaterialOverridesToNode(wrapper, entry);
  renderer.shadowMap.needsUpdate = true;
  requestRender();
  return true;
}

// Cleanup on page unload
window.addEventListener('beforeunload', () => {
  window.cancelAnimationFrame(frameId);
  window.clearTimeout(frameId);
  controls.dispose();
  dracoLoader.dispose();
  envTexture.dispose();
  brushedSteelRoughMap.dispose();
  marbleRoughMap.dispose();
  plasterRoughMap.dispose();
  graniteRoughMap.dispose();
  woodRoughMap.dispose();
  leatherGrainRoughMap.dispose();
  receptionScreenTex.dispose();
  doctorCeilingTileTex.dispose();
  oakVerticalTex.dispose();
  oakHorizontalTex.dispose();
  coffeeWalnutTex.albedoMap.dispose();
  coffeeWalnutTex.roughnessMap.dispose();
  coffeeWalnutTex.bumpMap.dispose();
  whiteTileTex.albedoMap.dispose();
  whiteTileTex.roughnessMap.dispose();
  whiteTileTex.bumpMap.dispose();
  groundGeo.dispose();
  groundMat.dispose();
  skyDomeGeo.dispose();
  skyDomeMat.dispose();
  renderer.dispose();
});

// Boot
requestRender();
loadHospitalModel();

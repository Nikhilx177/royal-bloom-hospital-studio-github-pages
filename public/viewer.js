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
  isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = !isSoftwareGl;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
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
const oakVerticalTex = createOakGrainTexture('#be9662', '#825c34', true);
const oakHorizontalTex = createOakGrainTexture('#d2b285', '#997445', false);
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
    // Three existing double-height linear LED bays running along Z
    { pos: [1.92, 5.84, -14.33], rot: [-Math.PI / 2, 0, 0], w: 0.30, h: 5.8, color: 0xf7f9fc, intensity: 1.55 },
    { pos: [3.85, 5.84, -14.33], rot: [-Math.PI / 2, 0, 0], w: 0.36, h: 5.8, color: 0xf9fbfd, intensity: 1.85 },
    { pos: [5.78, 5.84, -14.33], rot: [-Math.PI / 2, 0, 0], w: 0.30, h: 5.8, color: 0xf7f9fc, intensity: 1.55 },
    // Lower reception & OPD corridor 2×4 existing 600×600 ceiling LED diffuser columns
    { pos: [2.05, 3.12, -5.22], rot: [-Math.PI / 2, 0, 0], w: 0.65, h: 2.35, color: 0xf7f9fc, intensity: 1.30 },
    { pos: [2.05, 3.12, -8.83], rot: [-Math.PI / 2, 0, 0], w: 0.65, h: 2.35, color: 0xf7f9fc, intensity: 1.30 },
    { pos: [5.65, 3.12, -5.22], rot: [-Math.PI / 2, 0, 0], w: 0.65, h: 2.35, color: 0xf7f9fc, intensity: 1.30 },
    { pos: [5.65, 3.12, -8.83], rot: [-Math.PI / 2, 0, 0], w: 0.65, h: 2.35, color: 0xf7f9fc, intensity: 1.30 },
    // Existing consultation room 1 & 2 recessed 600×600 ceiling LED clusters
    { pos: [1.93, 3.12, -1.81], rot: [-Math.PI / 2, 0, 0], w: 1.65, h: 1.15, color: 0xf8fafc, intensity: 1.15 },
    { pos: [5.78, 3.12, -1.81], rot: [-Math.PI / 2, 0, 0], w: 1.65, h: 1.15, color: 0xf8fafc, intensity: 1.15 },
    // Existing east & west corridor ceiling LED runs
    { pos: [-2.70, 3.14, -9.75], rot: [-Math.PI / 2, 0, 0], w: 4.10, h: 1.25, color: 0xf7f9fc, intensity: 1.05 },
    { pos: [9.80, 3.14, -9.75], rot: [-Math.PI / 2, 0, 0], w: 4.10, h: 1.25, color: 0xf7f9fc, intensity: 1.05 },
    // Existing reception subtle perimeter cove ribbon
    { pos: [1.84, 2.98, -5.36], rot: [Math.PI * 0.18, Math.PI, 0], w: 2.50, h: 0.14, color: 0xfff5e4, intensity: 0.72 },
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
  { pos: [1.28, 3.14, -6.05], target: [1.28, 0.9, -5.45], intensity: 1.35, distance: 6.2, angle: 0.78, color: 0xfaf7f0 },
  { pos: [2.22, 3.14, -6.05], target: [2.22, 0.9, -5.45], intensity: 1.35, distance: 6.2, angle: 0.78, color: 0xfaf7f0 },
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
  // Indirect floor-to-ceiling bounce lifting white ceilings & corridor soffits cleanly
  { pos: [3.85, 2.25, -14.33], baseIntensity: 1.05, distance: 13.5, decay: 1.0, color: 0xf5f5f3 },
  { pos: [3.85, 1.55, -7.6], baseIntensity: 0.98, distance: 12.5, decay: 1.0, color: 0xf5f5f3 },
  { pos: [-2.5, 1.65, -9.75], baseIntensity: 0.65, distance: 10.5, decay: 1.0, color: 0xf5f5f3 },
  { pos: [9.8, 1.65, -9.75], baseIntensity: 0.65, distance: 10.5, decay: 1.0, color: 0xf5f5f3 },
  // Soft pools beneath existing double-height linear LED bays
  { pos: [1.92, 5.45, -14.33], baseIntensity: 0.85, distance: 10.0, decay: 1.5, color: 0xf7f9fc },
  { pos: [3.85, 5.45, -14.33], baseIntensity: 1.05, distance: 11.0, decay: 1.5, color: 0xf9fbfd },
  { pos: [5.78, 5.45, -14.33], baseIntensity: 0.85, distance: 10.0, decay: 1.5, color: 0xf7f9fc },
  // Subtle neutral daylight kiss inside existing front glass entrance
  { pos: [3.85, 2.1, -16.6], baseIntensity: 0.55, distance: 7.5, decay: 1.5, color: 0xf1f4f8 },
  // Existing reception counter recessed plinth & pendant soft glow (very restrained)
  { pos: [1.65, 2.85, -7.25], baseIntensity: 0.62, distance: 7.5, decay: 1.5, color: 0xf8f8f6 },
  { pos: [1.95, 0.28, -8.12], baseIntensity: 0.55, distance: 3.6, decay: 1.6, color: 0xfff3df },
  { pos: [0.56, 1.56, -7.54], baseIntensity: 0.62, distance: 4.0, decay: 1.6, color: 0xfff6e8 },
  // Existing consultation room & corridor ceiling LED fixture fills
  { pos: [5.8, 2.88, -1.9], baseIntensity: 0.88, distance: 8.2, decay: 1.5, color: 0xf7f9fc },
  { pos: [1.9, 2.88, -1.9], baseIntensity: 0.88, distance: 8.2, decay: 1.5, color: 0xf7f9fc },
  { pos: [-2.1, 2.88, -9.75], baseIntensity: 0.72, distance: 8.0, decay: 1.5, color: 0xf7f9fc },
  { pos: [9.8, 2.88, -9.75], baseIntensity: 0.72, distance: 8.0, decay: 1.5, color: 0xf7f9fc },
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

// Walk mode & D-pad navigation state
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
  lastX: 0,
  lastY: 0,
  pointerMoved: false,
  yaw: 0,
  pitch: 0,
  velocity: new THREE.Vector3(),
};

const COLLISION_IGNORE_PATTERN =
  /\b(floor|paving|apron|ground|road|curb|sidewalk|landscape|ceiling|soffit|bulkhead|roof|t-grid|acoustic tile|baffle|plenum|led|diffuser|smoke detector|canopy|sky|signage|text|logo|letter|pendant|bulb|rod|shade|cove|plinth light|kick)\b/i;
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

function isAxisBlocked(originX, originZ, camY, dirX, dirZ, travel, targets) {
  const radius = 0.36;
  const probeFar = travel + radius;
  const sampleHeights = camY <= 2.35 ? [0.65, 1.45] : [camY];
  const sideOffsets = [0, -0.2, 0.2];
  const prevNear = _raycaster.near;
  const prevFar = _raycaster.far;
  _raycaster.near = 0.01;
  _raycaster.far = probeFar;
  _colDir.set(dirX, 0, dirZ);

  let blocked = false;
  for (let hi = 0; hi < sampleHeights.length && !blocked; hi++) {
    const sy = sampleHeights[hi];
    for (let oi = 0; oi < sideOffsets.length && !blocked; oi++) {
      const off = sideOffsets[oi];
      const ox = originX + (dirZ !== 0 ? off : 0);
      const oz = originZ + (dirX !== 0 ? off : 0);
      _colOrigin.set(ox, sy, oz);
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

  if (Math.abs(delta.x) >= 1e-5) {
    const dirX = delta.x > 0 ? 1 : -1;
    if (isAxisBlocked(origin.x, origin.z, origin.y, dirX, 0, Math.abs(delta.x), activeTargets)) {
      delta.x = 0;
    }
  }
  const nextX = origin.x + delta.x;
  if (Math.abs(delta.z) >= 1e-5) {
    const dirZ = delta.z > 0 ? 1 : -1;
    if (isAxisBlocked(nextX, origin.z, origin.y, 0, dirZ, Math.abs(delta.z), activeTargets)) {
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
    // Walk mode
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
    const moveUp =
      (walkKeys.has('KeyE') ? 1 : 0) - (walkKeys.has('KeyQ') ? 1 : 0);
    const speed = walkKeys.has('ShiftLeft') || walkKeys.has('ShiftRight') ? 6.0 : 3.1;

    _vForward.set(-Math.sin(walkState.yaw), 0, -Math.cos(walkState.yaw));
    _vRight.set(Math.cos(walkState.yaw), 0, -Math.sin(walkState.yaw));

    _vA.set(0, 0, 0);
    _vA.addScaledVector(_vForward, moveForward);
    _vA.addScaledVector(_vRight, moveRight);
    if (_vA.lengthSq() > 0) _vA.normalize().multiplyScalar(speed);
    _vA.y = moveUp * 2.2;

    const damp = isSoftwareGl ? 18 : 10;
    walkState.velocity.x = THREE.MathUtils.damp(
      walkState.velocity.x,
      _vA.x,
      damp,
      dt,
    );
    walkState.velocity.y = THREE.MathUtils.damp(
      walkState.velocity.y,
      _vA.y,
      damp,
      dt,
    );
    walkState.velocity.z = THREE.MathUtils.damp(
      walkState.velocity.z,
      _vA.z,
      damp,
      dt,
    );

    _vB.set(walkState.velocity.x * dt, walkState.velocity.y * dt, walkState.velocity.z * dt);
    resolveWalkCollision(camera.position, _vB);
    if (_vB.x === 0) walkState.velocity.x = 0;
    if (_vB.z === 0) walkState.velocity.z = 0;

    camera.position.add(_vB);
    clampHorizontalBounds(camera.position);
    camera.position.y = THREE.MathUtils.clamp(camera.position.y, 0.75, 12.0);

    _euler.set(walkState.pitch, walkState.yaw, 0, 'YXZ');
    camera.quaternion.setFromEuler(_euler);

    if (
      moveForward !== 0 ||
      moveRight !== 0 ||
      moveUp !== 0 ||
      walkState.velocity.lengthSq() > 0.0004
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
  requestRender();
}

function setMode(nextMode) {
  if (mode === nextMode) return;
  mode = nextMode;
  modeOrbitBtn.classList.toggle('is-active', mode === 'orbit');
  modeWalkBtn.classList.toggle('is-active', mode === 'walk');
  controls.enabled = mode === 'orbit';
  walkHint.hidden = mode !== 'walk';
  transition.active = false;
  walkKeys.clear();
  walkState.velocity.set(0, 0, 0);
  clearDpadState();

  if (mode === 'walk') {
    _euler.setFromQuaternion(camera.quaternion, 'YXZ');
    walkState.yaw = _euler.y;
    walkState.pitch = THREE.MathUtils.clamp(_euler.x, -1.15, 1.15);
    if (camera.position.y > 4.2) {
      camera.position.y = 1.65;
    }
    if (ceilingHidden) {
      setCeilingHidden(false);
    }
  } else {
    _vB.set(0, 0, -4).applyQuaternion(camera.quaternion).add(camera.position);
    controls.target.copy(_vB);
    controls.update();
  }
  requestRender();
}

function setLensFocalLength(lensMm) {
  activeLensMm = THREE.MathUtils.clamp(Number(lensMm) || 28, 24, 35);
  camera.fov = lensToVerticalFov(activeLensMm, camera.aspect);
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
    setMode('orbit');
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

  // 3. Parallel linear aluminium baffles in crisp architectural warm-white
  const bafflePositions = [];
  for (let x = minX + 0.085; x <= maxX - 0.085; x += bafflePitch) {
    // Clear the bay center cleanly wherever a linear LED housing sits
    const collidesLed = ledBaysX.some((lx) => Math.abs(x - lx) < 0.095);
    if (!collidesLed) bafflePositions.push(x);
  }

  const baffleGeo = new THREE.BoxGeometry(baffleWidth, baffleHeight, spanZ - 0.04);
  const baffleMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    metalness: 0.22,
    roughness: 1.0,
    roughnessMap: brushedSteelRoughMap,
    envMapIntensity: 0.52,
  });
  baffleMat.name = 'Architectural off-white linear ceiling baffle';
  const baffleInst = new THREE.InstancedMesh(
    baffleGeo,
    baffleMat,
    bafflePositions.length,
  );
  baffleInst.name = 'Linear Metal Ceiling Baffle';
  // Keep overhead baffles shadow-free so interior daylight reaches the floor evenly
  baffleInst.castShadow = false;
  baffleInst.receiveShadow = !isSoftwareGl;

  const _tint = new THREE.Color();
  for (let i = 0; i < bafflePositions.length; i++) {
    _m.makeTranslation(bafflePositions[i], baffleCenterY, centerZ);
    baffleInst.setMatrixAt(i, _m);
    // Crisp neutral-white variation so linear baffles remain clearly readable
    const shift = ((i * 37) % 9) * 0.005;
    _tint.setRGB(
      0.86 + shift,
      0.86 + shift,
      0.855 + shift,
      THREE.SRGBColorSpace,
    );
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

// Old GLB reception desk, branding elements & duplicate floating monitor replaced by the curved design
const OLD_RECEPTION_PATTERN =
  /^(Reception curved Corian fascia|Reception continuous Corian worktop|Reception recessed timber toe kick|Reception timber fluting base|Accessible desk rear panel|Accessible reception solid surface|Accessible side panel|RECEPTION|Reception succulent|Branding curved timber panel|Branding sealed fluted timber|Reception peach stone backdrop|Computer monitor\.001|Keyboard\.001|Monitor base\.001|Monitor support\.001|Mouse\.001)(\.\d+)?$/i;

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

// Build sculptural curved warm-ivory & natural oak reception desk matching the user's reference photo
// while preserving Royal Bloom Hospital signage (ROYAL BLOOM / APPOINTMENTS • BILLING) & monitors.
function buildSignatureReception() {
  if (receptionGroup) {
    scene.remove(receptionGroup);
    receptionGroup.traverse((child) => {
      if (child.isMesh) {
        child.geometry?.dispose();
        if (Array.isArray(child.material)) child.material.forEach((m) => m?.dispose());
        else child.material?.dispose();
      }
    });
    receptionGroup = null;
  }

  const group = new THREE.Group();
  group.name = 'Signature Curved Reception';

  // Materials calibrated for AgX -0.55 EV (rich warm tones, never chalky white)
  const ivoryMat = new THREE.MeshPhysicalMaterial({
    color: 0xbcb09e,
    roughness: 1.0,
    roughnessMap: plasterRoughMap,
    metalness: 0.0,
    clearcoat: 0.16,
    clearcoatRoughness: 0.26,
    envMapIntensity: 0.24,
  });
  ivoryMat.name = 'Sculpted warm-ivory solid surface';

  const oakVertMat = new THREE.MeshStandardMaterial({
    map: oakVerticalTex,
    roughness: 1.0,
    roughnessMap: woodRoughMap,
    metalness: 0.0,
    envMapIntensity: 0.42,
  });
  oakVertMat.name = 'Natural vertical oak veneer';

  const oakHorizMat = new THREE.MeshStandardMaterial({
    map: oakHorizontalTex,
    roughness: 1.0,
    roughnessMap: woodRoughMap,
    metalness: 0.0,
    envMapIntensity: 0.42,
  });
  oakHorizMat.name = 'Natural oak slab countertop';

  const backdropMat = new THREE.MeshStandardMaterial({
    map: travertineWallTex,
    color: 0xf2ece1,
    roughness: 1.0,
    roughnessMap: plasterRoughMap,
    metalness: 0.0,
    envMapIntensity: 0.14,
  });
  backdropMat.name = 'Matte beige travertine reception feature wall';

  const coveLedMat = new THREE.MeshStandardMaterial({
    color: 0xfff8ec,
    emissive: 0xfff2dc,
    emissiveIntensity: 1.15,
    roughness: 0.25,
    metalness: 0.0,
  });
  coveLedMat.name = 'Subtle 4000K recessed cove LED';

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

  // ---- 1. Warm beige feature backdrop wall with rounded top cove edge ----
  // Sits at Z = -5.12 (cleanly behind existing ROYAL BLOOM signage at Z = -5.285!)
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

  // Continuous recessed warm LED cove strips along top and right edge (visitor right = X=0.42)
  const coveTop = new THREE.Mesh(new THREE.BoxGeometry(2.58, 0.032, 0.028), coveLedMat);
  coveTop.position.set(1.71, 3.095, -5.115);
  coveTop.name = 'Reception Cove LED Top';
  const coveRight = new THREE.Mesh(new THREE.BoxGeometry(0.032, 3.06, 0.028), coveLedMat);
  coveRight.position.set(0.405, 1.54, -5.115);
  coveRight.name = 'Reception Cove LED Side';
  const coveLeft = new THREE.Mesh(new THREE.BoxGeometry(0.032, 2.74, 0.028), coveLedMat);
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

  // ---- 3. Monolithic curved ivory reception counter (visitor's LEFT: X = 1.12..3.30) ----
  // Built in plan-view (X, depth) extruded upward, PLUS smooth rounded lower-right front panel
  const mainLeftX = 3.30;
  const mainRightX = 1.12;
  const frontZ = -7.94;
  const backZ = -7.24;
  const mainH = 1.10;
  const plinthH = 0.115;

  // Recessed glowing toe-kick plinth under the main ivory counter
  const plinthShape = new THREE.Shape();
  plinthShape.moveTo(mainRightX - 0.12, 0);
  plinthShape.lineTo(mainLeftX - 0.09, 0);
  plinthShape.quadraticCurveTo(mainLeftX - 0.06, 0, mainLeftX - 0.06, 0.14);
  plinthShape.lineTo(mainLeftX - 0.06, 0.56);
  plinthShape.lineTo(mainRightX - 0.12, 0.56);
  plinthShape.closePath();

  const plinthGeo = new THREE.ExtrudeGeometry(plinthShape, {
    depth: plinthH,
    bevelEnabled: false,
    curveSegments: 18,
  });
  plinthGeo.rotateX(Math.PI / 2);
  const plinthMesh = new THREE.Mesh(plinthGeo, ivoryMat);
  plinthMesh.position.set(0, plinthH, frontZ + 0.08);
  plinthMesh.receiveShadow = !isSoftwareGl;
  plinthMesh.name = 'Reception Recessed Plinth';
  group.add(plinthMesh);

  // Inner warm LED cove band wrapping beneath the lifted ivory shell & right return
  const baseGlow = new THREE.Mesh(
    new THREE.BoxGeometry(2.12, 0.036, 0.04),
    coveLedMat,
  );
  baseGlow.position.set(2.16, plinthH - 0.005, frontZ + 0.065);
  baseGlow.name = 'Reception Base LED Cove';
  const sideGlow = new THREE.Mesh(
    new THREE.BoxGeometry(0.036, 0.72, 0.04),
    coveLedMat,
  );
  sideGlow.position.set(mainRightX - 0.025, plinthH + 0.36, frontZ + 0.085);
  sideGlow.name = 'Reception Edge LED Cove';
  group.add(baseGlow, sideGlow);

  // Sculpted front monolithic ivory facade with signature rounded bottom-right cutaway corner
  const facadeShape = new THREE.Shape();
  facadeShape.moveTo(mainRightX + 0.24, plinthH);
  facadeShape.lineTo(mainLeftX - 0.22, plinthH);
  facadeShape.lineTo(mainLeftX - 0.22, mainH);
  facadeShape.lineTo(mainRightX, mainH);
  facadeShape.lineTo(mainRightX, plinthH + 0.24);
  facadeShape.quadraticCurveTo(mainRightX, plinthH, mainRightX + 0.24, plinthH);
  facadeShape.closePath();

  const facadeGeo = new THREE.ExtrudeGeometry(facadeShape, {
    depth: 0.14,
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.012,
    bevelSegments: 3,
    curveSegments: 24,
  });
  const facadeMesh = new THREE.Mesh(facadeGeo, ivoryMat);
  facadeMesh.position.set(0, 0, frontZ);
  facadeMesh.castShadow = !isSoftwareGl;
  facadeMesh.receiveShadow = !isSoftwareGl;
  facadeMesh.name = 'Reception Curved Ivory Facade';
  group.add(facadeMesh);

  // Curved vertical wrap-around left end of the ivory counter (radiused drum)
  const leftDrumGeo = new THREE.CylinderGeometry(
    0.34,
    0.34,
    mainH - plinthH,
    32,
    1,
    false,
    0,
    Math.PI,
  );
  const leftDrum = new THREE.Mesh(leftDrumGeo, ivoryMat);
  leftDrum.rotation.y = Math.PI * 0.5;
  leftDrum.position.set(mainLeftX - 0.22, plinthH + (mainH - plinthH) * 0.5, (frontZ + backZ) * 0.5 + 0.02);
  leftDrum.castShadow = !isSoftwareGl;
  leftDrum.receiveShadow = !isSoftwareGl;
  leftDrum.name = 'Reception Curved Left Return';
  group.add(leftDrum);

  // Recessed cream backer panel behind the rounded lower-right cutout (catches warm LED glow)
  const recessBacker = new THREE.Mesh(
    new THREE.BoxGeometry(0.46, 0.78, 0.52),
    ivoryMat,
  );
  recessBacker.position.set(mainRightX + 0.08, 0.39, frontZ + 0.34);
  recessBacker.receiveShadow = !isSoftwareGl;
  recessBacker.name = 'Reception Recessed Riser';
  group.add(recessBacker);

  // Top capping rim & deep rear staff worktop slab (supports existing GLB monitors!)
  const topCap = new THREE.Mesh(
    new THREE.BoxGeometry(2.02, 0.045, 0.30),
    ivoryMat,
  );
  topCap.position.set(2.12, mainH - 0.015, frontZ + 0.14);
  topCap.castShadow = !isSoftwareGl;
  topCap.receiveShadow = !isSoftwareGl;
  topCap.name = 'Reception Top Cap';
  const rearWorktop = new THREE.Mesh(
    new THREE.BoxGeometry(2.08, 0.042, 0.88),
    ivoryMat,
  );
  rearWorktop.position.set(2.04, 0.75, -7.24);
  rearWorktop.receiveShadow = !isSoftwareGl;
  rearWorktop.name = 'Reception Staff Worktop';
  group.add(topCap, rearWorktop);

  // ---- 4. Interlocking horizontal natural oak slab ledge + curved lower oak cabinet ----
  // Visitor's RIGHT side (X = 0.08..2.06), protruding slightly in front of ivory counter!
  const ledgeShape = new THREE.Shape();
  ledgeShape.moveTo(0.38, 0);
  ledgeShape.lineTo(2.06, 0);
  ledgeShape.lineTo(2.06, 0.68);
  ledgeShape.lineTo(0.38, 0.68);
  ledgeShape.quadraticCurveTo(0.08, 0.68, 0.08, 0.34);
  ledgeShape.quadraticCurveTo(0.08, 0, 0.38, 0);
  ledgeShape.closePath();

  const ledgeGeo = new THREE.ExtrudeGeometry(ledgeShape, {
    depth: 0.062,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
    curveSegments: 24,
  });
  ledgeGeo.rotateX(Math.PI / 2);
  const ledgeMesh = new THREE.Mesh(ledgeGeo, oakHorizMat);
  ledgeMesh.position.set(0, 0.81, -8.02);
  ledgeMesh.castShadow = !isSoftwareGl;
  ledgeMesh.receiveShadow = !isSoftwareGl;
  ledgeMesh.name = 'Reception Interlocking Oak Slab';
  group.add(ledgeMesh);

  // Curved natural oak vertical cabinet supporting the lower right wing
  const cabShape = new THREE.Shape();
  cabShape.moveTo(0.36, 0);
  cabShape.lineTo(1.03, 0);
  cabShape.lineTo(1.03, 0.56);
  cabShape.lineTo(0.36, 0.56);
  cabShape.quadraticCurveTo(0.11, 0.56, 0.11, 0.28);
  cabShape.quadraticCurveTo(0.11, 0, 0.36, 0);
  cabShape.closePath();

  const cabGeo = new THREE.ExtrudeGeometry(cabShape, {
    depth: 0.75,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.005,
    bevelSegments: 2,
    curveSegments: 24,
  });
  cabGeo.rotateX(Math.PI / 2);
  const cabMesh = new THREE.Mesh(cabGeo, oakVertMat);
  cabMesh.position.set(0, 0.75, -7.94);
  cabMesh.castShadow = !isSoftwareGl;
  cabMesh.receiveShadow = !isSoftwareGl;
  cabMesh.name = 'Reception Curved Oak Cabinet';
  group.add(cabMesh);

  // ---- 5. Minimalist saucer pendant lamp over the oak counter ----
  const pX = 0.56;
  const pZ = -7.62;
  const canopy = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.02, 20), darkRodMat);
  canopy.position.set(pX, 3.21, pZ);
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0055, 1.54, 10), darkRodMat);
  rod.position.set(pX, 2.44, pZ);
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
      !/floor|slab|roof|ceiling|soffit|bulkhead|t-grid|acoustic tile|baffle|plenum|glass|glazing|lens|led|diffuser|canopy|panel|sky/i.test(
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
        if (
          mname.includes('clear glazing') ||
          mname.includes('cool gray architectural glass') ||
          mname.includes('frosted vision glazing')
        ) {
          if (typeof mat.ior === 'number') mat.ior = 1.52;
          mat.roughness = mname.includes('frosted') ? 0.26 : 0.05;
          mat.envMapIntensity = 1.35;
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

        // Avoid expensive multi-pass transmission on software WebGL
        if (isSoftwareGl && mat.transmission && mat.transmission > 0.05) {
          mat.transmission = 0;
          mat.transparent = true;
          mat.opacity = 0.32;
          mat.depthWrite = false;
        }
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

    // Hide old boxy reception desk & branding panel replaced by the curved oak/ivory reception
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
  if (mode !== 'walk' || !walkState.dragging) return;
  const dx = e.clientX - walkState.lastX;
  const dy = e.clientY - walkState.lastY;
  walkState.lastX = e.clientX;
  walkState.lastY = e.clientY;
  if (Math.abs(dx) + Math.abs(dy) > 2) {
    walkState.pointerMoved = true;
  }
  const sens = 0.0042;
  walkState.yaw -= dx * sens;
  walkState.pitch = THREE.MathUtils.clamp(
    walkState.pitch - dy * sens,
    -1.2,
    1.2,
  );
  requestRender();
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
    applyPreset(activePreset);
    return;
  }
  if (mode === 'walk') {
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
        'KeyQ',
        'KeyE',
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

window.addEventListener('blur', clearDpadState);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearDpadState();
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
resetViewBtn.addEventListener('click', () => applyPreset(activePreset));
inspectorClose.addEventListener('click', () => {
  inspectorPill.hidden = true;
});
retryBtn.addEventListener('click', () => loadHospitalModel());

for (const btn of presetButtons) {
  btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
}

// Responsive resize (keep full-frame lens angle accurate)
window.addEventListener('resize', () => {
  const w = Math.max(window.innerWidth, 1);
  const h = Math.max(window.innerHeight, 1);
  camera.aspect = w / h;
  camera.fov = lensToVerticalFov(activeLensMm, camera.aspect);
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
  oakVerticalTex.dispose();
  oakHorizontalTex.dispose();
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

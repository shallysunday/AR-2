import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import {
  bestPlan, walkRects, artSlots, groupByClass,
  worldOf, rot, DOOR_W, WALL_T, CORR_L
} from './gallery-layout.js';

const MAX_ARTWORKS_3D = 80;

// Stream expensive assets around the visitor instead of keeping every file in
// GPU memory for the entire session. Keep enough models resident for a full
// room of 3D artworks (the previous cap of four caused artworks to swap out).
// Artwork remains in the scene and reloads when the visitor returns to it.
const ASSET_LOAD_RADIUS = 42;
const ASSET_UNLOAD_RADIUS = 58;
const MAX_CONCURRENT_MODEL_LOADS = 2;
const MAX_ACTIVE_ART_TEXTURES = 20;
const MAX_CONCURRENT_ART_TEXTURES = 2;
const ASSET_UPDATE_INTERVAL_MS = 400;
const MAX_ART_TEXTURE_SIZE = 1536;
const MAX_MODEL_TEXTURE_SIZE = 1536;

// model-viewer supports compressed GLB files automatically. Three.js does not:
// explicitly register the same common geometry decoders for the gallery.
const galleryDracoLoader = new DRACOLoader();
galleryDracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
galleryDracoLoader.preload();
const PLAQUE_W = 0.95, PLAQUE_H = 0.62;
const TALL_WALL_H = 10; // Half-height gallery rooms

const CLASS_PASTEL_COLORS = {
  'IL101': '#F8C8DC',
  'PH101': '#B5EAD7',
  'AP201': '#FFE5B4',
  'AT201': '#DCD6F7',
  'Illustration': '#F8C8DC',
  'Ilustrasi Desain': '#F8C8DC',
  'Photography': '#B5EAD7',
  'Fotografi': '#B5EAD7',
  'Fotografi Iklan': '#B5EAD7',
  'Advertising Photography': '#FFE5B4',
  'Applied Typography': '#DCD6F7',
  'Tipografi Aplikatif': '#DCD6F7'
};

function makeSignCanvas(className, isExit = true) {
  const W = 768, H = 192;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');

  ctx.clearRect(0, 0, W, H);

  // Modern architectural portal lintel plaque
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(10, 10, W - 20, H - 20, 24);
  else ctx.rect(10, 10, W - 20, H - 20);
  ctx.fill();

  ctx.strokeStyle = '#1b1b1a';
  ctx.lineWidth = 4;
  ctx.stroke();

  const ink = '#1b1b1a';
  ctx.strokeStyle = ink;
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const cx = 72, cy = H / 2;
  // Use the same straight-ahead arrow above both doorways.
  ctx.beginPath();
  ctx.moveTo(cx, cy + 34); ctx.lineTo(cx, cy - 34); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - 20, cy - 14); ctx.lineTo(cx, cy - 36); ctx.lineTo(cx + 20, cy - 14); ctx.stroke();

  const textX = 135;
  const textMaxW = W - textX - 32;
  const cleanName = (className || '').toUpperCase();

  // Find optimal large font size so class name is prominent and bold
  let fontSize = 44;
  ctx.font = `bold ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  while (ctx.measureText(cleanName).width > textMaxW && fontSize > 24) {
    fontSize -= 2;
    ctx.font = `bold ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  }

  ctx.fillStyle = ink;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(clamp(ctx, cleanName, textMaxW), textX, H / 2);

  return c;
}

function make2DArtworkCanvas(item) {
  const W = 512, H = 640;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');

  const bg = item.artColor || '#2b2d42';
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, bg);
  g.addColorStop(1, '#1a1a24');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(W / 2, H * 0.42, 130, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 30px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(clamp(ctx, item.title || 'Untitled', W - 60), W / 2, H * 0.42);

  ctx.font = '20px -apple-system, sans-serif';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.fillText(clamp(ctx, item.student || '', W - 60), W / 2, H * 0.42 + 45);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
  ctx.font = 'bold 15px -apple-system, sans-serif';
  ctx.fillText((item.className || '').toUpperCase(), W / 2, H - 45);

  return c;
}

function makePlaqueCanvas(item) {
  const W = 384, H = 256;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#e7e5df';
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, W - 3, H - 3);

  ctx.fillStyle = '#c8553d';
  ctx.font = 'bold 14px -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText((item.classCode || '').toUpperCase(), 18, 30);

  ctx.fillStyle = '#1b1b1a';
  ctx.font = 'bold 24px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.fillText(clamp(ctx, item.title || 'Untitled', W - 36), 18, 62);

  ctx.font = 'bold 15px -apple-system, sans-serif';
  ctx.fillText(clamp(ctx, item.student || '', W - 36), 18, 92);

  ctx.fillStyle = '#5d5d58';
  ctx.font = '13px -apple-system, sans-serif';
  ctx.fillText(clamp(ctx, item.lecturer || '', W - 36), 18, 112);

  ctx.strokeStyle = '#e7e5df';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(18, 128); ctx.lineTo(W - 18, 128);
  ctx.stroke();

  ctx.fillStyle = '#5d5d58';
  ctx.font = '12px -apple-system, sans-serif';
  const words = String(item.description || '').split(/\s+/);
  let line = '', y = 148;
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > W - 36) {
      if (line) ctx.fillText(line, 18, y);
      line = word; y += 16;
      if (y > 190) break;
    } else line = test;
  }
  if (line && y <= 190) ctx.fillText(line, 18, y);

  ctx.fillStyle = '#1b1b1a';
  ctx.fillRect(0, H - 42, W, 42);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 14px -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('TAP TO INSPECT ARTWORK →', W / 2, H - 16);

  return c;
}

function clamp(ctx, text, maxWidth) {
  text = String(text);
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(cut + '…').width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return cut + '…';
}

function makeWallGradientTexture(pastelHex = '#B5EAD7') {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 512;
  const ctx = c.getContext('2d');

  const g = ctx.createLinearGradient(0, 512, 0, 0);
  g.addColorStop(0, pastelHex);
  g.addColorStop(0.35, pastelHex);
  g.addColorStop(0.85, 'rgba(255, 255, 255, 0.95)');
  g.addColorStop(1, 'rgba(255, 255, 255, 0)');

  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 512);

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const FALLBACK_PASTELS = [
  '#F8C8DC', // pastel pink
  '#B5EAD7', // pastel mint green
  '#FFE5B4', // pastel peach
  '#DCD6F7', // pastel lavender
  '#FFDAC1', // pastel apricot
  '#E2F0CB', // pastel lime
  '#C7CEEA'  // pastel periwinkle
];

function getPastelColor(classKey, index = 0) {
  if (classKey && CLASS_PASTEL_COLORS[classKey]) {
    return CLASS_PASTEL_COLORS[classKey];
  }
  return FALLBACK_PASTELS[Math.abs(index) % FALLBACK_PASTELS.length];
}

function makeTunnelGradientTexture(colorA, colorB) {
  const W = 512, H = 256;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');

  // Horizontal gradient: blend along tunnel from colorA (Room A) to colorB (Room B)
  const hGrad = ctx.createLinearGradient(0, 0, W, 0);
  hGrad.addColorStop(0, colorA);
  hGrad.addColorStop(1, colorB);
  ctx.fillStyle = hGrad;
  ctx.fillRect(0, 0, W, H);

  // Vertical highlight: arch vault crown is softly luminous, matching room walls
  const vGrad = ctx.createLinearGradient(0, 0, 0, H);
  vGrad.addColorStop(0, 'rgba(0, 0, 0, 0.04)');
  vGrad.addColorStop(0.18, 'rgba(255, 255, 255, 0)');
  vGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.6)');
  vGrad.addColorStop(0.82, 'rgba(255, 255, 255, 0)');
  vGrad.addColorStop(1, 'rgba(0, 0, 0, 0.04)');
  ctx.fillStyle = vGrad;
  ctx.fillRect(0, 0, W, H);

  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const FLOOR_TEXTURE_TILE_METERS = 4;

/**
 * Brown wood plank floor in a 50% staggered / stacked-bond layout.
 * The texture tile represents a 4m x 4m floor area:
 * 2m long planks x 0.25m wide, repeated seamlessly.
 */
function makeWoodStackedBondTexture(maxAnisotropy) {
  const S = 1024;
  const ROWS = 16;
  const ROW_H = S / ROWS;
  const PLANK_L = S / 2;
  const GAP = 1;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');

  // Subtle grout beneath the boards.
  ctx.fillStyle = '#9b8d7b';
  ctx.fillRect(0, 0, S, S);

  const palette = [
    ['#b4a691', '#b9ad99', '#aa9c88'],
    ['#b9ab96', '#beb09d', '#b0a28f'],
    ['#ada08d', '#b3a691', '#a29480'],
    ['#bcaa95', '#c0b29d', '#b1a28e'],
    ['#b2a38e', '#b7a993', '#a69782'],
    ['#b6a893', '#bbaf9d', '#aa9c87']
  ];
  const mod = (n, m) => ((n % m) + m) % m;
  const random01 = seed => {
    const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
    return value - Math.floor(value);
  };

  for (let row = 0; row < ROWS; row++) {
    const y = row * ROW_H;
    // Alternate each course by half a plank for a true stacked-bond pattern.
    const phase = row % 2 ? PLANK_L / 2 : 0;

    for (let plank = -2; plank <= 4; plank++) {
      const x = phase + plank * PLANK_L;
      const variant = mod(row * 3 + mod(plank, 2), palette.length);
      const [dark, mid, light] = palette[variant];

      const boardGradient = ctx.createLinearGradient(x, y, x + PLANK_L, y + ROW_H);
      boardGradient.addColorStop(0, dark);
      boardGradient.addColorStop(0.28, mid);
      boardGradient.addColorStop(0.58, light);
      boardGradient.addColorStop(1, dark);

      ctx.fillStyle = boardGradient;
      ctx.fillRect(x + GAP, y + GAP, PLANK_L - GAP * 2, ROW_H - GAP * 2);

      // Fine longitudinal grain, deterministic so texture edges tile cleanly.
      for (let grain = 0; grain < 8; grain++) {
        const seed = row * 997 + mod(plank, 2) * 193 + grain * 37;
        const gy = y + ROW_H * (0.12 + random01(seed) * 0.76);
        const gx1 = x + 12 + random01(seed + 1) * 95;
        const gx2 = Math.min(x + PLANK_L - 8, gx1 + 100 + random01(seed + 2) * 220);
        ctx.strokeStyle = grain % 3 === 0
          ? 'rgba(42, 23, 13, 0.20)'
          : 'rgba(235, 194, 148, 0.10)';
        ctx.lineWidth = grain % 3 === 0 ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(gx1, gy);
        ctx.bezierCurveTo(
          gx1 + 45, gy - 2,
          gx2 - 45, gy + 2,
          gx2, gy
        );
        ctx.stroke();
      }

      // Occasional subtle knots keep the boards from looking like flat blocks.
      if (random01(row * 131 + mod(plank, 2) * 47) > 0.72) {
        const kx = x + PLANK_L * (0.25 + random01(row * 71 + plank) * 0.5);
        const ky = y + ROW_H * (0.35 + random01(row * 89 + plank) * 0.3);
        ctx.strokeStyle = 'rgba(43, 24, 14, 0.22)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(kx, ky, 13, 3, 0.04, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Soft board-edge highlights and shadows.
      ctx.fillStyle = 'rgba(238, 197, 151, 0.18)';
      ctx.fillRect(x + GAP, y + GAP, PLANK_L - GAP * 2, 1);
      ctx.fillStyle = 'rgba(28, 16, 10, 0.22)';
      ctx.fillRect(x + GAP, y + ROW_H - GAP - 2, PLANK_L - GAP * 2, 2);
    }
  }

  const texture = new THREE.CanvasTexture(c);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy || 1;
  texture.needsUpdate = true;
  return texture;
}

/** Keep plank dimensions consistent across rooms and connecting corridors. */
function applyFloorUVScale(geometry, width, depth) {
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(
      i,
      uv.getX(i) * width / FLOOR_TEXTURE_TILE_METERS,
      uv.getY(i) * depth / FLOOR_TEXTURE_TILE_METERS
    );
  }
  uv.needsUpdate = true;
  return geometry;
}

// ─── Wall-mounted class information board ───────────────────────────────────
function classDescription(className) {
  const key = (className || '').trim().toLowerCase();
  if (key.includes('illustrat') || key.includes('ilustrasi')) {
    return 'Illustration is the art of communicating ideas, stories, and information through images. It combines drawing, visual research, composition, and personal style to create pictures that inform, explain, or evoke a feeling.';
  }
  if (key.includes('advertising') && key.includes('photograph') || key.includes('fotografi iklan')) {
    return 'Advertising photography uses carefully planned images to introduce products, communicate a brand message, and influence an audience. Lighting, styling, composition, and visual storytelling work together to make an idea memorable.';
  }
  if (key.includes('photograph') || key.includes('fotografi')) {
    return 'Photography is the practice of creating images with light. It explores framing, timing, perspective, lighting, and visual storytelling to document the world or express an idea.';
  }
  if (key.includes('typograph') || key.includes('tipografi')) {
    return 'Typography is the art and practice of arranging type. Letterforms, spacing, hierarchy, and composition work together to make written information clear, expressive, and visually engaging.';
  }
  return 'Explore this subject through the artworks displayed in the room. Each work offers a different approach to visual communication, creative experimentation, and the ideas behind the discipline.';
}

function hexToHsl(hex) {
  const n = parseInt((hex || '#dcd6f7').replace('#', ''), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0, l = (max + min) / 2, sat = 0;
  if (d) {
    sat = d / (1 - Math.abs(2 * l - 1));
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6; break;
      default: h = ((r - g) / d + 4) / 6;
    }
  }
  return [h, sat, l];
}

function complementaryPastel(hex) {
  const [h, s] = hexToHsl(hex);
  const hh = (h + 0.5) % 1;
  const ss = Math.max(0.24, Math.min(0.42, s * 0.78));
  const ll = 0.86;
  const a = ss * Math.min(ll, 1 - ll);
  const f = n => {
    const k = (n + hh * 12) % 12;
    const color = ll - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * color).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function makeInformationBoardCanvas(className, boardColor) {
  const W = 1600, H = 900;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const bg = boardColor || '#dcefe9';
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Quiet editorial layout: generous margins, fine border, and restrained accent.
  ctx.strokeStyle = 'rgba(38, 43, 42, 0.28)';
  ctx.lineWidth = 5;
  ctx.strokeRect(28, 28, W - 56, H - 56);
  ctx.fillStyle = 'rgba(38, 43, 42, 0.58)';
  ctx.font = '600 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('DKV  /  CLASS GUIDE', 92, 112);

  const title = (className || 'Exhibition').trim();
  let titleSize = 112;
  ctx.font = `700 ${titleSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  while (ctx.measureText(title).width > W - 190 && titleSize > 64) {
    titleSize -= 4;
    ctx.font = `700 ${titleSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  }
  ctx.fillStyle = '#202522';
  ctx.fillText(title, 92, 300, W - 184);

  ctx.fillStyle = 'rgba(32, 37, 34, 0.58)';
  ctx.fillRect(92, 354, 150, 8);

  ctx.fillStyle = '#303733';
  ctx.font = '400 42px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const paragraph = classDescription(title);
  const words = paragraph.split(/\s+/);
  const lines = [];
  let line = '';
  const maxWidth = W - 190;
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else line = candidate;
  }
  if (line) lines.push(line);
  const lineHeight = 62;
  lines.slice(0, 5).forEach((text, i) => ctx.fillText(text, 92, 470 + i * lineHeight));

  ctx.fillStyle = 'rgba(32, 37, 34, 0.52)';
  ctx.font = '600 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('SELECTED STUDENT WORKS', 92, H - 88);
  return c;
}

function makeBlobTexture() {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S; c.height = S;
  const ctx = c.getContext('2d');

  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(0, 0, 0, 0.20)');
  g.addColorStop(0.5, 'rgba(0, 0, 0, 0.06)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');

  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  return new THREE.CanvasTexture(c);
}

// Resize decoded images before they are uploaded to the GPU. This keeps the
// original artwork/model appearance while avoiding enormous 4K/8K GPU textures.
function limitTextureResolution(texture, maxSize, resizedImageCache = null) {
  if (!texture || !texture.image) return null;
  const image = texture.image;
  const width = image.naturalWidth || image.videoWidth || image.width || 0;
  const height = image.naturalHeight || image.videoHeight || image.height || 0;
  if (!width || !height || Math.max(width, height) <= maxSize) return null;
  if (resizedImageCache && resizedImageCache.has(image)) {
    texture.image = resizedImageCache.get(image);
    texture.needsUpdate = true;
    return image;
  }

  const scale = maxSize / Math.max(width, height);
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, targetWidth, targetHeight);
  if (resizedImageCache) resizedImageCache.set(image, canvas);
  texture.image = canvas;
  texture.needsUpdate = true;
  return image;
}

// Explicitly release GPU allocations when a streamed model/artwork moves out
// of range or the gallery is closed.
function disposeObjectResources(root) {
  if (!root) return;
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  const imageBitmaps = new Set();

  root.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    const objectMaterials = Array.isArray(object.material)
      ? object.material
      : object.material ? [object.material] : [];
    for (const material of objectMaterials) {
      if (!material) continue;
      materials.add(material);
      for (const value of Object.values(material)) {
        if (value && value.isTexture) textures.add(value);
      }
      if (material.uniforms) {
        for (const uniform of Object.values(material.uniforms)) {
          const value = uniform && uniform.value;
          if (value && value.isTexture) textures.add(value);
        }
      }
    }
  });

  for (const texture of textures) {
    const image = texture.image;
    if (image && typeof image.close === 'function') imageBitmaps.add(image);
    texture.dispose();
  }
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  for (const bitmap of imageBitmaps) {
    try { bitmap.close(); } catch (_) { /* already released */ }
  }
}

export class ArchitecturalGallery {
  constructor(containerEl, onSelectArtwork) {
    this.container = containerEl;
    this.onSelectArtwork = onSelectArtwork || null;
    this.onReady = null;
    this.onProgress = null;

    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.classes = [];
    this.plan = null;
    this.walkRects = [];

    this.playerPos = [0, 0];
    this.playerYaw = 0;
    this.playerPitch = 0;

    this.isDragging = false;
    this.dragDistance = 0;
    this.previousMousePosition = { x: 0, y: 0 };
    this.keys = new Set();
    this.raycaster = null;
    this.pointer = null;
    this.joystick = { active: false, dx: 0, dy: 0 };

    this._running = true;
    this._controller = null;
    this.isTransitioning = false;
    this._generation = 0;
    this._disposed = false;
    this._modelTasks = [];
    this._artTextureTasks = [];
    this._assetWorldPosition = new THREE.Vector3();
    this._lastAssetUpdate = 0;
    this._activeArtworkTextureLoads = 0;
    this._textureLoader = new THREE.TextureLoader();
  }

  async init() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xffffff);
    this.scene.fog = new THREE.FogExp2(0xffffff, 0.005);

    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);

    this.camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 1000);

    const isSmallScreen = window.matchMedia('(max-width: 767px)').matches;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSmallScreen ? 1.0 : 1.25));
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;

    this.container.appendChild(this.renderer.domElement);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xe2ded8, 0.9));
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.45));

    await this.loadDataAndBuild();

    this.setupControls();
    this.setupJoystick();
    this.animate();

    if (this.onReady) this.onReady();
  }

  async loadItems() {
    if (window.arArchive && typeof window.arArchive.loadAll === 'function') {
      let items = await window.arArchive.loadAll();
      if (items.length > MAX_ARTWORKS_3D) items = items.slice(0, MAX_ARTWORKS_3D);
      return items;
    }
    return [];
  }

  async loadDataAndBuild() {
    const items = await this.loadItems();
    this.classes = groupByClass(items);
    if (!this.classes.length) return;

    this.plan = bestPlan(this.classes.map(c => c.items.length));
    this.walkRects = walkRects(this.plan);

    await this.buildMuseumGeometry();

    const startRoom = this.plan.entries.find(e => e.role === 'main' && e.ci === 0);
    if (startRoom) {
      this.playerPos = [startRoom.P[0], startRoom.P[1] + startRoom.D / 2 - 2.5];
      this.playerYaw = startRoom.yaw + Math.PI;
    }
  }

  async buildMuseumGeometry() {
    const H = TALL_WALL_H;
    const total = this.plan.entries.length;
    const entries = this.plan.entries;

    const floorMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: makeWoodStackedBondTexture(Math.min(8, this.renderer.capabilities.getMaxAnisotropy()))
    });
    const pedestalMat = new THREE.MeshLambertMaterial({ color: 0xfbfaf7 });

    this._blob = {
      geo: new THREE.PlaneGeometry(3, 3),
      mat: new THREE.MeshBasicMaterial({
        map: makeBlobTexture(), transparent: true, depthWrite: false
      })
    };

    const plaqueGeo = new THREE.PlaneGeometry(PLAQUE_W, PLAQUE_H);
    const signGeo = new THREE.PlaneGeometry(3.2, 0.8);
    const pedestalGeo = new THREE.BoxGeometry(1.2, 1.1, 1.2);

    const signTextures = new Map();
    const plaqueTextures = new Map();
    const wallMaterials = new Map();
    const modelQueue = [];
    const artTextureQueue = [];

    for (let i = 0; i < total; i++) {
      const entry = entries[i];
      const cls = this.classes[entry.ci];
      if (!cls) continue;

      const room = new THREE.Group();
      room.position.set(entry.P[0], 0, entry.P[1]);
      room.rotation.y = entry.yaw;

      const floorGeo = applyFloorUVScale(
        new THREE.PlaneGeometry(entry.W, entry.D),
        entry.W,
        entry.D
      );
      const floor = new THREE.Mesh(floorGeo, floorMat);
      floor.rotation.x = -Math.PI / 2;
      room.add(floor);

      const pastelHex = CLASS_PASTEL_COLORS[cls.name] || CLASS_PASTEL_COLORS[cls.code] || getPastelColor(cls.name, entry.ci);
      const wallKey = cls.name || cls.code;
      if (!wallMaterials.has(wallKey)) {
        wallMaterials.set(wallKey, new THREE.MeshLambertMaterial({
          map: makeWallGradientTexture(pastelHex),
          transparent: true,
          side: THREE.DoubleSide
        }));
      }
      const wallMat = wallMaterials.get(wallKey);

      this.buildWalls(room, entry, H, wallMat);
      this.addCeiling(room, entry, H);
      this.createHangingLighting(room, entry.W, entry.D, H);
      this.addRoomDecor(room, entry, cls.name, pastelHex);

      // Sign on top of exit door leading to next room
      const nextCi = (entry.ci + 1) % this.classes.length;
      const nextCls = this.classes[nextCi] || cls;
      this.createDoorSign(room, entry.exit.side, entry.exit.pos, nextCls.name, true, signGeo, signTextures);

      // Sign on top of entry door leading to previous room (South wall: [0, entry.D / 2])
      const prevCi = (entry.ci - 1 + this.classes.length) % this.classes.length;
      const prevCls = this.classes[prevCi] || cls;
      this.createDoorSign(room, 'S', [0, entry.D / 2], prevCls.name, false, signGeo, signTextures);

      const slots = artSlots(entry, cls.items);
      cls.items.forEach((art, idx) => {
        const slot = slots[idx];
        if (!slot) return;
        if (slot.is2D) {
          this.createWallFramedArtwork(room, slot, art, plaqueGeo, plaqueTextures, artTextureQueue);
          this._addRopeBarrier(room, slot);
        } else {
          this.createPedestal(room, slot, art, pedestalGeo, pedestalMat, plaqueGeo, plaqueTextures, modelQueue, i);
        }
      });

      this.scene.add(room);
    }

    this.buildCorridors(this.plan.corridors, floorMat);

    // Assets are loaded by proximity in animate(); all artwork objects and
    // pedestals remain present, so navigation and selection are unchanged.
    this._modelTasks = modelQueue;
    this._artTextureTasks = artTextureQueue;
  }

  addCeiling(room, entry, height) {
    // A real ceiling gives the pendant a visible mounting surface and closes the room.
    const ceilingMat = new THREE.MeshStandardMaterial({
      color: 0xf6f4ef,
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.DoubleSide
    });
    const ceiling = new THREE.Mesh(
      new THREE.BoxGeometry(entry.W, 0.16, entry.D),
      ceilingMat
    );
    ceiling.position.y = height + 0.08;
    room.add(ceiling);

    // Subtle perimeter trim makes the ceiling edge read cleanly against the walls.
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xe6e2da, roughness: 0.7 });
    const trimH = 0.12;
    const trimD = 0.12;
    const trims = [
      [entry.W, trimH, trimD, 0, height - trimH / 2, -entry.D / 2 + trimD / 2],
      [entry.W, trimH, trimD, 0, height - trimH / 2,  entry.D / 2 - trimD / 2],
      [trimD, trimH, entry.D, -entry.W / 2 + trimD / 2, height - trimH / 2, 0],
      [trimD, trimH, entry.D,  entry.W / 2 - trimD / 2, height - trimH / 2, 0]
    ];
    for (const [w, h, d, x, y, z] of trims) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), trimMat);
      mesh.position.set(x, y, z);
      room.add(mesh);
    }
  }

  createHangingLighting(room, W, D, ceilingHeight) {
    const lightGroup = new THREE.Group();
    // A deliberately long, fine suspension makes the fixture feel connected to the ceiling.
    const lampY = Math.min(8.6, ceilingHeight * 0.43);
    const cableLength = Math.max(0.5, ceilingHeight - lampY);

    const cableMat = new THREE.MeshStandardMaterial({ color: 0x343438, roughness: 0.48, metalness: 0.5 });
    const cable = new THREE.Mesh(
      new THREE.CylinderGeometry(0.018, 0.018, cableLength, 8),
      cableMat
    );
    cable.position.y = lampY + cableLength / 2;
    lightGroup.add(cable);

    const canopy = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.22, 0.10, 16),
      new THREE.MeshStandardMaterial({ color: 0xddd9d0, roughness: 0.45, metalness: 0.25 })
    );
    canopy.position.y = ceilingHeight - 0.12;
    lightGroup.add(canopy);

    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.035, 0.30, 10),
      cableMat
    );
    stem.position.y = lampY - 0.12;
    lightGroup.add(stem);

    // Soft, shallow dome shade: a restrained contemporary pendant rather than a floating orb.
    const shadeProfile = [
      new THREE.Vector2(0.00, 0.00),
      new THREE.Vector2(0.30, 0.015),
      new THREE.Vector2(0.58, 0.10),
      new THREE.Vector2(0.72, 0.22),
      new THREE.Vector2(0.70, 0.30),
      new THREE.Vector2(0.18, 0.36),
      new THREE.Vector2(0.00, 0.36)
    ];
    const shade = new THREE.Mesh(
      new THREE.LatheGeometry(shadeProfile, 24),
      new THREE.MeshStandardMaterial({ color: 0xf1eee6, roughness: 0.42, metalness: 0.05, side: THREE.DoubleSide })
    );
    shade.position.y = lampY - 0.34;
    lightGroup.add(shade);

    const diffuser = new THREE.Mesh(
      new THREE.CircleGeometry(0.48, 24),
      new THREE.MeshBasicMaterial({ color: 0xfff4d8 })
    );
    diffuser.rotation.x = -Math.PI / 2;
    diffuser.position.y = lampY - 0.34;
    lightGroup.add(diffuser);

    const pointLight = new THREE.PointLight(0xfff2d9, 120, Math.max(W, D) * 2.8, 1.45);
    pointLight.position.set(0, lampY - 0.42, 0);
    lightGroup.add(pointLight);

    room.add(lightGroup);
  }

  /** Add corner plants, a wall-mounted class board, seating, and a class-specific sculpture. */
  addRoomDecor(room, entry, className, roomColor) {
    const { W, D } = entry;
    const boardColor = complementaryPastel(roomColor);
    this._addCornerPlants(room, W, D);
    this._addInformationBoard(room, entry, className, boardColor);
    this._addSeating(room, entry, roomColor);
    this._addClassSculpture(room, className, boardColor);
  }

  _addSeating(room, entry, roomColor) {
    // Two simple backless benches sit to either side of the central display.
    const offset = Math.min(entry.W * 0.27, 6.0);
    this._createMinimalBench(room, -offset, 0, Math.PI / 2, roomColor);
    this._createMinimalBench(room,  offset, 0, -Math.PI / 2, roomColor);
  }

  _createMinimalBench(room, x, z, yaw, roomColor) {
    const bench = new THREE.Group();
    bench.position.set(x, 0, z);
    bench.rotation.y = yaw;

    const seatMat = new THREE.MeshStandardMaterial({ color: roomColor, roughness: 0.82, metalness: 0.0 });
    const legMat = new THREE.MeshStandardMaterial({ color: 0x77736c, roughness: 0.68, metalness: 0.08 });

    // Deliberately plain bench: one thin, flat slab on four narrow legs.
    // No cushion, backrest, armrests, side panels, or raised ends.
    const seat = new THREE.Mesh(new THREE.BoxGeometry(2.55, 0.13, 0.56), seatMat);
    seat.position.y = 0.53;
    bench.add(seat);

    for (const side of [-1, 1]) {
      for (const depth of [-1, 1]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.49, 0.075), legMat);
        leg.position.set(side * 1.08, 0.265, depth * 0.205);
        bench.add(leg);
      }
    }

    room.add(bench);
  }

  _addClassSculpture(room, className, boardColor) {
    const key = (className || '').trim().toLowerCase();
    let kind = null;
    if ((key.includes('advertising') && key.includes('photograph')) || key.includes('fotografi iklan')) {
      kind = 'advertising';
    } else if (key.includes('illustrat') || key.includes('ilustrasi')) {
      kind = 'illustration';
    } else if (key.includes('typograph') || key.includes('tipografi')) {
      kind = 'typography';
    } else if (key.includes('photograph') || key.includes('fotografi')) {
      kind = 'photography';
    }
    if (!kind) return;

    const display = new THREE.Group();
    display.position.set(0, 0, -0.55);

    const boardMat = new THREE.MeshStandardMaterial({ color: boardColor, roughness: 0.72 });
    const plinthMat = new THREE.MeshStandardMaterial({ color: 0xf4f1e9, roughness: 0.62 });
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.22, 1.45), boardMat);
    plinth.position.y = 0.11;
    display.add(plinth);
    const top = new THREE.Mesh(new THREE.BoxGeometry(1.57, 0.07, 1.28), plinthMat);
    top.position.y = 0.255;
    display.add(top);

    if (kind === 'photography') this._makeCameraSculpture(display);
    else if (kind === 'typography') this._makeTypographySculpture(display);
    else if (kind === 'illustration') this._makeEaselSculpture(display);
    else if (kind === 'advertising') this._makeDollarSculpture(display);

    room.add(display);
  }

  _makeCameraSculpture(group) {
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x303239, roughness: 0.42, metalness: 0.28 });
    const edgeMat = new THREE.MeshStandardMaterial({ color: 0x9da2a8, roughness: 0.35, metalness: 0.62 });
    const lensMat = new THREE.MeshStandardMaterial({ color: 0x131a27, roughness: 0.18, metalness: 0.6 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.70, 0.46), bodyMat);
    body.position.set(0, 0.86, 0.02);
    group.add(body);

    const prism = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.22, 0.32), edgeMat);
    prism.position.set(-0.06, 1.32, 0.02);
    group.add(prism);

    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.34, 0.46, 12), edgeMat);
    lens.rotation.x = Math.PI / 2;
    lens.position.set(0.15, 0.88, 0.43);
    group.add(lens);
    const lensFront = new THREE.Mesh(new THREE.CylinderGeometry(0.255, 0.255, 0.035, 12), lensMat);
    lensFront.rotation.x = Math.PI / 2;
    lensFront.position.set(0.15, 0.88, 0.68);
    group.add(lensFront);
    const glass = new THREE.Mesh(new THREE.CircleGeometry(0.20, 12), new THREE.MeshBasicMaterial({ color: 0x344c61 }));
    glass.position.set(0.15, 0.88, 0.701);
    group.add(glass);

    const flash = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.12, 0.12), new THREE.MeshStandardMaterial({ color: 0xe8e6df, roughness: 0.3 }));
    flash.position.set(0.43, 1.30, 0.03);
    group.add(flash);
  }

  _makeTypographySculpture(group) {
    const typeMat = new THREE.MeshStandardMaterial({ color: 0x5d568e, roughness: 0.42, metalness: 0.16 });

    const A = new THREE.Shape();
    A.moveTo(-0.48, 0); A.lineTo(-0.06, 1.48); A.lineTo(0.48, 0);
    A.lineTo(0.27, 0); A.lineTo(0.14, 0.42); A.lineTo(-0.17, 0.42); A.lineTo(-0.29, 0); A.closePath();
    const aHole = new THREE.Path();
    aHole.moveTo(-0.105, 0.62); aHole.lineTo(0.095, 0.62); aHole.lineTo(-0.015, 1.02); aHole.closePath();
    A.holes.push(aHole);
    const aMesh = new THREE.Mesh(new THREE.ExtrudeGeometry(A, {
      depth: 0.20, bevelEnabled: true, bevelThickness: 0.035, bevelSize: 0.025, bevelSegments: 1, curveSegments: 2
    }), typeMat);
    aMesh.position.set(-0.55, 0.31, -0.10);
    group.add(aMesh);

    // A blocky, readable B with two open counters.
    const B = new THREE.Shape();
    B.moveTo(-0.40, 0); B.lineTo(-0.40, 1.48); B.lineTo(0.06, 1.48);
    B.quadraticCurveTo(0.49, 1.48, 0.49, 1.12);
    B.quadraticCurveTo(0.49, 0.86, 0.20, 0.75);
    B.quadraticCurveTo(0.58, 0.66, 0.58, 0.32);
    B.quadraticCurveTo(0.58, 0, 0.10, 0);
    B.closePath();

    const upperCounter = new THREE.Path();
    upperCounter.moveTo(-0.17, 1.25); upperCounter.lineTo(0.06, 1.25);
    upperCounter.quadraticCurveTo(0.27, 1.25, 0.27, 1.10);
    upperCounter.quadraticCurveTo(0.27, 0.94, 0.05, 0.94);
    upperCounter.lineTo(-0.17, 0.94); upperCounter.closePath();
    const lowerCounter = new THREE.Path();
    lowerCounter.moveTo(-0.17, 0.70); lowerCounter.lineTo(0.08, 0.70);
    lowerCounter.quadraticCurveTo(0.34, 0.70, 0.34, 0.37);
    lowerCounter.quadraticCurveTo(0.34, 0.23, 0.08, 0.23);
    lowerCounter.lineTo(-0.17, 0.23); lowerCounter.closePath();
    B.holes.push(upperCounter, lowerCounter);

    const bMesh = new THREE.Mesh(new THREE.ExtrudeGeometry(B, {
      depth: 0.20, bevelEnabled: true, bevelThickness: 0.035, bevelSize: 0.025, bevelSegments: 1, curveSegments: 4
    }), typeMat);
    bMesh.position.set(0.35, 0.31, -0.10);
    group.add(bMesh);
  }

  _makeEaselSculpture(group) {
    const wood = new THREE.MeshStandardMaterial({ color: 0x8b6848, roughness: 0.75 });
    const canvasFrame = new THREE.MeshStandardMaterial({ color: 0xfaf8f0, roughness: 0.7 });
    const frontAngle = -0.18;

    // The two front legs and the canvas share exactly the same backward lean.
    for (const x of [-0.52, 0.52]) {
      const frontLeg = new THREE.Mesh(new THREE.BoxGeometry(0.075, 1.95, 0.075), wood);
      frontLeg.position.set(x, 1.10, 0.16);
      frontLeg.rotation.x = frontAngle;
      group.add(frontLeg);
    }

    // The rear support leans the opposite way, creating the triangular side profile.
    const rearLeg = new THREE.Mesh(new THREE.BoxGeometry(0.085, 1.95, 0.085), wood);
    rearLeg.position.set(0, 1.00, -0.18);
    rearLeg.rotation.x = -frontAngle;
    group.add(rearLeg);

    const topBar = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.075, 0.085), wood);
    topBar.position.set(0, 2.00, 0.00);
    topBar.rotation.x = frontAngle;
    group.add(topBar);

    const canvas = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.12, 0.10), canvasFrame);
    canvas.position.set(0, 1.36, 0.17);
    canvas.rotation.x = frontAngle;
    group.add(canvas);

    const artCanvas = document.createElement('canvas');
    artCanvas.width = 384; artCanvas.height = 448;
    const ctx = artCanvas.getContext('2d');
    ctx.fillStyle = '#f7f3e9'; ctx.fillRect(0, 0, 384, 448);
    ctx.fillStyle = '#e9a7a0'; ctx.beginPath(); ctx.arc(132, 155, 74, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#91b8a8'; ctx.beginPath(); ctx.moveTo(140, 330); ctx.lineTo(260, 105); ctx.lineTo(330, 330); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#e7c66e'; ctx.beginPath(); ctx.arc(260, 240, 48, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#343b38'; ctx.lineWidth = 10; ctx.beginPath(); ctx.moveTo(52, 370); ctx.quadraticCurveTo(178, 295, 320, 385); ctx.stroke();
    const artTexture = new THREE.CanvasTexture(artCanvas);
    artTexture.colorSpace = THREE.SRGBColorSpace;
    const artwork = new THREE.Mesh(new THREE.PlaneGeometry(0.82, 0.98), new THREE.MeshBasicMaterial({ map: artTexture }));
    artwork.position.set(0, 1.36, 0.228);
    artwork.rotation.x = frontAngle;
    group.add(artwork);

    const ledge = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.075, 0.16), wood);
    ledge.position.set(0, 0.77, 0.27);
    ledge.rotation.x = frontAngle;
    group.add(ledge);
  }

  _makeDollarSculpture(group) {
    const gold = new THREE.MeshStandardMaterial({ color: 0xc59b45, roughness: 0.34, metalness: 0.62 });
    const points = [
      new THREE.Vector3(0.34, 1.38, 0.02),
      new THREE.Vector3(0.02, 1.52, 0.02),
      new THREE.Vector3(-0.34, 1.34, 0.02),
      new THREE.Vector3(-0.28, 1.08, 0.02),
      new THREE.Vector3(0.22, 0.88, 0.02),
      new THREE.Vector3(0.34, 0.60, 0.02),
      new THREE.Vector3(0.14, 0.34, 0.02),
      new THREE.Vector3(-0.34, 0.42, 0.02)
    ];
    const curve = new THREE.CatmullRomCurve3(points);
    group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 40, 0.105, 8, false), gold));

    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.10, 1.72, 0.12), gold);
    bar.position.set(0, 0.92, -0.02);
    group.add(bar);
  }

  _addCornerPlants(room, W, D) {
    const inset = 1.4;
    const corners = [
      [-W / 2 + inset, -D / 2 + inset, Math.PI * 0.25],
      [ W / 2 - inset, -D / 2 + inset, -Math.PI * 0.25],
      [-W / 2 + inset,  D / 2 - inset, Math.PI * 0.75],
      [ W / 2 - inset,  D / 2 - inset, -Math.PI * 0.75],
    ];

    // Shared materials for architectural fiddle-leaf fig in ceramic planter
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x4a3427, roughness: 0.7 });
    const ceramicMat = new THREE.MeshStandardMaterial({ color: 0xf5f3ee, roughness: 0.25 });
    const soilMat = new THREE.MeshLambertMaterial({ color: 0x2b1e17 });
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a483a, roughness: 0.8 });
    const stemMat = new THREE.MeshStandardMaterial({ color: 0x3d5a34, roughness: 0.5 });
    const leafMatDark = new THREE.MeshStandardMaterial({ color: 0x1d4a27, roughness: 0.35, side: THREE.DoubleSide });
    const leafMatLight = new THREE.MeshStandardMaterial({ color: 0x2e6b3b, roughness: 0.35, side: THREE.DoubleSide });

    // Sculpted organic leaf geometry with 3D curvature
    const leafShape = new THREE.Shape();
    leafShape.moveTo(0, 0);
    leafShape.quadraticCurveTo(0.16, 0.22, 0.20, 0.50);
    leafShape.quadraticCurveTo(0.12, 0.80, 0, 0.95);
    leafShape.quadraticCurveTo(-0.12, 0.80, -0.20, 0.50);
    leafShape.quadraticCurveTo(-0.16, 0.22, 0, 0);

    const baseLeafGeo = new THREE.ShapeGeometry(leafShape, 8);
    const pos = baseLeafGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const x = pos.getX(i);
      pos.setZ(i, -0.06 * Math.sin((y / 0.95) * Math.PI) + 0.12 * Math.abs(x));
    }
    baseLeafGeo.computeVertexNormals();

    for (const [cx, cz, baseAngle] of corners) {
      const g = new THREE.Group();
      g.position.set(cx, 0, cz);
      g.rotation.y = baseAngle;

      // 1. Scandinavian Walnut Plant Stand
      const legR = 0.014;
      const legH = 0.42;
      const legDist = 0.21;
      const legGeo = new THREE.CylinderGeometry(legR, legR, legH, 10);

      const legPositions = [
        [-legDist, -legDist], [legDist, -legDist],
        [-legDist, legDist], [legDist, legDist]
      ];
      legPositions.forEach(([lx, lz]) => {
        const leg = new THREE.Mesh(legGeo, woodMat);
        leg.position.set(lx, legH / 2, lz);
        g.add(leg);
      });

      // Cross-bracing
      const crossGeo = new THREE.BoxGeometry(legDist * 2, 0.024, 0.024);
      const cross1 = new THREE.Mesh(crossGeo, woodMat);
      cross1.position.set(0, 0.22, 0);
      g.add(cross1);

      const cross2 = new THREE.Mesh(crossGeo, woodMat);
      cross2.rotation.y = Math.PI / 2;
      cross2.position.set(0, 0.22, 0);
      g.add(cross2);

      // 2. Matte Porcelain Planter Pot
      const pot = new THREE.Mesh(
        new THREE.CylinderGeometry(0.24, 0.20, 0.46, 24),
        ceramicMat
      );
      pot.position.y = 0.44;
      g.add(pot);

      // Top rim ring
      const rim = new THREE.Mesh(
        new THREE.TorusGeometry(0.24, 0.014, 12, 24),
        ceramicMat
      );
      rim.rotation.x = Math.PI / 2;
      rim.position.y = 0.67;
      g.add(rim);

      // Potting soil
      const soil = new THREE.Mesh(
        new THREE.CylinderGeometry(0.23, 0.23, 0.03, 20),
        soilMat
      );
      soil.position.y = 0.65;
      g.add(soil);

      // 3. Trunk & Branches
      const trunk1 = new THREE.Mesh(
        new THREE.CylinderGeometry(0.026, 0.035, 0.55, 10),
        trunkMat
      );
      trunk1.position.set(0, 0.90, 0);
      g.add(trunk1);

      const branches = [
        { dx: -0.12, dy: 1.35, dz: -0.08, rx: -0.35, rz: 0.45, len: 0.50 },
        { dx:  0.14, dy: 1.40, dz: -0.05, rx: -0.20, rz: -0.50, len: 0.55 },
        { dx: -0.05, dy: 1.50, dz:  0.15, rx:  0.50, rz: 0.20, len: 0.48 },
        { dx:  0.02, dy: 1.65, dz: -0.02, rx:  0.10, rz: -0.15, len: 0.60 }
      ];

      branches.forEach(b => {
        const stem = new THREE.Mesh(
          new THREE.CylinderGeometry(0.014, 0.022, b.len, 8),
          stemMat
        );
        stem.position.set(b.dx * 0.6, b.dy - b.len * 0.35, b.dz * 0.6);
        stem.rotation.set(b.rx * 0.7, 0, b.rz * 0.7);
        g.add(stem);
      });

      // 4. Layered Realistic Foliage (14 sculpted leaves)
      const leafConfigs = [
        { x: -0.32, y: 1.25, z: -0.18, rx: 0.8, ry: -1.2, rz: -0.3, s: 0.85, dark: true },
        { x:  0.34, y: 1.28, z: -0.12, rx: 0.7, ry:  1.4, rz:  0.4, s: 0.88, dark: true },
        { x: -0.18, y: 1.35, z:  0.30, rx: -0.7, ry: 2.8, rz: -0.5, s: 0.82, dark: true },
        { x:  0.22, y: 1.38, z:  0.28, rx: -0.6, ry: -2.5, rz:  0.4, s: 0.85, dark: true },
        { x: -0.28, y: 1.55, z:  0.02, rx: 0.5, ry: -1.6, rz: -0.2, s: 0.95, dark: false },
        { x:  0.30, y: 1.58, z:  0.08, rx: 0.4, ry:  1.1, rz:  0.3, s: 0.96, dark: false },
        { x:  0.05, y: 1.62, z: -0.32, rx: 0.9, ry:  0.1, rz: -0.1, s: 0.90, dark: true },
        { x: -0.06, y: 1.68, z:  0.32, rx: -0.8, ry: 3.1, rz:  0.2, s: 0.92, dark: false },
        { x: -0.20, y: 1.82, z: -0.16, rx: 0.6, ry: -0.8, rz: -0.3, s: 0.88, dark: false },
        { x:  0.18, y: 1.85, z: -0.18, rx: 0.5, ry:  0.7, rz:  0.2, s: 0.85, dark: false },
        { x: -0.12, y: 1.92, z:  0.18, rx: -0.5, ry: 2.4, rz: -0.2, s: 0.82, dark: false },
        { x:  0.14, y: 1.95, z:  0.16, rx: -0.4, ry: -2.2, rz:  0.3, s: 0.84, dark: false },
        { x: -0.04, y: 2.12, z: -0.06, rx: 0.3, ry: -0.4, rz: -0.1, s: 0.72, dark: false },
        { x:  0.05, y: 2.15, z:  0.04, rx: -0.3, ry:  1.8, rz:  0.2, s: 0.68, dark: false }
      ];

      leafConfigs.forEach(cfg => {
        const leafMesh = new THREE.Mesh(
          baseLeafGeo,
          cfg.dark ? leafMatDark : leafMatLight
        );
        leafMesh.position.set(cfg.x, cfg.y, cfg.z);
        leafMesh.rotation.set(cfg.rx, cfg.ry, cfg.rz);
        leafMesh.scale.set(cfg.s, cfg.s, cfg.s);
        g.add(leafMesh);
      });

      room.add(g);
    }
  }

  _addInformationBoard(room, entry, className, boardColor) {
    const { W, D, exit } = entry;
    // Use a wall without a doorway. The board sits above the artwork sightline.
    let side = exit.side === 'N' ? 'W' : 'N';
    const length = side === 'N' ? W : D;
    const boardW = Math.min(5.8, Math.max(3.8, length - 2.0));
    const boardH = 3.25;
    const boardY = 5.45;
    const frameMat = new THREE.MeshStandardMaterial({ color: 0xf7f5ef, roughness: 0.42, metalness: 0.08 });
    const backMat = new THREE.MeshStandardMaterial({ color: 0x4a4944, roughness: 0.55 });
    const board = new THREE.Group();
    if (side === 'N') {
      board.position.set(0, boardY, -D / 2 + 0.10);
      board.rotation.y = 0; // faces into the room (+Z)
    } else {
      board.position.set(-W / 2 + 0.10, boardY, 0);
      board.rotation.y = Math.PI / 2; // faces into the room (+X)
    }

    const back = new THREE.Mesh(new THREE.BoxGeometry(boardW + 0.16, boardH + 0.16, 0.12), backMat);
    board.add(back);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(boardW, boardH), new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(makeInformationBoardCanvas(className, boardColor))
    }));
    face.material.map.colorSpace = THREE.SRGBColorSpace;
    face.position.z = 0.066;
    board.add(face);

    // Slim pale frame and two discreet hanging brackets.
    const rails = [
      [boardW + 0.16, 0.07, 0.15, 0, boardH / 2 + 0.04],
      [boardW + 0.16, 0.07, 0.15, 0, -boardH / 2 - 0.04],
      [0.07, boardH, 0.15, -boardW / 2 - 0.04, 0],
      [0.07, boardH, 0.15, boardW / 2 + 0.04, 0]
    ];
    for (const [rw, rh, rd, x, y] of rails) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(rw, rh, rd), frameMat);
      rail.position.set(x, y, 0.02);
      board.add(rail);
    }
    for (const x of [-boardW * 0.32, boardW * 0.32]) {
      const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.28, 0.12), frameMat);
      bracket.position.set(x, boardH / 2 + 0.18, -0.015);
      board.add(bracket);
    }

    room.add(board);
  }

  /**
   * Add a rope barrier in front of a wall artwork slot.
   * Two low brass posts with a catenary red velvet rope between them.
   */
  _addRopeBarrier(room, slot) {
    const postMat = new THREE.MeshLambertMaterial({ color: 0xb8963c }); // brass
    const ropeMat = new THREE.MeshLambertMaterial({ color: 0x8b1a1a }); // deep red velvet rope

    // The artwork's yaw points INTO the wall (facing viewer).
    // "Forward" into the room from the artwork = wall inward direction.
    // yaw=0 (N wall) → faces +Z; yaw=PI (S wall) → faces -Z etc.
    const fwdOffset = 1.3;  // metres in front of wall
    const halfW = 0.75;     // half-span of rope (1.5m total barrier width)

    // Forward direction in room XZ (from wall inward toward room centre)
    const fwdX = Math.sin(slot.yaw) * fwdOffset;
    const fwdZ = Math.cos(slot.yaw) * fwdOffset;

    // Perpendicular direction (barrier spans left-right relative to artwork face)
    const perpX =  Math.cos(slot.yaw) * halfW;
    const perpZ = -Math.sin(slot.yaw) * halfW;

    const postH = 1.1;
    const postGeo = new THREE.CylinderGeometry(0.03, 0.03, postH, 10);
    const knobGeo = new THREE.SphereGeometry(0.055, 10, 8);

    for (const side of [-1, 1]) {
      const px = slot.x + fwdX + perpX * side;
      const pz = slot.z + fwdZ + perpZ * side;

      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(px, postH / 2, pz);
      room.add(post);

      const knob = new THREE.Mesh(knobGeo, postMat);
      knob.position.set(px, postH, pz);
      room.add(knob);
    }

    // Rope tube from left to right post with a gentle sag
    const p1x = slot.x + fwdX - perpX;
    const p1z = slot.z + fwdZ - perpZ;
    const p2x = slot.x + fwdX + perpX;
    const p2z = slot.z + fwdZ + perpZ;

    const ropePath = new THREE.CatmullRomCurve3([
      new THREE.Vector3(p1x, postH - 0.08, p1z),
      new THREE.Vector3((p1x + p2x) / 2, postH - 0.14, (p1z + p2z) / 2),
      new THREE.Vector3(p2x, postH - 0.08, p2z),
    ]);
    const ropeGeo = new THREE.TubeGeometry(ropePath, 16, 0.025, 8, false);
    room.add(new THREE.Mesh(ropeGeo, ropeMat));
  }

  buildArchedTunnel(length) {
    const r = DOOR_W / 2;
    const springY = 5.0 - r; // 3.2
    const z0 = -0.05, z1 = length + 0.05;

    // Cross-section profile points: left floor up through arch and down to right floor
    const profile = [];
    const wallSegs = 6;
    for (let i = 0; i <= wallSegs; i++) {
      profile.push({ x: -r, y: springY * (i / wallSegs) });
    }
    const archSegs = 20;
    for (let i = 1; i < archSegs; i++) {
      const theta = Math.PI - (Math.PI * i / archSegs);
      profile.push({
        x: r * Math.cos(theta),
        y: springY + r * Math.sin(theta)
      });
    }
    for (let i = 0; i <= wallSegs; i++) {
      profile.push({ x: r, y: springY * (1 - i / wallSegs) });
    }

    const P = profile.length;
    const lengthSegs = 16;
    const positions = [];
    const uvs = [];
    const indices = [];

    for (let j = 0; j <= lengthSegs; j++) {
      const tz = j / lengthSegs;
      const z = z0 + tz * (z1 - z0);
      const u = tz;

      for (let i = 0; i < P; i++) {
        const p = profile[i];
        positions.push(p.x, p.y, z);
        const v = i / (P - 1);
        uvs.push(u, v);
      }
    }

    for (let j = 0; j < lengthSegs; j++) {
      for (let i = 0; i < P - 1; i++) {
        const a = j * P + i;
        const b = (j + 1) * P + i;
        const c = (j + 1) * P + (i + 1);
        const d = j * P + (i + 1);
        indices.push(a, b, d);
        indices.push(b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  buildCorridors(corridors, floorMat) {
    corridors.forEach(corr => {
      if (!corr.len || corr.closed) return;

      const fromCi = corr.fromCi ?? 0;
      const toCi = corr.toCi ?? ((fromCi + 1) % this.classes.length);

      const fromClass = this.classes[fromCi];
      const toClass = this.classes[toCi];

      const colorA = getPastelColor(fromClass?.name || fromClass?.code, fromCi);
      const colorB = getPastelColor(toClass?.name || toClass?.code, toCi);

      const tunnelMat = new THREE.MeshLambertMaterial({
        map: makeTunnelGradientTexture(colorA, colorB),
        side: THREE.DoubleSide
      });

      const group = new THREE.Group();
      const angle = Math.atan2(corr.d[0], corr.d[1]);
      group.position.set(corr.E[0], 0, corr.E[1]);
      group.rotation.y = angle;

      const floorGeo = applyFloorUVScale(
        new THREE.PlaneGeometry(DOOR_W, corr.len),
        DOOR_W,
        corr.len
      );
      const floorMesh = new THREE.Mesh(floorGeo, floorMat);
      floorMesh.rotation.x = -Math.PI / 2;
      floorMesh.position.set(0, 0, corr.len / 2);
      group.add(floorMesh);

      // Continuous arch extending across the entire tunnel from door to door
      const tunnelGeo = this.buildArchedTunnel(corr.len);
      const tunnelMesh = new THREE.Mesh(tunnelGeo, tunnelMat);
      group.add(tunnelMesh);

      // Subtle ambient illumination inside tunnel
      const tunnelLight = new THREE.PointLight(0xfff5ea, 12, 10, 1.5);
      tunnelLight.position.set(0, 3.5, corr.len / 2);
      group.add(tunnelLight);

      this.scene.add(group);
    });
  }

  _mapWallV(geometry, yCenter, totalHeight) {
    const pos = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      uv.setY(i, THREE.MathUtils.clamp((pos.getY(i) + yCenter) / totalHeight, 0, 1));
    }
    uv.needsUpdate = true;
  }

  buildWalls(group, entry, height, material) {
    const { W, D, exit } = entry;
    const halfW = W / 2, halfD = D / 2;
    const thickness = WALL_T;
    const doorHeight = 5, doorWidth = DOOR_W;

    const segment = (x0, z0, x1, z1) => {
      const length = Math.hypot(x1 - x0, z1 - z0);
      if (length < 0.01) return;
      const horizontal = Math.abs(z1 - z0) < 1e-4;
      const geometry = horizontal
        ? new THREE.BoxGeometry(length, height, thickness)
        : new THREE.BoxGeometry(thickness, height, length);

      this._mapWallV(geometry, height / 2, height);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set((x0 + x1) / 2, height / 2, (z0 + z1) / 2);
      group.add(mesh);
    };

    const wallWithDoor = (x0, z0, x1, z1, doorFraction) => {
      const length = Math.hypot(x1 - x0, z1 - z0);
      if (length < 0.3) return;
      const horizontal = Math.abs(z1 - z0) < 1e-4;
      const archWidth = Math.min(doorWidth, length * 0.6, doorHeight * 1.8);
      const halfArch = archWidth / 2;

      if (length < archWidth + 0.2) { segment(x0, z0, x1, z1); return; }

      const minFrac = (halfArch + 0.05) / length;
      const maxFrac = 1 - (halfArch + 0.05) / length;
      const frac = Math.max(minFrac, Math.min(maxFrac, doorFraction));
      const wallCx = (x0 + x1) / 2, wallCz = (z0 + z1) / 2;
      const rawOffset = (frac - 0.5) * length;
      const doorOffset = horizontal ? rawOffset : -rawOffset;
      const springY = doorHeight - halfArch;
      const leftX = doorOffset - halfArch, rightX = doorOffset + halfArch;

      const shape = new THREE.Shape();
      shape.moveTo(-length / 2, 0);
      shape.lineTo(leftX, 0);
      shape.lineTo(leftX, springY);
      shape.absarc(doorOffset, springY, halfArch, Math.PI, 0, true);
      shape.lineTo(rightX, 0);
      shape.lineTo(length / 2, 0);
      shape.lineTo(length / 2, height);
      shape.lineTo(-length / 2, height);
      shape.closePath();

      const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments: 24 });
      geometry.translate(0, 0, -thickness / 2);
      if (!horizontal) geometry.rotateY(Math.PI / 2);

      this._mapWallV(geometry, 0, height);
      const wall = new THREE.Mesh(geometry, material);
      wall.position.set(wallCx, 0, wallCz);
      group.add(wall);
    };

    wallWithDoor(-halfW, halfD, halfW, halfD, 0.5);

    if (exit.side === 'N') wallWithDoor(-halfW, -halfD, halfW, -halfD, 0.5 + exit.pos[0] / W);
    else if (exit.side === 'W') wallWithDoor(-halfW, -halfD, -halfW, halfD, 0.5 + exit.pos[1] / D);
    else wallWithDoor(halfW, -halfD, halfW, halfD, 0.5 + exit.pos[1] / D);

    if (exit.side !== 'N') segment(-halfW, -halfD, halfW, -halfD);
    if (exit.side !== 'W') segment(-halfW, -halfD, -halfW, halfD);
    if (exit.side !== 'E') segment(halfW, -halfD, halfW, halfD);
  }

  createDoorSign(group, wallSide, doorPos, name, isExit, geometry, cache) {
    const cacheKey = `${isExit ? 'exit' : 'entry'}_${name}`;
    if (!cache.has(cacheKey)) {
      const texture = new THREE.CanvasTexture(makeSignCanvas(name, isExit));
      texture.colorSpace = THREE.SRGBColorSpace;
      cache.set(cacheKey, texture);
    }

    const sign = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: cache.get(cacheKey), transparent: true }));
    const wallInset = WALL_T / 2 + 0.04;
    const signY = 5.55; // Mounted on top of the door arch (peak is at 5.0m)

    if (wallSide === 'S') {
      sign.position.set(doorPos[0], signY, doorPos[1] - wallInset);
      sign.rotation.y = Math.PI; // Facing into room (-z)
    } else if (wallSide === 'N') {
      sign.position.set(doorPos[0], signY, doorPos[1] + wallInset);
      sign.rotation.y = 0; // Facing into room (+z)
    } else if (wallSide === 'W') {
      sign.position.set(doorPos[0] + wallInset, signY, doorPos[1]);
      sign.rotation.y = Math.PI / 2; // Facing into room (+x)
    } else if (wallSide === 'E') {
      sign.position.set(doorPos[0] - wallInset, signY, doorPos[1]);
      sign.rotation.y = -Math.PI / 2; // Facing into room (-x)
    }
    group.add(sign);
  }

  /**
   * 2D Artwork Frame Generator with Aspect Ratio Preservation
   * Prevents stretching or squishing by inspecting texture dimensions.
   */
  createWallFramedArtwork(group, slot, art, plaqueGeometry, plaqueCache, textureQueue) {
    const artGroup = new THREE.Group();
    artGroup.position.set(slot.x, 2.2, slot.z);
    artGroup.rotation.y = slot.yaw;
    artGroup.userData = { art };

    const borderT = 0.1;
    const maxInnerW = 2.4;
    const maxInnerH = 2.6;

    const frameMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.25 });
    const canvasMat = new THREE.MeshBasicMaterial();

    const frameMesh = new THREE.Mesh(new THREE.BufferGeometry(), frameMat);
    const canvasMesh = new THREE.Mesh(new THREE.BufferGeometry(), canvasMat);
    artGroup.add(frameMesh);
    artGroup.add(canvasMesh);

    const plaqueKey = art.id || art.title || Math.random().toString(36);
    if (!plaqueCache.has(plaqueKey)) {
      const texture = new THREE.CanvasTexture(makePlaqueCanvas(art));
      texture.colorSpace = THREE.SRGBColorSpace;
      plaqueCache.set(plaqueKey, texture);
    }
    const plaqueMesh = new THREE.Mesh(plaqueGeometry, new THREE.MeshBasicMaterial({ map: plaqueCache.get(plaqueKey) }));
    artGroup.add(plaqueMesh);

    // Gallery Picture Lamp Fixture mounted directly on top of the artwork
    const lampGroup = new THREE.Group();
    const lampMat = new THREE.MeshStandardMaterial({ color: 0x1f1f23, roughness: 0.35, metalness: 0.8 });
    const lampGlowMat = new THREE.MeshBasicMaterial({ color: 0xfffae8 });

    // Wall mounting plate
    const lampBase = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.035), lampMat);
    lampGroup.add(lampBase);

    // Twin curved support arms extending out over the frame
    const armL = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.36, 8), lampMat);
    armL.rotation.x = Math.PI / 2;
    armL.position.set(-0.16, -0.02, 0.18);
    lampGroup.add(armL);

    const armR = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.36, 8), lampMat);
    armR.rotation.x = Math.PI / 2;
    armR.position.set(0.16, -0.02, 0.18);
    lampGroup.add(armR);

    // Horizontal lamp bar & warm emissive light strip (geometry sized in updateFrameDimensions)
    const lampBarMesh = new THREE.Mesh(new THREE.BufferGeometry(), lampMat);
    lampBarMesh.rotation.z = Math.PI / 2;
    lampBarMesh.position.set(0, -0.035, 0.36);
    lampGroup.add(lampBarMesh);

    const lampGlow = new THREE.Mesh(new THREE.BufferGeometry(), lampGlowMat);
    lampGlow.rotation.x = Math.PI / 2;
    lampGlow.position.set(0, -0.052, 0.36);
    lampGroup.add(lampGlow);

    // Downward spotlight focused directly on the artwork canvas
    const artSpot = new THREE.SpotLight(0xfff3db, 6.0, 4.5, Math.PI / 3.2, 0.5, 1.2);
    artSpot.position.set(0, -0.055, 0.36);
    artSpot.target.position.set(0, -1.0, 0.05);
    lampGroup.add(artSpot);
    lampGroup.add(artSpot.target);

    artGroup.add(lampGroup);

    const updateFrameDimensions = (aspectRatio) => {
      let w = maxInnerW;
      let h = w / aspectRatio;
      if (h > maxInnerH) {
        h = maxInnerH;
        w = h * aspectRatio;
      }
      const frameW = w + borderT * 2;
      const frameH = h + borderT * 2;
      const frameD = 0.08;

      if (frameMesh.geometry) frameMesh.geometry.dispose();
      if (canvasMesh.geometry) canvasMesh.geometry.dispose();

      frameMesh.geometry = new THREE.BoxGeometry(frameW, frameH, frameD);
      canvasMesh.geometry = new THREE.PlaneGeometry(w, h);
      canvasMesh.position.z = frameD / 2 + 0.005;

      plaqueMesh.position.set(frameW / 2 + PLAQUE_W / 2 + 0.08, -frameH / 2 + PLAQUE_H / 2 + 0.05, 0.02);

      // Position lamp directly on top of the frame
      const lampY = frameH / 2 + 0.20;
      lampGroup.position.set(0, lampY, 0);

      const barLen = Math.min(1.4, Math.max(0.65, frameW * 0.62));
      if (lampBarMesh.geometry) lampBarMesh.geometry.dispose();
      lampBarMesh.geometry = new THREE.CylinderGeometry(0.02, 0.02, barLen, 12);

      if (lampGlow.geometry) lampGlow.geometry.dispose();
      lampGlow.geometry = new THREE.PlaneGeometry(barLen * 0.88, 0.02);

      artSpot.target.position.set(0, -frameH * 0.4, 0.05);
    };

    if (art.thumbnail) {
      // Keep the canvas lightweight until this wall is close to the visitor.
      textureQueue.push({
        group: artGroup,
        art,
        material: canvasMat,
        updateFrameDimensions,
        state: 'unloaded',
        texture: null
      });
    } else {
      const canvasTex = new THREE.CanvasTexture(make2DArtworkCanvas(art));
      canvasTex.colorSpace = THREE.SRGBColorSpace;
      canvasMat.map = canvasTex;
      updateFrameDimensions(512 / 640);
    }

    group.add(artGroup);
  }

  createPedestal(group, slot, art, pedestalGeometry, pedestalMaterial, plaqueGeometry, plaqueCache, modelQueue, roomIndex = -1) {
    const pedestalGroup = new THREE.Group();
    pedestalGroup.position.set(slot.x, 0, slot.z);
    pedestalGroup.rotation.y = slot.yaw;
    pedestalGroup.userData = { art, loadedModel: null };

    const pedestal = new THREE.Mesh(pedestalGeometry, pedestalMaterial);
    pedestal.position.y = 0.55;
    pedestalGroup.add(pedestal);

    const blob = new THREE.Mesh(this._blob.geo, this._blob.mat);
    blob.rotation.x = -Math.PI / 2;
    blob.position.y = 0.012;
    blob.raycast = () => {};
    pedestalGroup.add(blob);

    const key = art.id || art.title || Math.random().toString(36);
    if (!plaqueCache.has(key)) {
      const texture = new THREE.CanvasTexture(makePlaqueCanvas(art));
      texture.colorSpace = THREE.SRGBColorSpace;
      plaqueCache.set(key, texture);
    }
    const plaque = new THREE.Mesh(plaqueGeometry, new THREE.MeshBasicMaterial({ map: plaqueCache.get(key) }));
    plaque.position.set(0, 0.65, 0.61);
    pedestalGroup.add(plaque);

    // Gallery overhead spotlight mounted directly above the 3D sculpture pedestal
    const spotFixture = new THREE.Group();
    spotFixture.position.set(0, 3.8, 0);

    const fixtureMount = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.08, 0.14, 12),
      new THREE.MeshStandardMaterial({ color: 0x1f1f23, roughness: 0.35, metalness: 0.8 })
    );
    spotFixture.add(fixtureMount);

    const fixtureGlow = new THREE.Mesh(
      new THREE.CircleGeometry(0.065, 12),
      new THREE.MeshBasicMaterial({ color: 0xfffae8 })
    );
    fixtureGlow.rotation.x = Math.PI / 2;
    fixtureGlow.position.y = -0.071;
    spotFixture.add(fixtureGlow);

    const pedestalSpot = new THREE.SpotLight(0xfff3db, 6.5, 4.8, Math.PI / 3.4, 0.45, 1.2);
    pedestalSpot.position.set(0, -0.075, 0);
    pedestalSpot.target.position.set(0, -2.5, 0);
    spotFixture.add(pedestalSpot);
    spotFixture.add(pedestalSpot.target);

    pedestalGroup.add(spotFixture);

    modelQueue.push({ group: pedestalGroup, art, roomIndex, state: 'unloaded' });
    group.add(pedestalGroup);
  }

  _taskDistanceSquared(task) {
    task.group.getWorldPosition(this._assetWorldPosition);
    const dx = this._assetWorldPosition.x - this.playerPos[0];
    const dz = this._assetWorldPosition.z - this.playerPos[1];
    return dx * dx + dz * dz;
  }

  // walkRects marks room rectangles with their plan-entry index. Corridors do
  // not have an entry, so this returns -1 while the visitor is between rooms.
  _currentRoomIndex() {
    const x = this.playerPos[0];
    const z = this.playerPos[1];
    for (const rect of this.walkRects) {
      if (!Number.isInteger(rect.entry)) continue;
      if (x >= rect.x0 && x <= rect.x1 && z >= rect.z0 && z <= rect.z1) {
        return rect.entry;
      }
    }
    return -1;
  }

  _isTaskInCurrentRoom(task) {
    const roomIndex = this._currentRoomIndex();
    return roomIndex >= 0 && task.roomIndex === roomIndex;
  }

  _unloadModel(task) {
    const model = task.group.userData && task.group.userData.loadedModel;
    if (model) {
      task.group.remove(model);
      task.group.userData.loadedModel = null;
      disposeObjectResources(model);
    }
    if (task.state !== 'failed') task.state = 'unloaded';
  }

  _unloadArtworkTexture(task) {
    const texture = task.texture || task.material.map;
    if (texture) {
      task.material.map = null;
      task.material.needsUpdate = true;
      texture.dispose();
      const image = texture.image;
      if (image && typeof image.close === 'function') {
        try { image.close(); } catch (_) { /* already released */ }
      }
    }
    task.texture = null;
    if (task.state !== 'failed') task.state = 'unloaded';
  }

  _updateNearbyAssets(force = false) {
    if (this._disposed || !this.scene) return;
    const now = Date.now();
    if (!force && now - this._lastAssetUpdate < ASSET_UPDATE_INTERVAL_MS) return;
    this._lastAssetUpdate = now;

    const loadRadiusSq = ASSET_LOAD_RADIUS * ASSET_LOAD_RADIUS;
    const unloadRadiusSq = ASSET_UNLOAD_RADIUS * ASSET_UNLOAD_RADIUS;

    // 3D models: keep every artwork in the room the visitor is currently
    // inside. A global model-count cap caused artworks to disappear when
    // models from nearby rooms took the available slots. Outside the current
    // room, proximity still controls loading and unloading to limit memory.
    const currentRoomIndex = this._currentRoomIndex();
    const modelItems = this._modelTasks
      .map(task => ({
        task,
        distanceSq: this._taskDistanceSquared(task),
        inCurrentRoom: currentRoomIndex >= 0 && task.roomIndex === currentRoomIndex
      }))
      .sort((a, b) => Number(b.inCurrentRoom) - Number(a.inCurrentRoom) || a.distanceSq - b.distanceSq);

    for (const item of modelItems) {
      const task = item.task;
      if (task.state !== 'loaded') continue;
      if (!item.inCurrentRoom && item.distanceSq > unloadRadiusSq) {
        this._unloadModel(task);
      }
    }

    // Concurrency limits download/parse pressure, not the number of artworks
    // in the current room. As each model finishes, the next nearby one starts.
    let loadingModels = this._modelTasks.filter(task => task.state === 'loading').length;
    for (const item of modelItems) {
      if (loadingModels >= MAX_CONCURRENT_MODEL_LOADS) break;
      if ((!item.inCurrentRoom && item.distanceSq > loadRadiusSq) || item.task.state !== 'unloaded') continue;
      const task = item.task;
      task.state = 'loading';
      loadingModels++;
      this.loadModel(task).then(ok => {
        if (!ok && task.state === 'loading') task.state = 'failed';
        this._lastAssetUpdate = 0;
      }).catch(error => {
        console.error(`[3D gallery] Could not load "${task.art.title}".`, error);
        if (task.state === 'loading') task.state = 'failed';
        this._lastAssetUpdate = 0;
      });
    }

    // 2D artwork images use the same proximity policy, with a modest resident cap.
    const textureItems = this._artTextureTasks
      .map(task => ({ task, distanceSq: this._taskDistanceSquared(task) }))
      .sort((a, b) => a.distanceSq - b.distanceSq);

    let keptTextures = 0;
    for (const item of textureItems) {
      const task = item.task;
      // Failed downloads use a tiny generated fallback; keep that lightweight
      // fallback resident so it does not become a permanently blank frame.
      if (task.state !== 'loaded') continue;
      if (item.distanceSq > unloadRadiusSq || keptTextures >= MAX_ACTIVE_ART_TEXTURES) {
        this._unloadArtworkTexture(task);
      } else if (task.texture || task.material.map) {
        keptTextures++;
      }
    }

    let loadingTextures = this._artTextureTasks.filter(task => task.state === 'loading').length;
    let residentTextures = textureItems.filter(({ task }) =>
      task.state === 'loaded' && !!(task.texture || task.material.map)
    ).length;
    for (const item of textureItems) {
      if (residentTextures + loadingTextures >= MAX_ACTIVE_ART_TEXTURES) break;
      if (loadingTextures >= MAX_CONCURRENT_ART_TEXTURES) break;
      if (item.distanceSq > loadRadiusSq || item.task.state !== 'unloaded') continue;
      item.task.state = 'loading';
      loadingTextures++;
      this._loadArtworkTexture(item.task);
    }
  }

  _loadArtworkTexture(task) {
    const generation = this._generation;
    this._textureLoader.load(
      task.art.thumbnail,
      texture => {
        if (this._disposed || generation !== this._generation) {
          texture.dispose();
          task.state = 'unloaded';
          return;
        }

        // A visitor may have walked away while the image was downloading.
        if (this._taskDistanceSquared(task) > ASSET_UNLOAD_RADIUS * ASSET_UNLOAD_RADIUS) {
          texture.dispose();
          task.state = 'unloaded';
          this._lastAssetUpdate = 0;
          return;
        }

        limitTextureResolution(texture, MAX_ART_TEXTURE_SIZE);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
        task.texture = texture;
        task.material.map = texture;
        task.material.needsUpdate = true;
        const image = texture.image;
        task.updateFrameDimensions(image && image.width && image.height
          ? image.width / image.height
          : 512 / 640);
        task.state = 'loaded';
        this._lastAssetUpdate = 0;
      },
      undefined,
      error => {
        if (this._disposed || generation !== this._generation) {
          task.state = 'unloaded';
          return;
        }
        console.warn(`[3D gallery] Artwork image unavailable for "${task.art.title}"; using its text fallback.`, error);
        if (this._taskDistanceSquared(task) <= ASSET_UNLOAD_RADIUS * ASSET_UNLOAD_RADIUS) {
          const fallback = new THREE.CanvasTexture(make2DArtworkCanvas(task.art));
          fallback.colorSpace = THREE.SRGBColorSpace;
          task.texture = fallback;
          task.material.map = fallback;
          task.material.needsUpdate = true;
          task.updateFrameDimensions(512 / 640);
          task.state = 'failed';
        } else {
          task.state = 'unloaded';
        }
        this._lastAssetUpdate = 0;
      }
    );
  }

  async loadModel(task) {
    const generation = this._generation;
    const { group, art } = task;
    let url = art.modelUrl || '';
    let objectUrl = null;

    // Locally uploaded GLBs are stored in IndexedDB, not in modelUrl.
    if (!url && !art.is2D && art.id && window.arArchive &&
        typeof window.arArchive.getModel === 'function') {
      try {
        const blob = await window.arArchive.getModel(art.id);
        if (blob instanceof Blob && blob.size > 0) {
          objectUrl = URL.createObjectURL(blob);
          url = objectUrl;
        }
      } catch (error) {
        console.error(`[3D gallery] Could not retrieve "${art.title}" from local storage.`, error);
      }
    }

    const release = () => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    };

    if (this._disposed || generation !== this._generation) {
      release();
      task.state = 'unloaded';
      return false;
    }
    if (!this._isTaskInCurrentRoom(task) &&
        this._taskDistanceSquared(task) > ASSET_UNLOAD_RADIUS * ASSET_UNLOAD_RADIUS) {
      release();
      task.state = 'unloaded';
      return false;
    }
    if (!url) {
      console.error(`[3D gallery] No GLB file is available for "${art.title}" (id: ${art.id}).`);
      task.state = 'failed';
      return false;
    }

    const loader = new GLTFLoader();
    loader.setDRACOLoader(galleryDracoLoader);
    loader.setMeshoptDecoder(MeshoptDecoder);

    return new Promise(resolve => {
      loader.load(
        url,
        gltf => {
          if (this._disposed || this._generation !== generation) {
            if (gltf.scene) disposeObjectResources(gltf.scene);
            release();
            task.state = 'unloaded';
            resolve(false);
            return;
          }

          const model = gltf.scene;
          try {
            if (!model) throw new Error('The GLB does not contain a scene.');

            // Clamp large embedded maps before their first GPU upload. Reuse
            // each resized source image and close the original ImageBitmap once
            // every texture referencing it has been redirected to the smaller copy.
            const resizedImages = new Map();
            const originalBitmaps = new Set();
            model.traverse(object => {
              const materials = Array.isArray(object.material)
                ? object.material
                : object.material ? [object.material] : [];
              for (const material of materials) {
                for (const value of Object.values(material)) {
                  if (value && value.isTexture) {
                    const originalImage = limitTextureResolution(
                      value, MAX_MODEL_TEXTURE_SIZE, resizedImages
                    );
                    if (originalImage && typeof originalImage.close === 'function') {
                      originalBitmaps.add(originalImage);
                    }
                    value.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
                  }
                }
              }
            });
            for (const bitmap of originalBitmaps) {
              try { bitmap.close(); } catch (_) { /* already released */ }
            }

            // Normalize to the same predictable pedestal size as before.
            model.updateMatrixWorld(true);
            const originalBox = new THREE.Box3().setFromObject(model);
            if (originalBox.isEmpty()) throw new Error('The GLB contains no visible geometry.');

            const originalSize = new THREE.Vector3();
            originalBox.getSize(originalSize);
            const maxDim = Math.max(originalSize.x, originalSize.y, originalSize.z);
            if (!Number.isFinite(maxDim) || maxDim <= 0) {
              throw new Error('The GLB has invalid or zero-sized geometry.');
            }

            model.scale.multiplyScalar(1.1 / maxDim);
            model.updateMatrixWorld(true);
            const normalizedBox = new THREE.Box3().setFromObject(model);
            if (normalizedBox.isEmpty()) throw new Error('The GLB has no renderable geometry after scaling.');

            const center = new THREE.Vector3();
            normalizedBox.getCenter(center);
            model.position.x -= center.x;
            model.position.z -= center.z;
            model.position.y += 1.1 - normalizedBox.min.y;
            model.updateMatrixWorld(true);

            // Do not attach a model if the visitor has already moved away.
            if (!this._isTaskInCurrentRoom(task) &&
                this._taskDistanceSquared(task) > ASSET_UNLOAD_RADIUS * ASSET_UNLOAD_RADIUS) {
              disposeObjectResources(model);
              task.state = 'unloaded';
              release();
              resolve(false);
              this._lastAssetUpdate = 0;
              return;
            }

            group.add(model);
            group.userData.loadedModel = model;
            task.state = 'loaded';
            release();
            resolve(true);
            this._lastAssetUpdate = 0;
          } catch (error) {
            if (model) disposeObjectResources(model);
            console.error(`[3D gallery] Could not prepare "${art.title}" for its pedestal.`, error);
            release();
            task.state = 'failed';
            resolve(false);
          }
        },
        undefined,
        error => {
          console.error(`[3D gallery] GLB load failed for "${art.title}". URL: ${url}`, error);
          release();
          task.state = 'failed';
          resolve(false);
        }
      );
    });
  }

  computePath(fromIndex, toIndex) {
    const entries = this.plan.entries;
    if (fromIndex === toIndex) return [this.playerPos];

    const entranceOf = entry => worldOf(entry.P, entry.yaw, [0, entry.D / 2]);
    const exitOf = entry => worldOf(entry.P, entry.yaw, entry.exit.pos);
    const points = [this.playerPos.slice()];

    if (fromIndex < toIndex) {
      points.push(exitOf(entries[fromIndex]));
      for (let k = fromIndex; k < toIndex; k++) {
        points.push(entranceOf(entries[k + 1]));
        if (k + 1 < toIndex) points.push(exitOf(entries[k + 1]));
      }
      points.push([entries[toIndex].P[0], entries[toIndex].P[1]]);
    } else {
      points.push(entranceOf(entries[fromIndex]));
      for (let k = fromIndex - 1; k >= toIndex; k--) {
        points.push(exitOf(entries[k]));
        if (k > toIndex) points.push(entranceOf(entries[k]));
      }
      points.push([entries[toIndex].P[0], entries[toIndex].P[1]]);
    }

    return points;
  }

  get currentEntryIdx() {
    for (let i = 0; i < this.plan.entries.length; i++) {
      const entry = this.plan.entries[i];
      const dx = this.playerPos[0] - entry.P[0];
      const dz = this.playerPos[1] - entry.P[1];
      const c = Math.cos(-entry.yaw);
      const s = Math.sin(-entry.yaw);
      const lx = dx * c + dz * s;
      const lz = -dx * s + dz * c;

      if (Math.abs(lx) <= entry.W / 2 + 1 && Math.abs(lz) <= entry.D / 2 + 1) return i;
    }
    return -1;
  }

  jumpToClass(classIndex) {
    if (this.isTransitioning) return;

    const targetIndex = this.plan.entries.findIndex(
      entry => entry.role === 'main' && entry.ci === classIndex
    );
    if (targetIndex < 0) return;

    const fromIndex = this.currentEntryIdx;
    const waypoints = fromIndex >= 0
      ? this.computePath(fromIndex, targetIndex)
      : [
          [this.playerPos[0], this.playerPos[1]],
          [this.plan.entries[targetIndex].P[0], this.plan.entries[targetIndex].P[1]]
        ];

    if (waypoints.length < 2) return;

    const lengths = [];
    let totalLength = 0;
    for (let i = 1; i < waypoints.length; i++) {
      const len = Math.hypot(waypoints[i][0] - waypoints[i - 1][0], waypoints[i][1] - waypoints[i - 1][1]);
      lengths.push(len);
      totalLength += len;
    }

    const startYaw = this.playerYaw;
    const targetYaw = this.plan.entries[targetIndex].yaw + Math.PI;
    let yawDelta = targetYaw - startYaw;

    while (yawDelta > Math.PI) yawDelta -= 2 * Math.PI;
    while (yawDelta < -Math.PI) yawDelta += 2 * Math.PI;

    this.isTransitioning = true;
    this.keys.clear();
    this.joystick.dx = this.joystick.dy = 0;

    const duration = Math.min(3500, Math.max(900, totalLength * 45));
    const startTime = performance.now();

    const step = () => {
      const t = Math.min(1, (performance.now() - startTime) / duration);
      const eased = t * t * (3 - 2 * t);
      const targetDistance = eased * totalLength;

      let accumulated = 0;
      let segmentIndex = lengths.length - 1;

      for (let i = 0; i < lengths.length; i++) {
        if (accumulated + lengths[i] >= targetDistance) {
          segmentIndex = i;
          break;
        }
        accumulated += lengths[i];
      }

      const segmentT = lengths[segmentIndex] > 0
        ? (targetDistance - accumulated) / lengths[segmentIndex]
        : 0;

      const p0 = waypoints[segmentIndex];
      const p1 = waypoints[segmentIndex + 1] || p0;

      this.playerPos = [
        p0[0] + (p1[0] - p0[0]) * segmentT,
        p0[1] + (p1[1] - p0[1]) * segmentT
      ];
      this.playerYaw = startYaw + yawDelta * eased;

      if (t < 1) requestAnimationFrame(step);
      else this.isTransitioning = false;
    };

    requestAnimationFrame(step);
  }

  checkLoopTeleport() {
    const entries = this.plan.entries;
    if (!entries || !entries.length) return;

    const pre = entries.find(entry => entry.role === 'pre');
    const post = entries.find(entry => entry.role === 'post');
    if (!pre || !post) return;

    const inside = entry => {
      const dx = this.playerPos[0] - entry.P[0];
      const dz = this.playerPos[1] - entry.P[1];
      const c = Math.cos(-entry.yaw);
      const s = Math.sin(-entry.yaw);
      const lx = dx * c + dz * s;
      const lz = -dx * s + dz * c;
      return (Math.abs(lx) <= entry.W / 2 - 0.3 && Math.abs(lz) <= entry.D / 2 - 0.3);
    };

    if (inside(pre)) {
      const lastMain = entries.find(e => e.role === 'main' && e.ci === this.classes.length - 1);
      if (lastMain) this.teleportBetween(pre, lastMain);
    } else if (inside(post)) {
      const firstMain = entries.find(e => e.role === 'main' && e.ci === 0);
      if (firstMain) this.teleportBetween(post, firstMain);
    }
  }

  teleportBetween(fromEntry, toEntry) {
    const local = rot([this.playerPos[0] - fromEntry.P[0], this.playerPos[1] - fromEntry.P[1]], -fromEntry.yaw);
    const world = rot(local, toEntry.yaw);

    this.playerPos = [toEntry.P[0] + world[0], toEntry.P[1] + world[1]];
    this.playerYaw += toEntry.yaw - fromEntry.yaw;
  }

  setupControls() {
    this._controller = new AbortController();
    const signal = this._controller.signal;
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();

    const moveKeys = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'];

    window.addEventListener('keydown', e => {
      if (moveKeys.includes(e.key.toLowerCase())) { this.keys.add(e.key.toLowerCase()); e.preventDefault(); }
    }, { signal });

    window.addEventListener('keyup', e => { this.keys.delete(e.key.toLowerCase()); }, { signal });

    this.container.addEventListener('mousedown', e => {
      if (this.isTransitioning) return;
      this.isDragging = true;
      this.dragDistance = 0;
      this.previousMousePosition = { x: e.clientX, y: e.clientY };
    }, { signal });

    window.addEventListener('mousemove', e => {
      if (!this.isDragging) return;
      const dx = e.clientX - this.previousMousePosition.x;
      const dy = e.clientY - this.previousMousePosition.y;
      this.dragDistance += Math.abs(dx) + Math.abs(dy);
      this.playerYaw -= dx * 0.005;
      this.playerPitch = THREE.MathUtils.clamp(this.playerPitch - dy * 0.005, -1.35, 1.35);
      this.previousMousePosition = { x: e.clientX, y: e.clientY };
    }, { signal });

    window.addEventListener('mouseup', () => { this.isDragging = false; }, { signal });

    this.container.addEventListener('click', e => {
      if (this.dragDistance > 6 || this.isTransitioning) return;
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const hits = this.raycaster.intersectObjects(this.scene.children, true);

      for (const hit of hits) {
        let node = hit.object;
        while (node) {
          if (node.userData && node.userData.art) {
            if (this.onSelectArtwork) this.onSelectArtwork(node.userData.art);
            return;
          }
          node = node.parent;
        }
      }
    }, { signal });
  }

  setupJoystick() {
    const joystick = document.getElementById('joystick');
    const knob = joystick && joystick.querySelector('.joystick-knob');
    if (!joystick || !knob) return;

    const signal = this._controller ? this._controller.signal : undefined;
    const maxRadius = 42;

    const update = e => {
      const rect = joystick.getBoundingClientRect();
      let dx = e.clientX - (rect.left + rect.width / 2);
      let dy = e.clientY - (rect.top + rect.height / 2);
      const dist = Math.hypot(dx, dy);
      if (dist > maxRadius) { dx = dx / dist * maxRadius; dy = dy / dist * maxRadius; }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.joystick.dx = dx / maxRadius;
      this.joystick.dy = dy / maxRadius;
    };

    joystick.addEventListener('pointerdown', e => {
      if (this.isTransitioning) return;
      e.preventDefault();
      this.joystick.active = true;
      joystick.setPointerCapture(e.pointerId);
      update(e);
    }, { signal });

    joystick.addEventListener('pointermove', e => {
      if (this.joystick.active) update(e);
    }, { signal });

    const end = () => {
      this.joystick.active = false;
      this.joystick.dx = this.joystick.dy = 0;
      knob.style.transform = 'translate(0, 0)';
    };
    joystick.addEventListener('pointerup', end, { signal });
    joystick.addEventListener('pointercancel', end, { signal });
  }

  canWalk(x, z) {
    for (const rect of this.walkRects) {
      if (x >= rect.x0 && x <= rect.x1 && z >= rect.z0 && z <= rect.z1) return true;
    }
    return false;
  }

  animate() {
    if (!this._running || !this.renderer) return;
    requestAnimationFrame(() => this.animate());

    const sinYaw = Math.sin(this.playerYaw);
    const cosYaw = Math.cos(this.playerYaw);
    const forward = [-sinYaw, -cosYaw];
    const right = [cosYaw, -sinYaw];

    let mx = 0, mz = 0;

    if (!this.isTransitioning) {
      if (this.keys.has('w') || this.keys.has('arrowup')) { mx += forward[0]; mz += forward[1]; }
      if (this.keys.has('s') || this.keys.has('arrowdown')) { mx -= forward[0]; mz -= forward[1]; }
      if (this.keys.has('a') || this.keys.has('arrowleft')) { mx -= right[0]; mz -= right[1]; }
      if (this.keys.has('d') || this.keys.has('arrowright')) { mx += right[0]; mz += right[1]; }

      if (this.joystick.dx || this.joystick.dy) {
        const jx = this.joystick.dx, jy = -this.joystick.dy;
        mx += forward[0] * jy + right[0] * jx;
        mz += forward[1] * jy + right[1] * jx;
      }

      if (mx || mz) {
        const len = Math.hypot(mx, mz);
        const speed = 0.255; // 3x the previous walking speed
        const nx = this.playerPos[0] + mx / len * speed;
        const nz = this.playerPos[1] + mz / len * speed;

        if (this.canWalk(nx, nz)) this.playerPos = [nx, nz];
        else if (this.canWalk(nx, this.playerPos[1])) this.playerPos = [nx, this.playerPos[1]];
        else if (this.canWalk(this.playerPos[0], nz)) this.playerPos = [this.playerPos[0], nz];

        this.checkLoopTeleport();
      }
    }

    this.camera.position.set(this.playerPos[0], 1.7, this.playerPos[1]);
    const pitchCos = Math.cos(this.playerPitch);
    const pitchSin = Math.sin(this.playerPitch);
    this.camera.lookAt(
      this.camera.position.x + forward[0] * pitchCos,
      this.camera.position.y + pitchSin,
      this.camera.position.z + forward[1] * pitchCos
    );

    this._updateNearbyAssets();
    this.renderer.render(this.scene, this.camera);
  }

  pause() { this._running = false; }
  resume() { if (!this._running) { this._running = true; this.animate(); } }
  dispose() {
    this._generation++;
    this._running = false;
    this._disposed = true;
    if (this._controller) this._controller.abort();

    // Dispose every unique geometry/material/texture, including assets still
    // resident in the current room. In-flight downloads self-discard by generation.
    if (this.scene) {
      disposeObjectResources(this.scene);
      this.scene.clear();
    }
    this._modelTasks.length = 0;
    this._artTextureTasks.length = 0;

    if (this.renderer) {
      if (this.renderer.renderLists) this.renderer.renderLists.dispose();
      this.renderer.dispose();
      this.renderer.forceContextLoss();
      if (this.renderer.domElement && this.renderer.domElement.parentNode) {
        this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
      }
      this.renderer = null;
    }
    this.scene = null;
  }
}
// Procedural canvas textures for LISIÈRE props.
// Everything is generated once (callers cache through createPropMaterials).
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Random + tileable noise helpers
// ---------------------------------------------------------------------------
export function mulberry32(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable fBm value noise, returns Float32Array(size*size) in ~[0,1]. */
const _fbmCache = new Map();
export function fbmTile(size, baseFreq, octaves, seed, gain = 0.5, sx = 1, sy = 1) {
  const key = `${size}|${baseFreq}|${octaves}|${seed}|${gain}|${sx}|${sy}`;
  if (_fbmCache.has(key)) return _fbmCache.get(key);
  const out = _fbmRaw(size, baseFreq, octaves, seed, gain, sx, sy);
  _fbmCache.set(key, out);
  return out;
}
/** Frees cached noise fields (call after createPropMaterials if memory is tight). */
export function clearNoiseCache() { _fbmCache.clear(); }
function _fbmRaw(size, baseFreq, octaves, seed, gain, sx, sy) {
  const out = new Float32Array(size * size);
  const rnd = mulberry32(seed);
  let amp = 1, norm = 0;
  for (let o = 0; o < octaves; o++) {
    const fx = Math.max(1, Math.round(baseFreq * sx * (1 << o)));
    const fy = Math.max(1, Math.round(baseFreq * sy * (1 << o)));
    const grid = new Float32Array(fx * fy);
    for (let i = 0; i < grid.length; i++) grid[i] = rnd();
    for (let y = 0; y < size; y++) {
      const gy = (y / size) * fy;
      const y0 = Math.floor(gy), ty = gy - y0;
      const sy0 = ty * ty * (3 - 2 * ty);
      const r0 = (y0 % fy) * fx, r1 = ((y0 + 1) % fy) * fx;
      for (let x = 0; x < size; x++) {
        const gx = (x / size) * fx;
        const x0 = Math.floor(gx), tx = gx - x0;
        const sx0 = tx * tx * (3 - 2 * tx);
        const c0 = x0 % fx, c1 = (x0 + 1) % fx;
        const a = grid[r0 + c0], b = grid[r0 + c1], c = grid[r1 + c0], d = grid[r1 + c1];
        out[y * size + x] += amp * (a + (b - a) * sx0 + (c - a) * sy0 + (a - b - c + d) * sx0 * sy0);
      }
    }
    norm += amp;
    amp *= gain;
  }
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;

export function makeCanvas(w, h) {
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }
  return new OffscreenCanvas(w, h);
}

function toTexture(canvas, srgb, repeat = true) {
  const t = new THREE.CanvasTexture(canvas);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** Writes an RGB(A) per-pixel function into a canvas. fn(x,y,i) -> [r,g,b,a?] 0..255 */
function pixelCanvas(size, fn, h = size) {
  const c = makeCanvas(size, h);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, h);
  const d = img.data;
  const px = [0, 0, 0, 255];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      px[3] = 255;
      fn(x, y, i, px);
      const o = i * 4;
      d[o] = px[0]; d[o + 1] = px[1]; d[o + 2] = px[2]; d[o + 3] = px[3];
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Tileable normal map from a height field. */
function normalFromHeight(hf, size, strength, h = size) {
  return pixelCanvas(size, (x, y, i, px) => {
    const xl = (x - 1 + size) % size, xr = (x + 1) % size;
    const yu = (y - 1 + h) % h, yd = (y + 1) % h;
    const dx = (hf[y * size + xr] - hf[y * size + xl]) * strength;
    const dy = (hf[yd * size + x] - hf[yu * size + x]) * strength;
    // canvas y goes down while texture v goes up -> flip dy sign
    let nx = -dx, ny = dy, nz = 1;
    const l = Math.hypot(nx, ny, nz);
    nx /= l; ny /= l; nz /= l;
    px[0] = (nx * 0.5 + 0.5) * 255;
    px[1] = (ny * 0.5 + 0.5) * 255;
    px[2] = (nz * 0.5 + 0.5) * 255;
  }, h);
}

// ---------------------------------------------------------------------------
// Kanji rendering (real CJK font when present, procedural brush otherwise)
// ---------------------------------------------------------------------------
const CJK_FONT = '"Noto Serif CJK JP","Noto Sans CJK JP","Hiragino Mincho ProN","Yu Mincho","IPAMincho","IPAGothic","Noto Sans JP","WenQuanYi Zen Hei","Droid Sans Fallback",serif';
let _cjkOK = null;
function cjkAvailable() {
  if (_cjkOK !== null) return _cjkOK;
  try {
    const c = makeCanvas(32, 32);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const draw = (ch) => {
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 32, 32);
      ctx.fillStyle = '#000'; ctx.font = `28px ${CJK_FONT}`;
      ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
      ctx.fillText(ch, 16, 16);
      return ctx.getImageData(0, 0, 32, 32).data;
    };
    const a = draw('神'), b = draw('社');
    let diff = 0, ink = 0;
    for (let i = 0; i < a.length; i += 4) { diff += Math.abs(a[i] - b[i]); ink += 255 - a[i]; }
    _cjkOK = diff > 2000 && ink > 2000;
  } catch (e) { _cjkOK = false; }
  return _cjkOK;
}

function brushStroke(ctx, x0, y0, x1, y1, w) {
  const steps = 10;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const x = mix(x0, x1, t), y = mix(y0, y1, t);
    const ww = w * (0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, t * 1.2 + 0.1)));
    ctx.beginPath(); ctx.arc(x, y, ww / 2, 0, Math.PI * 2); ctx.fill();
  }
}

function pseudoKanji(ctx, cx, cy, s, rnd) {
  const w = s * 0.11;
  const n = 3 + Math.floor(rnd() * 4);
  for (let k = 0; k < n; k++) {
    const t = rnd();
    const ox = cx + (rnd() - 0.5) * s * 0.5, oy = cy + (rnd() - 0.5) * s * 0.6;
    if (t < 0.35) brushStroke(ctx, ox - s * 0.3, oy, ox + s * 0.3, oy + s * 0.02, w);
    else if (t < 0.6) brushStroke(ctx, ox, oy - s * 0.32, ox, oy + s * 0.32, w);
    else if (t < 0.75) brushStroke(ctx, ox, oy - s * 0.1, ox - s * 0.3, oy + s * 0.35, w);
    else if (t < 0.88) brushStroke(ctx, ox, oy - s * 0.1, ox + s * 0.32, oy + s * 0.33, w);
    else {
      const b = s * 0.18;
      brushStroke(ctx, ox - b, oy - b, ox + b, oy - b, w * 0.8);
      brushStroke(ctx, ox - b, oy - b, ox - b, oy + b, w * 0.8);
      brushStroke(ctx, ox + b, oy - b, ox + b, oy + b, w * 0.8);
      brushStroke(ctx, ox - b, oy + b, ox + b, oy + b, w * 0.8);
    }
  }
}

function drawKanjiColumn(ctx, text, cx, top, cell, color, rnd, bold = false) {
  ctx.fillStyle = color;
  const real = cjkAvailable();
  for (let i = 0; i < text.length; i++) {
    const cy = top + cell * (i + 0.5);
    if (real) {
      ctx.save();
      ctx.font = `${bold ? 'bold ' : ''}${Math.floor(cell * 0.86)}px ${CJK_FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.translate(cx, cy);
      ctx.rotate((rnd() - 0.5) * 0.06);
      ctx.fillText(text[i], 0, 0);
      ctx.restore();
    } else {
      pseudoKanji(ctx, cx, cy, cell, rnd);
    }
  }
}

// ---------------------------------------------------------------------------
// Individual textures
// ---------------------------------------------------------------------------
export function graniteTextures() {
  const S = 512;
  const n1 = fbmTile(S, 4, 6, 11);
  const n2 = fbmTile(S, 16, 3, 12);
  const n3 = fbmTile(S, 64, 2, 13);
  const lich = fbmTile(S, 16, 4, 14);
  const rnd = mulberry32(15);
  const speck = new Float32Array(S * S);
  for (let k = 0; k < 9000; k++) {
    const x = Math.floor(rnd() * S), y = Math.floor(rnd() * S);
    const v = rnd() < 0.55 ? -1 : 1;
    const r = rnd() < 0.15 ? 1 : 0;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++)
      speck[((y + dy + S) % S) * S + ((x + dx + S) % S)] = v * (0.5 + rnd() * 0.5);
  }
  const height = new Float32Array(S * S);
  const map = pixelCanvas(S, (x, y, i, px) => {
    const base = 0.38 + (n1[i] - 0.5) * 0.35 + (n2[i] - 0.5) * 0.18 + (n3[i] - 0.5) * 0.12;
    let r = base * 0.95, g = base * 0.94, b = base * 0.9;
    const sp = speck[i];
    if (sp < 0) { r *= 0.62; g *= 0.62; b *= 0.64; }
    else if (sp > 0) { r = mix(r, 0.78, sp * 0.6); g = mix(g, 0.76, sp * 0.6); b = mix(b, 0.72, sp * 0.6); }
    // dark water stains
    const stain = smooth(0.55, 0.8, n1[i] * 0.7 + n2[i] * 0.3);
    r *= 1 - stain * 0.35; g *= 1 - stain * 0.32; b *= 1 - stain * 0.28;
    // lichen blotches (pale grey-green / ochre)
    const l = smooth(0.66, 0.7, lich[i] + (n3[i] - 0.5) * 0.15);
    if (l > 0) {
      const ochre = n2[i] > 0.62;
      r = mix(r, ochre ? 0.55 : 0.56, l * 0.45);
      g = mix(g, ochre ? 0.5 : 0.58, l * 0.45);
      b = mix(b, ochre ? 0.36 : 0.52, l * 0.45);
    }
    height[i] = n1[i] * 0.5 + n2[i] * 0.35 + n3[i] * 0.25 + sp * 0.05 + l * 0.1;
    px[0] = clamp01(r) * 255; px[1] = clamp01(g) * 255; px[2] = clamp01(b) * 255;
  });
  const normal = normalFromHeight(height, S, 6);
  // Moss: rgb colour + alpha coverage mask
  const M = 256;
  const m1 = fbmTile(M, 6, 5, 21), m2 = fbmTile(M, 32, 2, 22);
  const moss = pixelCanvas(M, (x, y, i, px) => {
    const t = m1[i] * 0.7 + m2[i] * 0.3;
    px[0] = clamp01(0.12 + t * 0.13 + m2[i] * 0.05) * 255;
    px[1] = clamp01(0.16 + t * 0.17) * 255;
    px[2] = clamp01(0.07 + t * 0.05) * 255;
    px[3] = clamp01(m1[i] * 1.2 - 0.1 + (m2[i] - 0.5) * 0.4) * 255;
  });
  return {
    map: toTexture(map, true),
    normalMap: toTexture(normal, false),
    mossMap: toTexture(moss, true),
  };
}

/** Wood grain along texture V (vertical in canvas). variant: 'cedar' | 'weathered' */
export function woodTextures(variant) {
  const S = 512;
  const warp = fbmTile(S, 3, 4, 31, 0.5, 1, 0.5);
  const fine = fbmTile(S, 64, 2, 32, 0.5, 1, 0.12);
  const blot = fbmTile(S, 5, 4, 33);
  const height = new Float32Array(S * S);
  const rnd = mulberry32(variant === 'cedar' ? 34 : 35);
  // a few knots
  const knots = [];
  for (let k = 0; k < 5; k++) knots.push([rnd() * S, rnd() * S, 6 + rnd() * 10]);
  const map = pixelCanvas(S, (x, y, i, px) => {
    let xx = x + (warp[i] - 0.5) * 70;
    for (const [kx, ky, kr] of knots) {
      const dx = ((x - kx + S * 1.5) % S) - S / 2, dy = ((y - ky + S * 1.5) % S) - S / 2;
      const d = Math.hypot(dx, dy * 0.35);
      if (d < kr * 4) xx += (dx > 0 ? 1 : -1) * kr * 2 * Math.exp(-d / kr);
    }
    const ring = Math.sin((xx / S) * Math.PI * 2 * 22) * 0.5 + 0.5;
    const late = Math.pow(ring, 6);
    const f = fine[i];
    let v = 0.55 + (f - 0.5) * 0.5 - late * 0.35 + (blot[i] - 0.5) * 0.25;
    let kn = 0;
    for (const [kx, ky, kr] of knots) {
      const dx = ((x - kx + S * 1.5) % S) - S / 2, dy = ((y - ky + S * 1.5) % S) - S / 2;
      const d = Math.hypot(dx, dy * 0.8);
      kn = Math.max(kn, 1 - smooth(kr * 0.4, kr, d));
    }
    v -= kn * 0.4;
    // crack lines
    const crack = f < 0.12 ? (0.12 - f) * 4 : 0;
    v -= crack;
    height[i] = v;
    let r, g, b;
    if (variant === 'cedar') {
      r = 0.2 + v * 0.2; g = 0.13 + v * 0.13; b = 0.09 + v * 0.08;
    } else {
      // silvered weathered cedar with brown underneath
      const s = smooth(0.35, 0.65, blot[i]);
      r = mix(0.22 + v * 0.18, 0.33 + v * 0.22, s);
      g = mix(0.17 + v * 0.14, 0.31 + v * 0.2, s);
      b = mix(0.12 + v * 0.1, 0.28 + v * 0.18, s);
    }
    px[0] = clamp01(r) * 255; px[1] = clamp01(g) * 255; px[2] = clamp01(b) * 255;
  });
  const normal = normalFromHeight(height, S, 3.5);
  return { map: toTexture(map, true), normalMap: toTexture(normal, false) };
}

export function lacquerTextures() {
  const S = 512;
  const n1 = fbmTile(S, 5, 6, 41), n2 = fbmTile(S, 20, 3, 42), streak = fbmTile(S, 24, 3, 43, 0.5, 1, 0.12);
  const n3 = fbmTile(S, 64, 2, 47);
  const grain = fbmTile(S, 48, 2, 44, 0.5, 1, 0.1);
  const height = new Float32Array(S * S);
  const rough = new Uint8ClampedArray(S * S);
  const map = pixelCanvas(S, (x, y, i, px) => {
    const worn = smooth(0.52, 0.72, n1[i] * 0.7 + n2[i] * 0.3);
    const chip = smooth(0.6, 0.63, n2[i] * 0.55 + n3[i] * 0.45) * smooth(0.25, 0.8, worn + n3[i] * 0.3);
    // shu-iro vermilion, sun-faded and dusty
    let r = 0.7 + (n2[i] - 0.5) * 0.1, g = 0.25 + (n2[i] - 0.5) * 0.05, b = 0.13;
    const fade = smooth(0.3, 0.8, n1[i]);
    r = mix(r, 0.66, fade * 0.5); g = mix(g, 0.36, fade * 0.5); b = mix(b, 0.27, fade * 0.5);
    // vertical rain streaks of grime
    const dirt = smooth(0.5, 0.85, streak[i] * 0.7 + n1[i] * 0.3);
    r *= 1 - dirt * 0.4; g *= 1 - dirt * 0.36; b *= 1 - dirt * 0.3;
    // worn thin: brown under-coat
    r = mix(r, 0.36, worn * 0.45); g = mix(g, 0.15, worn * 0.45); b = mix(b, 0.09, worn * 0.45);
    // chipped to grey-brown weathered wood
    const w = 0.13 + grain[i] * 0.12;
    r = mix(r, w * 1.15, chip); g = mix(g, w * 0.95, chip); b = mix(b, w * 0.78, chip);
    height[i] = 1 - chip * 0.7 - worn * 0.08 + grain[i] * 0.05 * chip;
    rough[i] = (0.55 + dirt * 0.2 + worn * 0.1 + chip * 0.3) * 255;
    px[0] = clamp01(r) * 255; px[1] = clamp01(g) * 255; px[2] = clamp01(b) * 255;
  });
  const normal = normalFromHeight(height, S, 4);
  const roughC = pixelCanvas(S, (x, y, i, px) => { px[0] = px[1] = px[2] = rough[i]; });
  // black lacquer (kasagi top, daiwa) : grey wear + vermilion under-coat peeking through
  const B = 256;
  const b1 = fbmTile(B, 6, 5, 45), b2 = fbmTile(B, 24, 2, 46, 0.5, 1, 0.2);
  const black = pixelCanvas(B, (x, y, i, px) => {
    const wear = smooth(0.6, 0.75, b1[i] * 0.7 + b2[i] * 0.3);
    const v = 0.05 + b2[i] * 0.04;
    px[0] = clamp01(mix(v, 0.3, wear * 0.6)) * 255;
    px[1] = clamp01(mix(v, 0.11, wear * 0.6)) * 255;
    px[2] = clamp01(mix(v * 1.05, 0.07, wear * 0.6)) * 255;
  });
  return {
    map: toTexture(map, true), normalMap: toTexture(normal, false),
    roughnessMap: toTexture(roughC, false), blackMap: toTexture(black, true),
  };
}

/** Thatch: straw strands hanging along V. */
export function thatchTextures() {
  const S = 512;
  const strands = fbmTile(S, 96, 3, 51, 0.55, 1, 0.04);
  const strands2 = fbmTile(S, 40, 2, 54, 0.5, 1, 0.08);
  const clump = fbmTile(S, 6, 5, 52, 0.5, 1, 0.6);
  const mossN = fbmTile(S, 4, 5, 53);
  const height = new Float32Array(S * S);
  const map = pixelCanvas(S, (x, y, i, px) => {
    const s1 = strands[i] * 0.65 + strands2[i] * 0.35;
    const layer = ((y / S) * 3 + (clump[i] - 0.5) * 0.25) % 1;     // soft courses of thatch
    const course = Math.pow(1 - layer, 6) * 0.18;
    let v = 0.22 + s1 * 0.65 + (clump[i] - 0.5) * 0.3 - course;
    height[i] = s1 * 0.8 + layer * 0.15;
    let r = 0.19 + v * 0.2, g = 0.155 + v * 0.155, b = 0.1 + v * 0.09;
    // greyed, rotting straw
    const rot = smooth(0.45, 0.8, clump[i]);
    r = mix(r, 0.13 + v * 0.06, rot * 0.7); g = mix(g, 0.12 + v * 0.05, rot * 0.7); b = mix(b, 0.1 + v * 0.04, rot * 0.7);
    // diffuse moss
    const m = smooth(0.55, 0.9, mossN[i] + (s1 - 0.5) * 0.3);
    r = mix(r, 0.11 + s1 * 0.05, m * 0.55); g = mix(g, 0.14 + s1 * 0.06, m * 0.55); b = mix(b, 0.07, m * 0.55);
    px[0] = clamp01(r) * 255; px[1] = clamp01(g) * 255; px[2] = clamp01(b) * 255;
  });
  const normal = normalFromHeight(height, S, 5);
  return { map: toTexture(map, true), normalMap: toTexture(normal, false) };
}

/** Copper (dōbuki) roof: verdigris sheets with standing seams along V, 1 tile = 1 m. */
export function copperTextures() {
  const S = 256;
  const n1 = fbmTile(S, 4, 5, 61), n2 = fbmTile(S, 16, 3, 62, 0.5, 1, 0.3);
  const height = new Float32Array(S * S);
  const map = pixelCanvas(S, (x, y, i, px) => {
    const seamU = (x / S) * 4 % 1;   // 4 standing seams per metre
    const seamV = (y / S) * 2 % 1;   // horizontal laps
    const ridge = 1 - smooth(0.0, 0.06, Math.min(seamU, 1 - seamU));
    const lap = 1 - smooth(0.0, 0.03, seamV);
    const t = n1[i] * 0.6 + n2[i] * 0.4;
    let r = 0.27 + t * 0.14, g = 0.4 + t * 0.12, b = 0.34 + t * 0.1;
    // dark oxidised copper showing through, rain streaks
    const dark = smooth(0.55, 0.8, n2[i]);
    r = mix(r, 0.2, dark * 0.6); g = mix(g, 0.19, dark * 0.6); b = mix(b, 0.15, dark * 0.6);
    r = mix(r, 0.12, lap * 0.5); g = mix(g, 0.16, lap * 0.5); b = mix(b, 0.14, lap * 0.5);
    r = mix(r, 0.36, ridge * 0.4); g = mix(g, 0.5, ridge * 0.4); b = mix(b, 0.42, ridge * 0.4);
    height[i] = ridge * 0.6 - lap * 0.3 + t * 0.1;
    px[0] = clamp01(r) * 255; px[1] = clamp01(g) * 255; px[2] = clamp01(b) * 255;
  });
  const normal = normalFromHeight(height, S, 6);
  return { map: toTexture(map, true), normalMap: toTexture(normal, false) };
}

/** Shoji atlas 2x2: [0]=intact (u 0-.5, v .5-1), [1]=stained (u .5-1, v .5-1),
 *  [2]=torn (u 0-.5, v 0-.5), [3]=badly torn (u .5-1, v 0-.5). Alpha holes. */
export function shojiTexture() {
  const S = 512, H = S / 2;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d');
  const n = fbmTile(S, 6, 5, 71), n2 = fbmTile(S, 24, 3, 72);
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x;
    const q = (y < H ? 0 : 2) + (x < H ? 0 : 1); // canvas top = v high
    const t = n[i] * 0.7 + n2[i] * 0.3;
    let r = 0.82 + (t - 0.5) * 0.12, g = 0.78 + (t - 0.5) * 0.12, b = 0.66 + (t - 0.5) * 0.1;
    const stain = smooth(0.55, 0.85, n[i]) * (q === 0 ? 0.3 : 0.8);
    r *= 1 - stain * 0.4; g *= 1 - stain * 0.45; b *= 1 - stain * 0.55;
    // water line near bottom of each panel
    const ly = (y % H) / H;
    const damp = smooth(0.7, 1.0, ly + (n2[i] - 0.5) * 0.15);
    r *= 1 - damp * 0.45; g *= 1 - damp * 0.5; b *= 1 - damp * 0.55;
    let a = 1;
    if (q >= 2) {
      // tear mask: holes with ragged edges
      const lx = (x % H) / H;
      const hole1 = Math.hypot((lx - 0.35) * 1.3, ly - 0.42) + (n2[i] - 0.5) * 0.18 + (n[i] - 0.5) * 0.1;
      const hole2 = Math.hypot((lx - 0.72) * 1.1, (ly - 0.75) * 1.2) + (n2[i] - 0.5) * 0.2;
      const big = q === 3 ? Math.hypot(lx - 0.5, (ly - 0.35) * 0.7) + (n2[i] - 0.5) * 0.25 : 9;
      const d = Math.min(hole1 - (q === 3 ? 0.2 : 0.12), hole2 - 0.08, big - 0.3);
      if (d < 0) a = 0;
      else if (d < 0.025) { r *= 0.75; g *= 0.68; b *= 0.55; } // browned torn edge
    }
    const o = i * 4;
    img.data[o] = clamp01(r) * 255; img.data[o + 1] = clamp01(g) * 255; img.data[o + 2] = clamp01(b) * 255;
    img.data[o + 3] = a * 255;
  }
  ctx.putImageData(img, 0, 0);
  // kumiko lattice drawn over each quadrant (3 x 4 panes)
  ctx.strokeStyle = 'rgba(46,34,24,1)';
  for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
    const ox = qx * H, oy = qy * H;
    ctx.lineWidth = 5;
    for (let k = 1; k < 3; k++) { ctx.beginPath(); ctx.moveTo(ox + (k * H) / 3, oy); ctx.lineTo(ox + (k * H) / 3, oy + H); ctx.stroke(); }
    for (let k = 1; k < 4; k++) { ctx.beginPath(); ctx.moveTo(ox, oy + (k * H) / 4); ctx.lineTo(ox + H, oy + (k * H) / 4); ctx.stroke(); }
    ctx.lineWidth = 8;
    ctx.strokeRect(ox + 4, oy + 4, H - 8, H - 8);
  }
  const tex = toTexture(c, true, false);
  return tex;
}

/** Ofuda atlas: 8 talisman strips in top half (each u 1/8, v .5-1), bottom-left quarter: plain shide
 *  paper (u 0-.5, v 0-.5), bottom-right: gakuzuka plaque (u .5-1, v 0-.5). */
export function ofudaTexture() {
  const S = 512;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d');
  const rnd = mulberry32(81);
  const n = fbmTile(S, 8, 5, 82);
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x, t = n[i];
    const o = i * 4;
    const aged = smooth(0.5, 0.9, t);
    img.data[o] = (0.86 - aged * 0.2) * 255;
    img.data[o + 1] = (0.82 - aged * 0.24) * 255;
    img.data[o + 2] = (0.7 - aged * 0.3) * 255;
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const texts = ['急急如律令', '封鎮護', '天照皇大神', '奉拝守護', '鎮魂封印', '黒鉄神社', '悪霊退散', '御守護符'];
  const W = S / 8;
  for (let k = 0; k < 8; k++) {
    const ox = k * W, top = 0, h = S / 2;
    // border
    ctx.strokeStyle = 'rgba(60,20,15,0.85)'; ctx.lineWidth = 2;
    ctx.strokeRect(ox + 5, top + 8, W - 10, h - 16);
    // red seal
    ctx.fillStyle = 'rgba(165,30,25,0.85)';
    const sy = top + h * (0.55 + rnd() * 0.25);
    ctx.fillRect(ox + W * 0.25, sy, W * 0.5, W * 0.5);
    ctx.fillStyle = 'rgba(230,200,180,0.8)';
    ctx.fillRect(ox + W * 0.33, sy + W * 0.08, W * 0.34, W * 0.34);
    const txt = texts[k];
    const cell = Math.min(W * 0.72, (h * 0.55) / txt.length);
    drawKanjiColumn(ctx, txt, ox + W / 2, top + 22, cell, 'rgba(18,14,12,0.92)', rnd);
  }
  // plaque (bottom-right quarter): black lacquer board, gold frame, white/gold characters
  const px0 = S / 2, py0 = S / 2, P = S / 2;
  ctx.fillStyle = '#16110e'; ctx.fillRect(px0, py0, P, P);
  ctx.strokeStyle = '#8a6a2a'; ctx.lineWidth = 10; ctx.strokeRect(px0 + 8, py0 + 8, P - 16, P - 16);
  ctx.strokeStyle = '#4d3a18'; ctx.lineWidth = 3; ctx.strokeRect(px0 + 22, py0 + 22, P - 44, P - 44);
  drawKanjiColumn(ctx, '黒鉄', px0 + P * 0.5, py0 + 30, (P - 60) / 2, '#cfb87a', rnd, true);
  // wear on plaque
  const n2 = fbmTile(256, 8, 4, 83);
  const pimg = ctx.getImageData(px0, py0, P, P);
  for (let i = 0; i < P * P; i++) {
    const wv = smooth(0.55, 0.85, n2[i]);
    pimg.data[i * 4] *= 1 - wv * 0.4; pimg.data[i * 4 + 1] *= 1 - wv * 0.45; pimg.data[i * 4 + 2] *= 1 - wv * 0.5;
  }
  ctx.putImageData(pimg, px0, py0);
  return toTexture(c, true, false);
}

/** Twisted straw rope; U along the rope length (one twist period = 1/4 texture). */
export function ropeTexture() {
  const S = 256;
  const f = fbmTile(S, 64, 2, 91, 0.5, 0.15, 1);
  const n = fbmTile(S, 6, 3, 92);
  const height = new Float32Array(S * S);
  const map = pixelCanvas(S, (x, y, i, px) => {
    const ph = (x / S) * 8 + (y / S) * 2; // diagonal plies
    const ply = Math.abs(((ph % 1) + 1) % 1 - 0.5) * 2; // 0 at groove
    const body = Math.sqrt(1 - Math.pow(1 - ply, 2));
    const v = 0.45 + body * 0.4 + (f[i] - 0.5) * 0.35;
    height[i] = body + f[i] * 0.2;
    const dirt = n[i] * 0.4;
    px[0] = clamp01((0.62 * v) * (1 - dirt)) * 255;
    px[1] = clamp01((0.52 * v) * (1 - dirt)) * 255;
    px[2] = clamp01((0.3 * v) * (1 - dirt * 1.1)) * 255;
  });
  return { map: toTexture(map, true), normalMap: toTexture(normalFromHeight(height, S, 4), false) };
}

export function ironTexture() {
  const S = 256;
  const n1 = fbmTile(S, 6, 5, 101), n2 = fbmTile(S, 32, 2, 102);
  const rough = new Uint8ClampedArray(S * S);
  const map = pixelCanvas(S, (x, y, i, px) => {
    const rust = smooth(0.35, 0.65, n1[i] * 0.7 + n2[i] * 0.3);
    const r = mix(0.12, 0.42 + n2[i] * 0.1, rust), g = mix(0.11, 0.2, rust), b = mix(0.1, 0.09, rust);
    rough[i] = (0.55 + rust * 0.4) * 255;
    px[0] = r * 255; px[1] = g * 255; px[2] = b * 255;
  });
  const rC = pixelCanvas(S, (x, y, i, px) => { px[0] = px[1] = px[2] = rough[i]; });
  return { map: toTexture(map, true), roughnessMap: toTexture(rC, false) };
}

export function bronzeTexture() {
  const S = 256;
  const n1 = fbmTile(S, 5, 5, 111), n2 = fbmTile(S, 20, 3, 112);
  const map = pixelCanvas(S, (x, y, i, px) => {
    const pat = smooth(0.5, 0.75, n1[i] * 0.7 + n2[i] * 0.3);
    px[0] = clamp01(mix(0.62, 0.25, pat)) * 255;
    px[1] = clamp01(mix(0.46, 0.4, pat)) * 255;
    px[2] = clamp01(mix(0.22, 0.3, pat)) * 255;
  });
  return { map: toTexture(map, true) };
}

export function clothTexture() {
  const S = 256;
  const n1 = fbmTile(S, 5, 5, 121), n2 = fbmTile(S, 30, 2, 122);
  const height = new Float32Array(S * S);
  const map = pixelCanvas(S, (x, y, i, px) => {
    const weave = (Math.sin(x * 1.6) * Math.sin(y * 1.6)) * 0.5 + 0.5;
    const fade = smooth(0.4, 0.8, n1[i]);
    const dirt = smooth(0.6, 0.9, n2[i] * 0.4 + n1[i] * 0.6);
    let r = mix(0.5, 0.56, fade) - weave * 0.05, g = mix(0.08, 0.2, fade) - weave * 0.02, b = mix(0.07, 0.16, fade);
    r *= 1 - dirt * 0.45; g *= 1 - dirt * 0.3; b *= 1 - dirt * 0.25;
    height[i] = weave;
    px[0] = clamp01(r) * 255; px[1] = clamp01(g) * 255; px[2] = clamp01(b) * 255;
  });
  return { map: toTexture(map, true), normalMap: toTexture(normalFromHeight(height, S, 1.5), false) };
}

export function glowTexture() {
  const S = 128;
  const n = fbmTile(S, 4, 3, 131);
  const c = pixelCanvas(S, (x, y, i, px) => {
    const v = y / S;
    const g = Math.pow(Math.sin(Math.PI * v), 0.7) * (0.75 + n[i] * 0.25);
    px[0] = clamp01(g) * 255; px[1] = clamp01(g * 0.9) * 255; px[2] = clamp01(g * 0.75) * 255;
  });
  return toTexture(c, true);
}

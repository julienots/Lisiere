// Procedural canvas textures for vegetation (generated once, cached).
import * as THREE from 'three';
import { mulberry32 } from './Noise.js';

const cache = new Map();
function make(key, w, h, draw, { srgb = true, repeat = true } = {}) {
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  cache.set(key, t);
  return t;
}

// cedar bark: vertical fibrous strips, reddish brown, dark grooves
export function barkTexture() {
  return make('bark', 256, 512, (g, w, h) => {
    const r = mulberry32(5);
    g.fillStyle = '#3a2418'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 260; i++) {
      const x = r() * w, wd = 2 + r() * 7, l = 60 + r() * 300, y = r() * h;
      const v = 40 + r() * 50;
      g.fillStyle = `rgb(${v + 30},${v * 0.62 + 10},${v * 0.45})`;
      g.globalAlpha = 0.35 + r() * 0.5;
      g.beginPath();
      g.moveTo(x, y);
      g.bezierCurveTo(x + (r() - 0.5) * 8, y + l * 0.3, x + (r() - 0.5) * 8, y + l * 0.6, x + (r() - 0.5) * 6, y + l);
      g.lineWidth = wd; g.strokeStyle = g.fillStyle; g.stroke();
      // wrap vertically
      g.save(); g.translate(0, -h); g.stroke(); g.restore();
    }
    g.globalAlpha = 1;
    for (let i = 0; i < 40; i++) {
      const x = r() * w;
      g.strokeStyle = 'rgba(10,6,4,0.7)'; g.lineWidth = 1 + r() * 2.5;
      g.beginPath(); g.moveTo(x, 0);
      for (let y = 0; y <= h; y += 32) g.lineTo(x + Math.sin(y * 0.03 + i) * 3 + (r() - 0.5) * 3, y);
      g.stroke();
    }
    // lichen flecks
    for (let i = 0; i < 120; i++) {
      g.fillStyle = `rgba(${90 + r() * 40},${100 + r() * 40},${80 + r() * 30},${0.15 + r() * 0.25})`;
      g.beginPath(); g.arc(r() * w, r() * h, 1 + r() * 4, 0, 6.3); g.fill();
    }
  });
}

// cedar foliage spray: layered needle clusters on transparent background (alpha tested)
export function foliageTexture() {
  return make('foliage', 512, 512, (g, w, h) => {
    const r = mulberry32(9);
    g.clearRect(0, 0, w, h);
    for (let k = 0; k < 900; k++) {
      const y = Math.pow(r(), 0.8) * h;
      const spread = (y / h) * w * 0.5 + 10;
      const x = w / 2 + (r() - 0.5) * 2 * spread;
      const len = 10 + r() * 26, ang = Math.PI / 2 + (r() - 0.5) * 2.2;
      const v = 20 + r() * 40;
      g.strokeStyle = `rgb(${v * 0.5},${v + 20},${v * 0.55})`;
      g.lineWidth = 1.5 + r() * 2.5;
      g.beginPath(); g.moveTo(x, y);
      g.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len); g.stroke();
    }
  }, { repeat: false });
}

export function fernTexture() {
  return make('fern', 256, 256, (g, w, h) => {
    const r = mulberry32(12);
    g.clearRect(0, 0, w, h);
    g.translate(w / 2, h);
    g.strokeStyle = '#1d2e12'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(10, -h * 0.5, 0, -h * 0.98); g.stroke();
    for (let i = 0; i < 26; i++) {
      const t = i / 26, y = -t * h * 0.95, x = Math.sin(t * 1.5) * 8 * t;
      const L = (1 - t) * 70 + 8;
      for (const s of [-1, 1]) {
        const v = 35 + r() * 30;
        g.fillStyle = `rgb(${v * 0.55},${v + 15},${v * 0.4})`;
        g.beginPath(); g.moveTo(x, y);
        g.quadraticCurveTo(x + s * L * 0.6, y - 10 - L * 0.15, x + s * L, y - L * 0.35);
        g.quadraticCurveTo(x + s * L * 0.5, y + 2, x, y + 4);
        g.fill();
      }
    }
  }, { repeat: false });
}

export function grassTexture() {
  return make('grass', 256, 256, (g, w, h) => {
    const r = mulberry32(21);
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < 46; i++) {
      const x0 = w * 0.5 + (r() - 0.5) * w * 0.5, bend = (r() - 0.5) * w * 0.7;
      const top = h * (0.05 + r() * 0.3);
      const v = 50 + r() * 50;
      g.strokeStyle = `rgb(${v + 30},${v + 22},${v * 0.55})`;
      g.lineWidth = 2 + r() * 3;
      g.beginPath(); g.moveTo(x0, h); g.quadraticCurveTo(x0 + bend * 0.2, h * 0.5, x0 + bend, top); g.stroke();
      if (r() < 0.35) { // susuki plume
        g.fillStyle = `rgba(${170 + r() * 40},${155 + r() * 30},${130 + r() * 30},0.9)`;
        for (let k = 0; k < 14; k++) {
          g.beginPath();
          g.ellipse(x0 + bend + (r() - 0.5) * 10, top + k * 3, 2 + r() * 2, 5, bend * 0.004, 0, 6.3);
          g.fill();
        }
      }
    }
  }, { repeat: false });
}

export function bambooLeafTexture() {
  return make('bambooleaf', 256, 256, (g, w, h) => {
    const r = mulberry32(31);
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < 70; i++) {
      const x = r() * w, y = r() * h, a = r() * 6.28, L = 18 + r() * 26;
      const v = 40 + r() * 40;
      g.fillStyle = `rgb(${v * 0.7},${v + 30},${v * 0.45})`;
      g.save(); g.translate(x, y); g.rotate(a);
      g.beginPath(); g.ellipse(0, 0, L, 3 + r() * 2.5, 0, 0, 6.3); g.fill(); g.restore();
    }
  }, { repeat: false });
}

export function leafLitterTexture() {
  return make('litter', 256, 256, (g, w, h) => {
    const r = mulberry32(44);
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < 90; i++) {
      const x = r() * w, y = r() * h, a = r() * 6.28;
      const c = [[120, 50, 20], [150, 90, 30], [90, 40, 20], [160, 120, 60]][Math.floor(r() * 4)];
      g.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},0.95)`;
      g.save(); g.translate(x, y); g.rotate(a);
      g.beginPath(); g.ellipse(0, 0, 5 + r() * 5, 3 + r() * 3, 0, 0, 6.3); g.fill(); g.restore();
    }
  }, { repeat: false });
}

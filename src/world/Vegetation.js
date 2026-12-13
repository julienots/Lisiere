// Instanced vegetation: Japanese cedars (sugi), bamboo grove, ferns, susuki grass (hiding zones), rocks, fallen logs.
// Everything is chunked so the camera frustum and distance culling skip whole blocks of instances.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32, fbm, smoothstep } from './Noise.js';
import { barkTexture, foliageTexture, fernTexture, grassTexture, bambooLeafTexture } from './Textures.js';
import { MAP_HALF, PLAY_RADIUS, TORO, HOUSES, SHRINE, TORII, WELL, START, GRASS_ZONES, BAMBOO, RIDGE, pathField, streamField, grassAt } from './Layout.js';

const CHUNK = 40;
export const windUniforms = { uTime: { value: 0 }, uWind: { value: 0.5 }, uPlayer: { value: new THREE.Vector3(0, -999, 0) } };

// injects wind sway into a material; heightScale = height at which sway is full (geometry units, before instancing)
function addWind(mat, { heightScale = 1, amount = 0.15, freq = 1.0, push = 0 } = {}) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    Object.assign(sh.uniforms, windUniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
uniform float uTime; uniform float uWind; uniform vec3 uPlayer;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
{
  vec3 ip = vec3(0.0);
  #ifdef USE_INSTANCING
  ip = instanceMatrix[3].xyz;
  #endif
  float hk = clamp(position.y / ${heightScale.toFixed(3)}, 0.0, 1.0); hk *= hk;
  float ph = ip.x * 0.21 + ip.z * 0.17;
  float gust = 0.6 + 0.4 * sin(uTime * 0.37 + ip.x * 0.02);
  float s = (sin(uTime * ${(1.7 * freq).toFixed(3)} + ph) * 0.7 + sin(uTime * ${(3.9 * freq).toFixed(3)} + ph * 2.3) * 0.3) * uWind * gust;
  transformed.x += s * ${amount.toFixed(3)} * hk;
  transformed.z += s * ${(amount * 0.6).toFixed(3)} * hk * cos(ph);
  ${push > 0 ? `
  vec2 d = ip.xz - uPlayer.xz; float dl = length(d);
  float pk = smoothstep(${push.toFixed(2)}, 0.0, dl) * hk;
  #ifdef USE_INSTANCING
  vec2 dl2 = (inverse(mat3(instanceMatrix)) * vec3(d.x, 0.0, d.y)).xz;
  #else
  vec2 dl2 = d;
  #endif
  transformed.xz += normalize(dl2 + 1e-4) * pk * 0.45;
  transformed.y -= pk * 0.25;` : ''}
}`);
  };
  mat.customProgramCacheKey = () => 'wind' + heightScale + amount + push;
}

class Chunked {
  constructor(geometry, material, name, { castShadow = false, maxDist = 95 } = {}) {
    this.geometry = geometry; this.material = material; this.name = name;
    this.buckets = new Map(); this.meshes = []; this.maxDist = maxDist; this.castShadow = castShadow;
  }
  add(matrix) {
    const x = matrix.elements[12], z = matrix.elements[14];
    const key = Math.floor((x + MAP_HALF) / CHUNK) + ',' + Math.floor((z + MAP_HALF) / CHUNK);
    if (!this.buckets.has(key)) this.buckets.set(key, []);
    this.buckets.get(key).push(matrix.clone());
  }
  build(parent) {
    for (const [, list] of this.buckets) {
      const m = new THREE.InstancedMesh(this.geometry, this.material, list.length);
      list.forEach((mx, i) => m.setMatrixAt(i, mx));
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
      m.castShadow = this.castShadow; m.receiveShadow = false;
      m.name = this.name;
      parent.add(m);
      this.meshes.push(m);
    }
    return this;
  }
  cull(cam, fogRange) {
    const maxD = Math.min(this.maxDist, fogRange);
    for (const m of this.meshes) {
      const c = m.boundingSphere.center;
      const d = Math.hypot(c.x - cam.x, c.z - cam.z) - m.boundingSphere.radius;
      m.visible = d < maxD;
    }
  }
  // thin out small clutter on weak GPUs: instances were placed in random order, so a prefix is an even subset
  thin(k) { for (const m of this.meshes) m.count = Math.max(1, Math.round(m.instanceMatrix.count * k)); }
  get count() { let n = 0; for (const [, l] of this.buckets) n += l.length; return n; }
}

// ------------------------------------------------------------ geometries

function cedarTrunkGeometry() {
  // few rings, packed toward the base where the root flare needs them (the upper trunk is a plain taper)
  const H = 1, seg = 9, rings = 6;
  const g = new THREE.CylinderGeometry(0.62, 1, H, seg, rings, true);
  g.translate(0, H / 2, 0);
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const y0 = p.getY(i), y = Math.pow(y0, 2.2);
    const taper = (1 - y * 0.38) / (1 - y0 * 0.38);   // keep the straight taper after moving the ring
    p.setX(i, p.getX(i) * taper); p.setZ(i, p.getZ(i) * taper); p.setY(i, y);
    uv.setY(i, y);
    const a = Math.atan2(p.getZ(i), p.getX(i));
    // root flare: buttresses at the base
    const flare = 1 + Math.pow(1 - Math.min(y / 0.06, 1), 2.2) * (0.8 + 0.5 * Math.max(0, Math.sin(a * 4.0)));
    const groove = 1 + 0.03 * Math.sin(a * 13.0 + y * 4);
    p.setX(i, p.getX(i) * flare * groove);
    p.setZ(i, p.getZ(i) * flare * groove);
  }
  g.computeVertexNormals();
  // dead lower branch stubs (sugi forests keep their dry lower branches)
  const stubs = [];
  const r = mulberry32(77);
  for (let k = 0; k < 5; k++) {
    const s = new THREE.CylinderGeometry(0.006, 0.02, 0.09 + r() * 0.08, 4, 1, true);
    s.translate(0, 0.06, 0);
    s.rotateZ(-Math.PI / 2 + 0.5 + r() * 0.5);
    s.rotateY(r() * Math.PI * 2);
    s.translate(0, 0.18 + k * 0.07 + r() * 0.03, 0);
    stubs.push(s);
  }
  // uv for stubs is meaningless but bark texture hides it
  return mergeGeometries([g, ...stubs.map(s => { s.deleteAttribute('uv'); s.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(s.attributes.position.count * 2), 2)); return s; })]);
}

function cedarCanopyGeometry() {
  // stacked drooping cone skirts with jagged alpha-tested needle sprays; unit height, apex at y=1
  const parts = [];
  const r = mulberry32(3);
  const layers = 7;
  for (let i = 0; i < layers; i++) {
    const t = i / (layers - 1);
    const y = 0.05 + t * 0.85;
    const rad = (1 - t) * 0.34 + 0.05;
    const h = 0.16 + (1 - t) * 0.06;
    const c = new THREE.ConeGeometry(rad, h, 9, 1, true);
    c.translate(0, y, 0);
    c.rotateY(r() * 6.28);
    const p = c.attributes.position;
    for (let k = 0; k < p.count; k++) {
      const a = Math.atan2(p.getZ(k), p.getX(k));
      const j = 1 + 0.18 * Math.sin(a * 5 + i * 2.1) + 0.1 * Math.sin(a * 11 + i);
      p.setX(k, p.getX(k) * j); p.setZ(k, p.getZ(k) * j);
    }
    parts.push(c);
  }
  const g = mergeGeometries(parts);
  g.computeVertexNormals();
  return g;
}

function bambooGeometry() {
  const g = new THREE.CylinderGeometry(0.035, 0.05, 1, 6, 14, false);
  g.translate(0, 0.5, 0);
  const p = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const node = Math.abs(((y * 14) % 1) - 0.5) < 0.04 ? 1.18 : 1;
    p.setX(i, p.getX(i) * node); p.setZ(i, p.getZ(i) * node);
    // slight arching culm
    p.setX(i, p.getX(i) + y * y * 0.06);
    uv.setY(i, y * 14);
  }
  g.computeVertexNormals();
  return g;
}

function crossedCards(w, h, n = 3, tilt = 0) {
  const parts = [];
  for (let i = 0; i < n; i++) {
    const q = new THREE.PlaneGeometry(w, h, 1, 3);
    q.translate(0, h / 2, 0);
    if (tilt) q.rotateX(tilt);
    q.rotateY((i / n) * Math.PI);
    parts.push(q);
  }
  return mergeGeometries(parts);
}

function fernGeometry() {
  // fronds radiating from the center, arching outward
  const parts = [];
  for (let i = 0; i < 7; i++) {
    const q = new THREE.PlaneGeometry(0.5, 1.0, 1, 4);
    q.translate(0, 0.5, 0);
    const p = q.attributes.position;
    for (let k = 0; k < p.count; k++) {
      const y = p.getY(k);
      p.setZ(k, p.getZ(k) + y * y * 0.55);
      p.setY(k, y * (1 - y * 0.35));
    }
    q.rotateY((i / 7) * Math.PI * 2 + i * 0.3);
    parts.push(q);
  }
  const g = mergeGeometries(parts);
  g.computeVertexNormals();
  return g;
}

function rockGeometry(seed) {
  const g = new THREE.IcosahedronGeometry(1, 2);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = fbm(v.x * 1.3 + seed, v.y * 1.3 + v.z * 0.7, 4, seed) * 0.45 + fbm(v.x * 4 + seed, v.z * 4 - v.y, 2, seed + 3) * 0.12;
    v.multiplyScalar(1 + n);
    v.y *= 0.62;
    if (v.y < -0.15) v.y = -0.15 + (v.y + 0.15) * 0.3;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

// moss on upward-facing surfaces, in world space (works with instancing)
function addMoss(mat, amount = 0.6, color = new THREE.Color(0.05, 0.09, 0.025)) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    sh.uniforms.uMossColor = { value: color };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vUp; varying vec3 vWP;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
{ vec3 wn = normalize(mat3(modelMatrix) * objectNormal);
  #ifdef USE_INSTANCING
  wn = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
  vWP = (modelMatrix * instanceMatrix * vec4(transformed,1.0)).xyz;
  #else
  vWP = (modelMatrix * vec4(transformed,1.0)).xyz;
  #endif
  vUp = wn.y; }`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vUp; varying vec3 vWP; uniform vec3 uMossColor;
float mh(vec3 p){ return fract(sin(dot(floor(p), vec3(12.9898,78.233,37.719)))*43758.5453); }
float mn(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
 return mix(mix(mix(mh(i),mh(i+vec3(1,0,0)),f.x),mix(mh(i+vec3(0,1,0)),mh(i+vec3(1,1,0)),f.x),f.y),
            mix(mix(mh(i+vec3(0,0,1)),mh(i+vec3(1,0,1)),f.x),mix(mh(i+vec3(0,1,1)),mh(i+vec3(1,1,1)),f.x),f.y),f.z); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{ float n = mn(vWP*2.3)*0.6 + mn(vWP*7.1)*0.4;
  float m = smoothstep(0.25, 0.75, vUp + (n-0.5)*0.9) * ${amount.toFixed(2)};
  diffuseColor.rgb = mix(diffuseColor.rgb * (0.7 + 0.5*n), uMossColor * (0.7+0.6*n), m); }`);
  };
}

// ------------------------------------------------------------ scatter

export class Vegetation {
  constructor(terrain, colliders) {
    this.group = new THREE.Group();
    this.group.name = 'vegetation';
    this.terrain = terrain;
    this.colliders = colliders;
    this.sets = [];
    this.trees = [];       // {x, z, r} for AI line-of-sight checks
    this._build();
  }

  _blocked(x, z, clearPath = 2.2) {
    if (Math.hypot(x, z) > MAP_HALF - 4) return true;
    if (pathField(x, z) < clearPath) return true;
    if (streamField(x, z) < 1.4) return true;
    for (const t of TORO) if (Math.hypot(x - t.x, z - t.z) < 7) return true;
    for (const h of HOUSES) if (Math.hypot(x - h.x, z - h.z) < 9) return true;
    if (Math.hypot(x - SHRINE.x, z - SHRINE.z) < 20) return true;
    if (Math.hypot(x - TORII.x, z - TORII.z) < 7) return true;
    if (Math.hypot(x - WELL.x, z - WELL.z) < 6) return true;
    if (Math.hypot(x - START.x, z - START.z) < 10) return true;
    return false;
  }

  _build() {
    const T = this.terrain;
    const r = mulberry32(2024);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), e = new THREE.Euler();

    // --- cedars
    const barkMat = new THREE.MeshStandardMaterial({ map: barkTexture(), roughness: 0.95, metalness: 0, color: 0x9a8a80 });
    barkMat.map.repeat.set(2, 6);
    addMoss(barkMat, 0.35);
    const foliageMat = new THREE.MeshStandardMaterial({ map: foliageTexture(), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.9, color: 0x6f8a6a });
    addWind(foliageMat, { heightScale: 1, amount: 0.035, freq: 0.6 });
    const trunks = new Chunked(cedarTrunkGeometry(), barkMat, 'cedar_trunk', { maxDist: 105 });
    const crowns = new Chunked(cedarCanopyGeometry(), foliageMat, 'cedar_crown', { maxDist: 110 });

    const tryTree = (x, z) => {
      if (this._blocked(x, z, 2.6)) return false;
      if (Math.hypot(x - BAMBOO.x, z - BAMBOO.z) < BAMBOO.r * 0.85) return false;
      if (grassAt(x, z) > 0.1) return false;
      for (const t of this.trees) if ((t.x - x) ** 2 + (t.z - z) ** 2 < 9) return false;
      const y = T.heightAt(x, z);
      const rad = 0.32 + r() * 0.32;
      const H = 17 + r() * 13;
      // trunk: unit geometry scaled (radius in x/z, height in y)
      q.setFromEuler(e.set((r() - 0.5) * 0.04, r() * 6.28, (r() - 0.5) * 0.04));
      m4.compose(p.set(x, y - 0.25, z), q, s.set(rad, H, rad));
      trunks.add(m4);
      const crownBase = H * (0.42 + r() * 0.14);
      const crownH = H - crownBase + 2.5;
      q.setFromEuler(e.set(0, r() * 6.28, 0));
      m4.compose(p.set(x, y + crownBase, z), q, s.set(crownH * (0.75 + r() * 0.25), crownH, crownH * (0.75 + r() * 0.25)));
      crowns.add(m4);
      this.trees.push({ x, z, r: rad + 0.08 });
      this.colliders.add(x, z, rad + 0.12, 'tree');
      return true;
    };
    // density field: denser in the deep forest, thinner near the village and the paths
    for (let i = 0; i < 9000 && this.trees.length < 820; i++) {
      const x = (r() * 2 - 1) * (MAP_HALF - 6), z = (r() * 2 - 1) * (MAP_HALF - 6);
      const village = smoothstep(55, 95, z) * smoothstep(-60, 0, x) * smoothstep(60, 0, x);
      const dens = 0.55 + fbm(x / 30, z / 30, 2, 8) * 0.8 - village * 0.75 - smoothstep(RIDGE.r, 0, Math.hypot(x - RIDGE.x, z - RIDGE.z)) * 0.45;
      if (r() > dens) continue;
      tryTree(x, z);
    }
    trunks.build(this.group); crowns.build(this.group);
    this.sets.push(trunks, crowns);

    // --- bamboo grove
    const bambooMat = new THREE.MeshStandardMaterial({ color: 0x4f6b38, roughness: 0.55 });
    bambooMat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vNodeY;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvNodeY = uv.y;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vNodeY;')
        .replace('#include <color_fragment>', `#include <color_fragment>
{ float f = fract(vNodeY); float ring = smoothstep(0.06,0.0,abs(f-0.5));
  diffuseColor.rgb *= mix(0.8 + 0.35*f, 0.45, ring);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.38,0.36,0.22), smoothstep(0.7,1.0,sin(vNodeY*0.7)*0.5+0.5)*0.35); }`);
    };
    addWind(bambooMat, { heightScale: 1, amount: 0.04, freq: 0.8 });
    const bambooLeafMat = new THREE.MeshStandardMaterial({ map: bambooLeafTexture(), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.8, color: 0x8aa070 });
    addWind(bambooLeafMat, { heightScale: 1, amount: 0.5, freq: 1.2 });
    const culms = new Chunked(bambooGeometry(), bambooMat, 'bamboo', { maxDist: 90 });
    const bleaves = new Chunked(crossedCards(1, 1, 3), bambooLeafMat, 'bamboo_leaves', { maxDist: 80 });
    let nb = 0;
    for (let i = 0; i < 4000 && nb < 650; i++) {
      const a = r() * 6.28, d = Math.sqrt(r()) * BAMBOO.r;
      const x = BAMBOO.x + Math.cos(a) * d, z = BAMBOO.z + Math.sin(a) * d;
      if (this._blocked(x, z, 1.6)) continue;
      // clumps
      const clump = fbm(x / 5, z / 5, 2, 66);
      if (clump < -0.05) continue;
      const y = T.heightAt(x, z);
      const H = 9 + r() * 6;
      q.setFromEuler(e.set((r() - 0.5) * 0.12, r() * 6.28, (r() - 0.5) * 0.12));
      m4.compose(p.set(x, y - 0.1, z), q, s.set(1, H, 1));
      culms.add(m4);
      for (let k = 0; k < 3; k++) {
        const lh = H * (0.55 + k * 0.15);
        q.setFromEuler(e.set(0, r() * 6.28, 0));
        const ls = 2.2 + r() * 1.5;
        m4.compose(p.set(x + (r() - 0.5) * 0.6 + lh * lh * 0.0006, y + lh, z + (r() - 0.5) * 0.6), q, s.set(ls, ls * 0.8, ls));
        bleaves.add(m4);
      }
      this.colliders.add(x, z, 0.12, 'bamboo');
      nb++;
    }
    culms.build(this.group); bleaves.build(this.group);
    this.sets.push(culms, bleaves);

    // --- ferns (forest floor)
    const fernMat = new THREE.MeshStandardMaterial({ map: fernTexture(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.85, color: 0x7d9468 });
    addWind(fernMat, { heightScale: 0.9, amount: 0.12, freq: 1.3, push: 1.1 });
    const ferns = new Chunked(fernGeometry(), fernMat, 'fern', { maxDist: 48 });
    let nf = 0;
    for (let i = 0; i < 20000 && nf < 3200; i++) {
      const x = (r() * 2 - 1) * PLAY_RADIUS, z = (r() * 2 - 1) * PLAY_RADIUS;
      if (this._blocked(x, z, 0.9)) continue;
      if (fbm(x / 12, z / 12, 2, 90) < 0.0) continue;
      const y = T.heightAt(x, z);
      const sc = 0.6 + r() * 0.9;
      const n = T.normalAt(x, z);
      q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * 6.28));
      m4.compose(p.set(x, y - 0.05, z), q, s.set(sc, sc * (0.8 + r() * 0.4), sc));
      ferns.add(m4);
      nf++;
    }
    ferns.build(this.group);
    this.sets.push(ferns);

    // --- susuki grass in hiding zones (dense, tall: hides a crouched player)
    const grassMat = new THREE.MeshStandardMaterial({ map: grassTexture(), alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.9, color: 0xb0a080 });
    addWind(grassMat, { heightScale: 1.3, amount: 0.28, freq: 1.1, push: 0.9 });
    const grass = new Chunked(crossedCards(1.3, 1.45, 3), grassMat, 'susuki', { maxDist: 60 });
    for (const z0 of GRASS_ZONES) {
      const n = Math.floor(z0.r * z0.r * 1.6);
      for (let i = 0; i < n; i++) {
        const a = r() * 6.28, d = Math.sqrt(r()) * z0.r;
        const x = z0.x + Math.cos(a) * d, z = z0.z + Math.sin(a) * d;
        if (pathField(x, z) < 0.3 || streamField(x, z) < 0.5) continue;
        const y = T.heightAt(x, z);
        const sc = (0.75 + r() * 0.5) * (0.65 + 0.35 * (1 - d / z0.r));
        q.setFromEuler(e.set((r() - 0.5) * 0.15, r() * 6.28, (r() - 0.5) * 0.15));
        m4.compose(p.set(x, y - 0.05, z), q, s.set(sc, sc, sc));
        grass.add(m4);
      }
    }
    // a few scattered tufts everywhere so the zones do not read as islands
    for (let i = 0; i < 900; i++) {
      const x = (r() * 2 - 1) * PLAY_RADIUS, z = (r() * 2 - 1) * PLAY_RADIUS;
      if (this._blocked(x, z, 0.4)) continue;
      const y = T.heightAt(x, z);
      const sc = 0.35 + r() * 0.35;
      q.setFromEuler(e.set(0, r() * 6.28, 0));
      m4.compose(p.set(x, y - 0.04, z), q, s.set(sc, sc, sc));
      grass.add(m4);
    }
    grass.build(this.group);
    this.sets.push(grass);

    // --- rocks (mossy); big ones collide
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x6f6d66, roughness: 0.9, flatShading: false });
    addMoss(rockMat, 0.75);
    const rockGeos = [rockGeometry(1), rockGeometry(7), rockGeometry(13)];
    const rockSets = rockGeos.map((g, i) => new Chunked(g, rockMat, 'rock' + i, { maxDist: 90 }));
    for (let i = 0; i < 1400; i++) {
      const ridge = i < 260;
      let x, z;
      if (ridge) { const a = r() * 6.28, d = Math.sqrt(r()) * RIDGE.r; x = RIDGE.x + Math.cos(a) * d; z = RIDGE.z + Math.sin(a) * d; }
      else { x = (r() * 2 - 1) * (MAP_HALF - 4); z = (r() * 2 - 1) * (MAP_HALF - 4); }
      if (this._blocked(x, z, 1.2) && Math.hypot(x, z) < MAP_HALF - 6) continue;
      const big = r() < (ridge ? 0.5 : 0.12);
      const sc = big ? 0.8 + r() * 1.6 : 0.12 + r() * 0.35;
      if (!big && i > 1100) continue;
      const y = T.heightAt(x, z);
      q.setFromEuler(e.set((r() - 0.5) * 0.4, r() * 6.28, (r() - 0.5) * 0.4));
      m4.compose(p.set(x, y - sc * 0.15, z), q, s.set(sc * (0.8 + r() * 0.5), sc, sc * (0.8 + r() * 0.5)));
      rockSets[i % 3].add(m4);
      if (big && sc > 0.9) { this.colliders.add(x, z, sc * 0.95, 'rock'); this.trees.push({ x, z, r: sc * 0.9 }); }
    }
    for (const rs of rockSets) { rs.build(this.group); this.sets.push(rs); }

    // --- fallen cedar logs (mossy), colliders along their length
    const logGeo = new THREE.CylinderGeometry(0.32, 0.4, 1, 9, 6, false);
    logGeo.rotateZ(Math.PI / 2);
    const logMat = new THREE.MeshStandardMaterial({ map: barkTexture(), color: 0x6a5a50, roughness: 0.95 });
    addMoss(logMat, 0.9);
    const logs = new Chunked(logGeo, logMat, 'log', { maxDist: 85 });
    for (let i = 0, n = 0; i < 400 && n < 45; i++) {
      const x = (r() * 2 - 1) * 95, z = (r() * 2 - 1) * 95;
      if (this._blocked(x, z, 3)) continue;
      const L = 5 + r() * 7, yaw = r() * 6.28;
      const cx = Math.cos(yaw), cz = -Math.sin(yaw);
      let ok = true;
      for (let k = -L / 2; k <= L / 2; k += 1) if (this._blocked(x + cx * k, z + cz * k, 2.2)) ok = false;
      if (!ok) continue;
      const y = (T.heightAt(x - cx * L / 2, z - cz * L / 2) + T.heightAt(x + cx * L / 2, z + cz * L / 2)) / 2;
      q.setFromEuler(e.set(0, yaw, (r() - 0.5) * 0.1));
      const rr = 0.8 + r() * 0.5;
      m4.compose(p.set(x, y + 0.18 * rr, z), q, s.set(L, rr, rr));
      logs.add(m4);
      for (let k = -L / 2 + 0.4; k <= L / 2 - 0.4; k += 0.7) this.colliders.add(x + cx * k, z + cz * k, 0.38 * rr, 'log');
      n++;
    }
    logs.build(this.group);
    this.sets.push(logs);
  }

  // fogRange: distance past which the fog has fully swallowed everything (set from the fog density each frame)
  update(dt, camPos, playerPos, fogRange = 999) {
    windUniforms.uTime.value += dt;
    windUniforms.uPlayer.value.copy(playerPos);
    for (const s of this.sets) s.cull(camPos, fogRange);
  }

  setDetail(low) {
    for (const s of this.sets) if (/fern|susuki|rock|log/.test(s.name)) s.thin(low ? 0.55 : 1);
  }

  stats() { return this.sets.map(s => `${s.name}:${s.count}`).join(' '); }
}

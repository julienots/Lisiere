// Heightfield terrain: analytic generation, exact triangle-interpolated height queries (identical to the rendered mesh),
// procedural ground shader (forest floor, moss, packed-earth paths, stone, wet mud) and the stream water ribbon.
import * as THREE from 'three';
import { fbm, ridged, smoothstep, clamp, lerp } from './Noise.js';
import { MAP_HALF, FLATS, PATHS, STREAM, RIDGE, BAMBOO, distToPolyline, pathField, streamField } from './Layout.js';

const RES = 1.6;                                   // meters per grid cell
const N = Math.round((MAP_HALF * 2) / RES);        // cells per side
const NV = N + 1;

function baseHeight(x, z) {
  let h = fbm(x / 80, z / 80, 4, 11) * 9 + fbm(x / 24, z / 24, 3, 23) * 1.6;
  const r = Math.hypot(x, z);
  h += smoothstep(92, 128, r) * 16 + smoothstep(110, 130, r) * 10;          // natural bowl edge
  const dr = Math.hypot(x - RIDGE.x, z - RIDGE.z);
  h += smoothstep(RIDGE.r + 10, 0, dr) * (3.5 + ridged(x / 14, z / 14, 3, 5) * 5);
  h -= smoothstep(BAMBOO.r + 10, 0, Math.hypot(x - BAMBOO.x, z - BAMBOO.z)) * 2.0; // grove sits in a hollow
  return h;
}
function smoothHeight(x, z) {
  // low-frequency version used under paths so they do not climb every bump
  let h = fbm(x / 80, z / 80, 3, 11) * 9;
  const r = Math.hypot(x, z);
  h += smoothstep(92, 128, r) * 16 + smoothstep(110, 130, r) * 10;
  const dr = Math.hypot(x - RIDGE.x, z - RIDGE.z);
  h += smoothstep(RIDGE.r + 10, 0, dr) * 5.5;
  h -= smoothstep(BAMBOO.r + 10, 0, Math.hypot(x - BAMBOO.x, z - BAMBOO.z)) * 2.0;
  return h;
}

const flatTargets = FLATS.map(f => ({ ...f, h: smoothHeight(f.x, f.z) + (f.lift || 0) }));

function finalHeight(x, z) {
  let h = baseHeight(x, z);
  // paths: blend toward the smooth height, slightly sunken, with soft shoulders
  const pd = pathField(x, z);
  const pk = smoothstep(2.2, -0.2, pd);
  if (pk > 0) h = lerp(h, smoothHeight(x, z) - 0.12, pk * 0.9);
  // stream channel
  const sd = streamField(x, z);
  const sk = smoothstep(2.6, -0.6, sd);
  if (sk > 0) h -= sk * 1.15;
  // flattened places (shrine platform, tōrō, houses)
  for (const f of flatTargets) {
    const d = Math.hypot(x - f.x, z - f.z);
    const k = smoothstep(f.r + f.b, f.r, d);
    if (k > 0) h = lerp(h, f.h, k);
  }
  return h;
}

export class Terrain {
  constructor() {
    this.res = RES; this.n = N; this.half = MAP_HALF;
    this.heights = new Float32Array(NV * NV);
    for (let j = 0; j < NV; j++) for (let i = 0; i < NV; i++) {
      const x = -MAP_HALF + i * RES, z = -MAP_HALF + j * RES;
      this.heights[j * NV + i] = finalHeight(x, z);
    }
    this.splat = this._bakeSplat();
    this.mesh = this._buildMesh();
    this.water = this._buildWater();
  }

  // exact height of the rendered triangle under (x, z)
  heightAt(x, z) {
    let fx = (x + MAP_HALF) / RES, fz = (z + MAP_HALF) / RES;
    fx = clamp(fx, 0, N - 1e-4); fz = clamp(fz, 0, N - 1e-4);
    const i = Math.floor(fx), j = Math.floor(fz);
    const u = fx - i, v = fz - j;
    const H = this.heights;
    const h00 = H[j * NV + i], h10 = H[j * NV + i + 1], h01 = H[(j + 1) * NV + i], h11 = H[(j + 1) * NV + i + 1];
    // triangulation: (00,01,10) and (01,11,10), diagonal from 01 to 10
    if (u + v <= 1) return h00 + (h10 - h00) * u + (h01 - h00) * v;
    return h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
  }

  normalAt(x, z, out = new THREE.Vector3()) {
    const e = 0.35;
    const hl = this.heightAt(x - e, z), hr = this.heightAt(x + e, z);
    const hd = this.heightAt(x, z - e), hu = this.heightAt(x, z + e);
    return out.set(hl - hr, 2 * e, hd - hu).normalize();
  }

  // surface tag used by footsteps and the creature's foot sink
  surfaceAt(x, z) {
    if (streamField(x, z) < 0.3) return 'water';
    if (pathField(x, z) < 0.2) return 'dirt';
    const s = this.sampleSplat(x, z);
    if (s.a > 0.55) return 'stone';
    if (s.b > 0.5) return 'mud';
    if (s.g > 0.5) return 'moss';
    return 'leaves';
  }

  sampleSplat(x, z) {
    const S = this.splatSize;
    const u = clamp((x + MAP_HALF) / (2 * MAP_HALF), 0, 1) * (S - 1);
    const v = clamp((z + MAP_HALF) / (2 * MAP_HALF), 0, 1) * (S - 1);
    const i = Math.round(u), j = Math.round(v);
    const o = (j * S + i) * 4, d = this.splatData;
    return { r: d[o] / 255, g: d[o + 1] / 255, b: d[o + 2] / 255, a: d[o + 3] / 255 };
  }

  _bakeSplat() {
    const S = 512; this.splatSize = S;
    const data = new Uint8Array(S * S * 4);
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const x = -MAP_HALF + (i / (S - 1)) * 2 * MAP_HALF, z = -MAP_HALF + (j / (S - 1)) * 2 * MAP_HALF;
      const pd = pathField(x, z);
      const path = smoothstep(0.9, -0.5, pd + fbm(x * 0.6, z * 0.6, 2, 3) * 0.6);
      const sd = streamField(x, z);
      const wet = smoothstep(3.5, 0.0, sd + fbm(x * 0.3, z * 0.3, 2, 9) * 1.5);
      const moss = clamp(smoothstep(-0.1, 0.45, fbm(x / 9, z / 9, 3, 41)) * (1 - path) + wet * 0.3, 0, 1);
      const dr = Math.hypot(x - RIDGE.x, z - RIDGE.z);
      const rock = clamp(smoothstep(RIDGE.r + 4, RIDGE.r - 10, dr) * smoothstep(-0.2, 0.35, fbm(x / 6, z / 6, 3, 77)) + smoothstep(118, 128, Math.hypot(x, z)) * 0.6, 0, 1) * (1 - path);
      const o = (j * S + i) * 4;
      data[o] = path * 255; data[o + 1] = moss * 255; data[o + 2] = wet * 255; data[o + 3] = rock * 255;
    }
    this.splatData = data;
    const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.generateMipmaps = true;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  }

  _buildMesh() {
    const pos = new Float32Array(NV * NV * 3);
    const nor = new Float32Array(NV * NV * 3);
    const n = new THREE.Vector3();
    for (let j = 0; j < NV; j++) for (let i = 0; i < NV; i++) {
      const k = j * NV + i;
      const x = -MAP_HALF + i * RES, z = -MAP_HALF + j * RES;
      pos[k * 3] = x; pos[k * 3 + 1] = this.heights[k]; pos[k * 3 + 2] = z;
      const hl = this.heights[j * NV + Math.max(i - 1, 0)], hr = this.heights[j * NV + Math.min(i + 1, N)];
      const hd = this.heights[Math.max(j - 1, 0) * NV + i], hu = this.heights[Math.min(j + 1, N) * NV + i];
      n.set(hl - hr, 2 * RES, hd - hu).normalize();
      nor[k * 3] = n.x; nor[k * 3 + 1] = n.y; nor[k * 3 + 2] = n.z;
    }
    const idx = new Uint32Array(N * N * 6);
    let p = 0;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const a = j * NV + i, b = a + 1, c = a + NV, d = c + 1;
      // (00, 01, 10) and (01, 11, 10) with counter-clockwise winding seen from above
      idx[p++] = a; idx[p++] = c; idx[p++] = b;
      idx[p++] = c; idx[p++] = d; idx[p++] = b;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();

    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0 });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uSplat = { value: this.splat };
      sh.uniforms.uHalf = { value: MAP_HALF };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed,1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vWPos;
uniform sampler2D uSplat;
uniform float uHalf;
float h21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.0-2.0*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),u.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),u.x), u.y); }
float fb(vec2 p){ float s=0.0,a=0.5; for(int i=0;i<4;i++){ s+=a*vn(p); p*=2.07; a*=0.5;} return s; }
vec4 gSplat; float gH;
`)
        .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec2 uv = (vWPos.xz + uHalf) / (2.0*uHalf);
  gSplat = texture2D(uSplat, uv);
  vec2 p = vWPos.xz;
  float n1 = fb(p*0.9), n2 = fb(p*3.7), n3 = vn(p*14.0);
  // forest floor: dark soil with cedar needles and dead leaves
  vec3 soil = mix(vec3(0.060,0.045,0.032), vec3(0.115,0.075,0.045), n1);
  vec3 needles = mix(vec3(0.16,0.085,0.040), vec3(0.24,0.14,0.07), n3);
  vec3 floorC = mix(soil, needles, smoothstep(0.45,0.75,n2)*0.8);
  vec3 moss = mix(vec3(0.030,0.060,0.020), vec3(0.085,0.120,0.035), n2);
  vec3 earth = mix(vec3(0.15,0.115,0.080), vec3(0.22,0.17,0.12), n1*0.7+n3*0.3);
  vec3 rock = mix(vec3(0.14,0.14,0.13), vec3(0.26,0.26,0.24), n2) * (0.75+0.25*n3);
  vec3 mud = vec3(0.045,0.035,0.028);
  vec3 c = floorC;
  c = mix(c, moss, gSplat.g*smoothstep(0.3,0.6,n1+0.2));
  c = mix(c, rock, gSplat.a);
  c = mix(c, mud, gSplat.b*0.85);
  c = mix(c, earth, gSplat.r);
  // pebbles on paths
  float peb = gSplat.r * smoothstep(0.85, 0.91, vn(p*6.0));
  c = mix(c, vec3(0.20,0.195,0.18) * (0.8 + 0.4*n3), peb*0.55);
  diffuseColor.rgb = c;
  gH = n2*0.6 + n3*0.25 + gSplat.a*fb(p*1.3)*1.5 - gSplat.r*0.3 + peb*0.9;
}`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(0.95, 0.35, gSplat.b*gSplat.b) * mix(1.0, 0.8, gSplat.a);`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  float bh = gH * 0.10;
  vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
  vec2 dh = vec2(dFdx(bh), dFdy(bh));
  vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
  float det = dot(dpx, r1);
  vec3 grad = sign(det) * (dh.x * r1 + dh.y * r2);
  normal = normalize(abs(det) * normal - grad);
}`);
    };
    const mesh = new THREE.Mesh(g, mat);
    mesh.receiveShadow = true;
    mesh.name = 'terrain';
    return mesh;
  }

  _buildWater() {
    // ribbon along the stream centerline, sitting 0.32 m above the carved floor
    const pts = [];
    for (let i = 0; i < STREAM.pts.length - 1; i++) {
      const [ax, az] = STREAM.pts[i], [bx, bz] = STREAM.pts[i + 1];
      const segs = Math.ceil(Math.hypot(bx - ax, bz - az) / 2);
      for (let s = 0; s < segs; s++) pts.push([lerp(ax, bx, s / segs), lerp(az, bz, s / segs)]);
    }
    pts.push(STREAM.pts[STREAM.pts.length - 1]);
    // smooth the water level so it never steps up
    const ys = pts.map(([x, z]) => this.heightAt(x, z) + 0.34);
    for (let k = 0; k < 3; k++) for (let i = 1; i < ys.length - 1; i++) ys[i] = (ys[i - 1] + ys[i] * 2 + ys[i + 1]) / 4;
    const W = STREAM.w * 0.5 + 0.9;
    const pos = [], uv = [], idx = [];
    let acc = 0;
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[Math.max(i - 1, 0)], p1 = pts[Math.min(i + 1, pts.length - 1)];
      let tx = p1[0] - p0[0], tz = p1[1] - p0[1];
      const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      const nx = -tz, nz = tx;
      const [x, z] = pts[i];
      if (i > 0) acc += Math.hypot(x - pts[i - 1][0], z - pts[i - 1][1]);
      pos.push(x + nx * W, ys[i], z + nz * W, x - nx * W, ys[i], z - nz * W);
      uv.push(0, acc / 4, 1, acc / 4);
      if (i < pts.length - 1) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: 0x0a1418, roughness: 0.06, metalness: 0.0, transparent: true, opacity: 0.88, depthWrite: false });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = { value: 0 };
      mat.userData.shader = sh;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vUvW;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvUvW = uv;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec2 vUvW; uniform float uTime;
float wh(vec2 p){ return sin(p.x*7.0+uTime*1.3)*0.5+sin(p.y*11.0-uTime*3.1+p.x*3.0)*0.35+sin((p.x+p.y)*17.0-uTime*4.0)*0.15; }`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{ vec2 q = vUvW*vec2(1.0,3.0); float e=0.02; float h0=wh(q);
  vec3 b = vec3((wh(q+vec2(e,0.0))-h0)/e, (wh(q+vec2(0.0,e))-h0)/e, 0.0)*0.025;
  normal = normalize(normal + (viewMatrix*vec4(b.x,0.0,b.y,0.0)).xyz); }`)
        .replace('#include <opaque_fragment>', `float edge = smoothstep(0.0,0.12,vUvW.x)*smoothstep(1.0,0.88,vUvW.x);
diffuseColor.a *= edge;
#include <opaque_fragment>`);
    };
    const mesh = new THREE.Mesh(g, mat);
    mesh.renderOrder = 2;
    mesh.name = 'water';
    return mesh;
  }
}

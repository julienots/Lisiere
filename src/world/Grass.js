// Dense blade grass in three rings of detail around the camera (fine and tight at the feet, coarser and lighter out
// in the fog), each an instanced blade mesh over a square patch set ahead of the camera. Every blade is anchored to
// a world cell, so the patch slides under the grass without moving it. Placement, height, wind, trampling and the
// hand-off between rings are done on the GPU:
// - a density map holds how much grass grows where: tall susuki in the hiding zones, lush banks, short forest floor,
//   bare paths and stones;
// - the terrain heights are read in the shader, so each blade sits on the exact triangle the terrain draws;
// - each blade bends as one circular arc, so it keeps its length when wind or a foot lays it down;
// - the player's recent footprints and the Errant press the blades away; they spring back as the trail fades.
import * as THREE from 'three';
import { MAP_HALF, PLAY_RADIUS, TORO, HOUSES, SHRINE, TORII, WELL, START, BAMBOO, RIDGE, pathField, streamField, grassAt } from './Layout.js';

const MAP_RES = 1;                       // density map: one texel per meter
const TRAIL = 7;                         // footprints remembered for the player
const SLOTS = TRAIL + 3;                 // + the Errant (now and two older positions)

// rings of detail: [spacing (m), outer radius (m), blade segments, blade width factor]. Each ring covers the
// distances from the previous ring's radius to its own; neighbours cross-fade over a band, blade by blade.
// Blades outside the view cone or outside their ring are dropped at the top of the vertex shader, cheaply.
const DETAIL = {
  high: [[0.05, 3.6, 4, 0.8], [0.085, 8.5, 4, 1.0], [0.15, 18, 2, 1.45]],
  medium: [[0.058, 3.3, 3, 0.8], [0.098, 7.5, 3, 1.0], [0.18, 16, 2, 1.55]],
  low: [[0.075, 2.8, 2, 0.85], [0.13, 6.5, 2, 1.05], [0.22, 13, 1, 1.6]],
};

function vnoise(x, z) {
  const h = (i, j) => { const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return s - Math.floor(s); };
  const i = Math.floor(x), j = Math.floor(z);
  let u = x - i, v = z - j; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  return (h(i, j) * (1 - u) + h(i + 1, j) * u) * (1 - v) + (h(i, j + 1) * (1 - u) + h(i + 1, j + 1) * u) * v;
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// a blade strip: SEG rows of two vertices and one tip. position.x = side (-1..1), position.y = t along the blade
function bladeGeometry(seg) {
  const pos = [], idx = [];
  for (let k = 0; k < seg; k++) {
    const t = Math.pow(k / seg, 0.85);
    pos.push(-1, t, 0, 1, t, 0);
  }
  pos.push(0, 1, 0);
  for (let k = 0; k < seg - 1; k++) {
    const a = k * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const a = (seg - 1) * 2;
  idx.push(a, a + 1, seg * 2);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

export class Grass {
  constructor(terrain, qualityName = 'high') {
    this.terrain = terrain;
    this.uniforms = {
      uTime: { value: 0 },
      uHeight: { value: this._heightTexture(terrain) },
      uDensity: { value: this._densityTexture(terrain) },
      uCam: { value: new THREE.Vector2() },
      uView: { value: new THREE.Vector3(1, 0, -1) },      // xy: horizontal forward, z: cos of the half view cone
      uTrailR: { value: 0 },                                 // footprints all lie within this distance of the camera
      uTrail: { value: Array.from({ length: SLOTS }, () => new THREE.Vector4(0, 0, 0, 1)) },
      uWind: { value: new THREE.Vector2(0.8, 0.6).normalize() },
    };
    this.trail = Array.from({ length: TRAIL }, () => ({ x: 0, z: 0, age: 99 }));
    this.errTrail = Array.from({ length: 3 }, () => ({ x: 0, z: 0, age: 99 }));
    this._lastFoot = null;
    this._lastErr = null;
    this.layers = [];
    this.group = new THREE.Group();
    this.setQuality(qualityName);
  }

  setQuality(name) {
    const d = DETAIL[name] || DETAIL.medium;
    if (this.detail === d) return;
    this.detail = d;
    for (const L of this.layers) { this.group.remove(L.mesh); L.mesh.geometry.dispose(); L.mesh.material.dispose(); }
    this.layers = d.map(([spacing, rOut, seg, widthK], i) => {
      const rIn = i ? d[i - 1][1] : 0;
      // the square patch must hold the visible part of the ring: it is set ahead of the camera by half its size
      const half = rOut * 1.02;
      const grid = Math.ceil((half * 2) / spacing);
      // each ring shares every texture, the clock, the wind and the footprints, but has its own grid
      const U = {
        ...this.uniforms,
        uCenter: { value: new THREE.Vector2() },
        uSpacing: { value: spacing }, uGrid: { value: grid }, uSeed: { value: i * 23.17 },
        uRing: { value: new THREE.Vector4(rIn, rOut, i === d.length - 1 ? 1 : 0, widthK) },
      };
      const geo = bladeGeometry(seg);
      geo.instanceCount = grid * grid;
      const mesh = new THREE.Mesh(geo, this._material(U));
      mesh.frustumCulled = false;
      mesh.name = 'grass' + i;
      mesh.renderOrder = i;                 // near ring first: it hides most of what the outer rings would shade
      this.group.add(mesh);
      return { mesh, U, half };
    });
  }

  _heightTexture(T) {
    const nv = T.n + 1;
    const tex = new THREE.DataTexture(T.heights, nv, nv, THREE.RedFormat, THREE.FloatType);
    tex.minFilter = tex.magFilter = THREE.NearestFilter;
    tex.needsUpdate = true;
    return tex;
  }

  // R: density, G: height (0..1 -> 0..2 m), B: dryness, A: unused
  _densityTexture(T) {
    const S = Math.round((MAP_HALF * 2) / MAP_RES);
    const data = new Uint8Array(S * S * 4);
    const near = (x, z, list, r) => list.some(p => Math.hypot(x - p.x, z - p.z) < r);
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        const x = -MAP_HALF + (i + 0.5) * MAP_RES, z = -MAP_HALF + (j + 0.5) * MAP_RES;
        const o = (j * S + i) * 4;
        const n1 = vnoise(x * 0.11, z * 0.11), n2 = vnoise(x * 0.37 + 5, z * 0.37 - 3);
        // short forest floor, patchy
        let dens = smooth(0.2, 0.62, n1 * 0.7 + n2 * 0.3) * 0.4 + 0.6;
        let h = 0.5 + 0.42 * n2 * (0.5 + 0.5 * n1);
        let dry = 0.25 + 0.5 * vnoise(x * 0.05 - 9, z * 0.05 + 2);
        // tall susuki in the hiding zones, so the grass the player hides in really is tall
        const g = grassAt(x, z);
        if (g > 0) {
          const k = smooth(0, 0.35, g);
          dens = dens + (1 - dens) * k;
          h = h + (1.08 + 0.4 * smooth(0.2, 1, g) + 0.12 * n2 - h) * k;
          dry = dry + (0.75 - dry) * k;
        }
        // stream banks: lush and taller, none in the water
        const sf = streamField(x, z);
        if (sf < 3.5) {
          const bank = smooth(0.1, 0.9, sf) * (1 - smooth(1.8, 3.5, sf));
          h = Math.max(h, 0.6 + 0.38 * bank);
          dens = Math.max(dens, 0.9 * bank);
          dry *= 0.5;
          if (sf < 0.15) dens = 0;
        }
        // paths: bare in the middle, trampled short on the edges
        const pf = pathField(x, z);
        if (pf < 1.6) {
          const e = smooth(-0.3, 1.6, pf);
          dens *= e * e;
          h *= 0.45 + 0.55 * e;
        }
        // bamboo floor is mostly dead leaves; the rocky ridge thin and dry
        const bd = Math.hypot(x - BAMBOO.x, z - BAMBOO.z) / BAMBOO.r;
        if (bd < 1) dens *= 0.35 + 0.65 * smooth(0.6, 1, bd);
        const rd = Math.hypot(x - RIDGE.x, z - RIDGE.z) / RIDGE.r;
        if (rd < 1) { dens *= 0.5 + 0.5 * smooth(0.5, 1, rd); dry = Math.max(dry, 0.7); }
        // stone ground, buildings, stone lanterns, the shrine terrace, outside the map
        const sp = T.sampleSplat(x, z);
        dens *= 1 - smooth(0.35, 0.6, sp.a);
        if (near(x, z, HOUSES, 6.2) || near(x, z, TORO, 1.6) || Math.hypot(x - SHRINE.x, z - SHRINE.z) < 17 ||
            Math.hypot(x - WELL.x, z - WELL.z) < 2.2 || Math.hypot(x - TORII.x, z - TORII.z) < 1.2) dens = 0;
        if (Math.hypot(x - START.x, z - START.z) < 3) dens *= 0.4;
        if (Math.hypot(x, z) > PLAY_RADIUS + 18) dens = 0;
        data[o] = Math.round(Math.min(1, Math.max(0, dens)) * 255);
        data[o + 1] = Math.round(Math.min(1, h / 2.0) * 255);
        data[o + 2] = Math.round(Math.min(1, dry) * 255);
        data[o + 3] = 255;
      }
    }
    const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    this.mapSize = S;
    return tex;
  }

  _material(U) {
    const m = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    const N = this.terrain.n, nv = N + 1;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', /* glsl */`#include <common>
uniform float uTime, uSpacing, uGrid, uSeed, uTrailR;
uniform vec2 uCenter, uCam, uWind;
uniform vec3 uView;
uniform vec4 uRing;
uniform sampler2D uHeight, uDensity;
uniform vec4 uTrail[${SLOTS}];
varying vec3 vGCol;
varying float vGT;
float gHash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
// exact height of the terrain triangle under (x, z), same split as Terrain.heightAt
float gGround(vec2 w) {
  vec2 f = clamp((w + ${MAP_HALF.toFixed(1)}) / ${this.terrain.res.toFixed(4)}, vec2(0.0), vec2(${(N - 1e-3).toFixed(4)}));
  ivec2 c = ivec2(floor(f)); vec2 uv = f - vec2(c);
  float h00 = texelFetch(uHeight, c, 0).r, h10 = texelFetch(uHeight, c + ivec2(1, 0), 0).r;
  float h01 = texelFetch(uHeight, c + ivec2(0, 1), 0).r, h11 = texelFetch(uHeight, c + ivec2(1, 1), 0).r;
  if (uv.x + uv.y <= 1.0) return h00 + (h10 - h00) * uv.x + (h01 - h00) * uv.y;
  return h11 + (h01 - h11) * (1.0 - uv.x) + (h10 - h11) * (1.0 - uv.y);
}`)
        .replace('#include <beginnormal_vertex>', /* glsl */`
// ---- which world cell this instance stands on
float gid = float(gl_InstanceID);
vec2 gcell = vec2(mod(gid, uGrid), floor(gid / uGrid)) - uGrid * 0.5;
vec2 wcell = floor(uCenter / uSpacing) + gcell;
vec2 hc = wcell + uSeed;
float h1 = gHash(hc), h2 = gHash(hc + 17.31), h3 = gHash(hc + 41.7), h4 = gHash(hc - 9.13);
vec2 root = (wcell + vec2(h2, h3)) * uSpacing;
// ---- cheap rejection first: outside the view cone, or outside this ring (with a per-blade dithered edge, so
// neighbouring rings hand over gradually: their blade densities add up to one across the band)
vec2 toCam = root - uCam;
float gdist = length(toCam);
float hr = gHash(hc + 5.71);
bool keep = (gdist < 1.3 || dot(toCam, uView.xy) > uView.z * gdist)
  && gdist > uRing.x * (0.86 + 0.28 * hr) && (uRing.z > 0.5 ? gdist < uRing.y : gdist < uRing.y * (0.86 + 0.28 * gHash(hc - 3.3)));
// real grass grows in tufts: pull each blade part way towards its tuft's heart
vec2 tuft = floor(wcell / 5.0);
vec2 tuftC = (tuft + vec2(gHash(tuft * 1.7 + 3.0 + uSeed), gHash(tuft * 1.3 - 7.0 + uSeed))) * 5.0 * uSpacing;
vec4 gmap0 = keep ? texture2D(uDensity, (root + ${MAP_HALF.toFixed(1)}) / ${(MAP_HALF * 2).toFixed(1)}) : vec4(0.0);
root = mix(root, tuftC, 0.38 + 0.12 * smoothstep(0.35, 0.65, gmap0.g));
vec4 gmap = keep ? texture2D(uDensity, (root + ${MAP_HALF.toFixed(1)}) / ${(MAP_HALF * 2).toFixed(1)}) : vec4(0.0);
// the outermost ring thins out and shortens into the fog; its blades widen to keep the cover
float gfade = uRing.z > 0.5 ? 1.0 - smoothstep(0.72, 1.0, gdist / uRing.y) : 1.0;
float lodKeep = uRing.z > 0.5 ? mix(1.0, 0.5, smoothstep(uRing.x, uRing.y, gdist)) : 1.0;
float alive = keep ? step(h1, gmap.r * lodKeep) * step(0.01, gfade) : 0.0;
float tall = smoothstep(0.42, 0.6, gmap.g);
float H = gmap.g * 2.0 * (0.55 + 0.75 * h4) * (0.25 + 0.75 * gfade) * alive;
float plume = tall * step(h4, 0.09);           // a few tall stems carry a susuki seed head
H *= 1.0 + 0.3 * plume;
float W = mix(0.013, 0.025, h2) * mix(1.0, 1.35, tall) * uRing.w / sqrt(lodKeep) * alive;
float yaw = h3 * 6.2832;
vec3 gside = vec3(cos(yaw), 0.0, sin(yaw));
// ---- lean: rest pose + travelling gusts + footprints
float rest = 0.18 + 0.4 * h4 + 0.25 * tall;
vec2 lean = vec2(cos(h1 * 40.0), sin(h1 * 40.0)) * rest;
float gust = sin(dot(root, uWind) * 0.32 - uTime * 1.6) * 0.5 + 0.5;
gust *= 0.65 + 0.35 * sin(dot(root, vec2(-uWind.y, uWind.x)) * 0.19 + uTime * 0.5);
float flex = 0.45 + 0.55 * tall;
lean += uWind * (0.08 + 0.42 * gust * gust) * flex;
lean += uWind * 0.25 * plume * gust;
lean *= 1.0 + 0.6 * plume;
lean += vec2(-uWind.y, uWind.x) * sin(uTime * (3.1 + h2 * 2.0) + h1 * 30.0) * 0.05 * flex;
vec2 press = vec2(0.0);
if (alive > 0.5 && gdist < uTrailR) for (int i = 0; i < ${SLOTS}; i++) {
  vec4 tr = uTrail[i];
  vec2 dv = root - tr.xy;
  float d = length(dv);
  float f = tr.z * (1.0 - smoothstep(tr.w * 0.35, tr.w, d));
  press += (dv / max(d, 1e-3)) * f;
}
float pl = length(press);
H *= 1.0 - 0.42 * clamp(pl, 0.0, 1.0);                 // trodden blades are crushed, so the trail reads in thick grass
if (pl > 0.0) lean = mix(lean, press / pl * 1.45, clamp(pl, 0.0, 1.0));
float phi = clamp(length(lean), 0.0, 1.5);
vec2 gdir = phi > 1e-4 ? lean / max(length(lean), 1e-4) : vec2(1.0, 0.0);
// ---- circular arc of length H, bent by phi towards gdir
float gt = position.y;
float ga = phi * gt;
float horiz = phi > 1e-3 ? H * (1.0 - cos(ga)) / phi : 0.0;
float vert = phi > 1e-3 ? H * sin(ga) / phi : H * gt;
float ground = alive > 0.5 ? gGround(root) : -500.0;
vec3 bladeP = vec3(root.x + gdir.x * horiz, ground - 0.02 + vert, root.y + gdir.y * horiz);
float wprof = pow(1.0 - gt, mix(0.9, 0.55, plume));
bladeP += gside * position.x * W * wprof;
vec3 tang = vec3(gdir.x * sin(ga), cos(ga), gdir.y * sin(ga));
vec3 bn = normalize(cross(gside, tang));
if (dot(bn, cameraPosition - bladeP) < 0.0) bn = -bn;
// a real blade is folded along its midrib: the two halves face slightly apart, so light grades across it
bn = normalize(bn + gside * position.x * 0.55 * (1.0 - gt));
vec3 objectNormal = normalize(mix(bn, vec3(0.0, 1.0, 0.0), 0.62 - 0.3 * tall));
#ifdef USE_TANGENT
vec3 objectTangent = vec3(1.0, 0.0, 0.0);
#endif
// ---- colour: dark roots, olive to straw tips, dry patches
vec3 cRoot = mix(vec3(0.05, 0.043, 0.028), vec3(0.03, 0.03, 0.018), tall);
vec3 cGreen = mix(vec3(0.075, 0.095, 0.035), vec3(0.11, 0.115, 0.045), h2);
vec3 cDry = mix(vec3(0.17, 0.14, 0.075), vec3(0.22, 0.19, 0.11), h4);
float tuftH = gHash(tuft * 0.73 + 11.0);         // whole tufts share a tint: greener or more seared
float dead = step(0.93, gHash(hc + 71.3));                        // a few dead brown blades among the living
vec3 cTip = mix(cGreen, cDry, clamp(gmap.b * 1.2 - 0.15 + (h1 - 0.5) * 0.3 + (tuftH - 0.5) * 0.45 + dead * 0.6, 0.0, 1.0));
cTip *= mix(0.8, 1.12, tuftH) * (1.0 - 0.15 * dead);
vGCol = mix(cRoot, cTip, smoothstep(0.0, 0.85, gt));
vGCol = mix(vGCol, mix(vec3(0.2, 0.18, 0.14), vec3(0.25, 0.22, 0.17), h2), plume * smoothstep(0.55, 0.85, gt));
vGT = gt;`)
        .replace('#include <begin_vertex>', 'vec3 transformed = bladeP;');
      // blades right against the lantern would blow out to white: compress very strong light only
      const lit = THREE.ShaderChunk.lights_lambert_pars_fragment.replace('vec3 irradiance = dotNL * directLight.color;',
        `vec3 dlc = directLight.color / ( 1.0 + dot( directLight.color, vec3( 0.3333 ) ) * 0.35 );
	// thin blades let light through: a blade between the eye and a flame glows at its edges
	float backLit = pow( saturate( dot( geometryViewDir, -directLight.direction ) ), 3.0 ) * vGT;
	vec3 irradiance = ( dotNL + backLit * 0.55 ) * dlc;`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <lights_lambert_pars_fragment>', lit)
        .replace('#include <common>', '#include <common>\nvarying vec3 vGCol;\nvarying float vGT;')
        .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse * vGCol * 1.5, opacity );')
        .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize( vNormal ); vec3 nonPerturbedNormal = normal;');
    };
    m.customProgramCacheKey = () => 'grass-' + SLOTS;     // one program for every ring: only the uniforms differ
    return m;
  }

  // camera: the THREE camera; player / errant: world positions (errant may be null)
  update(dt, camera, playerPos, errantPos) {
    const U = this.uniforms;
    U.uTime.value += dt;
    // patch ahead of the camera so fewer blades sit behind it
    const fwd = camera.getWorldDirection(this._fwd || (this._fwd = new THREE.Vector3()));
    const fl = Math.hypot(fwd.x, fwd.z) || 1;
    const fx = fwd.x / fl, fz = fwd.z / fl;
    for (const L of this.layers) {
      const a = L.half * 0.5;
      L.U.uCenter.value.set(camera.position.x + fx * a, camera.position.z + fz * a);
    }
    U.uCam.value.set(camera.position.x, camera.position.z);
    // horizontal half view cone, widened for blade height and head bob; looking steeply down, keep everything
    const halfH = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5) * camera.aspect) + 0.32;
    const pitch = Math.asin(Math.max(-1, Math.min(1, fwd.y)));
    U.uView.value.set(fx, fz, pitch < -0.95 || halfH >= Math.PI ? -2 : Math.cos(halfH));
    // footprints: drop one every 0.35 m, they age out over ~2.5 s
    this._step(this.trail, playerPos, 0.35, dt, '_lastFoot');
    this._step(this.errTrail, errantPos, 0.5, dt, '_lastErr');
    const T = U.uTrail.value;
    T[0].set(playerPos.x, playerPos.z, 1, 0.78);
    for (let i = 1; i < TRAIL; i++) {
      const f = this.trail[i - 1];
      T[i].set(f.x, f.z, Math.exp(-f.age / 1.1) * 0.95, 0.55);
    }
    if (errantPos) {
      T[TRAIL].set(errantPos.x, errantPos.z, 1, 1.0);
      for (let i = 0; i < 2; i++) { const f = this.errTrail[i]; T[TRAIL + 1 + i].set(f.x, f.z, Math.exp(-f.age / 1.4), 0.85); }
    } else for (let i = 0; i < 3; i++) T[TRAIL + i].z = 0;
    // blades further than every live footprint skip the trampling loop
    let r = 0;
    for (const t of T) if (t.z > 0.01) r = Math.max(r, Math.hypot(t.x - camera.position.x, t.y - camera.position.z) + t.w + 0.2);
    U.uTrailR.value = r;
  }

  _step(trail, pos, every, dt, key) {
    for (const f of trail) f.age += dt;
    if (!pos) return;
    const last = this[key];
    if (!last || Math.hypot(pos.x - last.x, pos.z - last.z) > 3) {          // teleport: forget the old trail
      for (const f of trail) f.age = 99;
      this[key] = { x: pos.x, z: pos.z };
      return;
    }
    if (Math.hypot(pos.x - last.x, pos.z - last.z) >= every) {
      for (let i = trail.length - 1; i > 0; i--) Object.assign(trail[i], trail[i - 1]);
      trail[0].x = last.x; trail[0].z = last.z; trail[0].age = 0;
      last.x = pos.x; last.z = pos.z;
    }
  }
}

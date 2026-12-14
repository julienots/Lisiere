// Aki's hands, seen in first person. The right hand casts the shrine's gifts, the left one grips the lantern pole.
// One rigged hand (25 joints, real scale) is cloned for both sides (the left is mirrored). Every finger joint is
// posed procedurally: poses are blended with critically damped springs, gestures are short keyframed timelines,
// and on top run the living layers: breathing, the step cycle, lag behind the camera when turning, fear tremor.
// The skin is shaded for realism without any texture: wrap lighting with a red terminator and translucency for
// thin parts (subsurface scattering), pores and knuckle wrinkles as bump, nails, palm creases, faint veins.
// Masks are baked per vertex from the bind pose of the skeleton, so they follow the fingers exactly.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

const F4 = ['index-finger', 'middle-finger', 'ring-finger', 'pinky-finger'];
const SEG = ['phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal'];
const FLEX = [1.5, 1.75, 1.2];               // flexion range of each finger joint (rad)
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = t => t * t * (3 - 2 * t);

// pose vector: 4 fingers x 3 joints flexion (0..1), 4 spreads (rad), thumb [opposition, abduction, flex1, flex2]
const P = (f, spread, th) => [...f.flat(), ...spread, ...th];
export const POSES = {
  relaxed: P([[0.16, 0.28, 0.18], [0.22, 0.34, 0.2], [0.28, 0.4, 0.24], [0.34, 0.46, 0.3]], [0.05, 0, -0.05, -0.1], [0.25, 0.05, 0.15, 0.2]),
  grip: P([[0.78, 0.9, 0.55], [0.8, 0.92, 0.56], [0.82, 0.92, 0.58], [0.84, 0.9, 0.6]], [0.02, 0, -0.03, -0.06], [0.75, -0.15, 0.35, 0.45]),
  fist: P([[0.95, 1, 0.8], [0.95, 1, 0.82], [0.95, 1, 0.84], [0.95, 1, 0.85]], [0, 0, 0, 0], [0.9, -0.2, 0.5, 0.6]),
  // 剣印 sword seal: index and middle straight and joined, ring and pinky folded under the thumb
  kenin: P([[0.0, 0.02, 0.0], [0.0, 0.02, 0.0], [0.95, 1, 0.85], [0.95, 1, 0.85]], [-0.06, 0.06, -0.02, -0.04], [1.0, -0.25, 0.55, 0.5]),
  // talisman pinched between index and middle
  pinch: P([[0.1, 0.12, 0.05], [0.12, 0.1, 0.05], [0.9, 1, 0.8], [0.92, 1, 0.82]], [-0.07, 0.07, -0.02, -0.04], [0.9, -0.2, 0.45, 0.4]),
  open: P([[0, 0, 0], [0, 0, 0], [0, 0, 0], [0.02, 0, 0]], [0.22, 0.04, -0.14, -0.3], [-0.1, 0.45, 0, 0]),
  cup: P([[0.3, 0.38, 0.25], [0.32, 0.4, 0.26], [0.34, 0.42, 0.28], [0.36, 0.44, 0.3]], [0.08, 0.02, -0.06, -0.14], [0.15, 0.25, 0.2, 0.2]),
  flat: P([[0.06, 0.1, 0.06], [0.06, 0.1, 0.06], [0.08, 0.12, 0.08], [0.1, 0.14, 0.1]], [-0.02, 0, 0.02, 0.0], [0.2, -0.1, 0.1, 0.1]),
  reach: P([[0.22, 0.3, 0.2], [0.24, 0.3, 0.2], [0.28, 0.34, 0.22], [0.32, 0.38, 0.26]], [0.1, 0.02, -0.07, -0.16], [0.1, 0.3, 0.1, 0.15]),
  claw: P([[0.2, 0.75, 0.6], [0.22, 0.78, 0.62], [0.24, 0.8, 0.64], [0.26, 0.82, 0.66]], [0.18, 0.04, -0.12, -0.26], [0.2, 0.35, 0.4, 0.5]),
};
const NP = POSES.relaxed.length;

// ---------------------------------------------------------------- materials

function skinMaterial(fx) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.52, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uSigil = fx.sigil; sh.uniforms.uSigilMap = fx.sigilMap; sh.uniforms.uVein = fx.vein; sh.uniforms.uTime = fx.time;
    sh.uniforms.uFlame = fx.flame; sh.uniforms.uFill = fx.fill;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec4 aSkA; attribute vec4 aSkB;
varying vec4 vSkA; varying vec4 vSkB; varying vec3 vBind; varying vec3 vBindN;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vSkA = aSkA; vSkB = aSkB; vBind = position; vBindN = normal;`);
    const sss = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
      'vec3 irradiance = dotNL * directLight.color;',
      // the lantern is a hand's breadth away: compress very strong light so the skin does not burn white
      'vec3 dlc = directLight.color / ( 1.0 + dot( directLight.color, vec3( 0.3333 ) ) * 1.3 );\n\tvec3 irradiance = dotNL * dlc;').replace(
      'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
      `{ // skin: light wraps around the terminator, red wraps furthest; thin parts glow when backlit
        float nl = dot( geometryNormal, directLight.direction );
        vec3 wk = vec3( 0.5, 0.24, 0.17 );
        vec3 wrapD = saturate( ( vec3( nl ) + wk ) / ( 1.0 + wk ) );
        reflectedLight.directDiffuse += wrapD * wrapD * dlc * BRDF_Lambert( material.diffuseColor );
        vec3 tl = normalize( directLight.direction + geometryNormal * 0.3 );
        float tr = pow( saturate( dot( geometryViewDir, -tl ) ), 8.0 ) * vSkB.x;
        reflectedLight.directDiffuse += tr * dlc * vec3( 0.95, 0.24, 0.1 ) * 0.05 * material.diffuseColor * 3.0;
      }`).replace(
      'reflectedLight.directSpecular += irradiance * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );',
      // grazing Fresnel under a lamp this close turns every finger edge into neon: cap the lobe, keep the sheen
      'reflectedLight.directSpecular += irradiance * min( BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material ), vec3( 0.12 ) );');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <lights_physical_pars_fragment>', sss)
      .replace('#include <common>', `#include <common>
varying vec4 vSkA; varying vec4 vSkB; varying vec3 vBind; varying vec3 vBindN;
uniform float uSigil, uVein, uTime, uFlame, uFill; uniform sampler2D uSigilMap;
float skH(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float skN(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(skH(i), skH(i + vec3(1,0,0)), f.x), mix(skH(i + vec3(0,1,0)), skH(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(skH(i + vec3(0,0,1)), skH(i + vec3(1,0,1)), f.x), mix(skH(i + vec3(0,1,1)), skH(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// palm creases: distance to three curves in the palm plane (y: wrist->fingers, z: thumb->pinky)
float crease(vec2 q) {
  float heart = abs(q.x - (-0.012 + 0.9 * (q.y - 0.03) * (q.y - 0.03) * 12.0 - 0.006));
  float head = abs(q.x - (0.004 + (q.y - 0.0) * 0.25));
  float lifeD = length((q - vec2(0.032, -0.03)) * vec2(1.0, 1.25)) - 0.036;
  float life = abs(lifeD) + step(0.0, q.y + 0.01) * 1.0;
  float h = min(min(heart + step(q.y, -0.005) * 1.0, head + step(0.05, q.y) + step(q.y, -0.012)), life);
  return 1.0 - smoothstep(0.0006, 0.0022, h);
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
// ---- skin micro relief as a bump: pores, fine crosshatch, knuckle wrinkles, palm creases, nail ridges
float hatch = skN(vBind * vec3(380.0, 90.0, 380.0)) * 0.5 + skN(vBind * vec3(90.0, 380.0, 120.0)) * 0.5;
// fade detail finer than a pixel (it would only sparkle)
float skPx = length(fwidth(vBind));
float poreK = 1.0 - smoothstep(0.00012, 0.0004, skPx), hatchK = 0.0, wrK = 1.0 - smoothstep(0.0005, 0.0012, skPx);
float knk = vSkA.z * vSkA.z * (0.5 + 0.5 * sin(vSkB.z * 2200.0 + skN(vBind * 300.0) * 2.0));
float palmL = vSkB.w * crease(vec2(vBind.y, vBind.z));
float cre = vSkA.w * vSkA.w * (0.5 + 0.5 * sin(vSkB.z * 2600.0));
float ridges = nailM * (0.5 + 0.5 * sin(vBind.z * 5200.0 + vBind.x * 900.0));
float skHgt = (pores * 0.2 * poreK + hatch * 0.18 * hatchK) * (1.0 - nailM) - (knk * 0.8 + cre * 0.8 + ridges * -0.1) * wrK - palmL * 1.2;
skHgt *= 0.00028;
{
  vec3 sx = dFdx( -vViewPosition ), sy = dFdy( -vViewPosition );
  float hx = dFdx( skHgt ), hy = dFdy( skHgt );
  vec3 r1 = cross( sy, normal ), r2 = cross( normal, sx );
  float det = dot( sx, r1 ) * faceDirection;
  vec3 grad = sign( det ) * ( hx * r1 + hy * r2 );
  normal = normalize( abs( det ) * normal - grad );
}`)
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', `
float nailM = vSkA.y;
float pores = skN(vBind * 900.0);
vec3 skBase = vec3(0.5, 0.3, 0.215);                    // pale warm skin (linear)
float skVar = skN(vBind * 60.0);
skBase *= 0.92 + 0.12 * skVar;
skBase = mix(skBase, vec3(0.5, 0.2, 0.16), vSkA.x * 0.55);          // fingertips, knuckles, palm flush
float veinN = 1.0 - abs(skN(vBind * vec3(30.0, 110.0, 30.0)) * 2.0 - 1.0);
float vein = smoothstep(0.86, 0.97, veinN) * vSkB.y * (1.0 - vSkB.x);
skBase = mix(skBase, vec3(0.46, 0.4, 0.42), vein * 0.35);
skBase = mix(skBase, vec3(0.62, 0.42, 0.38), nailM);                   // nail plate
skBase *= 1.0 - (vSkA.z + vSkA.w) * 0.12;
vec4 diffuseColor = vec4( diffuse * skBase, opacity );`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(0.56 + 0.1 * pores, 0.24, nailM);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
// 霊 seal glowing on the back of the hand, veins lit from within while a gift is used
{ vec2 suv = vec2((vBind.z - 0.022) / 0.07 + 0.5, (vBind.y - 0.0) / 0.07 + 0.5);
  float dors = smoothstep(0.2, 0.6, vBindN.x) * vSkB.y;
  vec4 sg = texture2D(uSigilMap, clamp(suv, 0.0, 1.0)) * step(0.0, suv.x) * step(suv.x, 1.0) * step(0.0, suv.y) * step(suv.y, 1.0);
  float pulse = 0.8 + 0.2 * sin(uTime * 7.0);
  totalEmissiveRadiance += vec3(1.0, 0.16, 0.06) * sg.a * dors * uSigil * pulse * 2.2;
  totalEmissiveRadiance += vec3(0.9, 0.12, 0.05) * smoothstep(0.8, 0.98, veinN) * vSkB.y * uVein * pulse * 0.9;
  // soft bounce of the lantern's paper glow (a large warm source the point light alone does not render)
  totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.6, 0.36) * uFill * (0.55 + 0.45 * normal.y) * 0.32;
  // blue fox-fire light from the palm
  float palmUp = smoothstep(0.0, -0.8, vBindN.x);
  totalEmissiveRadiance += vec3(0.12, 0.35, 1.0) * uFlame * (0.05 + palmUp * 0.25) * (0.5 + 0.5 * vSkB.x);
}`);
  };
  m.customProgramCacheKey = () => 'aki-skin';
  return m;
}

function sigilTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.translate(64, 64);
  g.strokeStyle = '#fff'; g.fillStyle = '#fff';
  g.lineWidth = 3; g.beginPath(); g.arc(0, 0, 54, 0, Math.PI * 2); g.stroke();
  g.lineWidth = 1.5; g.beginPath(); g.arc(0, 0, 46, 0, Math.PI * 2); g.stroke();
  for (let i = 0; i < 12; i++) { g.save(); g.rotate(i * Math.PI / 6); g.fillRect(-1.5, -54, 3, 8); g.restore(); }
  g.font = '600 56px Mincho, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('霊', 0, 3);
  const t = new THREE.CanvasTexture(c); t.needsUpdate = true;
  return t;
}

function sleeveMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vSlv; varying float vIn;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSlv = uv; vIn = position.z;');
    // the lantern hangs a few centimetres from the sleeve: compress its light hard or the dark cloth burns to beige
    const lit = THREE.ShaderChunk.lights_physical_pars_fragment.replace('vec3 irradiance = dotNL * directLight.color;',
      'vec3 irradiance = dotNL * directLight.color / ( 1.0 + dot( directLight.color, vec3( 0.3333 ) ) * 3.0 );');
    sh.fragmentShader = sh.fragmentShader.replace('#include <lights_physical_pars_fragment>', lit).replace('#include <common>', `#include <common>
varying vec2 vSlv; varying float vIn;
float slH(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }`)
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', `
// indigo kasuri cloth: woven threads, faint asanoha-like lozenge pattern, a pale under-collar at the cuff
vec2 q = vSlv * vec2(120.0, 160.0);
float weave = 0.5 + 0.5 * sin(q.x * 3.14159) * sin(q.y * 3.14159);
vec2 l = abs(fract(vSlv * vec2(16.0, 11.0)) - 0.5);
float loz = smoothstep(0.03, 0.0, abs(l.x + l.y - 0.4)) * 0.3;
vec3 cloth = mix(vec3(0.018, 0.026, 0.06), vec3(0.03, 0.045, 0.095), weave * 0.6 + slH(floor(q)) * 0.25);
cloth = mix(cloth, vec3(0.11, 0.12, 0.16), loz);
float cuff = smoothstep(0.035, 0.02, vSlv.y);                        // juban under-sleeve showing at the opening
cloth = mix(cloth, vec3(0.42, 0.36, 0.33), cuff * (gl_FrontFacing ? 1.0 : 0.15));
if (!gl_FrontFacing) cloth *= 0.3;                                  // inside of the sleeve stays in shadow
cloth *= 1.0 - 0.6 * smoothstep(0.7, 1.0, vSlv.y);                    // the elbow end falls off into the dark
vec4 diffuseColor = vec4( diffuse * cloth, opacity );`);
  };
  m.customProgramCacheKey = () => 'aki-sleeve';
  return m;
}

// wide kimono sleeve around the forearm: from the cuff at the wrist back towards the elbow (+Y in hand space),
// sagging towards the ground (+Z in hand space is down once the arm is placed), with cloth folds
function sleeveGeometry() {
  const seg = 28, rings = 10, len = 0.25;
  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= rings; j++) {
    const t = j / rings;
    const y = 0.035 + t * len;
    const r0 = 0.037 + 0.03 * Math.pow(t, 0.8);
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const fold = 1 + 0.07 * Math.sin(a * 7 + t * 3) * (0.3 + t) + 0.04 * Math.sin(a * 13 - t * 5);
      let x = Math.cos(a) * r0 * fold, z = Math.sin(a) * r0 * fold * 1.1;
      if (z > 0) z *= 1 + 1.1 * t * t;                    // the wide sleeve hangs below the arm
      pos.push(x + 0.02, y, z + 0.012);
      uv.push(i / seg, t);
    }
  }
  for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
    const a = j * (seg + 1) + i, b = a + seg + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------- skin masks baked from the bind pose

function bakeSkin(mesh) {
  const g = mesh.geometry, sk = mesh.skeleton;
  const pos = g.attributes.position, nrm = g.attributes.normal, si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
  const names = sk.bones.map(b => b.name);
  const inv = sk.boneInverses;
  const bindW = inv.map(m => m.clone().invert());
  const jp = (n) => new THREE.Vector3().setFromMatrixPosition(bindW[names.indexOf(n)]);
  const A = new Float32Array(pos.count * 4), B = new Float32Array(pos.count * 4);
  const p = new THREE.Vector3(), L = new THREE.Vector3(), nn = new THREE.Vector3();
  const local = (bn, out) => out.copy(p).applyMatrix4(mesh.bindMatrix).applyMatrix4(inv[names.indexOf(bn)]);
  for (let v = 0; v < pos.count; v++) {
    p.fromBufferAttribute(pos, v); nn.fromBufferAttribute(nrm, v);
    let best = 0, bw = -1;
    for (let k = 0; k < 4; k++) { const w = sw.getComponent(v, k); if (w > bw) { bw = w; best = si.getComponent(v, k); } }
    const bone = names[best];
    const finger = bone.startsWith('thumb') ? 'thumb' : F4.find(f => bone.startsWith(f));
    let red = 0, nail = 0, knuckle = 0, crease = 0, thin = 0.25, dorsal = nn.x > 0.15 ? 1 : 0, axial = 0, palm = 0;
    if (finger) {
      thin = 1;
      const distal = finger + '-phalanx-distal', tip = finger + '-tip';
      if (bone === distal || bone === tip) {
        local(distal, L);
        const len = jp(distal).distanceTo(jp(tip));
        const t = -L.z / len, r = Math.hypot(L.x, L.y) || 1e-4;
        nail = THREE.MathUtils.smoothstep(t, 0.3, 0.5) * (1 - THREE.MathUtils.smoothstep(t, 1.02, 1.12)) *
          THREE.MathUtils.smoothstep(L.y / r, 0.45, 0.7) * (1 - THREE.MathUtils.smoothstep(Math.abs(L.x) / r, 0.62, 0.8));
        red = Math.max(red, THREE.MathUtils.smoothstep(t, 0.4, 1.0) * 0.8);
      }
      // joints of this finger: wrinkles on the back, creases on the palm side
      const joints = finger === 'thumb' ? ['thumb-phalanx-proximal', 'thumb-phalanx-distal'] : SEG.map(s => finger + '-' + s);
      let nearest = 1e9;
      for (let k = 0; k < joints.length; k++) {
        local(joints[k], L);
        const w = k === 0 && finger !== 'thumb' ? 0.011 : 0.0075;
        const m = Math.exp(-((L.z / w) ** 2));
        if (Math.abs(L.z) < Math.abs(nearest)) nearest = L.z;
        const r = Math.hypot(L.x, L.y) || 1e-4;
        knuckle = Math.max(knuckle, m * THREE.MathUtils.smoothstep(L.y / r, 0.1, 0.6));
        crease = Math.max(crease, m * THREE.MathUtils.smoothstep(-L.y / r, 0.1, 0.6));
        red = Math.max(red, m * 0.45 * (L.y > 0 ? 1 : 0.6));
      }
      axial = nearest;
      if (finger === 'thumb') thin = 0.85;
    } else {
      // palm and back of the hand
      palm = THREE.MathUtils.smoothstep(-nn.x, 0.35, 0.7) * THREE.MathUtils.smoothstep(-p.y, -0.045, -0.02);
      red = palm * 0.35;
      thin = 0.25 + 0.3 * THREE.MathUtils.smoothstep(Math.abs(p.z - 0.02), 0.025, 0.045);
    }
    A.set([red, nail, knuckle, crease], v * 4);
    B.set([thin, dorsal, axial, palm], v * 4);
  }
  g.setAttribute('aSkA', new THREE.BufferAttribute(A, 4));
  g.setAttribute('aSkB', new THREE.BufferAttribute(B, 4));
}

// ---------------------------------------------------------------- one hand

class Hand {
  constructor(src, mat, sleeveMat, mirror) {
    this.root = new THREE.Group();          // forearm frame: wrist at the origin
    const scene = cloneSkinned(src);
    this.mesh = null; this.bones = {};
    scene.traverse(o => {
      if (o.isSkinnedMesh) this.mesh = o;
      if (o.isBone) this.bones[o.name] = o;
    });
    const b = this.bones;
    // rebuild the finger chains (the source rig is flat, every joint parented to the armature)
    const chain = (list) => { for (let i = 1; i < list.length; i++) b[list[i - 1]].attach(b[list[i]]); };
    for (const f of F4) { b.wrist.attach(b[f + '-metacarpal']); chain([f + '-metacarpal', ...SEG.map(s => f + '-' + s), f + '-tip']); }
    b.wrist.attach(b['thumb-metacarpal']); chain(['thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip']);
    for (const k in b) b[k].userData.q0 = b[k].quaternion.clone();
    this.mesh.material = mat;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 11;
    // the wrist joint sits at the origin of the forearm frame
    const w = new THREE.Vector3(); b.wrist.getWorldPosition(w);
    scene.position.sub(w);
    this.inner = new THREE.Group();
    this.inner.add(scene);
    if (mirror) this.inner.scale.x = -1;
    this.root.add(this.inner);
    this.sleeve = new THREE.Mesh(sleeveGeometry(), sleeveMat);
    this.sleeve.position.sub(w).add(new THREE.Vector3(0, 0, 0));
    this.sleeve.renderOrder = 11; this.sleeve.frustumCulled = false;
    this.inner.add(this.sleeve);
    // pose state: value + velocity per component (critically damped spring)
    this.pose = POSES.relaxed.slice(); this.poseV = new Array(NP).fill(0); this.poseT = POSES.relaxed.slice();
    this.pos = new THREE.Vector3(); this.posV = new THREE.Vector3(); this.posT = new THREE.Vector3();
    this.rot = new THREE.Vector3(); this.rotV = new THREE.Vector3(); this.rotT = new THREE.Vector3();
    this.k = 14;                             // spring stiffness (rad/s)
    this._q = new THREE.Quaternion(); this._ax = new THREE.Vector3(); this._e = new THREE.Euler();
  }

  setPose(name, mix = 1, other = 'relaxed') {
    const a = POSES[name], b = POSES[other];
    for (let i = 0; i < NP; i++) this.poseT[i] = b[i] + (a[i] - b[i]) * mix;
  }

  _spring(x, v, t, k, dt) {
    // exact critically damped step
    const e = Math.exp(-k * dt), d = x - t, c = v + k * d;
    return [t + (d + c * dt) * e, (v - k * c * dt) * e];
  }

  step(dt, k = this.k) {
    for (let i = 0; i < NP; i++) { const r = this._spring(this.pose[i], this.poseV[i], this.poseT[i], k * 1.2, dt); this.pose[i] = r[0]; this.poseV[i] = r[1]; }
    for (const c of ['x', 'y', 'z']) {
      let r = this._spring(this.pos[c], this.posV[c], this.posT[c], k, dt); this.pos[c] = r[0]; this.posV[c] = r[1];
      r = this._spring(this.rot[c], this.rotV[c], this.rotT[c], k, dt); this.rot[c] = r[0]; this.rotV[c] = r[1];
    }
    this.applyPose();
  }

  applyPose() {
    const b = this.bones, p = this.pose, q = this._q, ax = this._ax;
    for (let f = 0; f < 4; f++) {
      for (let j = 0; j < 3; j++) {
        const bone = b[F4[f] + '-' + SEG[j]];
        bone.quaternion.copy(bone.userData.q0);
        bone.quaternion.multiply(q.setFromAxisAngle(ax.set(1, 0, 0), -p[f * 3 + j] * FLEX[j]));
        if (j === 0) bone.quaternion.multiply(q.setFromAxisAngle(ax.set(0, 1, 0), p[12 + f]));
      }
    }
    const tm = b['thumb-metacarpal'];
    tm.quaternion.copy(tm.userData.q0).multiply(q.setFromAxisAngle(ax.set(1, 0, 0), -p[16] * 0.75)).multiply(q.setFromAxisAngle(ax.set(0, 1, 0), p[17]));
    const t1 = b['thumb-phalanx-proximal'], t2 = b['thumb-phalanx-distal'];
    t1.quaternion.copy(t1.userData.q0).multiply(q.setFromAxisAngle(ax.set(1, 0, 0), -p[18] * 1.1));
    t2.quaternion.copy(t2.userData.q0).multiply(q.setFromAxisAngle(ax.set(1, 0, 0), -p[19] * 1.3));
  }

  // world position of a fingertip / joint
  tip(name, out) { return this.bones[name].getWorldPosition(out); }
}

// ---------------------------------------------------------------- both hands + gestures

// Base orientation for the right hand in camera space: fingers forward (-Z), palm facing left (-X),
// thumb up (+Y). Hand model axes: fingers -Y, palm -X, thumb -Z.
const BASE = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
  new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, -1, 0)));

// right hand placements: position in camera space, extra rotation (euler XYZ, camera space), pose
const PLACE = {
  idle: { p: [0.2, -0.2, -0.31], r: [0.25, 0.35, 0.6], pose: 'relaxed' },
  sprint: { p: [0.23, -0.26, -0.3], r: [-0.15, 0.3, 0.9], pose: 'fist' },
  crouch: { p: [0.19, -0.19, -0.3], r: [0.3, 0.38, 0.65], pose: 'relaxed' },
  sight: { p: [0.11, -0.075, -0.26], r: [1.3, 0.3, 0.2], pose: 'kenin' },
  aim: { p: [0.18, -0.15, -0.3], r: [0.15, 0.3, 0.4], pose: 'pinch' },
  windup: { p: [0.28, -0.06, -0.24], r: [0.9, 0.6, 0.3], pose: 'pinch' },
  release: { p: [0.13, -0.14, -0.44], r: [0.05, 0.05, 0.6], pose: 'open' },
  slamUp: { p: [0.18, -0.05, -0.3], r: [0.9, 0.2, 0.3], pose: 'pinch' },
  slamDown: { p: [0.12, -0.33, -0.42], r: [-0.6, 0.15, 1.57], pose: 'open' },
  cup: { p: [0.11, -0.14, -0.29], r: [0.25, 0.25, -1.45], pose: 'cup' },
  toss: { p: [0.1, -0.07, -0.48], r: [0.5, 0.15, -1.2], pose: 'open' },
  mouth: { p: [0.08, -0.135, -0.21], r: [1.3, 1.0, 0.9], pose: 'flat' },
  reach: { p: [0.12, -0.15, -0.42], r: [0.1, 0.15, 0.9], pose: 'reach' },
  pickup: { p: [0.12, -0.34, -0.5], r: [-0.7, 0.2, 1.2], pose: 'claw' },
  shield: { p: [0.16, -0.07, -0.27], r: [1.2, 0.0, -1.5], pose: 'claw' },
  hidden: { p: [0.3, -0.62, -0.25], r: [-1.2, 0.3, -0.3], pose: 'relaxed' },
};

// gesture timelines: [time (s), placement, stiffness]; events fire once at their time
const GESTURES = {
  ofuda: { keys: [[0, 'aim', 18], [0.12, 'windup', 22], [0.26, 'release', 34], [0.5, 'release', 12], [0.75, null, 10]], events: { 0.29: 'release', 0.02: 'draw' }, len: 0.8 },
  kekkai: { keys: [[0, 'slamUp', 16], [0.28, 'slamDown', 32], [0.62, 'slamDown', 10], [0.9, null, 9]], events: { 0.02: 'draw', 0.36: 'slam' }, len: 0.95 },
  kitsunebi: { keys: [[0, 'cup', 12], [0.72, 'cup', 10], [0.82, 'toss', 28], [1.05, 'toss', 10], [1.3, null, 9]], events: { 0.05: 'summon', 0.84: 'toss' }, len: 1.3 },
  pickup: { keys: [[0, 'pickup', 11], [0.45, 'pickup', 9], [0.8, null, 9]], events: {}, len: 0.8 },
};

export class Hands {
  static async load(url) {
    const g = await new GLTFLoader().loadAsync(url);
    return g.scene;
  }

  constructor(src, camera, player) {
    this.camera = camera; this.player = player;
    this.fx = { sigil: { value: 0 }, sigilMap: { value: sigilTexture() }, vein: { value: 0 }, time: { value: 0 }, flame: { value: 0 }, fill: { value: 1 } };
    this.skin = skinMaterial(this.fx);
    const sleeve = sleeveMaterial();
    // bake the masks on the source geometry once (both clones share it)
    let srcMesh = null; src.traverse(o => { if (o.isSkinnedMesh) srcMesh = o; });
    src.updateMatrixWorld(true);
    bakeSkin(srcMesh);
    this.right = new Hand(src, this.skin, sleeve, false);
    // the left hand: no seal glow, and a little darker (it sits right under the lantern)
    const fxL = { sigil: { value: 0 }, sigilMap: this.fx.sigilMap, vein: { value: 0 }, time: this.fx.time, flame: { value: 0 }, fill: this.fx.fill };
    this.skinL = skinMaterial(fxL); this.skinL.color.setScalar(0.32);
    this.left = new Hand(src, this.skinL, sleeve, true);
    camera.add(this.right.root);
    // the left hand grips the lantern pole a third of the way down from its tip
    player.lanternHolder.add(this.left.root);
    this._setupLeft();
    this.state = 'idle';
    this.gesture = null;               // { name, t, fired:Set, cb }
    this.lag = new THREE.Vector2(); this.lagV = new THREE.Vector2();
    this._lastYaw = player.yaw; this._lastPitch = player.pitch;
    this.prop = null;                  // object held between the fingers (talisman)
    this._tmp = new THREE.Vector3(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler();
    this.visible = true;
    this.PLACE = PLACE; this.debugPlace = null;
    const r = PLACE.hidden; this.right.pos.set(...r.p); this.right.rot.set(...r.r);
  }

  _setupLeft() {
    const L = this.left, holder = this.player.lanternHolder;
    // pole direction in holder space (see Player: the stick runs from the pivot down-left towards the viewer)
    const d = new THREE.Vector3(-0.55, -0.5, 0.45).normalize();
    const s = 1 / holder.scale.x;
    L.root.scale.setScalar(s);
    L.pose = POSES.grip.slice(); L.poseT = POSES.grip.slice();
    L.applyPose();
    // find the fist's channel in the hand's own frame: between the knuckles and the curled finger tips
    L.root.position.set(0, 0, 0); L.root.quaternion.identity();
    L.root.updateMatrixWorld(true);
    const P = (n) => L.root.worldToLocal(L.bones[n].getWorldPosition(new THREE.Vector3()));
    const C = new THREE.Vector3();
    for (const f of F4) C.add(P(f + '-phalanx-proximal')).add(P(f + '-phalanx-distal')).add(P(f + '-phalanx-intermediate'));
    C.multiplyScalar(1 / 12);
    const A = P('pinky-finger-phalanx-proximal').sub(P('index-finger-phalanx-proximal')).normalize();
    // thumb up the pole: index -> pinky runs down the pole
    const q = new THREE.Quaternion().setFromUnitVectors(A, d);
    // roll about the pole so the forearm comes from below and towards the viewer
    const want = new THREE.Vector3(-0.2, -1, 0.5); want.addScaledVector(d, -want.dot(d)).normalize();
    const fore = new THREE.Vector3(0, 1, 0).applyQuaternion(q); fore.addScaledVector(d, -fore.dot(d)).normalize();
    const ang = Math.atan2(new THREE.Vector3().crossVectors(fore, want).dot(d), fore.dot(want));
    q.premultiply(new THREE.Quaternion().setFromAxisAngle(d, ang));
    this._leftBase = q;
    this._leftAt = d.clone().multiplyScalar(0.8 * 0.34).sub(C.clone().multiplyScalar(s).applyQuaternion(q));
  }

  // gestures --------------------------------------------------------
  play(name, onEvent) {
    if (this.gesture && this.gesture.name === name) return false;
    this.gesture = { name, t: 0, fired: new Set(), cb: onEvent };
    return true;
  }
  busy() { return !!this.gesture; }

  // world position of a point between the index and middle fingertips (talisman, flame)
  pinchPoint(out) {
    const b = this.right.bones;
    b['index-finger-tip'].getWorldPosition(out);
    b['middle-finger-tip'].getWorldPosition(this._tmp);
    return out.add(this._tmp).multiplyScalar(0.5);
  }
  palmPoint(out) {
    const b = this.right.bones;
    b['middle-finger-metacarpal'].getWorldPosition(out);
    b['middle-finger-phalanx-proximal'].getWorldPosition(this._tmp);
    out.lerp(this._tmp, 0.6);
    // lift off the palm along its normal (palm faces model -X)
    const n = this._tmp.set(-1, 0, 0).transformDirection(this.right.mesh.matrixWorld);
    return out.addScaledVector(n, 0.035);
  }

  // s: { sight, breathHold, sprint, crouch, interact, fear, caught, dead, locked }
  update(dt, s) {
    const R = this.right, L = this.left, p = this.player;
    this.fx.time.value += dt;
    // which placement for the right hand
    let place = 'idle', k = 9;
    if (s.hide) place = 'hidden';
    else if (s.caught) { place = 'shield'; k = 16; }
    else if (s.breathHold) { place = 'mouth'; k = 10; }
    else if (s.sight) { place = 'sight'; k = 11; }
    else if (s.interact) { place = 'reach'; k = 7; }
    else if (s.sprint) { place = 'sprint'; k = 8; }
    else if (p.crouched) place = 'crouch';
    let base = PLACE[this.debugPlace || place];
    if (this.gesture) {
      const G = GESTURES[this.gesture.name], g = this.gesture;
      g.t += dt;
      let key = G.keys[0];
      for (const kk of G.keys) if (g.t >= kk[0]) key = kk;
      if (key[1]) { base = PLACE[key[1]]; k = key[2]; } else k = key[2];
      for (const tStr in G.events) {
        const te = +tStr;
        if (g.t >= te && !g.fired.has(te)) { g.fired.add(te); g.cb?.(G.events[tStr]); }
      }
      if (g.t >= G.len) this.gesture = null;
    }
    // living layers
    const t = this.fx.time.value;
    const bob = p.bob, mv = clamp(p.speed / 2.2, 0, 1.6);
    const run = s.sprint ? 1 : 0;
    const bx = Math.cos(bob) * 0.012 * mv * (1 + run * 1.5);
    const by = Math.abs(Math.sin(bob)) * 0.016 * mv * (1 + run * 2) - 0.006 * mv;
    const breath = Math.sin(t * (p.exhausted ? 5 : 1.5)) * (p.exhausted ? 0.006 : 0.0025);
    // lag behind the view when turning: the arm has inertia
    const dyaw = angleDelta(p.yaw - this._lastYaw), dpitch = p.pitch - this._lastPitch;
    this._lastYaw = p.yaw; this._lastPitch = p.pitch;
    const kl = 1 - Math.exp(-dt * 10);
    this.lag.x += (clamp(dyaw / Math.max(dt, 1e-3) * 0.012, -0.06, 0.06) - this.lag.x) * kl;
    this.lag.y += (clamp(dpitch / Math.max(dt, 1e-3) * 0.01, -0.05, 0.05) - this.lag.y) * kl;
    const trem = s.fear * s.fear * 0.004;
    const nx = (Math.sin(t * 31.0) + Math.sin(t * 47.3) * 0.6) * trem, ny = (Math.sin(t * 37.7) + Math.sin(t * 53.1) * 0.5) * trem;
    R.posT.set(base.p[0] + bx + this.lag.x + nx, base.p[1] + by + breath - this.lag.y * 0.6 + ny - (p.crouched ? 0.01 : 0), base.p[2]);
    R.rotT.set(base.r[0] - this.lag.y * 2 + by * 3, base.r[1] + this.lag.x * 3, base.r[2] + bx * 4);
    if (!this.gesture || base.pose) R.setPose(base.pose);
    if (place === 'sprint' && !this.gesture) R.posT.z += Math.sin(bob) * 0.06;     // arm swing
    R.step(dt, k);
    this._e.set(R.rot.x, R.rot.y, R.rot.z, 'XYZ');
    R.root.position.copy(R.pos);
    R.root.quaternion.setFromEuler(this._e).multiply(BASE);
    // left hand: rides on the pole, squeezes harder with fear, a little breathing in the fingers
    L.root.position.copy(this._leftAt);
    L.root.quaternion.copy(this._leftBase);
    L.setPose('grip', clamp(0.85 + s.fear * 0.15 + Math.sin(t * 1.3) * 0.03, 0, 1), 'cup');
    L.step(dt, 10);
    // glow: the seal on the back of the hand and the veins while a gift is in use
    const glowT = s.sight ? 1 : this.gesture && this.gesture.name !== 'pickup' ? 0.8 : 0;
    this.fx.sigil.value += (glowT - this.fx.sigil.value) * (1 - Math.exp(-dt * (glowT > this.fx.sigil.value ? 8 : 3)));
    this.fx.vein.value = this.fx.sigil.value * 0.9;
    this.fx.fill.value = this.player.lanternLevel * (this.player.paper.emissiveIntensity / 0.62);
    R.root.visible = L.root.visible = this.visible;
  }
}

function angleDelta(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }

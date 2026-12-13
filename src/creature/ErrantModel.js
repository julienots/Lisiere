// Loads Errant.glb, re-weights clothing and hair for a better runtime deformation, merges the 91 meshes into one
// skinned mesh per material and injects the creature shader (rim light, chest mouth opening, vermilion stitches,
// mask drop and ash dissolve).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const MODEL_SCALE = 0.18;        // model units -> meters (about 2.7 m to the antler tips)
export const RACINE_Y = 10.53;          // Racine joint height in model space (the rig works in Racine space)

export const PART = { BODY: 0, STITCH0: 1, STITCH1: 2, STITCH2: 3, STITCH3: 4, MOUTH: 10, TEETH: 11, HAIR: 20, MASK: 30 };

function partOf(name) {
  if (/^Couture vermillon\.003$/.test(name)) return PART.STITCH3;
  if (/^Couture vermillon\.002$/.test(name)) return PART.STITCH2;
  if (/^Couture vermillon\.001$/.test(name)) return PART.STITCH1;
  if (/^Couture vermillon$/.test(name)) return PART.STITCH0;
  if (/^Bord de la gueule/.test(name)) return PART.MOUTH;
  if (/^Crocs du gouffre/.test(name)) return PART.TEETH;
  if (/^(Chevelure noire|Mèches argentées|Cheveux épars|cheveux)/.test(name)) return PART.HAIR;
  if (/^(Mesh|masque|Regard_[DG]|Derrière les yeux|Gueule sous le masque)$/i.test(name)) return PART.MASK;
  return PART.BODY;
}

// copies every attribute into a fresh, non-interleaved, non-normalized typed array
function flatGeometry(src) {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(src.attributes)) {
    const n = a.count, k = a.itemSize;
    const isIdx = name === 'skinIndex';
    const arr = isIdx ? new Uint16Array(n * k) : new Float32Array(n * k);
    for (let i = 0; i < n; i++) for (let c = 0; c < k; c++) arr[i * k + c] = a.getComponent(i, c);
    g.setAttribute(name, new THREE.BufferAttribute(arr, k));
  }
  if (src.index) g.setIndex(new THREE.BufferAttribute(Uint32Array.from(src.index.array), 1));
  return g;
}

const smooth = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };

// Rewrites skin weights of one geometry. fn(x, y, z, weights{boneIndex: w}) -> new weights map.
function reweight(geo, fn) {
  const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight, p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const cur = {};
    for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > 0) cur[si.getComponent(i, k)] = (cur[si.getComponent(i, k)] || 0) + w; }
    const nw = fn(p.getX(i), p.getY(i), p.getZ(i), cur);
    const ent = Object.entries(nw).filter(e => e[1] > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const tot = ent.reduce((s, e) => s + e[1], 0) || 1;
    for (let k = 0; k < 4; k++) {
      si.setComponent(i, k, ent[k] ? +ent[k][0] : 0);
      sw.setComponent(i, k, ent[k] ? ent[k][1] / tot : 0);
    }
  }
  si.needsUpdate = sw.needsUpdate = true;
}

export async function loadErrant(url, onProgress) {
  const gltf = await new GLTFLoader().loadAsync(url, onProgress);
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  let skeleton = null;
  const byMat = new Map();
  const meshes = [];
  scene.traverse(o => { if (o.isSkinnedMesh) meshes.push(o); });
  skeleton = meshes[0].skeleton;
  const boneIndex = name => skeleton.bones.findIndex(b => b.name === name);
  const J = {};
  for (const n of ['Racine', 'Bassin', 'Genou_G', 'Cheville_G', 'Pied_G', 'Genou_D', 'Cheville_D', 'Pied_D', 'Souffle', 'Tete', 'Coude_G', 'Main_G', 'Coude_D', 'Main_D']) J[n] = boneIndex(n);

  // bounds of the chest mouth (for the opening shader)
  const mouthBox = new THREE.Box3();
  for (const m of meshes) if (partOf(m.name) === PART.MOUTH) { m.geometry.computeBoundingBox(); mouthBox.union(m.geometry.boundingBox); }
  const mouthCenter = mouthBox.getCenter(new THREE.Vector3());
  const mouthSize = mouthBox.getSize(new THREE.Vector3());

  for (const m of meshes) {
    const g = flatGeometry(m.geometry);
    const name = m.name;
    const part = partOf(name);
    // hakama legs follow the thighs: blend pelvis -> knee of the same side with height
    if (/^Hakama_/.test(name)) {
      const side = /_G/.test(name) ? 'G' : 'D';
      const yHip = 6.02 - RACINE_Y, yKnee = 3.54 - RACINE_Y;
      reweight(g, (x, y, z, cur) => {
        const k = smooth(yHip + 0.3, yKnee - 0.3, y) * 0.88;
        return { [J.Bassin]: 1 - k, [J['Genou_' + side]]: k };
      });
    }
    // hair: the roots follow the head, the long strands hang from the chest (no rigid hair swinging with head tilts)
    if (part === PART.HAIR) {
      reweight(g, (x, y, z, cur) => {
        const k = smooth(-3.6, -0.6, y);
        return { [J.Tete]: k, [J.Souffle]: 1 - k };
      });
    }
    // train behind the pelvis: lower part drags slightly with the legs average (kept on the pelvis)
    const n = g.attributes.position.count;
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Float32Array(n).fill(part), 1));
    // hang factor for secondary motion (0 at the roots, 1 at the tips)
    const hang = new Float32Array(n);
    if (part === PART.HAIR || /Franges|Traîne|Fils du manteau|Manche|Doublure|robe/.test(name)) {
      const p = g.attributes.position;
      let ymax = -Infinity, ymin = Infinity;
      for (let i = 0; i < n; i++) { ymax = Math.max(ymax, p.getY(i)); ymin = Math.min(ymin, p.getY(i)); }
      for (let i = 0; i < n; i++) hang[i] = Math.pow((ymax - p.getY(i)) / Math.max(ymax - ymin, 1e-3), 1.5) * (part === PART.HAIR ? 1 : 0.5);
    }
    g.setAttribute('aHang', new THREE.Float32BufferAttribute(hang, 1));
    if (g.attributes.uv) g.deleteAttribute('uv');
    const mat = m.material;
    if (!byMat.has(mat)) byMat.set(mat, []);
    byMat.get(mat).push(g);
  }

  // unify attribute sets per material, then merge
  const uniforms = {
    uTime: { value: 0 }, uOpen: { value: 0 }, uStitch: { value: [0, 0, 0, 0] }, uRim: { value: new THREE.Color(0.18, 0.24, 0.34) },
    uFlash: { value: 0 }, uDissolve: { value: 0 }, uMaskDrop: { value: 0 }, uSway: { value: new THREE.Vector3() },
    uMouthC: { value: mouthCenter }, uMouthS: { value: mouthSize }, uEyes: { value: 1 },
  };
  const group = new THREE.Group();
  group.name = 'errant_meshes';
  let tri = 0;
  for (const [mat, list] of byMat) {
    const hasColor = list.some(g => g.attributes.color);
    for (const g of list) {
      if (hasColor && !g.attributes.color) g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 4).fill(1), 4));
      if (g.attributes.color && g.attributes.color.itemSize === 3) {
        const c = g.attributes.color, a = new Float32Array(c.count * 4);
        for (let i = 0; i < c.count; i++) { a[i * 4] = c.getX(i); a[i * 4 + 1] = c.getY(i); a[i * 4 + 2] = c.getZ(i); a[i * 4 + 3] = 1; }
        g.setAttribute('color', new THREE.Float32BufferAttribute(a, 4));
      }
      if (g.attributes.color && g.attributes.color.normalized) {
        const c = g.attributes.color, a = new Float32Array(c.count * 4);
        for (let i = 0; i < c.count; i++) for (let k = 0; k < 4; k++) a[i * 4 + k] = c.getComponent(i, k);
        g.setAttribute('color', new THREE.Float32BufferAttribute(a, 4));
      }
      for (const key of Object.keys(g.attributes)) if (!['position', 'normal', 'color', 'skinIndex', 'skinWeight', 'aPart', 'aHang'].includes(key)) g.deleteAttribute(key);
      if (g.attributes.skinIndex.array.constructor !== Uint16Array) {
        const s = g.attributes.skinIndex; g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(Uint16Array.from(s.array), 4));
      }
      if (g.attributes.skinWeight.normalized || g.attributes.skinWeight.array.constructor !== Float32Array) {
        const s = g.attributes.skinWeight, a = new Float32Array(s.count * 4);
        for (let i = 0; i < s.count; i++) for (let k = 0; k < 4; k++) a[i * 4 + k] = s.getComponent(i, k);
        g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(a, 4));
      }
      if (g.index && g.index.array.constructor !== Uint32Array) g.setIndex(new THREE.BufferAttribute(Uint32Array.from(g.index.array), 1));
    }
    const merged = mergeGeometries(list, false);
    if (!merged) { console.warn('merge failed for', mat.name); continue; }
    tri += merged.index ? merged.index.count / 3 : 0;
    const nm = mat.clone();
    nm.vertexColors = hasColor;
    nm.side = THREE.DoubleSide;
    patchCreatureMaterial(nm, uniforms);
    const sm = new THREE.SkinnedMesh(merged, nm);
    sm.name = 'errant_' + mat.name;
    sm.frustumCulled = false;
    sm.bind(skeleton, meshes[0].bindMatrix);
    group.add(sm);
  }
  // replace the original meshes
  for (const m of meshes) m.parent.remove(m);
  const rigRoot = scene.getObjectByName('RIG_Yokai') || scene;
  rigRoot.add(group);

  const bones = {};
  for (const b of skeleton.bones) bones[b.name] = b;
  return { scene, skeleton, bones, uniforms, mouthCenter, mouthSize, triangles: tri, drawCalls: group.children.length, clip: gltf.animations[0] };
}

function patchCreatureMaterial(mat, U) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute float aPart; attribute float aHang;
uniform float uTime, uOpen, uDissolve, uMaskDrop; uniform float uStitch[4]; uniform vec3 uMouthC, uMouthS, uSway;
varying float vPart; varying vec3 vModel; varying float vHang;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vPart = aPart; vHang = aHang; vModel = position;
{
  // chest mouth: rings and teeth spread radially in the mouth plane
  vec2 rel = position.xy - uMouthC.xy;
  if (aPart > 9.5 && aPart < 11.5) {
    float o = uOpen;
    vec2 sc = vec2(1.0 + o * 0.35, 1.0 + o * 0.62);
    transformed.xy = uMouthC.xy + rel * sc;
    transformed.z += o * (aPart > 10.5 ? 0.25 : 0.12);
  }
  // vermilion stitches: a missing stitch retracts into the mouth rim
  if (aPart > 0.5 && aPart < 4.5) {
    int si = int(aPart - 0.5);
    float s = si == 0 ? uStitch[0] : si == 1 ? uStitch[1] : si == 2 ? uStitch[2] : uStitch[3];
    float side = sign(rel.x + 1e-4);
    transformed.x = mix(uMouthC.x + side * uMouthS.x * 0.5, transformed.x, s);
    transformed.y = mix(transformed.y + (1.0 - s) * 0.4, transformed.y, s);
  }
  // hanging hair and cloth: wind and inertia sway, stronger at the tips
  if (aHang > 0.0) {
    float w = sin(uTime * 1.7 + position.y * 0.9 + position.x * 0.6) * 0.06 + sin(uTime * 3.1 + position.x * 2.0) * 0.03;
    transformed += (uSway + vec3(w, 0.0, w * 0.6)) * aHang;
  }
  // mask drop (victory): the Noh mask falls off the face
  if (aPart > 29.5 && uMaskDrop > 0.0) {
    float t = uMaskDrop;
    vec3 c = vec3(0.0, 0.0, 0.6);
    vec3 p = transformed - c;
    float a = -t * 1.45;   // tips backwards: it lands face up, staring at the sky
    p = vec3(p.x, p.y * cos(a) - p.z * sin(a), p.y * sin(a) + p.z * cos(a));
    transformed = p + c + vec3(0.0, -t * t * 9.8, t * 1.6);
  }
}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uTime, uFlash, uDissolve, uEyes; uniform vec3 uRim; uniform float uOpen;
varying float vPart; varying vec3 vModel; varying float vHang;
float ch(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,45.164)))*43758.5453); }
float cn(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
 return mix(mix(mix(ch(i),ch(i+vec3(1,0,0)),f.x),mix(ch(i+vec3(0,1,0)),ch(i+vec3(1,1,0)),f.x),f.y),
            mix(mix(ch(i+vec3(0,0,1)),ch(i+vec3(1,0,1)),f.x),mix(ch(i+vec3(0,1,1)),ch(i+vec3(1,1,1)),f.x),f.y),f.z); }`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
float dn = cn(vModel * 1.7) * 0.7 + cn(vModel * 5.3) * 0.3;
float dline = (vModel.y + 10.6) / 15.5;
if (uDissolve > 0.0 && dline + dn * 0.25 < uDissolve * 1.3 && vPart < 29.5) discard;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{ // skin and cloth micro variation so flat colours read as material
  float g = cn(vModel * 6.0) * 0.6 + cn(vModel * 19.0) * 0.4;
  diffuseColor.rgb *= 0.82 + 0.36 * g;
  if (vPart > 10.5 && vPart < 11.5) diffuseColor.rgb *= 0.75 + 0.5 * cn(vModel*3.0); // stained teeth
}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  vec3 V = normalize(vViewPosition);
  float fr = pow(1.0 - abs(dot(normalize(vNormal), V)), 3.0);
  totalEmissiveRadiance += uRim * fr * 0.55;
  totalEmissiveRadiance += vec3(0.9,0.85,0.8) * uFlash * fr;
  if (vPart > 0.5 && vPart < 4.5) totalEmissiveRadiance *= 1.0 + uFlash * 3.0;
  totalEmissiveRadiance *= mix(1.0, uEyes, step(0.5, length(emissive)));
  float edge = uDissolve > 0.0 ? smoothstep(0.06, 0.0, abs((vModel.y + 10.6) / 15.5 + dn * 0.25 - uDissolve * 1.3)) : 0.0;
  totalEmissiveRadiance += vec3(1.0, 0.35, 0.05) * edge * 6.0;
}`);
  };
  mat.customProgramCacheKey = () => 'errant_' + mat.name;
}

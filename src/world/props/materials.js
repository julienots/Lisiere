// Shared material library for props (cached singleton).
import * as THREE from 'three';
import * as T from './textures.js';

/**
 * Patches a MeshStandardMaterial:
 *  - moss: blends a moss texture on upward-facing world normals (uniform uMoss = amount)
 *  - grime: darkens / roughens the bottom `grime` metres in object space (props sit at y=0)
 *  - mossScale: uv scale of moss texture
 */
function patch(mat, { moss = null, mossAmount = 0, grime = 0, grimeDark = 0.55, mossScale = 0.6, key = '' }) {
  const uniforms = {
    uMoss: { value: mossAmount },
    uMossMap: { value: moss },
    uGrime: { value: grime },
    uGrimeDark: { value: grimeDark },
    uMossScale: { value: mossScale },
  };
  mat.userData.uniforms = uniforms;
  const useMoss = !!moss;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWN;\nvarying float vObjY;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvWN = normalize(mat3(modelMatrix) * objectNormal);')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjY = transformed.y;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWN;
varying float vObjY;
uniform float uMoss; uniform float uGrime; uniform float uGrimeDark; uniform float uMossScale;
${useMoss ? 'uniform sampler2D uMossMap;' : ''}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
float pMoss = 0.0;
float pGrime = uGrime > 0.0 ? 1.0 - smoothstep(0.0, uGrime, vObjY) : 0.0;
${useMoss ? `
{
  vec4 mt = texture2D(uMossMap, vMapUv * uMossScale);
  float up = normalize(vWN).y;
  float low = 1.0 - smoothstep(0.0, 1.2, vObjY);
  float mm = up * 0.9 - 0.2 + (mt.a - 0.5) * 0.8 + (uMoss - 0.5) * 1.6 + low * 0.1;
  pMoss = smoothstep(0.35, 0.6, mm) * smoothstep(0.0, 0.1, uMoss);
  pMoss = max(pMoss, smoothstep(0.75, 0.95, mt.a) * low * uMoss * 0.5);
  diffuseColor.rgb = mix(diffuseColor.rgb, mt.rgb, clamp(pMoss, 0.0, 1.0));
}` : ''}
diffuseColor.rgb *= 1.0 - pGrime * uGrimeDark;
`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = clamp(mix(roughnessFactor, 1.0, max(pMoss, pGrime * 0.6)), 0.0, 1.0);`);
  };
  mat.customProgramCacheKey = () => `lisiere-prop-${useMoss ? 'm' : ''}-${key}`;
  return mat;
}

let LIB = null;

export function createPropMaterials() {
  if (LIB) return LIB;
  const g = T.graniteTextures();
  const cedar = T.woodTextures('cedar');
  const weathered = T.woodTextures('weathered');
  const lac = T.lacquerTextures();
  const th = T.thatchTextures();
  const cu = T.copperTextures();
  const rope = T.ropeTexture();
  const iron = T.ironTexture();
  const bronze = T.bronzeTexture();
  const cloth = T.clothTexture();
  const shoji = T.shojiTexture();
  const ofuda = T.ofudaTexture();
  const glowMap = T.glowTexture();

  const granite = patch(new THREE.MeshStandardMaterial({
    name: 'granite', map: g.map, normalMap: g.normalMap, normalScale: new THREE.Vector2(0.9, 0.9),
    roughness: 0.93, metalness: 0,
  }), { moss: g.mossMap, mossAmount: 0.6, grime: 0.35, grimeDark: 0.35, key: 'granite' });

  const wood = patch(new THREE.MeshStandardMaterial({
    name: 'cedar', map: cedar.map, normalMap: cedar.normalMap, roughness: 0.82, metalness: 0,
  }), { grime: 0.6, grimeDark: 0.5, key: 'wood' });

  const woodWeathered = patch(new THREE.MeshStandardMaterial({
    name: 'cedarWeathered', map: weathered.map, normalMap: weathered.normalMap, roughness: 0.9, metalness: 0,
  }), { moss: g.mossMap, mossAmount: 0.2, grime: 0.9, grimeDark: 0.5, mossScale: 0.8, key: 'woodw' });

  const lacquer = patch(new THREE.MeshStandardMaterial({
    name: 'vermilion', map: lac.map, normalMap: lac.normalMap, roughnessMap: lac.roughnessMap,
    roughness: 1, metalness: 0,
  }), { grime: 1.1, grimeDark: 0.6, key: 'lacquer' });

  const lacquerBlack = patch(new THREE.MeshStandardMaterial({
    name: 'blackLacquer', map: lac.blackMap, roughness: 0.72, metalness: 0,
  }), { key: 'black' });

  const thatch = patch(new THREE.MeshStandardMaterial({
    name: 'thatch', map: th.map, normalMap: th.normalMap, normalScale: new THREE.Vector2(1.2, 1.2),
    roughness: 0.97, metalness: 0, side: THREE.DoubleSide,
  }), { key: 'thatch' });

  const copperRoof = patch(new THREE.MeshStandardMaterial({
    name: 'copperRoof', map: cu.map, normalMap: cu.normalMap, roughness: 0.62, metalness: 0.15,
    side: THREE.DoubleSide,
  }), { moss: g.mossMap, mossAmount: 0.25, mossScale: 0.5, key: 'copper' });

  const paper = new THREE.MeshStandardMaterial({
    name: 'shoji', map: shoji, roughness: 0.95, metalness: 0, alphaTest: 0.5, side: THREE.DoubleSide,
  });
  const ofudaMat = new THREE.MeshStandardMaterial({
    name: 'ofuda', map: ofuda, roughness: 0.92, metalness: 0, side: THREE.DoubleSide,
  });
  const ropeMat = new THREE.MeshStandardMaterial({
    name: 'strawRope', map: rope.map, normalMap: rope.normalMap, roughness: 0.95, metalness: 0,
  });
  const ironMat = new THREE.MeshStandardMaterial({
    name: 'rustyIron', map: iron.map, roughnessMap: iron.roughnessMap, roughness: 1, metalness: 0.3,
  });
  const bronzeMat = new THREE.MeshStandardMaterial({
    name: 'bronze', map: bronze.map, roughness: 0.5, metalness: 0.5,
  });
  const clothMat = new THREE.MeshStandardMaterial({
    name: 'redCloth', map: cloth.map, normalMap: cloth.normalMap, roughness: 0.98, metalness: 0,
    side: THREE.DoubleSide,
  });
  const glow = new THREE.MeshStandardMaterial({
    name: 'toroGlow', color: 0x050302, emissive: new THREE.Color(1.0, 0.55, 0.2), emissiveMap: glowMap,
    emissiveIntensity: 0, roughness: 1, metalness: 0, side: THREE.DoubleSide,
  });

  LIB = {
    granite, wood, woodWeathered, lacquer, lacquerBlack, thatch, copperRoof,
    paper, ofuda: ofudaMat, rope: ropeMat, iron: ironMat, bronze: bronzeMat, cloth: clothMat,
    glow, // template: tōrō builders clone it
    _graniteMoss: new Map(),
  };
  T.clearNoiseCache();
  return LIB;
}

/** Granite variant with a different moss amount (cached by quantised level). */
export function graniteWithMoss(amount) {
  const lib = createPropMaterials();
  const q = Math.round(THREE.MathUtils.clamp(amount, 0, 1) * 4) / 4;
  if (Math.abs(q - lib.granite.userData.uniforms.uMoss.value) < 1e-3) return lib.granite;
  if (!lib._graniteMoss.has(q)) {
    const m = lib.granite.clone();
    m.name = `granite_moss${q}`;
    patch(m, { moss: lib.granite.userData.uniforms.uMossMap.value, mossAmount: q, grime: 0.35, grimeDark: 0.35, key: 'granite' });
    lib._graniteMoss.set(q, m);
  }
  return lib._graniteMoss.get(q);
}

// Atmospheric effects: fireflies, ground mist sheets, fire flames, falling leaves, embers.
import * as THREE from 'three';
import { mulberry32 } from './Noise.js';

// --------------------------------------------------------------- fire (procedural, additive billboard)
const fireMat = new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 } },
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: `
uniform float uTime; attribute float aSeed; attribute float aScale; varying vec2 vUv; varying float vSeed; varying float vScale;
void main(){
  vUv = uv; vSeed = aSeed; vScale = aScale;
  vec4 mv = modelViewMatrix * vec4(0.0,0.0,0.0,1.0);
  #ifdef USE_INSTANCING
  mv = modelViewMatrix * instanceMatrix * vec4(0.0,0.0,0.0,1.0);
  #endif
  vec2 off = (uv - vec2(0.5, 0.15)) * vec2(0.36, 0.62) * aScale;
  mv.xy += off;
  gl_Position = projectionMatrix * mv;
}`,
  fragmentShader: `
uniform float uTime; varying vec2 vUv; varying float vSeed; varying float vScale;
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
void main(){
  if (vScale < 0.01) discard;
  vec2 uv = vUv;
  float t = uTime * 2.4 + vSeed * 10.0;
  float flick = n(vec2(uv.x*3.0, uv.y*4.0 - t*1.8)) * 0.6 + n(vec2(uv.x*7.0, uv.y*9.0 - t*3.1)) * 0.4;
  float x = (uv.x - 0.5) * 2.0;
  float shape = 1.0 - smoothstep(0.0, 1.0, abs(x) / max(0.001, (1.0 - uv.y) * 0.9 + 0.05));
  shape *= smoothstep(0.0, 0.18, uv.y) * (1.0 - smoothstep(0.35, 1.0, uv.y + (flick - 0.5) * 0.5));
  float core = smoothstep(0.45, 0.95, shape);
  vec3 col = mix(vec3(1.0,0.18,0.02), vec3(1.0,0.62,0.18), shape) + vec3(1.0,0.9,0.6) * core;
  float a = clamp(shape * (0.6 + flick * 0.6), 0.0, 1.0);
  gl_FragColor = vec4(col * a * 2.2, a);
}`,
});

export class Flame {
  constructor(scale = 0.4) {
    const g = new THREE.PlaneGeometry(1, 1);
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute([1, 1, 1, 1].map(() => Math.random()), 1));
    g.setAttribute('aScale', new THREE.Float32BufferAttribute([0, 0, 0, 0], 1));
    this.mesh = new THREE.Mesh(g, fireMat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.scale = 0; this.target = 0; this.base = scale;
  }
  set(v) { this.target = v; }
  update(dt) {
    this.scale += (this.target - this.scale) * Math.min(1, dt * 3);
    const a = this.mesh.geometry.attributes.aScale;
    const s = this.scale * this.base;
    for (let i = 0; i < 4; i++) a.setX(i, s);
    a.needsUpdate = true;
  }
}
export function updateFire(dt) { fireMat.uniforms.uTime.value += dt; }

// --------------------------------------------------------------- fireflies
export class Fireflies {
  constructor(spots, terrain, count = 260) {
    const r = mulberry32(99);
    const pos = new Float32Array(count * 3), seed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const s = spots[i % spots.length];
      const a = r() * 6.28, d = Math.sqrt(r()) * s.r;
      const x = s.x + Math.cos(a) * d, z = s.z + Math.sin(a) * d;
      pos[i * 3] = x; pos[i * 3 + 1] = terrain.heightAt(x, z) + 0.4 + r() * 2.2; pos[i * 3 + 2] = z;
      seed[i] = r() * 100;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.uniforms = { uTime: { value: 0 }, uPix: { value: 1 }, uFear: { value: 0 } };
    const m = new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `uniform float uTime, uPix, uFear; attribute float aSeed; varying float vA;
void main(){ vec3 p = position;
  float t = uTime*0.35 + aSeed;
  p += vec3(sin(t*1.3)*1.2, sin(t*0.9+aSeed)*0.6, cos(t*1.1)*1.2);
  vec4 mv = modelViewMatrix * vec4(p,1.0);
  float blink = smoothstep(0.55, 1.0, sin(uTime*(1.2+fract(aSeed)*1.5) + aSeed*7.0));
  vA = blink * (1.0 - uFear) * smoothstep(60.0, 8.0, -mv.z);
  gl_PointSize = uPix * 26.0 / -mv.z;
  gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vA; void main(){ vec2 c = gl_PointCoord - 0.5; float d = length(c);
  float a = smoothstep(0.5, 0.0, d); a = a*a; if (vA*a < 0.003) discard;
  gl_FragColor = vec4(vec3(0.75,1.0,0.35) * a * vA * 2.5, a*vA); }`,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.name = 'fireflies';
  }
  update(dt, pixelRatio, fear) {
    this.uniforms.uTime.value += dt;
    this.uniforms.uPix.value = pixelRatio * window.innerHeight / 720;
    this.uniforms.uFear.value += (fear - this.uniforms.uFear.value) * Math.min(1, dt);
  }
}

// --------------------------------------------------------------- ground mist: soft sheets around the camera
export class Mist {
  constructor(count = 26) {
    const r = mulberry32(5);
    this.items = [];
    const g = new THREE.PlaneGeometry(1, 1);
    this.uniforms = { uTime: { value: 0 }, uColor: { value: new THREE.Color(0.10, 0.12, 0.15) }, uLantern: { value: new THREE.Vector3() }, uLanternOn: { value: 0 } };
    const m = new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false,
      vertexShader: `varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `uniform float uTime; uniform vec3 uColor; uniform vec3 uLantern; uniform float uLanternOn; varying vec2 vUv; varying vec3 vW;
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
void main(){ vec2 c = vUv - 0.5; float r = length(c)*2.0;
  float f = n(vW.xz*0.12 + uTime*0.03) * 0.6 + n(vW.xz*0.35 - uTime*0.05) * 0.4;
  float a = smoothstep(1.0, 0.2, r) * f * 0.22;
  float lit = uLanternOn * smoothstep(9.0, 0.0, distance(vW, uLantern));
  vec3 col = uColor + vec3(0.9,0.45,0.15) * lit * 0.35;
  gl_FragColor = vec4(col, a); }`,
    });
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(g, m);
      mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 3;
      const s = 10 + r() * 14;
      mesh.scale.set(s, s, 1);
      this.items.push({ mesh, ox: (r() - 0.5) * 70, oz: (r() - 0.5) * 70, h: 0.3 + r() * 1.4, sp: 0.2 + r() * 0.4 });
    }
    this.group = new THREE.Group();
    this.items.forEach(it => this.group.add(it.mesh));
  }
  update(dt, cam, terrain, lanternPos, lanternOn) {
    this.uniforms.uTime.value += dt;
    this.uniforms.uLantern.value.copy(lanternPos);
    this.uniforms.uLanternOn.value = lanternOn;
    for (const it of this.items) {
      it.ox += it.sp * dt; // drift with the wind
      let x = cam.x + it.ox, z = cam.z + it.oz;
      // wrap inside a 70 m box around the camera
      if (it.ox > 35) it.ox -= 70;
      if (x - cam.x > 35) x -= 70;
      it.mesh.position.set(x, terrain.heightAt(x, z) + it.h, z);
    }
  }
}

// --------------------------------------------------------------- embers for the tōrō and the jumpscare
export class Embers {
  constructor(max = 120) {
    this.max = max;
    this.pos = new Float32Array(max * 3); this.vel = new Float32Array(max * 3); this.life = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('aLife', new THREE.BufferAttribute(this.life, 1));
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: { uPix: { value: 1 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `uniform float uPix; attribute float aLife; varying float vL; void main(){ vL = aLife; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = uPix * 9.0 / -mv.z * step(0.001, aLife); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vL; void main(){ float d = length(gl_PointCoord-0.5); float a = smoothstep(0.5,0.0,d) * clamp(vL,0.0,1.0); gl_FragColor = vec4(vec3(1.0,0.45,0.1)*a*3.0, a); }`,
    }));
    this.points.frustumCulled = false;
    this.i = 0;
  }
  emit(x, y, z, n = 1, spread = 0.1, up = 0.6) {
    for (let k = 0; k < n; k++) {
      const i = this.i = (this.i + 1) % this.max;
      this.pos[i * 3] = x + (Math.random() - 0.5) * spread; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z + (Math.random() - 0.5) * spread;
      this.vel[i * 3] = (Math.random() - 0.5) * 0.3; this.vel[i * 3 + 1] = up * (0.5 + Math.random()); this.vel[i * 3 + 2] = (Math.random() - 0.5) * 0.3;
      this.life[i] = 1 + Math.random() * 1.5;
    }
  }
  update(dt, pixelRatio) {
    this.points.material.uniforms.uPix.value = pixelRatio * window.innerHeight / 720;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      this.vel[i * 3] += (Math.random() - 0.5) * dt; this.vel[i * 3 + 2] += (Math.random() - 0.5) * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.aLife.needsUpdate = true;
  }
}

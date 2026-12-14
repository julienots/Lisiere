// Aki's gifts from the shrine, cast with her right hand (see Hands.js for the gestures).
//  霊視 reishi (hold): the world drains to ink, the Errant shows as a red silhouette through fog and trees,
//      unlit tōrō and jizō offerings glow. Short gauge; the Errant slowly feels the gaze.
//  狐火 kitsunebi (tap): a blue fox-fire blooms in the palm and is tossed away. It floats where it lands,
//      lights the place cold blue and lures the Errant, who snuffs it. Costs part of the 霊 gauge.
//  札 ofuda (tap): a paper talisman thrown at the Errant seals it in place, burning on its chest, then it
//      backs away. Rare charges: one at dusk, one per tōrō lit, one at each lonely jizō.
//      Thrown when it is not in reach, the talisman is slapped on the ground instead: 結界 kekkai, a Seimei
//      star traced in light that it cannot cross while you stand inside.
import * as THREE from 'three';
import { Embers } from '../world/Effects.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));

const SIGHT_DRAIN = 1 / 5.5;        // full gauge lasts 5.5 s
const SIGHT_REGEN = 1 / 45;         // and refills in 45 s
const SIGHT_MIN = 0.12;             // needed to open the eye
const OFUDA_MAX = 3;
const SEAL_TIME = 4.5;
const OFUDA_RANGE = 10;
const FOX_COST = 0.4, FOX_LIFE = 16, FOX_RANGE = 12;
const WARD_R = 2.6, WARD_TIME = 15;
const FOX_COLOR = new THREE.Color(0.35, 0.6, 1.0);
// the two lonely jizō (the village trio is decoration)
const OFFERINGS = [{ x: -32, z: 40 }, { x: 34, z: -10 }];

function paperTexture() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 192;
  const g = c.getContext('2d');
  g.fillStyle = '#e9dcc0'; g.fillRect(0, 0, 64, 192);
  // fibres
  for (let i = 0; i < 140; i++) { g.fillStyle = `rgba(120,95,60,${Math.random() * 0.08})`; g.fillRect(Math.random() * 64, Math.random() * 192, 1, 2 + Math.random() * 6); }
  // ink: a column of brush strokes, a vermilion seal
  g.strokeStyle = '#151010'; g.lineCap = 'round';
  let y = 22;
  for (let k = 0; k < 6; k++) {
    g.lineWidth = 3 + Math.random() * 2;
    g.beginPath();
    const x0 = 20 + Math.random() * 8, x1 = 36 + Math.random() * 10;
    if (k % 2) { g.moveTo(x0, y); g.lineTo(x1, y + 2 + Math.random() * 3); } else { g.moveTo(32, y - 4); g.quadraticCurveTo(26 + Math.random() * 12, y + 6, 30 + Math.random() * 6, y + 14); }
    g.stroke(); y += 20 + Math.random() * 6;
  }
  g.fillStyle = '#b8261a'; g.globalAlpha = 0.9;
  g.beginPath(); g.arc(32, 160, 11, 0, Math.PI * 2); g.fill();
  g.globalAlpha = 1; g.fillStyle = '#e9dcc0'; g.fillRect(28, 154, 8, 3); g.fillRect(30, 158, 4, 9);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 2;
  return t;
}

function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(255,255,255,0.45)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// camera-facing flame: a flickering teardrop of blue fire with a white core
function flameMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uSize: { value: 0.1 }, uInt: { value: 0 }, uSeed: { value: Math.random() * 10 } },
    vertexShader: `uniform float uSize; varying vec2 vUv;
void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  mv.xy += (uv - vec2(0.5, 0.28)) * vec2(1.0, 1.7) * uSize; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform float uTime, uInt, uSeed; varying vec2 vUv;
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
void main(){
  vec2 p = vUv - vec2(0.5, 0.28);
  float t = uTime * 2.4 + uSeed;
  float up = smoothstep(-0.05, 0.7, p.y);
  float w = n(vec2(p.x * 7.0, p.y * 6.0 - t * 2.2)) * 0.6 + n(vec2(p.x * 15.0 + 3.0, p.y * 12.0 - t * 3.7)) * 0.4;
  vec2 q = p; q.x += (w - 0.5) * 0.2 * up + sin(t * 1.3 + p.y * 6.0) * 0.03 * up;
  float r = length(vec2(q.x * (1.0 + up * 1.6), q.y * (q.y > 0.0 ? 0.42 : 1.25)));
  float body = smoothstep(0.2 - w * 0.08, 0.02, r) * (1.0 - smoothstep(0.55, 0.72, p.y + (w - 0.5) * 0.25));
  float core = smoothstep(0.1, 0.0, length(vec2(q.x * 1.6, (q.y - 0.02) * 0.7)));
  float halo = smoothstep(0.5, 0.0, length(p * vec2(1.0, 0.7))) * 0.22;
  vec3 col = vec3(0.12, 0.3, 1.0) * body * 1.6 + vec3(0.7, 0.92, 1.0) * core * 2.4 + vec3(0.15, 0.35, 1.0) * halo;
  gl_FragColor = vec4(col * uInt, 1.0);
}`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  });
}

// the ward drawn on the ground: two rings, a turning band of glyphs, the five-pointed star of Abe no Seimei
function wardMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uK: { value: 0 }, uDraw: { value: 0 }, uHit: { value: 0 }, uR: { value: WARD_R } },
    vertexShader: `varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform float uTime, uK, uDraw, uHit, uR; varying vec2 vP;
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float ln(float x, float c, float w){ return smoothstep(w, 0.0, abs(x - c)); }
float seg(vec2 p, vec2 a, vec2 b, float w){ vec2 pa = p - a, ba = b - a; float t = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return smoothstep(w, 0.0, length(pa - ba * t)); }
void main(){
  vec2 p = vP / uR; float r = length(p); float a = atan(p.y, p.x);
  float sweep = step((a + 3.14159) / 6.28318, uDraw);
  float lines = ln(r, 0.97, 0.014) + ln(r, 0.91, 0.006) + ln(r, 0.64, 0.007) + ln(r, 0.58, 0.004);
  // glyph band: short brush strokes in cells, turning slowly
  float ar = a + uTime * 0.12;
  float cell = floor((ar / 6.28318 + 0.5) * 30.0);
  vec2 cu = vec2(fract((ar / 6.28318 + 0.5) * 30.0), (r - 0.665) / 0.225);
  float glyph = 0.0;
  if (cu.y > 0.0 && cu.y < 1.0) {
    for (int k = 0; k < 4; k++) {
      float s1 = h(vec2(cell, float(k))), s2 = h(vec2(cell, float(k) + 7.3));
      vec2 A = vec2(0.2 + 0.6 * s1, 0.15 + 0.7 * s2), B = A + (s1 > 0.5 ? vec2(0.0, 0.35) : vec2(0.35, 0.0)) * (s2 > 0.3 ? 1.0 : -1.0);
      glyph = max(glyph, seg(cu, A, clamp(B, 0.1, 0.9), 0.07));
    }
  }
  // seiman: pentagram inscribed in the inner circle
  float star = 0.0;
  for (int k = 0; k < 5; k++) {
    float a0 = 1.5708 + float(k) * 2.51327, a1 = a0 + 2.51327 * 2.0;
    star = max(star, seg(p, vec2(cos(a0), sin(a0)) * 0.58, vec2(cos(a1), sin(a1)) * 0.58, 0.012));
  }
  float pulse = 0.75 + 0.25 * sin(uTime * 3.0 - r * 8.0);
  float m = (lines + glyph * 0.85 + star) * sweep * step(r, 1.0);
  float glow = smoothstep(1.0, 0.0, r) * 0.05 + smoothstep(0.25, 1.0, r) * smoothstep(1.02, 0.95, r) * 0.12;
  vec3 col = vec3(1.0, 0.36, 0.08) * m * 1.8 + vec3(1.0, 0.85, 0.6) * m * m * 0.8 + vec3(1.0, 0.4, 0.12) * glow;
  col *= pulse * uK; col += vec3(1.0, 0.7, 0.4) * uHit * m * 2.0;
  gl_FragColor = vec4(col, 1.0);
}`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
}

// thin veil of light rising from the ward's edge
function veilMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uK: { value: 0 }, uHit: { value: 0 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform float uTime, uK, uHit; varying vec2 vUv;
float h(float x){ return fract(sin(x * 127.1) * 43758.5453); }
void main(){
  float x = vUv.x * 160.0; float i = floor(x);
  float streak = smoothstep(0.18, 0.0, abs(fract(x) - 0.5)) * step(0.55, h(i + 11.0)) * (0.4 + 0.6 * h(i));
  float rise = fract(vUv.y * 0.8 - uTime * (0.25 + 0.3 * h(i + 3.0)) + h(i));
  float fall = pow(1.0 - vUv.y, 2.2);
  float a = (0.05 + streak * pow(rise, 3.0) * 0.6) * fall;
  vec3 col = vec3(1.0, 0.45, 0.15) * a * uK + vec3(1.0, 0.8, 0.6) * uHit * fall * 0.5;
  gl_FragColor = vec4(col, 1.0);
}`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
  });
}

export class Powers {
  constructor(game) {
    this.game = game;
    const { scene, world, model } = game;
    this.sight = 1; this.sightOn = false; this.sightLevel = 0;
    this.charges = 1;
    this._seal = null;          // active talisman { mesh, t, phase, burn }
    this._taken = OFFERINGS.map(() => false);
    this._hintSight = false; this._hintOfuda = false;

    // -- red silhouette of the Errant, drawn over everything while the eye is open
    this.xrayMat = new THREE.MeshBasicMaterial({ color: 0xc8100a, transparent: true, opacity: 0, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.FrontSide });
    this.xrayMat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRimN; varying vec3 vRimV;')
        .replace('#include <fog_vertex>', '#include <fog_vertex>\nvRimN = normalize(normalMatrix * objectNormal); vRimV = -mvPosition.xyz;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vRimN; varying vec3 vRimV;')
        .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'float rim = pow(1.0 - abs(dot(normalize(vRimN), normalize(vRimV))), 1.6);\nvec4 diffuseColor = vec4( diffuse * (0.12 + rim * 0.9), opacity );');
    };
    this.xray = [];
    model.scene.traverse(o => {
      if (o.isSkinnedMesh && o.name.startsWith('errant_')) {
        const m = new THREE.SkinnedMesh(o.geometry, this.xrayMat);
        m.bind(o.skeleton, o.bindMatrix);
        m.frustumCulled = false; m.renderOrder = 20; m.visible = false;
        o.parent.add(m); this.xray.push(m);
      }
    });

    // -- beacons: unlit tōrō (gold) and jizō offerings (pale)
    const glow = glowTexture();
    this.beacons = [];
    const beacon = (color, size) => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color, transparent: true, opacity: 0, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
      s.scale.setScalar(size); s.renderOrder = 19; s.visible = false; scene.add(s); return s;
    };
    for (const t of world.toros) this.beacons.push({ s: beacon(0xff2a12, 2.6), pos: t.pos, live: () => !t.lit });   // vermilion, like the stitches they hold
    // -- offerings on the lonely jizō: a talisman leaning on the statue, glowing faintly
    this.paperMat = new THREE.MeshStandardMaterial({ map: paperTexture(), roughness: 0.9, side: THREE.DoubleSide, emissive: 0xffa060, emissiveIntensity: 0.0 });
    const paperGeo = new THREE.PlaneGeometry(0.075, 0.22);
    this.offerings = OFFERINGS.map((o, i) => {
      const y = world.terrain.heightAt(o.x, o.z);
      const m = new THREE.Mesh(paperGeo, this.paperMat.clone());
      m.material.emissiveIntensity = 0.35;
      m.position.set(o.x + 0.28, y + 0.45, o.z + 0.28); m.rotation.set(-0.25, 0.7, 0.12);
      scene.add(m);
      const b = beacon(0xd8e6ff, 1.4); b.position.copy(m.position);
      this.beacons.push({ s: b, pos: m.position, live: () => !this._taken[i] });
      return m;
    });

    // -- the thrown talisman
    this.thrown = new THREE.Mesh(paperGeo, this.paperMat);
    this.thrown.visible = false; this.thrown.scale.setScalar(1.6);
    scene.add(this.thrown);

    // -- the talisman held between index and middle fingers during a cast
    this.held = new THREE.Mesh(paperGeo, this.paperMat);
    this.held.visible = false;
    this.held.renderOrder = 12;
    const hb = game.hands?.right.bones['index-finger-phalanx-distal'];
    if (hb) {
      hb.add(this.held);
      this.held.position.set(0.011, 0, -0.07);
      this.held.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0)));
      this.held.scale.setScalar(0.7);
    }

    // -- 狐火: the flame (in the palm, then in the world), its light and its blue wisps
    this.foxMat = flameMaterial();
    const flameGeo = new THREE.PlaneGeometry(1, 1);
    this.foxFlame = new THREE.Mesh(flameGeo, this.foxMat);
    this.foxFlame.frustumCulled = false; this.foxFlame.renderOrder = 13; this.foxFlame.visible = false;
    scene.add(this.foxFlame);              // parked in the scene so the loading pass compiles its shader (no hitch on first cast)
    this.foxLight = { intensity: 0, color: FOX_COLOR.clone(), distance: 12, decay: 1.6 };
    this.foxPos = new THREE.Vector3();
    world._fireSources.push({ L: this.foxLight, pos: this.foxPos });
    this.wisps = new Embers(90, [0.22, 0.5, 1.0]);
    scene.add(this.wisps.points);
    this._fox = null;           // { phase: 'hand'|'fly'|'float'|'die', t, from, to }
    // pool of cold light on the ground under the floating flame
    const gc = document.createElement('canvas'); gc.width = gc.height = 64;
    const gg = gc.getContext('2d'), gr = gg.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,0.9)'); gr.addColorStop(0.4, 'rgba(255,255,255,0.3)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    gg.fillStyle = gr; gg.fillRect(0, 0, 64, 64);
    this.foxPool = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(gc), color: 0x2a5cff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    this.foxPool.rotation.x = -Math.PI / 2; this.foxPool.scale.setScalar(5); this.foxPool.visible = false; this.foxPool.renderOrder = 8;
    scene.add(this.foxPool);
    this._palmAnchor = game.hands?.right.bones['middle-finger-metacarpal'] || null;

    // -- 結界: ground seal, veil and its light
    this.wardMat = wardMaterial(); this.veilMat = veilMaterial();
    this.ward = new THREE.Group(); this.ward.visible = false;
    const disc = new THREE.Mesh(this._wardDisc(), this.wardMat); disc.renderOrder = 9; disc.frustumCulled = false;
    const veil = new THREE.Mesh(new THREE.CylinderGeometry(WARD_R * 0.97, WARD_R * 0.97, 2.3, 48, 1, true), this.veilMat);
    veil.geometry.translate(0, 1.15, 0); veil.renderOrder = 9; veil.frustumCulled = false;
    this.wardDisc = disc; this.wardVeil = veil;
    const groundPaper = new THREE.Mesh(paperGeo, this.paperMat.clone());
    groundPaper.rotation.x = -Math.PI / 2; groundPaper.position.y = 0.025; groundPaper.material.emissiveIntensity = 0.6;
    this.ward.add(disc, veil, groundPaper);
    scene.add(this.ward);
    this.wardLight = { intensity: 0, color: new THREE.Color(1.0, 0.55, 0.25), distance: 9, decay: 1.6 };
    this.wardPos = new THREE.Vector3(0, -999, 0);
    world._fireSources.push({ L: this.wardLight, pos: this.wardPos });
    this.sparks = new Embers(70, [1.0, 0.7, 0.35]);
    scene.add(this.sparks.points);
    this._ward = null;          // { t, pos, hit }
    this._tmp = new THREE.Vector3(); this._tmp2 = new THREE.Vector3();
  }

  reset() {
    this.sight = 1; this.sightOn = false; this.sightLevel = 0;
    this.charges = 1;
    this._taken = this._taken.map(() => false);
    this.offerings.forEach(m => { m.visible = true; });
    this.endSeal(); this.endFox(true); this.endWard(true);
  }

  // after a death: never leave the player empty-handed
  onRespawn() {
    this.sightOn = false;
    this.sight = Math.max(this.sight, 0.6);
    this.charges = Math.max(this.charges, 1);
    this.endSeal(); this.endFox(true); this.endWard(true);
  }

  onToroLit() {
    this.charges = Math.min(OFUDA_MAX, this.charges + 1);
    this.sight = Math.min(1, this.sight + 0.5);
  }

  endSeal() {
    if (this._seal && this.game.ai.state === 'sealed') this.game.ai.setState('recoil');
    this._seal = null; this.thrown.visible = false; this.held.visible = false;
  }

  // called every frame in every state; inp is null outside play
  update(dt, inp) {
    const g = this.game, p = g.player, ai = g.ai, audio = g.audio;
    const playing = g.state === 'play' && inp;
    if (playing) g.renderer.fx.flash = damp(g.renderer.fx.flash, 0, 5, dt);

    // ---------------- 霊視
    const want = playing && inp.sight && (this.sightOn ? this.sight > 0 : this.sight > SIGHT_MIN);
    if (want !== this.sightOn) {
      this.sightOn = want;
      audio.spiritSight?.(want);
      if (want && !this._hintSight) { this._hintSight = true; g.ui.toast('霊視 — il sent quand tu le regardes ainsi.', 4); }
    }
    if (this.sightOn) {
      this.sight = Math.max(0, this.sight - SIGHT_DRAIN * dt);
      // the gaze is felt: within 35 m it slowly becomes aware of you
      if (ai.distance < 35 && ['wander', 'search', 'dormant'].includes(ai.state)) {
        ai.awareness = Math.min(1, ai.awareness + dt * 0.13);
        if (ai.awareness > 0.3) ai.lastKnown.copy(p.pos);
      }
    } else this.sight = Math.min(1, this.sight + SIGHT_REGEN * dt);
    this.sightLevel = damp(this.sightLevel, this.sightOn ? 1 : 0, this.sightOn ? 5 : 3, dt);
    g.renderer.fx.sight = this.sightLevel;
    const lv = this.sightLevel;
    const xv = lv > 0.02 && ai.state !== 'banished' && g.state !== 'ending';
    for (const m of this.xray) m.visible = xv;
    this.xrayMat.opacity = lv * (0.75 + 0.25 * Math.sin(g.time * 6.0));
    for (const b of this.beacons) {
      const on = lv > 0.02 && b.live();
      b.s.visible = on;
      if (!on) continue;
      b.s.position.copy(b.pos); b.s.position.y += 0.3;
      const d = b.pos.distanceTo(g.camera.position);
      b.s.material.opacity = lv * clamp(1.2 - d / 140, 0.25, 1) * (0.75 + 0.25 * Math.sin(g.time * 2.5 + b.pos.x));
      b.s.scale.setScalar(1.2 + d * 0.035);
    }

    // ---------------- offerings
    for (let i = 0; i < this.offerings.length; i++) {
      if (this._taken[i]) continue;
      const m = this.offerings[i];
      m.material.emissiveIntensity = 0.25 + 0.15 * Math.sin(g.time * 2 + i);
      if (playing && Math.hypot(m.position.x - p.pos.x, m.position.z - p.pos.z) < 1.7) {
        this._taken[i] = true; m.visible = false;
        g.hands?.play('pickup');
        this.charges = Math.min(OFUDA_MAX, this.charges + 1);
        audio.ofudaPickup?.();
        g.ui.toast(this.charges >= OFUDA_MAX ? 'Un ofuda de plus. Tu ne peux pas en porter davantage.' : 'Un ofuda laissé au jizō. Il pourra le sceller.', 4);
      }
    }

    // ---------------- 札
    if (playing && inp.ofuda) this.useOfuda();
    if (playing && inp.fox) this.summonFox();
    this.updateSeal(dt);
    this.updateFox(dt);
    this.updateWard(dt);
    this.wisps.update(dt, window.devicePixelRatio || 1);
    this.sparks.update(dt, window.devicePixelRatio || 1);
    if (g.hands) g.hands.fx.flame.value = this._fox && this._fox.phase === 'hand' ? this.foxMat.uniforms.uInt.value : 0;
  }

  // the target must be close, in front and in plain sight
  _target() {
    const g = this.game, ai = g.ai;
    if (['banished', 'sealed', 'attack', 'dormant', 'apparition', 'vanish'].includes(ai.state)) return false;
    const chest = ai.rig.chestWorld(this._tmp);
    const cam = g.camera.position;
    const d = chest.distanceTo(cam);
    if (d > OFUDA_RANGE) return false;
    if (!g.playerLooksAt(chest, 0.82) && d > 2.5) return false;
    return g.world.colliders.segmentClear(cam.x, cam.z, chest.x, chest.z, 0.15, 0.05);
  }

  // 札: at the Errant when it is in reach, otherwise on the ground as a ward (only when danger is near)
  useOfuda() {
    const g = this.game, ai = g.ai;
    if (this._seal || g.hands?.busy()) return;
    if (this.charges <= 0) { g.ui.toast('Plus d’ofuda.', 2); return; }
    if (this._target()) { this._hintOfuda = true; this.throwOfuda(); return; }
    const danger = ai.distance < 26 && !['dormant', 'banished', 'apparition', 'vanish'].includes(ai.state);
    if (danger) { this.castWard(); return; }
    g.ui.toast(this._hintOfuda ? 'Garde-le. Lancé sur lui, il le scelle ; au sol, quand il approche, il trace un cercle.' : 'L’ofuda ne sert qu’au plus près : vise-le quand il approche, ou pose-le au sol pour t’entourer d’un cercle.', 3.5);
    this._hintOfuda = true;
  }

  throwOfuda() {
    const g = this.game;
    this.charges--;
    const go = () => {
      g.audio.ofudaThrow?.();
      const start = new THREE.Vector3();
      if (g.hands) g.hands.pinchPoint(start); else start.set(0.18, -0.12, -0.4).applyQuaternion(g.camera.quaternion).add(g.camera.position);
      this.held.visible = false;
      this._seal = { phase: 'fly', t: 0, start, burn: 0 };
      this.thrown.visible = true;
      this.thrown.material = this.paperMat;
      this.paperMat.emissiveIntensity = 0;
      this.thrown.position.copy(start);
    };
    if (!g.hands) { go(); return; }
    this._seal = { phase: 'cast', t: 0 };      // blocks a second throw during the gesture
    g.hands.play('ofuda', ev => {
      if (ev === 'draw') { this.held.visible = true; g.audio.handGesture?.('raise'); }
      if (ev === 'release') { g.audio.handGesture?.('flick'); go(); }
    });
  }

  castWard() {
    const g = this.game;
    if (this._ward && this._ward.t < WARD_TIME - 2) { g.ui.toast('Un cercle te protège déjà.', 2); return; }
    this.charges--;
    const go = () => {
      this.held.visible = false;
      this.endWard(true);
      const p = g.player.pos;
      this._ward = { t: 0, pos: new THREE.Vector3(p.x, g.world.terrain.heightAt(p.x, p.z), p.z), hit: 0 };
      this.ward.position.copy(this._ward.pos);
      this._fitWard();
      this.ward.visible = true;
      this.wardPos.set(p.x, this._ward.pos.y + 0.6, p.z);
      g.ai.ward = { pos: this._ward.pos, r: WARD_R };
      g.audio.kekkaiCast?.(this._ward.pos);
      g.renderer.fx.flash = Math.max(g.renderer.fx.flash, 0.05);
      this.sparks.emit(p.x, this._ward.pos.y + 0.05, p.z, 30, WARD_R * 1.6, 0.8);
      if (!this._hintWard) { this._hintWard = true; g.ui.toast('結界 — il ne peut pas entrer tant que tu restes dans le cercle.', 4); }
      g.stats.wards = (g.stats.wards || 0) + 1;
    };
    if (!g.hands) { go(); return; }
    g.hands.play('kekkai', ev => {
      if (ev === 'draw') { this.held.visible = true; g.audio.handGesture?.('raise'); }
      if (ev === 'slam') { g.audio.handGesture?.('slam'); go(); }
    });
  }

  // the ward disc follows the ground: a polar grid whose heights come from the terrain
  _wardDisc() {
    const rings = 10, seg = 64, R = WARD_R * 1.04;
    const pos = [0, 0, 0], idx = [];
    for (let j = 1; j <= rings; j++) for (let i = 0; i < seg; i++) {
      const a = i / seg * Math.PI * 2, r = R * j / rings;
      pos.push(Math.cos(a) * r, 0, Math.sin(a) * r);
    }
    for (let i = 0; i < seg; i++) idx.push(0, 1 + i, 1 + (i + 1) % seg);
    for (let j = 1; j < rings; j++) for (let i = 0; i < seg; i++) {
      const a = 1 + (j - 1) * seg + i, b = 1 + (j - 1) * seg + (i + 1) % seg, c = a + seg, d = b + seg;
      idx.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    return g;
  }
  _fitWard() {
    const P = this.wardDisc.geometry.attributes.position, T = this.game.world.terrain, c = this._ward.pos;
    for (let i = 0; i < P.count; i++) P.setY(i, T.heightAt(c.x + P.getX(i), c.z + P.getZ(i)) - c.y + 0.04);
    P.needsUpdate = true;
    this.wardDisc.geometry.computeBoundingSphere();
  }

  updateWard(dt) {
    const W = this._ward, g = this.game;
    this.wardMat.uniforms.uTime.value += dt; this.veilMat.uniforms.uTime.value += dt;
    if (!W) { g.audio.kekkaiHum?.(0); return; }
    W.t += dt;
    const k = Math.min(1, W.t / 0.35) * (W.t > WARD_TIME - 2 ? Math.max(0, (WARD_TIME - W.t) / 2) * (0.7 + 0.3 * Math.sin(W.t * 40)) : 1);
    W.hit = Math.max(0, W.hit - dt * 3);
    this.wardMat.uniforms.uK.value = k; this.wardMat.uniforms.uDraw.value = Math.min(1, W.t / 0.6);
    this.wardMat.uniforms.uHit.value = W.hit; this.veilMat.uniforms.uK.value = k * Math.min(1, W.t / 0.8); this.veilMat.uniforms.uHit.value = W.hit;
    this.wardLight.intensity = k * (2.2 + W.hit * 6);
    g.audio.kekkaiHum?.(k);
    if (Math.random() < dt * 6) { const a = Math.random() * 6.28; this.sparks.emit(W.pos.x + Math.cos(a) * WARD_R, W.pos.y + 0.05, W.pos.z + Math.sin(a) * WARD_R, 1, 0.1, 0.5); }
    if (W.t >= WARD_TIME) { g.audio.kekkaiBreak?.(); this.endWard(); }
  }

  // the Errant pressed against the ward (called by the AI)
  wardHit(at) {
    if (!this._ward) return;
    this._ward.hit = 1;
    this.sparks.emit(at.x, at.y, at.z, 10, 0.4, 0.9);
    this.game.audio.kekkaiHit?.(at);
  }

  endWard(silent) {
    if (this._ward && !silent) this.sparks.emit(this._ward.pos.x, this._ward.pos.y + 0.1, this._ward.pos.z, 24, WARD_R * 1.5, 1.0);
    this._ward = null; this.ward.visible = false; this.wardLight.intensity = 0;
    if (this.game.ai) this.game.ai.ward = null;
  }

  // 狐火 -----------------------------------------------------------
  summonFox() {
    const g = this.game;
    if (g.hands?.busy() || (this._fox && this._fox.phase === 'hand')) return;
    if (this.sight < FOX_COST) { g.ui.toast('Pas assez de 霊力 pour le feu follet.', 2); return; }
    this.sight -= FOX_COST;
    if (this.sightOn) { this.sightOn = false; g.audio.spiritSight?.(false); }
    const toss = () => {
      // aim: along the view, stopped by trunks, rocks and walls, floating above the ground
      const cam = g.camera, dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
      dir.y = Math.max(-0.2, Math.min(0.35, dir.y)); dir.normalize();
      const from = this.foxPos.clone();
      let dist = FOX_RANGE;
      for (let d = 1.5; d <= FOX_RANGE; d += 0.75) {
        const x = cam.position.x + dir.x * d, z = cam.position.z + dir.z * d;
        if (!g.world.colliders.segmentClear(cam.position.x, cam.position.z, x, z, 0.3, 0.05)) { dist = Math.max(1.5, d - 1); break; }
      }
      const tx = cam.position.x + dir.x * dist, tz = cam.position.z + dir.z * dist;
      const to = new THREE.Vector3(tx, g.world.terrain.heightAt(tx, tz) + 1.1, tz);
      this.foxFlame.removeFromParent(); g.scene.add(this.foxFlame);
      this.foxFlame.position.copy(from);
      this._fox = { phase: 'fly', t: 0, from, to, dur: 0.35 + dist * 0.045 };
      g.audio.kitsunebiThrow?.();
      g.audio.handGesture?.('flick');
    };
    const summon = () => {
      this.endFox(true);
      if (this._palmAnchor) {
        this._palmAnchor.add(this.foxFlame);
        this.foxFlame.position.set(0, -0.045, -0.035);     // above the palm (palm side is -Y in the bone frame)
      } else g.camera.add(this.foxFlame);
      this.foxFlame.visible = true;
      this._fox = { phase: 'hand', t: 0 };
      this.foxMat.uniforms.uInt.value = 0;
      g.audio.kitsunebiSummon?.();
      g.audio.handGesture?.('raise');
    };
    if (!g.hands) { summon(); this.foxFlame.getWorldPosition(this.foxPos); toss(); return; }
    g.hands.play('kitsunebi', ev => { if (ev === 'summon') summon(); if (ev === 'toss' && this._fox) toss(); });
  }

  updateFox(dt) {
    const F = this._fox, g = this.game, U = this.foxMat.uniforms;
    U.uTime.value += dt;
    if (!F) { this.foxLight.intensity = 0; return; }
    F.t += dt;
    if (F.phase === 'hand') {
      U.uInt.value = Math.min(1, F.t / 0.5) * (0.6 + 0.1 * Math.sin(F.t * 23));
      U.uSize.value = 0.025 + 0.04 * Math.min(1, F.t / 0.6);
      // its light sits a little ahead of the hand, so the palm is lit, not burnt
      this.foxFlame.getWorldPosition(this.foxPos);
      this.foxPos.add(this._tmp.set(0, 0.12, -0.3).applyQuaternion(g.camera.quaternion));
      this.foxLight.intensity = U.uInt.value * 1.4; this.foxLight.distance = 5;
      if (Math.random() < dt * 25) this.wisps.emit(this.foxPos.x, this.foxPos.y, this.foxPos.z, 1, 0.03, 0.25);
      return;
    }
    if (F.phase === 'fly') {
      const k = Math.min(1, F.t / F.dur), e = 1 - (1 - k) * (1 - k);
      this.foxFlame.position.lerpVectors(F.from, F.to, e);
      this.foxFlame.position.y += Math.sin(k * Math.PI) * 0.9;
      U.uSize.value = 0.08 + 0.5 * k; U.uInt.value = 1.2;
      this.wisps.emit(this.foxFlame.position.x, this.foxFlame.position.y, this.foxFlame.position.z, 2, 0.08, 0.1);
      if (k >= 1) {
        F.phase = 'float'; F.t = 0;
        g.audio.kitsunebiLoop?.(F.to);
        g.ai.lure = F.to;
        if (!this._hintFox) { this._hintFox = true; g.ui.toast('狐火 — il ira voir la flamme, et l’éteindra.', 4); }
      }
    } else if (F.phase === 'float') {
      const life = FOX_LIFE - F.t;
      this.foxFlame.position.set(F.to.x + Math.sin(F.t * 0.9) * 0.25, F.to.y + Math.sin(F.t * 1.7) * 0.18, F.to.z + Math.cos(F.t * 0.7) * 0.25);
      U.uSize.value = 0.62 + Math.sin(F.t * 5.3) * 0.05;
      U.uInt.value = Math.min(1, life / 1.5) * (1.5 + 0.2 * Math.sin(F.t * 17));
      if (Math.random() < dt * 14) this.wisps.emit(this.foxFlame.position.x, this.foxFlame.position.y + 0.05, this.foxFlame.position.z, 1, 0.12, 0.35);
      g.audio.kitsunebiLoopPos?.(this.foxFlame.position);
      if (life <= 0) this.endFox();
    } else if (F.phase === 'die') {
      U.uInt.value = Math.max(0, 1 - F.t / 0.25) * 2; U.uSize.value += dt * 2;
      if (F.t > 0.25) this.endFox(true);
    }
    if (this._fox && this._fox.phase !== 'hand') { this.foxPos.copy(this.foxFlame.position); this.foxLight.intensity = U.uInt.value * 7; this.foxLight.distance = 14; }
    const fp = this.foxFlame.position, pool = this._fox && (this._fox.phase === 'float' || this._fox.phase === 'die');
    this.foxPool.visible = !!pool;
    if (pool) {
      const gy = g.world.terrain.heightAt(fp.x, fp.z);
      this.foxPool.position.set(fp.x, gy + 0.06, fp.z);
      this.foxPool.material.opacity = Math.min(1, U.uInt.value) * 0.55 / (1 + Math.max(0, fp.y - gy - 1) * 0.5);
    }
  }

  // the Errant reached the flame (called by the AI)
  eatFox() {
    const F = this._fox;
    if (!F || F.phase !== 'float') return;
    const p = this.foxFlame.position;
    this.game.audio.kitsunebiDie?.(p);
    this.wisps.emit(p.x, p.y, p.z, 30, 0.5, 1.2);
    F.phase = 'die'; F.t = 0;
    this.game.audio.kitsunebiLoopStop?.();
    if (this.game.ai) this.game.ai.lure = null;
  }

  endFox(silent) {
    const F = this._fox;
    if (F && !silent && F.phase === 'float') { const p = this.foxFlame.position; this.wisps.emit(p.x, p.y, p.z, 16, 0.3, 0.8); this.game.audio.kitsunebiDie?.(p); }
    if (F && F.phase !== 'hand') this.game.audio.kitsunebiLoopStop?.();
    this._fox = null;
    this.foxFlame.visible = false; this.foxFlame.removeFromParent(); this.foxPool.visible = false;
    this.foxLight.intensity = 0;
    if (this.game.ai) this.game.ai.lure = null;
  }

  updateSeal(dt) {
    const S = this._seal;
    if (!S || S.phase === 'cast') return;
    const g = this.game, ai = g.ai, rig = ai.rig;
    S.t += dt;
    const chest = rig.chestWorld(this._tmp);
    // the talisman sits on the sternum, a little in front of the stitched mouth, facing out
    const fwd = this._tmp2.set(Math.sin(ai.yaw), 0, Math.cos(ai.yaw));
    const target = chest.clone().addScaledVector(fwd, 0.42).add(new THREE.Vector3(0, 0.12, 0));
    if (S.phase === 'fly') {
      const k = clamp(S.t / 0.28, 0, 1);
      const e = 1 - Math.pow(1 - k, 2);
      this.thrown.position.lerpVectors(S.start, target, e);
      this.thrown.position.y += Math.sin(k * Math.PI) * 0.25;
      this.thrown.rotation.set(S.t * 9, S.t * 14, S.t * 4);
      if (k >= 1) {
        S.phase = 'seal'; S.t = 0;
        ai.seal(g);
        if (g.audio.ofudaSeal) g.audio.ofudaSeal(target); else g.audio.errantScream(target);
        g.renderer.fx.flash = Math.max(g.renderer.fx.flash, 0.18);
        g.model.uniforms.uFlash.value = 2.0;
        g.world.embers.emit(target.x, target.y, target.z, 18, 0.25, 1.0);
        g.stats.sealed = (g.stats.sealed || 0) + 1;
      }
      return;
    }
    // sealed: stuck on the chest, burning from the edges
    this.thrown.position.copy(target);
    this.thrown.rotation.set(0, ai.yaw, 0.08 * Math.sin(S.t * 30) * (1 - S.t / SEAL_TIME));
    S.burn = clamp(S.t / SEAL_TIME, 0, 1);
    this.paperMat.emissiveIntensity = 0.12 + S.burn * S.burn * 2.4 + Math.random() * 0.15 * S.burn;
    this.thrown.scale.set(1.6, 1.6 * (1 - S.burn * 0.75), 1.6);
    if (Math.random() < dt * 14) g.world.embers.emit(target.x, target.y - 0.1, target.z, 1, 0.08, 0.6);
    if (S.t > SEAL_TIME || ai.state !== 'sealed') {
      g.world.embers.emit(target.x, target.y, target.z, 14, 0.2, 0.9);
      this.thrown.scale.setScalar(1.6);
      this.endSeal();
    }
  }

  hud() { return { sight: this.sight, sightOn: this.sightOn, charges: this.charges, fox: this.sight >= FOX_COST, foxOn: !!this._fox }; }
}

export { SEAL_TIME };

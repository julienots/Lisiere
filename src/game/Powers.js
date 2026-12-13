// Aki's two gifts from the shrine.
//  霊視 reishi (hold): the world drains to ink, the Errant shows as a red silhouette through fog and trees,
//      unlit tōrō and jizō offerings glow. Short gauge; the Errant slowly feels the gaze.
//  札 ofuda (tap): a paper talisman thrown at the Errant seals it in place, burning on its chest, then it
//      backs away. Rare charges: one at dusk, one per tōrō lit, one at each lonely jizō.
import * as THREE from 'three';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));

const SIGHT_DRAIN = 1 / 5.5;        // full gauge lasts 5.5 s
const SIGHT_REGEN = 1 / 45;         // and refills in 45 s
const SIGHT_MIN = 0.12;             // needed to open the eye
const OFUDA_MAX = 3;
const SEAL_TIME = 4.5;
const OFUDA_RANGE = 10;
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
    this._tmp = new THREE.Vector3(); this._tmp2 = new THREE.Vector3();
  }

  reset() {
    this.sight = 1; this.sightOn = false; this.sightLevel = 0;
    this.charges = 1;
    this._taken = this._taken.map(() => false);
    this.offerings.forEach(m => { m.visible = true; });
    this.endSeal();
  }

  // after a death: never leave the player empty-handed
  onRespawn() {
    this.sightOn = false;
    this.sight = Math.max(this.sight, 0.6);
    this.charges = Math.max(this.charges, 1);
    this.endSeal();
  }

  onToroLit() {
    this.charges = Math.min(OFUDA_MAX, this.charges + 1);
    this.sight = Math.min(1, this.sight + 0.5);
  }

  endSeal() {
    if (this._seal && this.game.ai.state === 'sealed') this.game.ai.setState('recoil');
    this._seal = null; this.thrown.visible = false;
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
        this.charges = Math.min(OFUDA_MAX, this.charges + 1);
        audio.ofudaPickup?.();
        g.ui.toast(this.charges >= OFUDA_MAX ? 'Un ofuda de plus. Tu ne peux pas en porter davantage.' : 'Un ofuda laissé au jizō. Il pourra le sceller.', 4);
      }
    }

    // ---------------- 札
    if (playing && inp.ofuda) this.throwOfuda();
    this.updateSeal(dt);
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

  throwOfuda() {
    const g = this.game;
    if (this._seal) return;
    if (this.charges <= 0) { g.ui.toast('Plus d’ofuda.', 2); return; }
    if (!this._target()) {
      g.ui.toast(this._hintOfuda ? 'Trop loin. Il doit être devant toi, à moins de dix pas.' : 'L’ofuda ne sert qu’au plus près : vise-le quand il approche.', 3);
      this._hintOfuda = true;
      return;
    }
    this._hintOfuda = true;
    this.charges--;
    g.audio.ofudaThrow?.();
    const cam = g.camera;
    const start = new THREE.Vector3(0.18, -0.12, -0.4).applyQuaternion(cam.quaternion).add(cam.position);
    this._seal = { phase: 'fly', t: 0, start, burn: 0 };
    this.thrown.visible = true;
    this.thrown.material = this.paperMat;
    this.paperMat.emissiveIntensity = 0;
    this.thrown.position.copy(start);
  }

  updateSeal(dt) {
    const S = this._seal;
    if (!S) return;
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
        g.renderer.fx.flash = Math.max(g.renderer.fx.flash, 0.25);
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

  hud() { return { sight: this.sight, sightOn: this.sightOn, charges: this.charges }; }
}

export { SEAL_TIME };

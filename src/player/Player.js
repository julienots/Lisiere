// First-person controller: movement with stamina, crouch, collisions, terrain following, head bob,
// footsteps per surface, noise emission for the AI, and the paper lantern (chōchin) held in the left hand.
import * as THREE from 'three';
import { PLAY_RADIUS, START, grassAt, streamField } from '../world/Layout.js';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const damp = (c, t, l, dt) => c + (t - c) * (1 - Math.exp(-l * dt));

function lanternGeometryParts() {
  // barrel profile with ribs
  const pts = [];
  const H = 0.30, R = 0.105;
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const r = R * Math.sin(Math.PI * (0.12 + t * 0.76)) * (1 + 0.035 * Math.cos(t * Math.PI * 22));
    pts.push(new THREE.Vector2(r, -H / 2 + t * H));
  }
  const body = new THREE.LatheGeometry(pts, 20);
  const capTop = new THREE.CylinderGeometry(0.052, 0.058, 0.035, 16); capTop.translate(0, H / 2 - 0.005, 0);
  const capBot = new THREE.CylinderGeometry(0.058, 0.052, 0.03, 16); capBot.translate(0, -H / 2 + 0.005, 0);
  const wire = new THREE.TorusGeometry(0.03, 0.004, 6, 16); wire.rotateY(Math.PI / 2); wire.translate(0, H / 2 + 0.04, 0);
  const stick = new THREE.CylinderGeometry(0.009, 0.012, 0.8, 6); stick.translate(0, 0.4, 0);
  const cord = new THREE.CylinderGeometry(0.0025, 0.0025, 0.1, 4); cord.translate(0, H / 2 + 0.07, 0);
  const tip = new THREE.SphereGeometry(0.014, 8, 6);
  return { body, caps: [capTop, capBot, wire, cord], stick, tip };
}

function paperMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xe8c89a, emissive: 0xff8a30, emissiveIntensity: 1.0, roughness: 0.8, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uGlow = { value: 1 };
    m.userData.shader = sh;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vLP; uniform float uGlow;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{ float rib = smoothstep(0.35, 0.5, abs(fract(vLP.y * 70.0) - 0.5));
  float a = atan(vLP.z, vLP.x);
  // a large painted mon (black circle with a vermilion character) on one side
  float mon = smoothstep(0.042, 0.038, length(vec2(a * 0.105 - 0.0, vLP.y)));
  vec3 e = totalEmissiveRadiance * (1.0 - rib * 0.55) * uGlow;
  e *= mix(1.0, 0.12, mon);
  float hot = smoothstep(0.12, 0.0, abs(vLP.y)) * 0.6;
  totalEmissiveRadiance = e * (0.8 + hot);
  diffuseColor.rgb *= (1.0 - rib * 0.4) * mix(1.0, 0.2, mon); }`);
  };
  return m;
}

export class Player {
  constructor(camera, world, audio) {
    this.camera = camera;
    this.world = world;
    this.audio = audio;
    this.pos = new THREE.Vector3(START.x, 0, START.z);
    this.pos.y = world.terrain.heightAt(this.pos.x, this.pos.z);
    this.vel = new THREE.Vector3();
    this.yaw = START.yaw; this.pitch = 0;
    this.eye = 1.58; this.crouched = false;
    this.stamina = 1; this.exhausted = false;
    this.bob = 0; this.stepDist = 0; this.stepSide = 1;
    this.noise = 0;          // 0..1 how loud the player is this frame (AI hearing)
    this.speed = 0;
    this.lanternOn = true;
    this.hidden = false;
    this.inGrass = false;
    this.locked = false;     // camera driven by a cutscene
    this.shake = 0; this.fear = 0;
    this.radius = 0.32;
    this.lookOverride = null;

    // lantern viewmodel
    this.lantern = new THREE.Group();
    const parts = lanternGeometryParts();
    this.paper = paperMaterial();
    const lacquer = new THREE.MeshStandardMaterial({ color: 0x0c0a09, roughness: 0.35, metalness: 0.2 });
    const wood = new THREE.MeshStandardMaterial({ color: 0x3b2618, roughness: 0.8 });
    this.lanternBody = new THREE.Mesh(parts.body, this.paper);
    this.lantern.add(this.lanternBody);
    for (const c of parts.caps) this.lantern.add(new THREE.Mesh(c, lacquer));
    this.lanternPivot = new THREE.Group();     // pendulum pivot at the stick tip
    this.lanternPivot.add(this.lantern);
    this.lantern.position.set(0, -0.255, 0);
    this.lanternHolder = new THREE.Group();
    this.lanternHolder.add(this.lanternPivot);
    // bamboo stick from the hand (off screen, bottom left) to the pivot
    this.stick = new THREE.Mesh(parts.stick, wood);
    this.stick.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(-0.55, -0.5, 0.45).normalize());
    this.stick.add(new THREE.Mesh(parts.tip, wood));
    this.lanternHolder.add(this.stick);
    this.lanternHolder.traverse(o => { if (o.isMesh) { o.renderOrder = 10; o.frustumCulled = false; } });
    this.lanternHolder.position.set(-0.4, -0.24, -0.66);
    this.lanternHolder.scale.setScalar(0.72);
    camera.add(this.lanternHolder);
    this.light = new THREE.PointLight(0xffa25a, 0, 15, 1.7);
    this.light.position.set(0, 0, 0);
    this.lantern.add(this.light);
    this.swing = { ax: 0, az: 0, vx: 0, vz: 0 };
    this.lanternLevel = 1;
    this.lanternWorld = new THREE.Vector3();
    this.flicker = 0;
    this._lastVelLocal = new THREE.Vector3();
  }

  reset(pos, yaw) {
    this.pos.set(pos.x, this.world.terrain.heightAt(pos.x, pos.z), pos.z);
    this.yaw = yaw; this.pitch = 0; this.vel.set(0, 0, 0);
    this.stamina = 1; this.exhausted = false; this.crouched = false; this.eye = 1.58;
    this.locked = false; this.lookOverride = null; this.fear = 0; this.shake = 0;
  }

  toggleLantern() {
    this.lanternOn = !this.lanternOn;
    this.audio?.lanternToggle(this.lanternOn);
  }

  update(dt, inp, settings) {
    const T = this.world.terrain;
    if (!this.locked) {
      this.yaw -= inp.lookDx;
      this.pitch = clamp(this.pitch - inp.lookDy, -1.35, 1.25);
      if (inp.crouch) this.crouched = !this.crouched;
      if (inp.lantern) this.toggleLantern();
    }
    // movement
    let mx = this.locked ? 0 : inp.move.x, my = this.locked ? 0 : inp.move.y;
    const wantsSprint = inp.sprint && my > 0.3 && !this.crouched && !this.exhausted && !this.locked;
    if (wantsSprint) this.crouched = false;
    let target = this.crouched ? 1.15 : wantsSprint ? 4.7 : 2.15;
    // terrain slope and water slow you down
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    const ahead = T.heightAt(this.pos.x + fx * 0.6, this.pos.z + fz * 0.6) - this.pos.y;
    if (ahead > 0.15) target *= clamp(1 - (ahead - 0.15) * 0.8, 0.45, 1);
    const inWater = streamField(this.pos.x, this.pos.z) < 0.2;
    if (inWater) target *= 0.6;
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    const wish = new THREE.Vector3(fx * my + rx * mx, 0, fz * my + rz * mx);
    const wl = Math.min(wish.length(), 1);
    if (wl > 1e-3) wish.normalize().multiplyScalar(target * wl);
    const accel = wl > 1e-3 ? 9 : 11;
    this.vel.x = damp(this.vel.x, wish.x, accel, dt);
    this.vel.z = damp(this.vel.z, wish.z, accel, dt);
    const prev = this.pos.clone();
    this.pos.x += this.vel.x * dt; this.pos.z += this.vel.z * dt;
    this.world.colliders.resolve(this.pos, this.radius);
    const r = Math.hypot(this.pos.x, this.pos.z);
    if (r > PLAY_RADIUS) { this.pos.x *= PLAY_RADIUS / r; this.pos.z *= PLAY_RADIUS / r; }
    // steep slopes block
    const ny = T.normalAt(this.pos.x, this.pos.z).y;
    if (ny < 0.66) { this.pos.x = prev.x; this.pos.z = prev.z; }
    const gy = T.heightAt(this.pos.x, this.pos.z);
    this.pos.y = damp(this.pos.y, gy, 18, dt);
    const moved = Math.hypot(this.pos.x - prev.x, this.pos.z - prev.z);
    this.speed = moved / Math.max(dt, 1e-4);

    // stamina
    const sprinting = wantsSprint && this.speed > 3;
    if (this.breathHeld) this.stamina -= dt * 0.13;     // holding the breath burns the air reserve
    else if (sprinting) this.stamina -= dt / 6.5;
    else this.stamina += dt / (this.crouched ? 6 : 8.5) * (this.speed < 0.3 ? 1.4 : 1);
    this.stamina = clamp(this.stamina, 0, 1);
    if (this.stamina <= 0.01) this.exhausted = true;
    if (this.exhausted && this.stamina > 0.35) this.exhausted = false;

    // crouch eye height
    this.eye = damp(this.eye, this.crouched ? 0.98 : 1.58, 8, dt);

    // hiding: crouched inside tall grass with the lantern off (or crouched and dark and still)
    this.inGrass = grassAt(this.pos.x, this.pos.z) > 0.12;
    this.hidden = this.crouched && this.inGrass && !this.lanternOn;

    // noise for the AI
    let n = this.speed < 0.2 ? 0 : sprinting ? 1 : this.crouched ? 0.12 : 0.4;
    if (inWater && this.speed > 0.2) n = Math.max(n, 0.7);
    this.noise = n;

    // footsteps and head bob
    const strideLen = sprinting ? 1.25 : this.crouched ? 0.6 : 0.82;
    this.stepDist += moved;
    if (this.stepDist > strideLen) {
      this.stepDist -= strideLen;
      this.stepSide *= -1;
      const surf = inWater ? 'water' : this.inGrass ? 'grass' : T.surfaceAt(this.pos.x, this.pos.z);
      const map = { water: 'leaves', mud: 'moss', stone: 'stone', dirt: 'dirt', moss: 'moss', leaves: 'leaves', grass: 'grass' };
      this.audio?.footstep(inWater ? 'leaves' : (map[surf] || 'leaves'), sprinting ? 1 : this.crouched ? 0.25 : 0.55);
      if (settings?.vibration && sprinting && navigator.vibrate) navigator.vibrate(8);
    }
    const bobAmt = (sprinting ? 0.055 : this.crouched ? 0.018 : 0.03) * clamp(this.speed / 2, 0, 1.4);
    this.bob += moved / strideLen * Math.PI;
    const bobY = Math.abs(Math.sin(this.bob)) * bobAmt * 1.6 - bobAmt * 0.8;
    const bobX = Math.cos(this.bob) * bobAmt * 0.8;

    // camera
    this.shake = Math.max(0, this.shake - dt * 1.5);
    const sh = this.shake * this.shake;
    const t = performance.now() * 0.001;
    const cam = this.camera;
    cam.position.set(this.pos.x, this.pos.y + this.eye + bobY, this.pos.z);
    cam.position.x += rx * bobX; cam.position.z += rz * bobX;
    let yaw = this.yaw, pitch = this.pitch;
    if (this.lookOverride) {
      const d = this.lookOverride.clone().sub(cam.position);
      const ty = Math.atan2(-d.x, -d.z), tp = Math.atan2(d.y, Math.hypot(d.x, d.z));
      this.yaw += angle(ty - this.yaw) * (1 - Math.exp(-12 * dt));
      this.pitch += (tp - this.pitch) * (1 - Math.exp(-12 * dt));
      yaw = this.yaw; pitch = this.pitch;
    }
    const breathe = Math.sin(t * (this.exhausted ? 5 : 1.4)) * (this.exhausted ? 0.012 : 0.004);
    cam.rotation.set(0, 0, 0);
    cam.rotation.order = 'YXZ';
    cam.rotation.y = yaw + (Math.sin(t * 37) * 0.02 + Math.sin(t * 23) * 0.015) * sh;
    cam.rotation.x = pitch + breathe + (Math.sin(t * 41) * 0.02) * sh;
    cam.rotation.z = -mx * 0.015 + bobX * 0.15 + Math.sin(t * 29) * 0.015 * sh;

    // lantern pendulum: driven by acceleration in camera space
    const velLocal = this.vel.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.yaw);
    const acc = velLocal.clone().sub(this._lastVelLocal).divideScalar(Math.max(dt, 1e-4));
    this._lastVelLocal.copy(velLocal);
    const s = this.swing;
    const g = 22, dmp = 2.2;
    s.vx += (-g * s.ax - dmp * s.vx - acc.z * 0.9 - inp.lookDy * 8) * dt;
    s.vz += (-g * s.az - dmp * s.vz + acc.x * 0.9 + inp.lookDx * 14) * dt;
    s.ax = clamp(s.ax + s.vx * dt, -0.7, 0.7); s.az = clamp(s.az + s.vz * dt, -0.7, 0.7);
    this.lanternPivot.rotation.set(s.ax + Math.sin(this.bob) * bobAmt * 1.5, 0, s.az);
    this.lanternHolder.position.set(-0.4 + bobX * 0.3, -0.24 + bobY * 0.5 - (this.crouched ? 0.03 : 0), -0.66);
    this.lanternHolder.rotation.z = this.lanternOn ? 0 : 0;
    // lantern lighting: on/off fade, candle flicker, dimmer when hiding the light
    this.flicker += dt;
    const fl = 0.88 + Math.sin(this.flicker * 11.3) * 0.05 + Math.sin(this.flicker * 17.9) * 0.04 + (Math.random() - 0.5) * 0.04;
    this.lanternLevel = damp(this.lanternLevel, this.lanternOn ? 1 : 0, this.lanternOn ? 5 : 9, dt);
    this.light.intensity = this.lanternLevel * fl * 8.5;
    this.paper.emissiveIntensity = 0.05 + this.lanternLevel * fl * 0.62;
    this.lanternHolder.visible = true;
    this.lantern.getWorldPosition(this.lanternWorld);
  }
}

function angle(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }

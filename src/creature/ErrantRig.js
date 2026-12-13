// Procedural runtime rig for the Errant.
//
// The source rig has 20 point joints with no hierarchy: limb segments are skinned between two joints. This class
// drives those joints every frame:
//   * digitigrade legs (pelvis -> knee -> ankle -> foot) solved with an analytic 2-bone IK plus a metatarsal whose
//     pitch follows the gait (heel lift), knee pole that follows the foot direction, reach clamp at 98.5 %
//   * joint rotations are built from twist-stable segment frames and averaged at shared joints, so limb volumes
//     rotate instead of shearing
//   * terrain-adaptive feet (runtime port of the Terrain Adaptive Rig bake): planted feet are locked in world space,
//     four probes fit the ground plane, surfaces sink the foot, the pelvis drops by the smoothed lowest offset
//   * procedural stepping: a foot steps when its planted position drifts too far from where the body needs it; the
//     swing follows an arc above the smoothed terrain and retargets while in flight
//   * creature acting layers: breathing, head tics, finger twitches, scream, lunge, light recoil, stalk crouch, run lean
import * as THREE from 'three';
import { MODEL_SCALE } from './ErrantModel.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const Q = () => new THREE.Quaternion();
const X = V(1, 0, 0), Y = V(0, 1, 0), Z = V(0, 0, 1);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const smooth = t => t * t * (3 - 2 * t);
const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));

// quaternion of a frame whose Y axis is `dir` and whose X axis is as close as possible to `side`
const _m = new THREE.Matrix4(), _a = V(), _b = V(), _c = V();
function frameQuat(dir, side, out) {
  _b.copy(dir).normalize();
  _c.crossVectors(side, _b).normalize();     // z = side x dir
  if (_c.lengthSq() < 1e-8) _c.set(0, 0, 1);
  _a.crossVectors(_b, _c).normalize();       // x = dir x z
  _m.makeBasis(_a, _b, _c);
  return out.setFromRotationMatrix(_m);
}

// analytic two-bone IK; returns the middle joint position. pole: preferred bend direction
function solve2(root, target, l1, l2, pole, out, reach = 0.985) {
  const d = _a.subVectors(target, root);
  let len = d.length();
  const maxL = (l1 + l2) * reach, minL = Math.abs(l1 - l2) * 1.05 + 1e-3;
  const dirN = d.clone().normalize();
  len = clamp(len, minL, maxL);
  const cosA = clamp((l1 * l1 + len * len - l2 * l2) / (2 * l1 * len), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  const perp = pole.clone().sub(dirN.clone().multiplyScalar(pole.dot(dirN)));
  if (perp.lengthSq() < 1e-8) perp.set(0, 0, 1);
  perp.normalize();
  out.copy(root).addScaledVector(dirN, cosA * l1).addScaledVector(perp, sinA * l1);
  return len;
}

const MODES = {
  idle: { stepTime: 0.5, stepH: 0.10, crouch: 0.0, lean: 0.10, lead: 0.0, arm: 0.2 },
  walk: { stepTime: 0.58, stepH: 0.17, crouch: 0.02, lean: 0.16, lead: 0.55, arm: 0.6 },
  stalk: { stepTime: 0.82, stepH: 0.13, crouch: 0.14, lean: 0.34, lead: 0.5, arm: 0.35 },
  run: { stepTime: 0.30, stepH: 0.30, crouch: 0.07, lean: 0.55, lead: 0.62, arm: 1.0 },
  scream: { stepTime: 0.5, stepH: 0.1, crouch: 0.08, lean: -0.25, lead: 0, arm: 0 },
  attack: { stepTime: 0.25, stepH: 0.15, crouch: 0.12, lean: 0.45, lead: 0.4, arm: 0 },
  recoil: { stepTime: 0.4, stepH: 0.14, crouch: 0.10, lean: -0.15, lead: 0.4, arm: 0 },
  frozen: { stepTime: 0.5, stepH: 0.1, crouch: 0.0, lean: 0.05, lead: 0, arm: 0 },
};

export class ErrantRig {
  constructor(model, terrain) {
    this.model = model;
    this.terrain = terrain;
    this.b = model.bones;
    const S = MODEL_SCALE;
    this.S = S;

    // root object in the world (ground point under the creature, yaw = facing)
    this.root = new THREE.Group();
    this.root.name = 'errant';
    this.pivot = new THREE.Group();
    this.pivot.scale.setScalar(S);
    this.root.add(this.pivot);
    model.scene.position.set(0, 10.53, 0);
    this.pivot.add(model.scene);

    const b = this.b;
    const rp = name => b[name].position.clone();
    // rest pose in Racine space (model units)
    this.rest = {
      B: rp('Bassin'), S: rp('Souffle'), T: rp('Tete'),
      legs: ['G', 'D'].map(s => ({ s, K: rp('Genou_' + s), A: rp('Cheville_' + s), F: rp('Pied_' + s) })),
      arms: ['G', 'D'].map(s => ({ s, C: rp('Coude_' + s), M: rp('Main_' + s) })),
      fingers: {},
    };
    for (const s of ['G', 'D']) for (const f of ['Majeur', 'Annulaire', 'Auriculaire']) this.rest.fingers[f + '_' + s] = b[f + '_' + s].quaternion.clone();
    const R = this.rest;

    // legs
    this.legs = R.legs.map((L, i) => {
      const sign = L.s === 'G' ? 1 : -1;
      const l1 = L.K.distanceTo(R.B), l2 = L.A.distanceTo(L.K), l3 = L.F.distanceTo(L.A);
      const meta0 = L.A.clone().sub(L.F);                          // foot -> ankle in rest (foot frame = identity)
      // rest pole: knee offset from the hip-ankle line
      const ha = L.A.clone().sub(R.B).normalize();
      const pole0 = L.K.clone().sub(R.B); pole0.sub(ha.clone().multiplyScalar(pole0.dot(ha))).normalize();
      // rest segment frames
      const side0 = V(sign, 0, 0);
      const qThigh0 = frameQuat(L.K.clone().sub(R.B), side0, Q());
      const qShin0 = frameQuat(L.A.clone().sub(L.K), side0, Q());
      return {
        s: L.s, sign, l1, l2, l3, meta0, pole0, qThigh0, qShin0,
        neutral: V(sign * 1.72, 0, (L.F.z + R.legs[1 - i].F.z) / 2 + 0.0),
        world: V(), planted: true, swing: 0, from: V(), to: V(), lift: 0, yaw: 0, groundN: V(0, 1, 0), sink: 0,
        sinkTarget: 0, stepTimer: 0, lastStep: 0, contact: 1,
        // outputs (Racine space)
        K: V(), A: V(), F: V(), qFoot: Q(),
      };
    });
    this.arms = R.arms.map(A => {
      const sign = A.s === 'G' ? 1 : -1;
      const C = A.C.clone().sub(R.S), M = A.M.clone().sub(R.S);
      const l1 = C.length(), l2 = A.M.distanceTo(A.C);
      const hm = M.clone().normalize();
      const pole0 = C.clone(); pole0.sub(hm.clone().multiplyScalar(pole0.dot(hm))).normalize();
      const side0 = V(sign, 0, 0);
      return {
        s: A.s, sign, C0: C, M0: M, l1, l2, pole0, side0,
        qUpper0: frameQuat(C.clone(), V(0, 0, 1), Q()), qFore0: frameQuat(M.clone().sub(C), V(0, 0, 1), Q()),
        hand: M.clone(), handVel: V(), curl: 0, curlT: 0, twitch: 0,
      };
    });

    // state
    this.yaw = 0;
    this.pos = V();
    this.vel = V();
    this.mode = 'idle';
    this.blend = { crouch: 0, lean: 0.1, arm: 0.2 };
    this.pelvisY = R.B.y; this.pelvisVY = 0;
    this.pelvisOff = V();
    this.bodyGround = 0;
    this.headQ = Q(); this.headTarget = Q();
    this.lookYaw = 0; this.lookPitch = 0; this.tic = { t: 0, roll: 0, yaw: 0, next: 2 };
    this.time = 0;
    this.breath = 0;
    this.screamT = 0; this.attackT = 0;
    this.sway = V(); this.swayVel = V(); this.lastChest = V();
    this.onStep = null;
    this.stepCount = 0;
    this.maxStretch = 0;   // diagnostics: largest leg stretch ratio seen
    this.slideErr = 0;     // diagnostics: largest planted-foot drift (m)
    this._tmp = { v: V(), w: V(), q: Q(), q2: Q(), m: new THREE.Matrix4() };
  }

  // world <-> Racine space
  toRig(w, out) { return out.copy(w).sub(this.pos).applyAxisAngle(Y, -this.yaw).divideScalar(this.S); }
  toWorld(r, out) { return out.copy(r).multiplyScalar(this.S).applyAxisAngle(Y, this.yaw).add(this.pos); }

  place(pos, yaw) {
    this.pos.copy(pos); this.yaw = yaw;
    this.root.position.copy(pos); this.root.rotation.y = yaw;
    for (const L of this.legs) {
      const w = this.toWorld(L.neutral, V());
      w.y = this.terrain.heightAt(w.x, w.z);
      L.world.copy(w); L.planted = true; L.swing = 0; L.yaw = yaw; L.plantPos = w.clone(); L.lift = 0; L.sink = 0;
    }
    this.pelvisY = this.rest.B.y; this.pelvisVY = 0; this.bodyGround = 0; this.vel.set(0, 0, 0);
    this.sway.set(0, 0, 0); this.swayVel.set(0, 0, 0); this._lastChestW = null; this._cvPrev = null;
  }

  // ------------------------------------------------------------------ main update
  update(dt, c) {
    dt = Math.min(dt, 1 / 20);
    this.time += dt;
    const S = this.S, R = this.rest;
    const mode = MODES[c.mode] ? c.mode : 'idle';
    this.mode = mode;
    const P = MODES[mode];
    const speedMul = c.speedMul || 1;

    // body transform from the controller; a jump of more than 2 m is a teleport, not motion
    if (this.pos.distanceTo(c.pos) > 2 || !isFinite(this.pelvisY)) this.place(c.pos, c.yaw);
    const prevPos = this._tmp.v.copy(this.pos);
    this.pos.copy(c.pos);
    this.vel.copy(this.pos).sub(prevPos).divideScalar(Math.max(dt, 1e-4));
    this.vel.y = 0;
    this.yaw = c.yaw;
    this.root.position.copy(this.pos);
    this.root.rotation.y = this.yaw;
    const speed = this.vel.length();

    this.blend.crouch = damp(this.blend.crouch, P.crouch + (c.extraCrouch || 0), 4, dt);
    this.blend.lean = damp(this.blend.lean, P.lean + clamp(speed * 0.03, 0, 0.12), 3, dt);
    this.blend.arm = damp(this.blend.arm, P.arm, 3, dt);

    // ---------------------------------------------------------- stepping
    // cadence adapts to speed so a foot never has to travel more than maxStride per step
    const run = mode === 'run' || mode === 'attack';
    const maxStride = (run ? 1.55 : 0.85) * (c.strideMul || 1);
    const cycleK = run ? 1.25 : 2.3;            // walk: one foot at a time (+gap); run: overlapping swings
    const stepTime = clamp(maxStride / (cycleK * Math.max(speed, 0.05)), run ? 0.2 : 0.3, P.stepTime / Math.sqrt(speedMul));
    const tmpT = V();
    let swinging = 0, maxSwingProg = 0;
    for (const L of this.legs) if (!L.planted) { swinging++; maxSwingProg = Math.max(maxSwingProg, L.swing); }
    // desired foot targets
    const targets = this.legs.map(L => {
      const t = this.toWorld(L.neutral, V());
      t.addScaledVector(this.vel, stepTime * P.lead + 0.04);
      t.y = this.terrain.heightAt(t.x, t.z);
      return t;
    });
    const errs = this.legs.map((L, i) => Math.hypot(L.world.x - targets[i].x, L.world.z - targets[i].z));
    const thresh = Math.max(0.09, Math.min(speed * stepTime * 0.9, maxStride * 0.5));
    const order = errs[0] >= errs[1] ? [0, 1] : [1, 0];
    for (const i of order) {
      const L = this.legs[i];
      L.stepTimer += dt;
      if (!L.planted) continue;
      const other = this.legs[1 - i];
      const otherOk = other.planted ? other.stepTimer > stepTime * 0.18 : (run && other.swing > 0.5);
      const yawErr = Math.abs(angleDiff(L.yaw, this.yaw));
      const need = errs[i] > thresh || yawErr > 0.6 || (speed < 0.05 && errs[i] > 0.07 && L.stepTimer > 0.6);
      const emergency = errs[i] > maxStride * 1.4;     // fell behind (teleport, hard turn): step regardless
      if (errs[i] > 3) { L.world.copy(targets[i]); L.plantPos = L.world.clone(); continue; }
      if (need && ((otherOk && swinging < (run ? 2 : 1)) || (emergency && swinging < 2))) {
        L.planted = false; L.swing = 0; L.from.copy(L.world); L.to.copy(targets[i]); L.stepTimer = 0;
        L.fromYaw = L.yaw;
        L.lastStepTime = stepTime * (0.9 + Math.random() * 0.18) * (L.s === 'D' ? 1.04 : 0.97) * (emergency ? 0.7 : 1); // asymmetric
        swinging++;
      }
    }
    for (let i = 0; i < 2; i++) {
      const L = this.legs[i];
      if (L.planted) {
        // locked in world space; only sink settles
        L.sink = damp(L.sink, L.sinkTarget, 1 / Math.max(0.05, L.settle || 0.1), dt);
        L.contact = damp(L.contact, 1, 20, dt);
        continue;
      }
      const st = L.lastStepTime || stepTime;
      L.swing = Math.min(1, L.swing + dt / st);
      if (L.swing < 0.65) L.to.lerp(targets[i], 0.35);  // retarget in flight
      const t = L.swing, e = smooth(t);
      const x = L.from.x + (L.to.x - L.from.x) * e, z = L.from.z + (L.to.z - L.from.z) * e;
      // ground under the swing foot, smoothed by probing ahead and behind (never clips bumps)
      const g0 = this.terrain.heightAt(x, z);
      const g1 = this.terrain.heightAt(x + (L.to.x - L.from.x) * 0.15, z + (L.to.z - L.from.z) * 0.15);
      const base = Math.max(g0, g1, L.from.y + (L.to.y - L.from.y) * e);
      const arc = Math.pow(Math.sin(Math.PI * t), 0.75) * P.stepH * (0.8 + Math.min(Math.hypot(L.to.x - L.from.x, L.to.z - L.from.z), 1.5) * 0.3);
      L.world.set(x, base + arc, z);
      L.yaw = L.fromYaw + angleDiff(this.yaw, L.fromYaw) * e;
      L.contact = 1 - Math.sin(Math.PI * t);
      L.sink = damp(L.sink, 0, 12, dt);
      if (L.swing >= 1) {
        L.planted = true; L.stepTimer = 0;
        L.world.y = this.terrain.heightAt(L.world.x, L.world.z);
        const surf = this.terrain.surfaceAt(L.world.x, L.world.z);
        const prof = SURF[surf] || SURF.leaves;
        L.sinkTarget = prof.sink * (1 + clamp(speed / 5, 0, 1) * 0.6);
        L.settle = prof.settle;
        L.plantPos = L.world.clone();
        this.pelvisVY -= (0.6 + speed * 0.45) * (mode === 'run' ? 1.6 : 1);   // weight lands
        this.stepCount++;
        if (this.onStep) this.onStep(L.world, clamp(0.35 + speed / 6, 0, 1), surf, L.s);
      }
    }
    // diagnostics: planted feet must not move
    for (const L of this.legs) if (L.planted && L.plantPos) this.slideErr = Math.max(this.slideErr, Math.hypot(L.world.x - L.plantPos.x, L.world.z - L.plantPos.z));

    // ---------------------------------------------------------- feet in rig space with terrain fit
    for (const L of this.legs) {
      const fw = L.world;
      // four probes (heel, toe, inner, outer) fit the ground plane
      const fyaw = L.yaw;
      const fx = Math.sin(fyaw), fz = Math.cos(fyaw);
      const hl = 0.10, hw = 0.07;
      const hToe = this.terrain.heightAt(fw.x + fx * hl, fw.z + fz * hl), hHeel = this.terrain.heightAt(fw.x - fx * hl, fw.z - fz * hl);
      const hIn = this.terrain.heightAt(fw.x + fz * hw, fw.z - fx * hw), hOut = this.terrain.heightAt(fw.x - fz * hw, fw.z + fx * hw);
      const tF = V(fx * 2 * hl, hToe - hHeel, fz * 2 * hl);
      const tS = V(fz * 2 * hw, hIn - hOut, -fx * 2 * hw);
      const n = V().crossVectors(tF, tS).normalize();
      if (n.y < 0) n.negate();
      // clamp tilt to 35 degrees, blend in with contact
      const ang = Math.min(n.angleTo(Y), 0.61) * L.contact;
      const ax = V().crossVectors(Y, n);
      const qTilt = ax.lengthSq() > 1e-8 ? Q().setFromAxisAngle(ax.normalize(), ang) : Q();
      L.groundN.copy(n);
      // to rig space
      const local = this.toRig(V(fw.x, fw.y - L.sink, fw.z), V());
      local.y += R.legs[this.legs.indexOf(L)].F.y + 0.05; // foot joint sits above the sole
      L.F.copy(local);
      const qYaw = Q().setFromAxisAngle(Y, angleDiff(fyaw, this.yaw));
      const qTiltLocal = qTilt.clone(); // tilt axis is in world; rotate into rig space
      const yawInv = Q().setFromAxisAngle(Y, -this.yaw);
      qTiltLocal.premultiply(yawInv).multiply(Q().setFromAxisAngle(Y, this.yaw));
      L.qFoot.copy(qTiltLocal).multiply(qYaw);
    }

    // ---------------------------------------------------------- pelvis
    const off0 = (this.legs[0].F.y - R.legs[0].F.y), off1 = (this.legs[1].F.y - R.legs[1].F.y);
    // weighted toward the planted foot; lowest offset dominates so the reach holds
    const lowOff = Math.min(off0, off1) * 0.7 + (off0 + off1) * 0.15;
    this.bodyGround = damp(this.bodyGround, lowOff, 10, dt);
    const crouch = this.blend.crouch;
    // breathing and acting
    this.breath += dt * (mode === 'run' ? 3.2 : mode === 'stalk' ? 1.1 : 1.6);
    const breathe = Math.sin(this.breath) * 0.08;
    let actPelvis = 0;
    if (mode === 'scream') { this.screamT += dt; actPelvis = -0.5 * Math.min(1, this.screamT * 3); } else this.screamT = 0;
    if (mode === 'attack') this.attackT += dt; else this.attackT = 0;
    const targetY = R.B.y * (1 - crouch) + this.bodyGround + actPelvis;
    // spring with landing impulses (weight)
    const k = 60, d = 11;
    this.pelvisVY += ((targetY - this.pelvisY) * k - this.pelvisVY * d) * dt;
    this.pelvisY += this.pelvisVY * dt;
    // lateral shift toward the support foot, list and twist with the swing leg
    let swingSide = 0, swingProg = 0;
    for (const L of this.legs) if (!L.planted) { swingSide = L.sign; swingProg = L.swing; }
    const latT = -swingSide * 0.16 * Math.sin(Math.PI * swingProg) * (mode === 'run' ? 0.5 : 1);
    this.pelvisOff.x = damp(this.pelvisOff.x, latT, 8, dt);
    const lean = this.blend.lean;
    const pelvis = V(this.pelvisOff.x, this.pelvisY, R.B.z - lean * 0.9);
    // reach guarantee: lower the pelvis if a leg cannot reach (98.5 %)
    for (const L of this.legs) {
      const A = this._ankle(L, pelvis, V());
      const dist = A.distanceTo(pelvis);
      const maxL = (L.l1 + L.l2) * 0.985;
      if (dist > maxL) {
        const dx = A.x - pelvis.x, dz = A.z - pelvis.z;
        const h = Math.sqrt(Math.max(maxL * maxL - dx * dx - dz * dz, 0));
        const ny = A.y + h;
        if (ny < pelvis.y) { pelvis.y = Math.max(ny, R.B.y * 0.55 + this.bodyGround); this.pelvisY = Math.min(this.pelvisY, pelvis.y + 0.05); }
      }
    }
    const roll = swingSide * 0.07 * Math.sin(Math.PI * swingProg);
    let twist = 0;
    for (const L of this.legs) if (!L.planted) twist = L.sign * 0.09 * (L.swing - 0.5) * (mode === 'run' ? 1.6 : 1);
    const qPelvis = Q().setFromEuler(new THREE.Euler(lean * 0.35, twist, roll, 'YXZ'));
    this.b.Bassin.position.copy(pelvis);
    this.b.Bassin.quaternion.copy(qPelvis);

    // ---------------------------------------------------------- legs IK
    for (const L of this.legs) this._solveLeg(L, pelvis, qPelvis, speed, mode, dt);

    // ---------------------------------------------------------- spine and chest
    let chestPitch = lean * 0.9 + breathe * 0.15;
    let chestRoll = -roll * 0.6, chestYaw = -twist * 0.8;
    if (mode === 'scream') { const s = Math.min(1, this.screamT * 2.5); chestPitch = -0.45 * s + Math.sin(this.time * 31) * 0.02 * s; }
    if (mode === 'attack') chestPitch = 0.55;
    if (mode === 'recoil') chestPitch = -0.2;
    this._chestPitch = damp(this._chestPitch || 0, chestPitch, mode === 'scream' || mode === 'attack' ? 9 : 4, dt);
    const qSpine = Q().setFromEuler(new THREE.Euler(this._chestPitch, chestYaw, chestRoll, 'YXZ'));
    const chestOff = R.S.clone().sub(R.B);
    chestOff.y += breathe;
    const chest = pelvis.clone().add(chestOff.applyQuaternion(qSpine));
    this.b.Souffle.position.copy(chest);
    this.b.Souffle.quaternion.copy(qSpine);

    // secondary motion for hair and cloth (inertia from chest acceleration)
    const chestW = this.toWorld(chest, V());
    if (!this._lastChestW) this._lastChestW = chestW.clone();
    const cv = chestW.clone().sub(this._lastChestW).divideScalar(Math.max(dt, 1e-4));
    this._lastChestW.copy(chestW);
    if (!this._cvPrev) this._cvPrev = cv.clone();
    const acc = cv.clone().sub(this._cvPrev).divideScalar(Math.max(dt, 1e-4)); this._cvPrev.copy(cv);
    const accLocal = acc.applyAxisAngle(Y, -this.yaw).multiplyScalar(-0.012);
    accLocal.clampLength(0, 0.9);
    this.swayVel.addScaledVector(accLocal.sub(this.sway).multiplyScalar(40), dt);
    this.swayVel.multiplyScalar(Math.exp(-6 * dt));
    this.sway.addScaledVector(this.swayVel, dt);
    // motion drag: tips trail behind the movement
    const velLocal = this.vel.clone().applyAxisAngle(Y, -this.yaw);
    this.model.uniforms.uSway.value.set(this.sway.x - velLocal.x * 0.08, this.sway.y, this.sway.z - velLocal.z * 0.12);

    // ---------------------------------------------------------- head look and tics
    this._head(dt, c, qSpine, chest, mode);

    // ---------------------------------------------------------- arms
    for (const A of this.arms) this._solveArm(A, chest, qSpine, mode, speed, dt, c);

    this.model.uniforms.uTime.value = this.time;
  }

  _ankle(L, pelvis, out) {
    // ankle from the foot target, metatarsal pitched by the heel lift
    const m = L.meta0.clone().applyAxisAngle(X, L.lift).applyQuaternion(L.qFoot);
    return out.copy(L.F).add(m);
  }

  _solveLeg(L, pelvis, qPelvis, speed, mode, dt) {
    // heel lift: during swing tuck the foot, in late stance roll onto the toes as the body passes
    const fwdOff = L.F.z - pelvis.z;   // negative when the foot is behind the hip
    let liftT;
    if (!L.planted) liftT = 0.35 + Math.sin(Math.PI * L.swing) * 0.45;
    else liftT = clamp(-(fwdOff - 0.6) * 0.18, 0, 0.55) * (speed > 0.2 ? 1 : 0.3);
    if (mode === 'run') liftT += 0.2;
    if (mode === 'stalk') liftT -= 0.08;
    L.lift = damp(L.lift, liftT, 14, dt);
    const A = this._ankle(L, pelvis, L.A);
    // knees follow the foot direction
    const pole = L.pole0.clone().applyQuaternion(Q().setFromAxisAngle(Y, angleDiff(L.yaw, this.yaw)));
    const len = solve2(pelvis, A, L.l1, L.l2, pole, L.K);
    this.maxStretch = Math.max(this.maxStretch, A.distanceTo(pelvis) / (L.l1 + L.l2));
    // if the ankle was out of reach, pull it toward the pelvis along the chain direction
    const dA = A.clone().sub(pelvis);
    if (dA.length() > len) A.copy(pelvis).addScaledVector(dA.normalize(), len);

    const b = this.b, s = L.s;
    b['Genou_' + s].position.copy(L.K);
    b['Cheville_' + s].position.copy(A);
    b['Pied_' + s].position.copy(L.F);
    // rotations from twist-stable segment frames
    const side = V(L.sign, 0, 0).applyQuaternion(L.qFoot);
    const qThigh = frameQuat(L.K.clone().sub(pelvis), side, Q()).multiply(L.qThigh0.clone().invert());
    const qShin = frameQuat(A.clone().sub(L.K), side, Q()).multiply(L.qShin0.clone().invert());
    const qMeta = L.qFoot.clone().multiply(Q().setFromAxisAngle(X, L.lift));
    b['Genou_' + s].quaternion.copy(qThigh).slerp(qShin, 0.5);
    b['Cheville_' + s].quaternion.copy(qShin).slerp(qMeta, 0.5);
    b['Pied_' + s].quaternion.copy(L.qFoot);
  }

  _head(dt, c, qSpine, chest, mode) {
    const R = this.rest;
    let yaw = 0, pitch = 0;
    if (c.lookTarget) {
      const headPos = this.toWorld(chest.clone().add(R.T.clone().applyQuaternion(qSpine)), V());
      const d = c.lookTarget.clone().sub(headPos);
      const local = d.applyAxisAngle(Y, -this.yaw).applyQuaternion(qSpine.clone().invert());
      yaw = clamp(Math.atan2(local.x, local.z), -1.2, 1.2);
      pitch = clamp(-Math.atan2(local.y, Math.hypot(local.x, local.z)), -0.7, 0.6);
    }
    // tics: sudden Noh-like tilts held for a moment
    const tic = this.tic;
    tic.next -= dt;
    if (tic.next <= 0) {
      tic.next = (mode === 'run' ? 0.6 : 1.5) + Math.random() * 4;
      tic.roll = (Math.random() - 0.5) * (mode === 'stalk' || mode === 'idle' ? 1.1 : 0.5);
      tic.yaw = (Math.random() - 0.5) * 0.4;
      tic.t = 0;
    }
    tic.t += dt;
    const ticFade = tic.t < 0.08 ? tic.t / 0.08 : Math.max(0, 1 - (tic.t - 0.9) / 0.25);
    let roll = tic.roll * ticFade;
    yaw += tic.yaw * ticFade * (c.lookTarget ? 0.3 : 1);
    if (mode === 'scream') { const s = Math.min(1, this.screamT * 3); pitch = -0.7 * s; roll = Math.sin(this.time * 23) * 0.12 * s; }
    if (mode === 'recoil') { pitch = 0.4; yaw *= 0.3; }
    if (mode === 'run') pitch = pitch * 0.6 - 0.1 + Math.sin(this.time * 18) * 0.03;
    const snap = mode === 'scream' || ticFade < 1 ? 26 : 7;
    this.lookYaw = damp(this.lookYaw, yaw, snap, dt);
    this.lookPitch = damp(this.lookPitch, pitch, snap, dt);
    this._roll = damp(this._roll || 0, roll, snap, dt);
    this.b.Tete.quaternion.setFromEuler(new THREE.Euler(this.lookPitch, this.lookYaw, this._roll, 'YXZ'));
  }

  _solveArm(A, chest, qSpine, mode, speed, dt, c) {
    const t = this.time, sgn = A.sign;
    const target = A.M0.clone();
    // gait swing opposite to the leg on the same side
    let legPhase = 0;
    for (const L of this.legs) if (!L.planted && L.s !== A.s) legPhase = Math.sin(Math.PI * L.swing);
    for (const L of this.legs) if (!L.planted && L.s === A.s) legPhase = -Math.sin(Math.PI * L.swing);
    const amp = this.blend.arm;
    target.z += legPhase * 0.9 * amp;
    target.y += -Math.abs(legPhase) * 0.25 * amp;
    // breathing and idle drift
    target.y += Math.sin(this.breath + sgn) * 0.06;
    target.x += Math.sin(t * 0.7 + sgn * 2) * 0.08;
    if (mode === 'stalk') { target.z += 1.0; target.y -= 0.6; target.x -= sgn * 0.3; }
    if (mode === 'run') { target.z += 0.5 + legPhase * 0.8; target.y -= 1.0; target.x += sgn * 0.4; }
    if (mode === 'scream') { const s = Math.min(1, this.screamT * 2.2); target.x += sgn * 1.6 * s; target.y += 0.9 * s; target.z -= 1.2 * s; }
    if (mode === 'attack') { const s = Math.min(1, this.attackT * 5); target.z += 3.2 * s; target.y -= 0.6 * s; target.x -= sgn * 0.9 * s; }
    if (mode === 'recoil') { target.x = sgn * 0.9; target.y = 2.3; target.z = 2.4; }
    if (mode === 'frozen') { target.y -= 1.2; target.z += 0.4; }
    // claws twitch
    A.twitch -= dt;
    if (A.twitch <= 0) { A.twitch = 0.4 + Math.random() * (mode === 'stalk' ? 1.2 : 3); A.curlT = Math.random() * (mode === 'attack' ? 0.2 : 0.75); }
    if (mode === 'attack' || mode === 'scream') A.curlT = 0.05;
    A.curl = damp(A.curl, A.curlT, 18, dt);
    // smooth hand with overlap (hands lag the chest)
    A.hand.x = damp(A.hand.x, target.x, 9, dt); A.hand.y = damp(A.hand.y, target.y, 9, dt); A.hand.z = damp(A.hand.z, target.z, mode === 'attack' ? 22 : 9, dt);
    // IK in chest space from the chest joint (where the upper arm is rooted)
    const elbow = V();
    solve2(V(), A.hand, A.l1, A.l2, A.pole0, elbow, 0.995);
    const hand = A.hand.clone();
    const dh = hand.clone();
    if (dh.length() > (A.l1 + A.l2) * 0.995) hand.copy(dh.normalize().multiplyScalar((A.l1 + A.l2) * 0.995));
    const eW = chest.clone().add(elbow.clone().applyQuaternion(qSpine));
    const hW = chest.clone().add(hand.clone().applyQuaternion(qSpine));
    const b = this.b, s = A.s;
    b['Coude_' + s].position.copy(eW);
    b['Main_' + s].position.copy(hW);
    const qUpper = qSpine.clone().multiply(frameQuat(elbow.clone(), V(0, 0, 1), Q()).multiply(A.qUpper0.clone().invert()));
    const qFore = qSpine.clone().multiply(frameQuat(hand.clone().sub(elbow), V(0, 0, 1), Q()).multiply(A.qFore0.clone().invert()));
    b['Coude_' + s].quaternion.copy(qUpper).slerp(qFore, 0.5);
    b['Main_' + s].quaternion.copy(qFore);
    for (const f of ['Majeur', 'Annulaire', 'Auriculaire']) {
      const k = f + '_' + s;
      const extra = f === 'Auriculaire' ? 0.15 : f === 'Annulaire' ? 0.08 : 0;
      b[k].quaternion.copy(this.rest.fingers[k]).multiply(Q().setFromAxisAngle(X, -(A.curl + extra) * 1.1));
    }
  }

  // world positions useful for gameplay
  headWorld(out = V()) { return this.b.Tete.getWorldPosition(out); }
  chestWorld(out = V()) { return this.b.Souffle.getWorldPosition(out); }
}

export function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// surface profiles (subset of the Terrain Adaptive Rig presets), sink in meters
const SURF = {
  stone: { sink: 0.0, settle: 0.03 }, dirt: { sink: 0.008, settle: 0.08 }, moss: { sink: 0.018, settle: 0.14 },
  leaves: { sink: 0.02, settle: 0.10 }, mud: { sink: 0.06, settle: 0.25 }, water: { sink: 0.04, settle: 0.2 }, grass: { sink: 0.01, settle: 0.1 },
};

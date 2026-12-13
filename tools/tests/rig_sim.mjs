// Headless numeric test of the procedural rig: walks/runs/turns over the real terrain and reports
// foot sliding, leg stretch, step cadence and stuck feet. node tools/tests/rig_sim.mjs
import * as THREE from 'three';
import { Terrain } from '../../src/world/Terrain.js';
import { ErrantRig } from '../../src/creature/ErrantRig.js';

const REST = {
  Racine: [0, -10.53, 0], Bassin: [0, 6.02, -1.56], Genou_G: [2.03, 3.54, -0.27], Cheville_G: [1.57, 1.12, -1.63], Pied_G: [1.8, 0.23, -0.39],
  Genou_D: [-2.03, 3.54, 0.51], Cheville_D: [-1.57, 1.12, -0.85], Pied_D: [-1.8, 0.23, 0.39], Souffle: [0, 9.23, -1.3], Tete: [0, 1.3, 1.3],
  Coude_G: [3.94, 12.07, -0.97], Main_G: [2.7, 11.67, 0.34], Coude_D: [-3.94, 12.07, -0.97], Main_D: [-2.7, 11.67, 0.34],
};
const bones = {};
const scene = new THREE.Group();
for (const [n, p] of Object.entries(REST)) { const b = new THREE.Bone(); b.name = n; b.position.set(...p); bones[n] = b; }
bones.Souffle.add(bones.Tete);
for (const s of ['G', 'D']) for (const f of ['Majeur', 'Annulaire', 'Auriculaire']) { const b = new THREE.Bone(); b.quaternion.set(1, 0, 0, 0); bones[f + '_' + s] = b; bones['Main_' + s].add(b); }
for (const n of Object.keys(REST)) if (n !== 'Tete' && n !== 'Racine') bones.Racine.add(bones[n]);
scene.add(bones.Racine);
const model = { scene, bones, uniforms: { uSway: { value: new THREE.Vector3() }, uTime: { value: 0 } } };
const terrain = new Terrain();
const rig = new ErrantRig(model, terrain);
const pos = new THREE.Vector3(0, 0, 20); pos.y = terrain.heightAt(pos.x, pos.z);
let yaw = 0;
rig.place(pos, yaw);
const dt = 1 / 60;
const plan = [['idle', 0, 0, 2], ['walk', 1.4, 0, 6], ['walk', 1.4, 0.6, 4], ['stalk', 0.9, 0, 4], ['run', 4.8, 0, 4], ['run', 4.8, -0.8, 3], ['walk', 1.2, 0, 3], ['idle', 0, 0, 3]];
for (const [mode, speed, turn, dur] of plan) {
  rig.maxStretch = 0; rig.slideErr = 0; const s0 = rig.stepCount; let maxErr = 0, maxAir = 0, air = 0;
  for (let t = 0; t < dur; t += dt) {
    yaw += turn * dt;
    pos.x += Math.sin(yaw) * speed * dt; pos.z += Math.cos(yaw) * speed * dt; pos.y = terrain.heightAt(pos.x, pos.z);
    rig.update(dt, { pos, yaw, mode, lookTarget: null });
    for (const L of rig.legs) { const n = rig.toWorld(L.neutral, new THREE.Vector3()); maxErr = Math.max(maxErr, Math.hypot(L.world.x - n.x, L.world.z - n.z)); }
    const bothAir = rig.legs.every(L => !L.planted); air = bothAir ? air + dt : 0; maxAir = Math.max(maxAir, air);
  }
  const steps = rig.stepCount - s0;
  console.log(`${mode.padEnd(6)} v=${speed} turn=${turn}  steps=${steps} (${(steps / dur).toFixed(2)}/s)  maxFootErr=${maxErr.toFixed(2)}m  stretch=${rig.maxStretch.toFixed(3)}  slide=${(rig.slideErr * 1000).toFixed(1)}mm  flight=${maxAir.toFixed(2)}s  pelvisY=${rig.pelvisY.toFixed(2)}`);
}

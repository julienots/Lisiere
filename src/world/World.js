// Assembles the whole map: terrain, vegetation, props, tōrō, lights, sky, fog, effects and navigation.
import * as THREE from 'three';
import { Terrain } from './Terrain.js';
import { Colliders } from './Colliders.js';
import { Vegetation } from './Vegetation.js';
import { Grass } from './Grass.js';
import { Sky } from './Sky.js';
import { NavGrid } from './NavGrid.js';
import { Flame, Fireflies, Embers, updateFire } from './Effects.js';
import * as Props from './Props.js';
import { TORO, TORII, SHRINE, HOUSES, WELL, JIZO, GRASS_ZONES, STREAM, PATHS, BAMBOO, PLAY_RADIUS, grassAt } from './Layout.js';
import { mulberry32 } from './Noise.js';

export const FOG_COLOR = new THREE.Color(0.030, 0.040, 0.052);

export class World {
  constructor(scene, quality) {
    this.scene = scene;
    this.quality = quality;
    this.colliders = new Colliders();
    this.terrain = new Terrain();
    scene.add(this.terrain.mesh);
    scene.add(this.terrain.water);

    // lights
    this.moonDir = new THREE.Vector3(-0.45, 0.62, -0.64).normalize();
    this.moon = new THREE.DirectionalLight(0x9db3d9, 0.75);
    this.moon.position.copy(this.moonDir).multiplyScalar(100);
    scene.add(this.moon); scene.add(this.moon.target);
    this.hemi = new THREE.HemisphereLight(0x2a3a58, 0x0c0906, 0.7);
    scene.add(this.hemi);
    scene.fog = new THREE.FogExp2(FOG_COLOR.clone(), 0.034);
    scene.background = FOG_COLOR.clone();

    this.sky = new Sky(this.moonDir);
    scene.add(this.sky.mesh);

    this.vegetation = new Vegetation(this.terrain, this.colliders);
    scene.add(this.vegetation.group);
    this.vegetation.setDetail(quality.low);
    this.grass = new Grass(this.terrain, quality.name);
    scene.add(this.grass.group);

    this.toros = [];
    this._placeProps();

    this.fireflies = new Fireflies([...GRASS_ZONES, { x: -70, z: 40, r: 14 }, { x: -76, z: 70, r: 10 }], this.terrain, quality.low ? 120 : 260);
    scene.add(this.fireflies.points);
    this.embers = new Embers(160);
    scene.add(this.embers.points);

    this.nav = new NavGrid(this.terrain, this.colliders);
    this.time = 0;
  }

  _place(built, x, z, yaw, { sink = 0.08, collide = true, fitGround = false } = {}) {
    const y = fitGround ? this._minGround(x, z, built.colliders, yaw) : this.terrain.heightAt(x, z);
    built.group.position.set(x, y - sink, z);
    built.group.rotation.y = yaw;
    this.scene.add(built.group);
    if (collide && built.colliders) {
      const c = Math.cos(yaw), s = Math.sin(yaw);
      for (const k of built.colliders) {
        // rotation about Y: x' = x cos + z sin, z' = -x sin + z cos
        this.colliders.add(x + k.x * c + k.z * s, z - k.x * s + k.z * c, k.r, 'prop');
      }
    }
    built.group.updateMatrixWorld(true);
    return built;
  }

  _minGround(x, z, colliders, yaw) {
    // lowest ground under the footprint so nothing floats on a slope
    let m = this.terrain.heightAt(x, z);
    if (!colliders) return m;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const k of colliders) m = Math.min(m, this.terrain.heightAt(x + k.x * c + k.z * s, z - k.x * s + k.z * c));
    return m;
  }

  _placeProps() {
    Props.createPropMaterials();
    // tōrō
    for (const t of TORO) {
      const b = this._place(Props.buildToro(t.id + 1), t.x, t.z, t.yaw);
      const flameAnchor = b.anchors.flame;
      const flame = new Flame(0.55);
      flameAnchor.add(flame.mesh);
      // virtual light: the real PointLights are a small shared pool (see _updateFireLights)
      const light = { intensity: 0, color: new THREE.Color(0xff8a3a), distance: 22, decay: 1.6 };
      const wp = new THREE.Vector3(); flameAnchor.getWorldPosition(wp);
      // ofuda post as a hint on the path toward each tōrō
      const post = Props.buildOfudaPost();
      const a = t.yaw + 0.9;
      this._place(post, t.x + Math.sin(a) * 3.2, t.z + Math.cos(a) * 3.2, a, { collide: true });
      this.toros.push({ def: t, built: b, flame, light, glow: b.anchors.windowGlow, pos: wp, lit: false, progress: 0, flicker: Math.random() * 10 });
    }
    // torii and shrine
    this.torii = this._place(Props.buildTorii(1), TORII.x, TORII.z, TORII.yaw);
    this.torii2 = this._place(Props.buildTorii(0.72), 0, -86, 0);
    this.shrine = this._place(Props.buildShrine(), SHRINE.x, SHRINE.z, SHRINE.yaw, { fitGround: true });
    // shrine lights (dead until the end)
    this.shrineLight = { intensity: 0, color: new THREE.Color(0xffb070), distance: 26, decay: 1.5,
      position: new THREE.Vector3(SHRINE.x, this.terrain.heightAt(SHRINE.x, SHRINE.z + 6) + 3, SHRINE.z + 6) };
    // a fixed pool of real point lights, handed to the closest fires every frame. The light count never
    // changes (no shader recompiles) and every lit fragment pays for 2 fire lights instead of 5.
    this.fireLights = [0, 1].map(() => { const l = new THREE.PointLight(0xff8a3a, 0, 22, 1.6); this.scene.add(l); return l; });
    this._fireSources = [...this.toros.map(t => ({ L: t.light, pos: t.pos })), { L: this.shrineLight, pos: this.shrineLight.position }];
    // stone steps leading to the shrine
    const steps = Props.buildStoneSteps(9);
    this._place(steps, 0, -79, 0, { collide: false });
    // village
    for (const h of HOUSES) this._place(Props.buildHouse(h.seed), h.x, h.z, h.yaw, { fitGround: true });
    this._place(Props.buildWell(), WELL.x, WELL.z, 0.3);
    for (const j of JIZO) this._place(Props.buildJizo(j.seed), j.x, j.z, j.yaw, { collide: true, sink: 0.04 });
  }

  // world position of a tōrō light for the AI (the Errant hates the fire)
  litToroPositions() { return this.toros.filter(t => t.lit).map(t => t.pos); }

  isHidingSpot(x, z) { return grassAt(x, z) > 0.12; }

  update(dt, camPos, playerPos, lanternPos, lanternOn, fear) {
    this.time += dt;
    this.sky.update(dt, camPos);
    // exp2 fog reaches 99.7 % opacity at 2.41 / density: nothing past that can be seen
    this.vegetation.update(dt, camPos, playerPos, 2.41 / this.scene.fog.density + 6);
    updateFire(dt);
    const pr = window.devicePixelRatio || 1;
    this.fireflies.update(dt, pr, fear);
    this.embers.update(dt, pr);
    if (this.terrain.water.material.userData.shader) this.terrain.water.material.userData.shader.uniforms.uTime.value = this.time;
    for (const t of this.toros) {
      t.flame.set(t.lit ? 1 : t.progress * 0.6);
      t.flame.update(dt);
      t.flicker += dt;
      const f = 0.82 + Math.sin(t.flicker * 13.1) * 0.06 + Math.sin(t.flicker * 7.3) * 0.08 + Math.sin(t.flicker * 23.7) * 0.04;
      const lvl = t.lit ? 1 : t.progress * 0.5;
      t.light.intensity = lvl * f * 9;
      if (t.glow && t.glow.material) t.glow.material.emissiveIntensity = lvl * f * 2.6;
      if (t.lit && Math.random() < dt * 3) this.embers.emit(t.pos.x, t.pos.y + 0.15, t.pos.z, 1, 0.15, 0.5);
    }
    this._updateFireLights(camPos);
  }

  _updateFireLights(camPos) {
    const src = this._fireSources;
    for (const s of src) s.d = s.L.intensity > 0.01 ? s.pos.distanceToSquared(camPos) : Infinity;
    src.sort((a, b) => a.d - b.d);
    for (let i = 0; i < this.fireLights.length; i++) {
      const l = this.fireLights[i], s = src[i];
      if (!s || s.d === Infinity) { l.intensity = 0; continue; }
      l.position.copy(s.pos); l.intensity = s.L.intensity; l.color.copy(s.L.color); l.distance = s.L.distance; l.decay = s.L.decay;
    }
  }
}

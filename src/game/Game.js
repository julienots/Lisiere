// Game orchestration: states (title, intro, play, pause, caught, ending), objectives, checkpoints, cutscenes,
// audio and post-processing drivers.
import { GF } from '../core/GroundFog.js';
import { Hands } from '../player/Hands.js';
import { Powers } from './Powers.js';
import * as THREE from 'three';
import { World, FOG_COLOR } from '../world/World.js';
import { Player } from '../player/Player.js';
import { loadErrant } from '../creature/ErrantModel.js';
import { ErrantRig, angleDiff } from '../creature/ErrantRig.js';
import { ErrantAI } from '../creature/ErrantAI.js';
import { START, TORII, TORO, SHRINE } from '../world/Layout.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const damp = (c, t, l, dt) => c + (t - c) * (1 - Math.exp(-l * dt));

const INTRO = [
  'Kurogane, dernière nuit de l\'automne.',
  'Il y a cent ans, les moines ont cousu la gueule de l\'Errant avec quatre fils vermillon, et lui ont posé un masque pour qu\'il oublie sa faim.',
  'Ce soir, les quatre tōrō qui tiennent la couture se sont éteints. Les fils ont lâché.',
  'Tu es Aki, gardienne du sanctuaire. Rallume les quatre lanternes de pierre, puis rejoins le torii avant l\'aube.',
  'Le sanctuaire t\'a laissé deux dons. Le 霊視, l\'œil des esprits, qui le montre à travers la brume. Et les ofuda, qui le scellent un instant si tu l\'affrontes de près.',
  'Ta lanterne te guide. Elle le guide aussi.',
];

export class Game {
  constructor({ renderer, ui, input, audio }) {
    this.renderer = renderer; this.ui = ui; this.input = input; this.audio = audio;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.04, 420);
    this.scene.add(this.camera);
    this.state = 'loading';
    this.time = 0;
    this.stats = { start: 0, deaths: 0, spotted: 0 };
    this.checkpoint = { x: START.x, z: START.z, yaw: START.yaw };
    this.hold = 0;
    this.fear = 0;
    this.endingT = 0; this._endShake = false; this._winShown = false;
    this.caughtT = 0;
    this.dawn = 0;
    this.titleWaypoint = 0;
  }

  async load(onProgress) {
    onProgress(0.05, 'La lisière se dessine…');
    await nextFrame();
    this.world = new World(this.scene, this.renderer.quality);
    onProgress(0.45, 'Les cèdres se dressent…');
    await nextFrame();
    const model = await loadErrant('assets/errant.glb', e => { if (e.total) onProgress(0.45 + 0.4 * e.loaded / e.total, 'Quelque chose marche entre les arbres…'); });
    this.model = model;
    this.rig = new ErrantRig(model, this.world.terrain);
    this.scene.add(this.rig.root);
    this.ai = new ErrantAI(this.world, this.rig, this.audio);
    this.rig.onStep = (pos, intensity, surf) => {
      this.audio.errantStep(pos, intensity);
      if (this.player && settingsVib(this.ui) && pos.distanceTo(this.player.pos) < 12 && navigator.vibrate) navigator.vibrate(Math.round(10 + intensity * 25));
    };
    this.player = new Player(this.camera, this.world, this.audio);
    try { await document.fonts.load('600 56px Mincho', '霊'); } catch (e) { /* the seal falls back to a serif */ }
    this.hands = new Hands(await Hands.load('assets/hand.glb'), this.camera, this.player);
    this.powers = new Powers(this);
    onProgress(0.92, 'Le brouillard monte…');
    // pre-compile shaders for everything visible later (avoids hitches on first sight)
    this.rig.place(V(2, this.world.terrain.heightAt(2, 70), 70), 0);
    // compile() only walks visible objects: reveal everything (culled vegetation chunks, hidden props) for the pass
    const hidden = [];
    this.scene.traverse(o => { if (!o.visible) { hidden.push(o); o.visible = true; } });
    if (this.renderer.renderer.compileAsync) await this.renderer.renderer.compileAsync(this.scene, this.camera);
    else this.renderer.renderer.compile(this.scene, this.camera);
    for (const o of hidden) o.visible = false;
    // one throwaway frame through the post chain so its passes and render targets are ready too
    this.renderer.render(this.scene, this.camera, 0);
    onProgress(1, '');
    this.enterTitle();
    window.__game = this; // debug and automated tests
  }

  // ------------------------------------------------------------------ states
  enterTitle() {
    this.state = 'title';
    this.ui.showHUD(false);
    this.ui.show('title');
    this.input.enabled = false;
    this.player.lanternOn = false; this.player.lanternLevel = 0;
    this.player.lanternHolder.visible = false;
    this.ai.setState('dormant');
    this.ai.pos.set(-12, 0, 63); this.ai.pos.y = this.world.terrain.heightAt(-12, 63);
    this.ai.yaw = Math.PI / 2;
    this.rig.place(this.ai.pos, this.ai.yaw);
    this.model.uniforms.uStitch.value = [0, 0, 0, 0];
    this.model.uniforms.uDissolve.value = 0; this.model.uniforms.uMaskDrop.value = 0; this.model.uniforms.uOpen.value = 0.15;
    this.renderer.fx.fade = 0; this.renderer.fx.letterbox = 0; this.renderer.fx.red = 0; this.renderer.fx.flash = 0;
    this.setDawn(0);
    for (const t of this.world.toros) { t.lit = false; t.progress = 0; }
    this.world.shrineLight.intensity = 0;
    const best = localStorage.getItem('lisiere.best');
    document.getElementById('best-time').textContent = best ? `Meilleure nuit : ${fmt(+best)}` : '';
  }

  async startNight() {
    this.audio.unlock();
    this.state = 'intro';
    this.ui.showHUD(false);
    this.renderer.fx.fade = 1;
    await this.ui.introCards(INTRO, this.audio);
    this.newNight();
  }

  newNight() {
    for (const t of this.world.toros) { t.lit = false; t.progress = 0; }
    this.world.shrineLight.intensity = 0;
    this.checkpoint = { x: START.x, z: START.z, yaw: START.yaw };
    this.stats = { start: performance.now(), time: 0, deaths: 0, spotted: 0 };
    this.ai.aggression = 0; this.ai.hunt = false; this.ai.leashT = 40;
    this.ai.calmT = 45; this.ai.fakeT = 20; this.ai.appT = 50; this.ai.screamCooldown = 0;
    this.model.uniforms.uStitch.value = [0, 0, 0, 0];
    this.finalChase = false; this._huntT = 0;
    this.powers.reset();
    this.spawnPlayer();
    this.ui.toast('Trouve les quatre tōrō. Suis les ofuda.', 6);
  }

  spawnPlayer() {
    const c = this.checkpoint;
    this.player.reset(c, c.yaw);
    this.player.lanternOn = true; this.player.lanternLevel = 0;
    this.player.lanternHolder.visible = true;
    this.ai.spawnAway(this.player.pos, this.finalChase ? 38 : 60);
    // breathing room after a (re)spawn: it roams far before it starts closing in again
    if (!this.finalChase) { this.ai.calmT = Math.max(this.ai.calmT, 30); this.ai.leashT = Math.max(this.ai.leashT, 30); }
    this.ai.setState(this.finalChase ? 'chase' : 'dormant');
    this.ai.awareness = this.finalChase ? 1 : 0;
    this.ai.lastKnown.copy(this.player.pos);
    this.model.uniforms.uOpen.value = 0.15;
    this.model.uniforms.uDissolve.value = 0; this.model.uniforms.uMaskDrop.value = 0;
    this.model.uniforms.uStitch.value = this.world.toros.map(t => (t.lit ? 1 : 0));
    this.renderer.fx.fade = 1; this.renderer.fx.letterbox = 0; this.renderer.fx.red = 0;
    this.ui.setLanterns(this.world.toros.map(t => t.lit));
    this.state = 'play';
    this.ui.hideAll();
    this.ui.showHUD(true);
    this.input.enabled = true;
    this.input.reset();
    this.hold = 0;
    this.player.breathHeld = false; this.gutter = 0; this._gasp = 0;
    if (this._breathHeld) { this._breathHeld = false; this.audio.breathHold?.(false); }
  }

  pause() {
    if (this.state !== 'play') return;
    this.state = 'pause';
    this.input.enabled = false;
    if (document.pointerLockElement) document.exitPointerLock();
    this.audio.setPaused(true);
    this.ui.showHUD(false);
    this.ui.show('pause');
  }
  resume() {
    if (this.state !== 'pause') return;
    this.state = 'play';
    this.audio.setPaused(false);
    this.ui.hideAll();
    this.ui.showHUD(true);
    this.input.enabled = true;
    this.input.reset();
  }

  // ------------------------------------------------------------------ callbacks from the AI
  onSpotted() {
    this.stats.spotted++;
    this.player.shake = Math.max(this.player.shake, 0.6);
    if (settingsVib(this.ui) && navigator.vibrate) navigator.vibrate([30, 40, 60]);
  }

  onCaught() {
    if (this.state !== 'play') return;
    this.state = 'caught';
    if (this._breathHeld) { this._breathHeld = false; this.player.breathHeld = false; this.audio.breathHold?.(false); }
    this.caughtT = 0;
    this.stats.deaths++;
    this.input.enabled = false;
    this.player.locked = true;
    this.ui.showHUD(false);
    this.audio.sting('jumpscare');
    this.audio.errantScream(this.rig.headWorld(V()));
    if (settingsVib(this.ui) && navigator.vibrate) navigator.vibrate([80, 30, 200, 40, 300]);
  }

  playerLooksAt(p, cosT = 0.9) {
    const cam = this.camera;
    const fwd = V(0, 0, -1).applyQuaternion(cam.quaternion);
    const d = p.clone().sub(cam.position);
    const dist = d.length();
    if (fwd.dot(d.normalize()) < cosT) return false;
    if (dist > 45) return false;
    return this.world.colliders.segmentClear(cam.position.x, cam.position.z, p.x, p.z, 0.25, 0.05);
  }

  setDawn(k) {
    this.dawn = k;
    this.world.sky.uniforms.uDawn.value = k;
    const night = FOG_COLOR, dawnC = new THREE.Color(0.30, 0.24, 0.22);
    this.scene.fog.color.copy(night).lerp(dawnC, k);
    this.scene.fog.density = 0.034 - k * 0.012;
    this.scene.background.copy(this.scene.fog.color);
    // a pale, misty dawn rather than a golden one: soft warm key, cool grey sky fill
    this.world.moon.color.setRGB(0.62 + k * 0.32, 0.70 + k * 0.12, 0.85 - k * 0.14);
    this.world.moon.intensity = 0.75 + k * 0.85;
    this.world.hemi.intensity = 0.7 + k * 1.0;
    this.world.hemi.color.setRGB(0.165 + k * 0.3, 0.227 + k * 0.26, 0.345 + k * 0.18);
  }

  // ------------------------------------------------------------------ frame
  update(dt) {
    if (!(dt > 0)) return;          // never integrate backwards or with NaN
    dt = Math.min(dt, 0.1);
    this.time += dt;
    const inp = this.input.poll();
    const R = this.renderer.fx;
    switch (this.state) {
      case 'title': this.updateTitle(dt); break;
      case 'intro': break;
      case 'play': this.updatePlay(dt, inp); break;
      case 'pause': break;
      case 'caught': this.updateCaught(dt); break;
      case 'ending': this.updateEnding(dt); break;
      case 'debug': break;
    }
    if (this.state === 'pause' || this.state === 'intro') {
      // keep the world alive but slow under menus
    }
    const p = this.player;
    if (this.state !== 'play' && this.state !== 'pause') this.powers.update(dt, null);
    if (this.state !== 'pause') {
      this.world.update(dt, this.camera.position, p.pos, p.lanternWorld, p.lanternLevel, this.fear);
      GF.time.value += dt; GF.lantern.value = p.lanternLevel;
      this.world.grass.update(dt, this.camera, p.pos, this.rig.root.visible ? this.ai.pos : null);
    }
    // Aki's hands
    if (this.state !== 'pause') {
      const pl = this.state === 'play';
      this.hands.visible = p.lanternHolder.visible && (pl || this.state === 'caught' || this.state === 'intro');
      this.hands.update(dt, {
        sight: pl && this.powers.sightOn, breathHold: pl && !!p.breathHeld, sprint: pl && p.speed > 3.2,
        interact: pl && this.hold > 0 && this.hold < 1, fear: this.fear || 0, caught: this.state === 'caught',
        hide: !this.hands.visible || this.state === 'intro',
      });
    }
    // creature visibility culling (fog hides it beyond ~60 m)
    this.rig.root.visible = this.state === 'title' || this.ai.distance === undefined || this.ai.distance < 70;
  }

  updateTitle(dt) {
    // slow drifting camera on the village path; the Errant crosses the fog in front
    const t = this.time * 0.05;
    const cx = 2 + Math.sin(t) * 2.5, cz = 80 + Math.cos(t * 0.7) * 1.5;
    const cy = this.world.terrain.heightAt(cx, cz) + 1.65;
    this.camera.position.set(cx, cy, cz);
    const look = V(-3 + Math.sin(t * 0.8) * 3, cy - 0.4, 60);
    this.camera.lookAt(look);
    // the Errant paces between two points across the path
    const pts = [V(-13, 0, 63), V(10, 0, 60)];
    const g = pts[this.titleWaypoint];
    const d = this.ai.steer(g, 0.95, dt);
    if (d < 1.5) this.titleWaypoint = 1 - this.titleWaypoint;
    this.ai.mode = 'walk';
    this.rig.update(dt, { pos: this.ai.pos, yaw: this.ai.yaw, mode: this.ai.speed > 0.2 ? 'walk' : 'idle', lookTarget: Math.sin(this.time * 0.3) > 0.6 ? this.camera.position : null });
    this.ai.distance = this.ai.pos.distanceTo(this.camera.position);
    this.audio.update(dt, this.audioState(0.05, 0, 0.3));
    this.renderer.fx.fade = damp(this.renderer.fx.fade, 0, 1.2, dt);
  }

  updatePlay(dt, inp) {
    this.stats.time += dt;
    const p = this.player, ai = this.ai, R = this.renderer.fx;
    if (inp.pause) { this.pause(); return; }
    const s = this.ui.settings;
    this.input.sensitivity = s.sens; this.input.invertY = s.inv;
    p.update(dt, inp, { vibration: s.vib });
    R.fade = damp(R.fade, 0, 1.5, dt);
    this.powers.update(dt, inp);
    this.ui.setPowers(this.powers.hud());

    // the flame knows before you do: when it is close and unseen, the lantern gutters and chokes
    {
      const ai = this.ai;
      const unseen = !this.playerLooksAt(this.rig.chestWorld(V()), 0.75);
      const active = !['banished', 'sealed', 'apparition', 'vanish', 'dormant'].includes(ai.state);
      const g = active && unseen ? clamp(1 - (ai.distance - 4) / 14, 0, 1) : 0;
      this.gutter = damp(this.gutter || 0, g, g > (this.gutter || 0) ? 1.5 : 3, dt);
      if (this.gutter > 0.02 && p.lanternOn) {
        this._gutT = (this._gutT || 0) + dt * (8 + this.gutter * 18);
        const choke = this.gutter * (0.35 + 0.35 * Math.max(0, Math.sin(this._gutT)) + 0.3 * Math.max(0, Math.sin(this._gutT * 2.7 + 1.3)));
        const f = 1 - Math.min(0.85, choke);
        p.light.intensity *= f; p.paper.emissiveIntensity *= f;
      }
    }

    // hiding in the grass with it right there: hold your breath (costs stamina; a gasp gives you away)
    let breathPrompt = '';
    {
      const ai = this.ai;
      const close = p.hidden && ai.distance < 7 && ['search', 'investigate', 'wander', 'stalk'].includes(ai.state);
      const holding = close && inp.interact && !this._gasp;
      if (close) breathPrompt = this.ui.touch ? 'Retenir' : 'Maintenir E : retiens ton souffle';
      if (holding) {
        if (p.stamina <= 0.01) {      // out of air: a loud gasp
          this._gasp = 3;
          ai.awareness = Math.min(1, ai.awareness + 0.7); ai.lastKnown.copy(p.pos);
          this.ui.toast('Tu as manqué d’air.', 2.5);
        }
      } else if (close && ai.distance < 4.5) {
        // it hears you breathe
        ai.awareness = Math.min(1, ai.awareness + dt * 0.3);
        if (ai.awareness > 0.3) ai.lastKnown.copy(p.pos);
      }
      if (this._gasp > 0) this._gasp -= dt;
      const held = holding && p.stamina > 0.01 && !(this._gasp > 0);
      if (held !== !!this._breathHeld) { this._breathHeld = held; this.audio.breathHold?.(held); }
      p.breathHeld = held;
    }

    // tōrō interaction
    let prompt = '', near = null;
    for (const t of this.world.toros) {
      if (t.lit) continue;
      const d = Math.hypot(t.pos.x - p.pos.x, t.pos.z - p.pos.z);
      if (d < 2.7 && this.playerLooksAt(t.pos, 0.55)) near = t;
    }
    if (near) {
      prompt = this.ui.touch ? 'Allumer' : 'Maintenir E pour allumer';
      if (inp.interact && p.speed < 0.6) {
        if (near.progress === 0) this.audio.matchStrike();
        near.progress = Math.min(1, near.progress + dt / 3);
        this.audio.igniteProgress(near.progress);
        if (Math.random() < dt * 20) this.world.embers.emit(near.pos.x, near.pos.y, near.pos.z, 1, 0.1, 0.3);
        if (near.progress >= 1) this.lightToro(near);
      } else if (near.progress > 0) {
        near.progress = Math.max(0, near.progress - dt * 0.8);
        this.audio.igniteProgress(-1);
      }
      this.hold = near.progress;
    } else {
      if (this.hold > 0) this.audio.igniteProgress(-1);
      this.hold = 0;
      for (const t of this.world.toros) if (!t.lit) t.progress = Math.max(0, t.progress - dt);
    }

    // the final hunt starts a breath after the fourth flame
    if (this._huntT > 0) {
      this._huntT -= dt;
      if (this._huntT <= 0) {
        ai.spawnAway(p.pos, 32);
        ai.awareness = 1; ai.lastKnown.copy(p.pos);
        ai.screamCooldown = 0;
        ai.hunt = true;
        ai.spotted(this);
      }
    }

    // AI
    ai.update(dt, p, this);
    ai.director(dt, p, this);

    // final goal
    if (this.finalChase) {
      const dT = Math.hypot(p.pos.x - TORII.x, p.pos.z - TORII.z);
      if (dT < 3.2 || p.pos.z < TORII.z - 1) this.startEnding();
    }

    // fear: proximity + visibility
    const dist = ai.distance;
    const vis = this.playerLooksAt(this.rig.chestWorld(V()), 0.6) ? 1 : 0;
    const prox = clamp(1 - dist / 28, 0, 1);
    const hunting = ['stalk', 'chase', 'scream', 'investigate', 'search'].includes(ai.state);
    const fearT = clamp(prox * (hunting ? 1 : 0.5) + vis * prox * 0.5 + (ai.state === 'chase' ? 0.3 : 0), 0, 1);
    this.fear = damp(this.fear, fearT, 2, dt);
    R.fear = this.fear;
    R.desat = 0;
    this.model.uniforms.uOpen.value = damp(this.model.uniforms.uOpen.value, ai.state === 'chase' || ai.state === 'scream' ? 0.45 : 0.12 + Math.sin(this.time * 1.3) * 0.04, 3, dt);
    // the stitches shine when the lantern light reaches it
    const lightHit = p.lanternLevel * clamp(1 - dist / 12, 0, 1);
    this.model.uniforms.uFlash.value = damp(this.model.uniforms.uFlash.value, lightHit * 0.25, 4, dt);

    const threat = ai.state === 'chase' || ai.state === 'scream' ? 1 : ai.state === 'stalk' ? 0.6 : ai.state === 'investigate' || ai.state === 'search' ? 0.38 : 0.08 + ai.aggression * 0.1;
    this.audio.update(dt, this.audioState(threat, clamp(prox * (hunting ? 1.2 : 0.5), 0, 1), ai.breathing));
    if (settingsVib(this.ui) && navigator.vibrate && prox > 0.6 && hunting) {
      this._hb = (this._hb || 0) - dt;
      if (this._hb <= 0) { this._hb = 60 / (70 + prox * 80); navigator.vibrate(18); }
    }

    if (breathPrompt) prompt = breathPrompt;
    this.ui.updateHUD(dt, { stamina: p.stamina, exhausted: p.exhausted, prompt, label: breathPrompt ? 'Retenir' : 'Allumer', hold: this.hold, hidden: p.hidden, lanternOn: p.lanternOn, crouched: p.crouched });
  }

  lightToro(t) {
    t.lit = true; t.progress = 0;
    this.audio.igniteProgress(-1);
    this.audio.sting('lantern_lit');
    this.world.embers.emit(t.pos.x, t.pos.y, t.pos.z, 30, 0.3, 1.2);
    const lit = this.world.toros.filter(x => x.lit).length;
    this.ui.setLanterns(this.world.toros.map(x => x.lit));
    this.checkpoint = { x: t.pos.x + Math.sin(t.def.yaw) * 2.2, z: t.pos.z + Math.cos(t.def.yaw) * 2.2, yaw: t.def.yaw };
    // one vermilion stitch closes again on its chest; it feels it
    const st = this.model.uniforms.uStitch.value;
    st[t.def.id] = 1;
    this.model.uniforms.uFlash.value = 2.5;
    this.ai.aggression = lit / 4;
    this.powers.onToroLit();
    if (this.ai.state === 'wander' || this.ai.state === 'dormant' || this.ai.state === 'search') {
      this.ai.lastKnown.copy(t.pos);
      this.ai.setState('investigate');
    }
    if (settingsVib(this.ui) && navigator.vibrate) navigator.vibrate([20, 60, 20]);
    const names = ['Un fil se resserre.', 'Deux fils. Il le sent.', 'Trois. Il ne dort plus.'];
    if (lit < 4) this.ui.toast(`${t.def.name} brûle. ${names[lit - 1]}`, 5);
    else {
      this.ui.toast('Les quatre brûlent. Cours au torii du sanctuaire.', 7);
      this.finalChase = true;
      this.world.shrineLight.intensity = 14;
      this._huntT = 2.5;    // game time, so a pause cannot swallow it
    }
  }

  updateCaught(dt) {
    this.caughtT += dt;
    const t = this.caughtT, p = this.player, R = this.renderer.fx, U = this.model.uniforms;
    // the Errant lunges at the camera: lock the view onto its face
    const head = this.rig.headWorld(V());
    p.lookOverride = head;
    // keep it right in front of the camera
    const cam = this.camera.position;
    const toCam = V(cam.x - this.ai.pos.x, 0, cam.z - this.ai.pos.z);
    const dd = toCam.length();
    if (dd > 1.2) this.ai.pos.addScaledVector(toCam.normalize(), Math.min(dd - 1.2, 6 * dt));
    this.ai.yaw = Math.atan2(cam.x - this.ai.pos.x, cam.z - this.ai.pos.z);
    this.ai.setState('attack');
    this.rig.update(dt, { pos: this.ai.pos, yaw: this.ai.yaw, mode: 'attack', lookTarget: cam });
    p.update(dt, { move: { x: 0, y: 0 }, lookDx: 0, lookDy: 0 }, {});
    // the lantern shakes in Aki's hand: dim, stuttering light so the mask keeps its detail at arm's length
    p.light.intensity *= 0.22 + 0.12 * Math.abs(Math.sin(t * 37.0)) * (Math.sin(t * 11.0) > -0.3 ? 1 : 0.2);
    p.paper.emissiveIntensity *= 0.5;
    U.uOpen.value = damp(U.uOpen.value, t > 0.25 ? 1 : 0.3, 10, dt);
    // stitches snap one by one
    const st = U.uStitch.value;
    for (let i = 0; i < 4; i++) if (st[i] > 0 && t > 0.2 + i * 0.12) { st[i] = 0; this.audio.sting('threadSnap'); }
    p.shake = 1;
    R.fear = 1;
    R.flash = t < 0.12 ? 0.6 : damp(R.flash, 0, 6, dt);
    R.red = clamp((t - 0.3) * 1.5, 0, 1);
    // the face must always be seen, even if it strikes during a fade-in
    R.fade = t > 1.5 ? clamp((t - 1.5) / 0.6, 0, 1) : damp(R.fade, 0, 10, dt);
    this.audio.update(dt, this.audioState(1, 1, 1));
    if (t > 2.4 && !this._deadShown) {
      this._deadShown = true;
      const left = this.world.toros.filter(x => !x.lit).length;
      document.getElementById('dead-sub').textContent = left === 4 ? 'La nuit est longue. Éteins ta lanterne et accroupis-toi dans les herbes quand il rôde.' : left === 0 ? 'Si près du torii. Les tōrō allumés le font reculer : cours de flamme en flamme.' : `Il reste ${left} tōrō à rallumer. Ceux qui brûlent le tiennent à distance.`;
      this.ui.show('dead');
      this.state = 'dead';
      R.red = 0; R.flash = 0;
    }
  }

  retry() {
    this._deadShown = false;
    this.player.locked = false;
    this.player.lookOverride = null;
    this.powers.onRespawn();
    this.spawnPlayer();
  }

  startEnding() {
    this.state = 'ending';
    this.endingT = 0; this._endShake = false; this._winShown = false;
    this.input.enabled = false;
    this.ui.showHUD(false);
    this.player.locked = true;
    // the Errant charges from behind, along the path: place it 16 m back with a clear line of sight
    const p = this.player.pos;
    let best = null;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const x = p.x + Math.sin(a) * 16, z = p.z + Math.cos(a) * 16;
      if (!this.world.nav.walkable(x, z) || !this.playerLooksAtFrom(p, { x, z })) continue;
      const score = Math.cos(a) * 2 - Math.abs(this.world.terrain.heightAt(x, z) - p.y);   // prefer south (behind) and level ground
      if (!best || score > best.score) best = { x, z, score };
    }
    if (!best) best = { x: p.x, z: p.z + 12 };
    this.ai.pos.set(best.x, this.world.terrain.heightAt(best.x, best.z), best.z);
    this.ai.yaw = Math.atan2(p.x - best.x, p.z - best.z);
    this.rig.place(this.ai.pos, this.ai.yaw);
    this.ai.speed = 0;
    this.ai.setState('banished');
    this.audio.sting('victory');
  }
  playerLooksAtFrom(a, b) { return this.world.colliders.segmentClear(a.x, a.z, b.x, b.z, 0.25, 0.05); }

  updateEnding(dt) {
    this.endingT += dt;
    const t = this.endingT, p = this.player, R = this.renderer.fx, U = this.model.uniforms;
    R.letterbox = damp(R.letterbox, 1, 2, dt);
    // watch it, then lower the eyes to the mask lying in the grass
    const look = this.rig.headWorld(V()).add(V(0, -0.35, 0));
    const k = clamp((t - 4.2) / 2.2, 0, 1);
    if (k > 0) {
      const tp = V(p.pos.x - this.ai.pos.x, 0, p.pos.z - this.ai.pos.z).normalize();
      const g = V(this.ai.pos.x + tp.x * 1.1, 0, this.ai.pos.z + tp.z * 1.1);
      g.y = this.world.terrain.heightAt(g.x, g.z) + 0.1;
      look.lerp(g, k * k * (3 - 2 * k) * 0.62);
    }
    p.lookOverride = look;
    p.update(dt, { move: { x: 0, y: 0 }, lookDx: 0, lookDy: 0 }, {});
    p.lanternHolder.position.y -= Math.min(1, t) * 0.5;     // the lantern drops out of frame
    // it charges, the dawn catches it mid-stride, it recoils and freezes
    const toP = V(p.pos.x - this.ai.pos.x, 0, p.pos.z - this.ai.pos.z);
    const dP = toP.length();
    const runSpeed = t < 1.7 ? 7.2 : t < 2.4 ? 1.5 : 0;
    if (dP > 3.6 && runSpeed > 0) { this.ai.pos.addScaledVector(toP.normalize(), runSpeed * dt); this.ai.pos.y = this.world.terrain.heightAt(this.ai.pos.x, this.ai.pos.z); }
    this.ai.yaw = Math.atan2(p.pos.x - this.ai.pos.x, p.pos.z - this.ai.pos.z);
    this.rig.update(dt, { pos: this.ai.pos, yaw: this.ai.yaw, mode: t < 1.7 ? 'run' : t < 3 ? 'recoil' : 'frozen', lookTarget: this.camera.position });
    // the four stitches glow, the dawn rises, the Errant turns to ash, its mask falls
    U.uStitch.value = [1, 1, 1, 1];
    U.uOpen.value = damp(U.uOpen.value, 0, 3, dt);
    U.uFlash.value = t > 1.7 && t < 3 ? 0.55 : damp(U.uFlash.value, 0, 1.5, dt);
    if (t > 1.7 && !this._endShake) { this._endShake = true; p.shake = 0.7; this.audio.errantScream(this.rig.headWorld(V())); }
    this.setDawn(clamp((t - 1.5) / 7, 0, 1));
    if (t > 3) U.uDissolve.value = clamp((t - 3) / 5, 0, 1);
    if (t > 3.8) U.uMaskDrop.value = clamp((t - 3.8) / 1.1, 0, 1);
    if (t > 3 && t < 8) {
      const c = this.rig.chestWorld(V());
      this.world.embers.emit(c.x, c.y - 1 + Math.random() * 2, c.z, 3, 1.2, 1.4);
    }
    this.audio.update(dt, { ...this.audioState(0, 0, 0), dawn: clamp((t - 1.5) / 7, 0, 1) });
    if (t > 10.5 && !this._winShown) {
      this._winShown = true;
      const secs = this.stats.time;
      const best = +(localStorage.getItem('lisiere.best') || 0);
      if (!best || secs < best) localStorage.setItem('lisiere.best', String(secs));
      document.getElementById('win-sub').textContent = `Nuit survécue en ${fmt(secs)}. Repérée ${this.stats.spotted} fois, attrapée ${this.stats.deaths} fois.\nLe masque repose dans l'herbe. L'Errant dort encore cent ans.`;
      this.ui.show('win');
    }
    if (t > 10.5) R.fade = damp(R.fade, 0.6, 1, dt);
  }

  audioState(threat, heartbeat, breathing) {
    const p = this.player, cam = this.camera;
    const fwd = V(0, 0, -1).applyQuaternion(cam.quaternion);
    const up = V(0, 1, 0).applyQuaternion(cam.quaternion);
    return {
      listenerPos: cam.position, listenerForward: fwd, listenerUp: up,
      errantPos: this.rig.headWorld(V()), errantVisible: this.ai.seen,
      threat, heartbeat, stamina: p.stamina, wind: 0.45 + Math.sin(this.time * 0.05) * 0.2,
      inGrass: p.inGrass, playerSpeed: p.speed,
      litLanterns: this.world.litToroPositions(), dawn: this.dawn, sight: this.powers ? this.powers.sightLevel : 0, gutter: this.gutter || 0, errantBreathing: breathing * (this.ai.distance < 35 ? 1 : 0),
    };
  }
}

function fmt(s) { const m = Math.floor(s / 60), r = Math.floor(s % 60); return `${m} min ${String(r).padStart(2, '0')}`; }
function nextFrame() { return new Promise(r => requestAnimationFrame(() => setTimeout(r, 0))); }
function settingsVib(ui) { return ui.settings.vib; }

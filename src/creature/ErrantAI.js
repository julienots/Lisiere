// Errant behaviour: perception (sight cone in fog, hearing), A* navigation, a tension director that alternates calm,
// fake-outs and peaks, and states: dormant, wander, investigate, stalk, chase, search, recoil, scream, attack, banished.
import * as THREE from 'three';
import { angleDiff } from './ErrantRig.js';
import { TORO, PLAY_RADIUS } from '../world/Layout.js';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

export class ErrantAI {
  constructor(world, rig, audio) {
    this.world = world; this.rig = rig; this.audio = audio;
    this.pos = V(-60, 0, -70);
    this.yaw = 0;
    this.state = 'dormant';
    this.stateT = 0;
    this.path = null; this.pathI = 0; this.repathT = 0;
    this.goal = V();
    this.speed = 0;
    this.aggression = 0;         // 0..1 grows with each tōrō
    this.awareness = 0;          // 0..1 how sure it is about the player position
    this.lastKnown = V();
    this.noticeT = 0;
    this.seen = false;
    this.mode = 'idle';
    this.calmT = 40;             // director: seconds of calm before it starts hunting
    this.fakeT = 25;
    this.screamCooldown = 0;
    this.lookTarget = null;
    this.breathing = 0.3;
    this.timesSpotted = 0;
    this.recoilFrom = null;
    this.chatterT = 3; this.clickT = 2;
    this.attackT = 0;
    this.caught = false;
    this.paused = false;
    this.leashT = 25;
    this.hunt = false;            // final chase: always knows where the player is
  }

  spawnAway(playerPos, minDist = 55) {
    // pick a walkable point far from the player and out of sight
    for (let i = 0; i < 200; i++) {
      const a = Math.random() * Math.PI * 2, d = minDist + Math.random() * 30;
      const x = clamp(playerPos.x + Math.cos(a) * d, -PLAY_RADIUS + 6, PLAY_RADIUS - 6), z = clamp(playerPos.z + Math.sin(a) * d, -PLAY_RADIUS + 6, PLAY_RADIUS - 6);
      if (!this.world.nav.walkable(x, z) || Math.hypot(x, z) > PLAY_RADIUS - 6) continue;
      if (Math.hypot(x - playerPos.x, z - playerPos.z) < minDist) continue;
      this.pos.set(x, this.world.terrain.heightAt(x, z), z);
      this.yaw = Math.random() * Math.PI * 2;
      this.rig.place(this.pos, this.yaw);
      this.path = null;
      return;
    }
  }

  setState(s) {
    if (s === this.state) return;
    // never leave it half-dissolved if something interrupts the vanishing
    if (this.state === 'vanish' && this._model) this._model.uniforms.uDissolve.value = 0;
    this.state = s; this.stateT = 0; this.path = null; this.repathT = 0;
  }

  // ---------------------------------------------------------------- perception
  canSee(player) {
    const eye = this.rig.headWorld(V());
    const pe = V(player.pos.x, player.pos.y + player.eye * 0.9, player.pos.z);
    const d = eye.distanceTo(pe);
    if (!isFinite(d)) return false;
    // sight range: fog-limited, the lantern makes the player visible from far away
    let range = 13 + this.aggression * 5;
    if (player.lanternLevel > 0.5) range = 34 + this.aggression * 8;
    if (player.crouched) range *= 0.7;
    if (player.hidden) range = 2.2;
    if (d > range) return false;
    // field of view (wide, creature)
    const fwd = V(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const to = pe.clone().sub(eye).setY(0).normalize();
    const fov = this.state === 'chase' ? -0.3 : 0.25;
    if (fwd.dot(to) < fov && d > 3) return false;
    // occlusion by trunks and rocks
    return this.world.colliders.segmentClear(eye.x, eye.z, pe.x, pe.z, 0.25, 0.05);
  }

  hear(player) {
    const d = Math.hypot(player.pos.x - this.pos.x, player.pos.z - this.pos.z);
    const r = player.noise >= 1 ? 26 : player.noise >= 0.7 ? 18 : player.noise >= 0.4 ? 9 : player.noise > 0 ? 3 : 0;
    return d < r * (1 + this.aggression * 0.4);
  }

  // ---------------------------------------------------------------- navigation
  followPath(goal, speed, dt, repath = 1.0) {
    this.repathT -= dt;
    if (!this.path || this.repathT <= 0 || this.goal.distanceTo(goal) > 3) {
      this.goal.copy(goal);
      this.path = this.world.nav.findPath(this.pos.x, this.pos.z, goal.x, goal.z);
      this.pathI = 1;
      this.repathT = repath;
    }
    if (!this.path || this.path.points.length < 2) return this.steer(goal, speed, dt);
    let p = this.path.points[Math.min(this.pathI, this.path.points.length - 1)];
    while (this.pathI < this.path.points.length - 1 && Math.hypot(p[0] - this.pos.x, p[1] - this.pos.z) < 1.4) {
      this.pathI++; p = this.path.points[this.pathI];
    }
    return this.steer(V(p[0], 0, p[1]), speed, dt);
  }

  steer(target, speed, dt) {
    const dx = target.x - this.pos.x, dz = target.z - this.pos.z;
    const dist = Math.hypot(dx, dz);
    const want = Math.atan2(dx, dz);
    const turnRate = this.mode === 'run' ? 3.2 : 2.2;
    const diff = angleDiff(want, this.yaw);
    this.yaw += clamp(diff, -turnRate * dt, turnRate * dt);
    // slow down for sharp turns and on arrival (no skating)
    const align = clamp(1 - Math.abs(diff) / 1.6, 0.15, 1);
    const arrive = clamp(dist / 2.5, 0, 1);
    const target_v = speed * align * arrive;
    this.speed += (target_v - this.speed) * (1 - Math.exp(-(target_v > this.speed ? 2.5 : 5) * dt));
    const step = this.speed * dt;
    const nx = this.pos.x + Math.sin(this.yaw) * step, nz = this.pos.z + Math.cos(this.yaw) * step;
    const p = V(nx, 0, nz);
    this.world.colliders.resolve(p, 0.55);
    if (this.world.nav.walkable(p.x, p.z) || !this.world.nav.walkable(this.pos.x, this.pos.z)) { this.pos.x = p.x; this.pos.z = p.z; }
    this.pos.y = this.world.terrain.heightAt(this.pos.x, this.pos.z);
    return dist;
  }

  randomWanderGoal(near, radius) {
    for (let i = 0; i < 40; i++) {
      const a = Math.random() * Math.PI * 2, d = radius * (0.4 + Math.random() * 0.6);
      const x = near.x + Math.cos(a) * d, z = near.z + Math.sin(a) * d;
      if (Math.hypot(x, z) < PLAY_RADIUS - 8 && this.world.nav.walkable(x, z) && !this.world.litToroPositions().some(f => Math.hypot(f.x - x, f.z - z) < 11)) return V(x, 0, z);
    }
    return near.clone();
  }

  // ---------------------------------------------------------------- update
  update(dt, player, game) {
    this._model = game.model;
    this.stateT += dt;
    this.screamCooldown -= dt;
    const pp = player.pos;
    const dist = Math.hypot(pp.x - this.pos.x, pp.z - this.pos.z);
    this.distance = dist;
    const lit = this.world.litToroPositions();
    const blind = this.state === 'dormant' || this.state === 'banished' || this.state === 'apparition' || this.state === 'vanish';
    this.seen = !blind && this.canSee(player);
    const heard = !blind && this.hear(player);
    if (this.seen) { this.awareness = Math.min(1, this.awareness + dt * (1.4 + this.aggression)); this.lastKnown.copy(pp); }
    else if (heard) { this.awareness = Math.min(1, this.awareness + dt * 0.6); this.lastKnown.copy(pp); }
    else this.awareness = Math.max(0, this.awareness - dt * 0.08);

    // fire repels it: a lit tōrō keeps a 9 m circle
    let nearFire = null;
    for (const f of lit) if (Math.hypot(f.x - this.pos.x, f.z - this.pos.z) < 9) nearFire = f;
    const W = this.ward;
    const warded = !!W && Math.hypot(W.pos.x - pp.x, W.pos.z - pp.z) < W.r;
    const playerSafe = warded || lit.some(f => Math.hypot(f.x - pp.x, f.z - pp.z) < 6);
    // a fox-fire in reach draws it away (not while it sees you)
    if (this.lure && !this.seen && ['wander', 'search', 'investigate', 'stalk', 'chase'].includes(this.state) && (!this.hunt || player.hidden) &&
        Math.hypot(this.lure.x - this.pos.x, this.lure.z - this.pos.z) < 55) {
      this.lastKnown.copy(this.lure);
      this.awareness = Math.max(this.awareness, 0.45);
      if (this.state !== 'investigate') { this.setState('investigate'); }
      this._lured = true;
    }

    let speed = 0, mode = 'idle', look = null;
    const S = this.state;
    switch (S) {
      case 'dormant': {
        mode = 'idle';
        if (this.stateT > 2) this.setState('wander');
        break;
      }
      case 'wander': {
        // roam, drifting toward the player over time (the director decides how close)
        this.calmT -= dt;
        mode = 'walk'; speed = (this.calmT < 0 ? 1.75 : 1.35) + this.aggression * 0.4;
        if (!this._wgoal || this.pos.distanceTo(this._wgoal) < 3 || this.stateT > 25) {
          const drift = this.calmT < 0 ? 0.92 : 0.5;
          const center = this.pos.clone().lerp(pp, drift);
          this._wgoal = this.randomWanderGoal(center, this.calmT < 0 ? 9 : 22);
          this.stateT = 0;
        }
        this.followPath(this._wgoal, speed, dt, 3);
        // occasional pause and listen
        if (Math.random() < dt * 0.05) { this._pause = 1.5 + Math.random() * 2; }
        if (this._pause > 0) { this._pause -= dt; speed = 0; mode = 'idle'; this.speed *= 0.9; }
        if (this.seen && this.awareness > 0.35) { this.spotted(game); }
        else if (heard || this.awareness > 0.3) this.setState('investigate');
        else if (this.calmT < -10 && dist < 32 && !playerSafe) this.setState('stalk');
        break;
      }
      case 'investigate': {
        mode = 'walk'; speed = 1.6 + this.aggression * 0.5;
        const d = this.followPath(this.lastKnown, speed, dt, 1.2);
        look = this.lastKnown.clone().setY(this.lastKnown.y + 1.2);
        if (this.seen && this.awareness > 0.4) this.spotted(game);
        else if (this._lured && this.lure && d < 2.2) {
          game.powers?.eatFox();                 // it snuffs the flame, then sniffs around it
          this._lured = false; this.setState('search');
        }
        else if (d < 2.5 || this.stateT > 20) { this._lured = false; this.setState('search'); }
        break;
      }
      case 'search': {
        // sniff around the last known position, slow, head scanning
        mode = 'stalk'; speed = 0.9;
        if (!this._sgoal || this.pos.distanceTo(this._sgoal) < 2) this._sgoal = this.randomWanderGoal(this.lastKnown, 8);
        this.followPath(this._sgoal, speed, dt, 2);
        if (this.seen && this.awareness > 0.3) this.spotted(game);
        if (this.stateT > 14 + this.aggression * 10) { this.audio?.sting('lost'); this.calmT = 30 + Math.random() * 30 - this.aggression * 20; this.setState('wander'); }
        break;
      }
      case 'stalk': {
        // follows at 12-22 m, freezes when looked at, then closes in
        mode = 'stalk'; look = V(pp.x, pp.y + 1.3, pp.z);
        const keep = 16 - this.aggression * 6;
        const goal = pp.clone();
        speed = dist > keep ? 1.3 + this.aggression * 0.6 : 0.4;
        const lookedAt = game.playerLooksAt(this.rig.chestWorld(V()), 0.92);
        if (lookedAt && dist < 26) { speed = 0; mode = 'idle'; this._stareT = (this._stareT || 0) + dt; } else this._stareT = 0;
        if (speed > 0) this.followPath(goal, speed, dt, 1.0); else this.speed *= 0.85;
        if ((this._stareT > 1.4 && dist < 22) || (this.seen && this.awareness > 0.85) || dist < 6) this.spotted(game);
        if (playerSafe || this.stateT > 45) { this.calmT = 20; this.setState('wander'); }
        break;
      }
      case 'scream': {
        mode = 'scream'; look = V(pp.x, pp.y + 1.3, pp.z);
        this.speed *= 0.8;
        const want = Math.atan2(pp.x - this.pos.x, pp.z - this.pos.z);
        this.yaw += clamp(angleDiff(want, this.yaw), -4 * dt, 4 * dt);
        if (this.stateT > 1.7) this.setState('chase');
        break;
      }
      case 'chase': {
        mode = 'run'; look = V(pp.x, pp.y + 1.3, pp.z);
        // first contact is escapable (sprint 4.7 m/s); every tōrō lit makes it faster
        speed = 3.8 + this.aggression * 1.3;
        if (dist > 20 && this.aggression > 0) speed += 0.6;
        let target = this.seen ? pp : this.lastKnown;
        if (warded && dist < W.r + 6) {
          // it cannot reach you: it paces around the circle, presses on it, then gives up with a scream
          const a0 = Math.atan2(this.pos.z - W.pos.z, this.pos.x - W.pos.x) + (this._prowlDir || (this._prowlDir = Math.random() < 0.5 ? -1 : 1)) * 0.6;
          target = V(W.pos.x + Math.cos(a0) * (W.r + 0.3), pp.y, W.pos.z + Math.sin(a0) * (W.r + 0.3));
          speed = Math.min(speed, 2.2);
          this._wardPress = (this._wardPress || 0) + dt;
          if (this._wardPress > 4.5) {
            this._wardPress = 0; this._prowlDir = 0; this._recoilFrom = W.pos.clone();
            this.audio?.errantScream?.(this.rig.chestWorld(V()));
            this.setState('recoil');
            break;
          }
        } else this._wardPress = 0;
        this.followPath(target, speed, dt, 0.35);
        if (dist < 1.7 && !playerSafe) { this.setState('attack'); game.onCaught(); }
        if (playerSafe && !warded && dist < 14) this.setState('recoil');
        if (!this.seen && this.awareness < 0.55 && this.stateT > 4) this.setState('investigate');
        // before the first flame it only tests the player: it breaks off after a while
        if (this.aggression === 0 && !this.hunt && this.stateT > 11 && dist > 5) { this.awareness = 0.5; this.setState('search'); }
        if (player.hidden && dist > 4 && this.stateT > 2) { this.awareness = Math.min(this.awareness, 0.5); this.setState('search'); }
        break;
      }
      case 'recoil': {
        mode = 'recoil'; look = V(pp.x, pp.y + 1.3, pp.z);
        const from = nearFire || this._recoilFrom || lit[0] || pp;
        if (!this._away || this.stateT < dt * 1.5) {
          const dir = this.pos.clone().sub(from).setY(0); if (dir.lengthSq() < 1e-4) dir.set(1, 0, 0);
          this._away = this.randomWanderGoal(this.pos.clone().addScaledVector(dir.normalize(), 16), 5);
        }
        this.followPath(this._away, 1.8, dt, 1.0);
        const want = Math.atan2(from.x - this.pos.x, from.z - this.pos.z);
        this.yaw += clamp(angleDiff(want, this.yaw), -3 * dt, 3 * dt);   // backs away facing the fire
        if (this.stateT > 3.5 && !nearFire) { this.calmT = 15; this._recoilFrom = null; this.setState('wander'); }
        if (this.stateT > 9) { this.calmT = 15; this._recoilFrom = null; this.setState('wander'); this._wgoal = this._away; }
        break;
      }
      case 'attack': {
        mode = 'attack'; look = player.camera.position.clone();
        this.speed = 0;
        const want = Math.atan2(pp.x - this.pos.x, pp.z - this.pos.z);
        this.yaw += clamp(angleDiff(want, this.yaw), -8 * dt, 8 * dt);
        break;
      }
      case 'banished': {
        mode = 'frozen'; this.speed = 0;
        break;
      }
      case 'apparition': {
        // it stands at the edge of the fog, perfectly still, watching. Looked at, it crumbles away.
        mode = 'idle'; this.speed = 0;
        look = V(pp.x, pp.y + 1.5, pp.z);
        this.yaw = Math.atan2(pp.x - this.pos.x, pp.z - this.pos.z);
        const lookedAt = game.playerLooksAt(this.rig.chestWorld(V()), 0.965);
        this._appSeen = lookedAt ? (this._appSeen || 0) + dt : Math.max(0, (this._appSeen || 0) - dt * 0.5);
        if (this._appSeen > 0.3 || dist < 13 || this.stateT > 12) {
          if (this._appSeen > 0.3 || dist < 13) { this.audio?.vanish?.(this.rig.chestWorld(V())); this.setState('vanish'); }
          else this._relocate(player);   // never noticed: slip away silently
        }
        break;
      }
      case 'vanish': {
        mode = 'idle'; this.speed = 0;
        game.model.uniforms.uDissolve.value = Math.min(1, this.stateT / 0.65);
        if (Math.random() < dt * 40) { const c = this.rig.chestWorld(V()); this.world.embers.emit(c.x, c.y - 0.6 + Math.random() * 1.4, c.z, 2, 0.5, 0.9); }
        if (this.stateT > 0.8) { game.model.uniforms.uDissolve.value = 0; this._relocate(player); }
        break;
      }
      case 'sealed': {
        // pinned by the ofuda: rigid, shuddering, the stitches straining; then it backs away from the player
        mode = 'frozen'; this.speed = 0;
        look = V(pp.x, pp.y + 1.3, pp.z);
        if (this.stateT > 4.5) { this._recoilFrom = pp.clone(); this.setState('recoil'); }
        break;
      }
    }
    if (nearFire && !['attack', 'banished', 'recoil', 'dormant', 'sealed', 'apparition', 'vanish'].includes(S)) this.setState('recoil');
    // the ward: it cannot step inside the circle
    if (W && !['banished', 'apparition', 'vanish', 'dormant'].includes(this.state)) {
      const dx = this.pos.x - W.pos.x, dz = this.pos.z - W.pos.z, d = Math.hypot(dx, dz), R = W.r + 0.45;
      if (d < R) {
        const k = d > 1e-3 ? R / d : 1;
        this.pos.x = W.pos.x + (d > 1e-3 ? dx : 1) * k; this.pos.z = W.pos.z + (d > 1e-3 ? dz : 0) * k;
        this.pos.y = this.world.terrain.heightAt(this.pos.x, this.pos.z);
        this._wardHitT = (this._wardHitT || 0) - dt;
        if (this._wardHitT <= 0) {
          this._wardHitT = 0.45;
          const at = V(W.pos.x + dx / Math.max(d, 1e-3) * W.r, this.pos.y + 1.2, W.pos.z + dz / Math.max(d, 1e-3) * W.r);
          game.powers?.wardHit(at);
        }
      }
    }
    this.mode = mode;
    this.lookTarget = look;

    // drive the rig
    this.rig.update(dt, { pos: this.pos, yaw: this.yaw, mode, lookTarget: look, speedMul: mode === 'run' ? 1 + this.aggression * 0.3 : 1 });

    // creature sounds
    const head = this.rig.headWorld(V());
    this.breathing = S === 'chase' ? 1 : S === 'stalk' ? 0.75 : S === 'dormant' || S === 'banished' ? 0 : 0.45;
    this.chatterT -= dt; this.clickT -= dt;
    if (this.chatterT <= 0 && S !== 'dormant' && S !== 'banished') {
      this.chatterT = (S === 'chase' ? 1.5 : 5) + Math.random() * 6;
      if (dist < 40) this.audio?.errantChatter(this.rig.chestWorld(V()));
    }
    if (this.clickT <= 0 && S !== 'dormant' && S !== 'banished') {
      this.clickT = 2 + Math.random() * 5;
      if (dist < 30) this.audio?.errantClick(head);
    }
  }

  _relocate(player) {
    this._appSeen = 0;
    this.spawnAway(player.pos, 48);
    this.calmT = Math.max(this.calmT, 20);
    this._wgoal = null;
    this.setState('wander');
  }

  // put it at the fog's edge, just outside the field of view, in plain line of sight
  tryApparition(player, game) {
    const fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw);   // camera forward on the ground
    const base = Math.atan2(fx, fz);
    for (let i = 0; i < 24; i++) {
      const side = Math.random() < 0.5 ? -1 : 1;
      const a = base + side * (1.1 + Math.random() * 0.35), d = 17 + Math.random() * 7;
      const x = player.pos.x + Math.sin(a) * d, z = player.pos.z + Math.cos(a) * d;
      if (Math.hypot(x, z) > PLAY_RADIUS - 6 || !this.world.nav.walkable(x, z)) continue;
      if (Math.abs(this.world.terrain.heightAt(x, z) - player.pos.y) > 3.5) continue;
      if (this.world.litToroPositions().some(f => Math.hypot(f.x - x, f.z - z) < 12)) continue;
      if (!this.world.colliders.segmentClear(player.pos.x, player.pos.z, x, z, 0.3, 0.05)) continue;
      this.pos.set(x, this.world.terrain.heightAt(x, z), z);
      this.yaw = Math.atan2(player.pos.x - x, player.pos.z - z);
      this.rig.place(this.pos, this.yaw);
      this._appSeen = 0;
      this.setState('apparition');
      this.audio?.apparition?.(this.rig.chestWorld(V()));
      return true;
    }
    return false;
  }

  // struck by an ofuda
  seal(game) {
    this.setState('sealed');
    this.speed = 0; this.path = null;
  }

  spotted(game) {
    this.timesSpotted++;
    if (this.screamCooldown <= 0) {
      this.setState('scream');
      this.audio?.errantScream(this.rig.headWorld(V()));
      this.audio?.sting('spotted');
      this.screamCooldown = 25;
      game.onSpotted();
    } else this.setState('chase');
  }

  // a scare without danger: whisper behind the player, a silhouette far away
  director(dt, player, game) {
    // apparitions: a glimpse at the fog's edge every minute or so while it roams far away
    if ((this.hunt || game.finalChase) && (this.state === 'apparition' || this.state === 'vanish')) this._relocate(player);
    this.appT = (this.appT ?? 45) - dt;
    if (this.appT <= 0 && this.state === 'wander' && !this.hunt && !game.finalChase && this.distance > 30 && !player.hidden) {
      this.appT = this.tryApparition(player, game) ? 55 + Math.random() * 50 : 6;
    }
    // leash: never let it drift far away; it comes back unseen, through the fog, preferably from behind
    this.leashT -= dt;
    const calmStates = ['wander', 'search', 'investigate'];
    if (this.leashT <= 0 && calmStates.includes(this.state) && this.distance > 55 && !game.playerLooksAt(this.rig.chestWorld(V()), 0.3)) {
      this.leashT = 20;
      const back = Math.atan2(Math.sin(player.yaw), Math.cos(player.yaw));   // camera looks along -Z rotated by yaw
      for (let i = 0; i < 60; i++) {
        const a = back + (Math.random() - 0.5) * 2.2, d = 34 + Math.random() * 14;
        const x = player.pos.x + Math.sin(a) * d, z = player.pos.z + Math.cos(a) * d;
        if (Math.hypot(x, z) > PLAY_RADIUS - 6 || !this.world.nav.walkable(x, z)) continue;
        if (this.world.litToroPositions().some(f => Math.hypot(f.x - x, f.z - z) < 12)) continue;
        this.pos.set(x, this.world.terrain.heightAt(x, z), z);
        this.yaw = Math.atan2(player.pos.x - x, player.pos.z - z);
        this.rig.place(this.pos, this.yaw);
        this._wgoal = null; this.setState('wander');
        break;
      }
    }
    if (this.hunt && !['attack', 'banished', 'recoil', 'scream', 'sealed', 'apparition', 'vanish'].includes(this.state)) {
      this.awareness = 1; this.lastKnown.copy(player.pos);
      if (this.state !== 'chase' && !player.hidden) this.setState('chase');
    }
    if (this.state !== 'wander') return;
    this.fakeT -= dt;
    if (this.fakeT <= 0) {
      this.fakeT = 30 + Math.random() * 40;
      const behind = player.pos.clone().add(V(Math.sin(player.yaw) * 6, 1.5, Math.cos(player.yaw) * 6));
      if (Math.random() < 0.5) this.audio?.errantWhisper(behind);
      else this.audio?.ambientEvent('branch_crack', behind);
    }
  }
}

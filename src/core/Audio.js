// LISIÈRE — procedural audio engine. Every sound is synthesised live with WebAudio.
import * as THREE from 'three';
import {
  rand, makeWhite, makePink, makeBrown, makeForestIR, makeFireLoop, makeSoftClipCurve,
  makeDistCurve, karplus, clickTrain, grainEvents,
} from './audio/dsp.js';

const MAX_VOICES = 24;
const MAX_VOICES_MOBILE = 16;
const MAX_LANTERNS = 3; // nearest lit tōrō that get a live fire loop

/** Touch / Android / iOS device (Capacitor WebView included). */
function isMobile() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile|wv\)/i.test(ua)) return true;
  try { return (navigator.maxTouchPoints || 0) > 0 && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches; } catch (e) { return false; }
}
const STREAM_POS = new THREE.Vector3(-60, 0, 40);

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const fin = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const c01 = (v, d = 0) => clamp(fin(v, d), 0, 1);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const vecOk = (v) => !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);

const DEFAULT_STATE = {
  threat: 0, heartbeat: 0, stamina: 1, wind: 0.4, inGrass: false, playerSpeed: 0,
  litLanterns: [], dawn: 0, errantBreathing: 0, errantPos: null, errantVisible: false, sight: 0, gutter: 0,
};

// Vowel formants (F1, F2) for whispers.
const VOWELS = [[300, 2300], [420, 2000], [720, 1240], [480, 820], [330, 720], [560, 1700]];
// "In" scale on A for the shakuhachi: A Bb D E F
const IN_SCALE = [220, 233.08, 293.66, 329.63, 349.23, 440, 466.16];

export class AudioEngine {
  /**
   * @param {{quality?: 'high'|'low'}} [opts] low = equal-power panning everywhere, short reverb, fewer crickets.
   * When omitted, touch/mobile devices get 'low' (HRTF panners are the main audio-thread CPU cost on phones).
   */
  constructor(opts = {}) {
    this._mobile = isMobile();
    const q = opts && opts.quality;
    this._quality = q === 'low' || q === 'high' ? q : (this._mobile ? 'low' : 'high');
    this._maxVoices = this._mobile || this._quality === 'low' ? MAX_VOICES_MOBILE : MAX_VOICES;
    this._lead = 0.03; // scheduling margin ahead of currentTime (s), refined from baseLatency at unlock
    this.ctx = null;
    this._built = false;
    this._offline = false;
    this._disposed = false;
    this._paused = false;
    this._vol = { master: 0.9, music: 0.75, sfx: 1 };
    this._voices = [];
    this._persist = [];
    this._last = new Map();
    this._s = { ...DEFAULT_STATE };
    this._lp = new THREE.Vector3();
    this._lf = new THREE.Vector3(0, 0, -1);
    this._lu = new THREE.Vector3(0, 1, 0);
    this._ep = new THREE.Vector3();
    this._hasErrant = false;
    this._threatS = 0;
    this._dawnS = 0;
    this._stepSide = 1;
    this._lanterns = new Map();
    this._ignite = null;
    this._ticker = null;
    this._onVis = null;
    this._pv = new THREE.Vector3(); // scratch position for the power sounds (accepts any {x,y,z})
    this._kb = null; // kitsunebi (fox-fire) loop
    this._kkHum = null; // kekkai (ward) drone
    this._kkHitLast = -1;
  }

  // ------------------------------------------------------------------ lifecycle
  async unlock() {
    if (this._disposed) return false;
    if (typeof window === 'undefined') return false;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      // 'interactive' gives ~10 ms buffers on Android WebView, which underrun (crackle) as soon as the
      // main thread / GPU loads the CPU. Game audio is fine with ~60-100 ms. Device picks the sample rate.
      const hint = this._mobile ? 'playback' : 'balanced';
      try { this.ctx = new AC({ latencyHint: hint }); } catch (e) { try { this.ctx = new AC(); } catch (e2) { return false; } }
      const bl = fin(this.ctx.baseLatency, this._mobile ? 0.05 : 0.02);
      this._lead = clamp(bl + 0.03, this._mobile ? 0.06 : 0.03, 0.15);
      this._build({ ambience: true, music: true });
      this._ticker = setInterval(() => { if (this._ok()) this._schedule(); }, 100);
      if (typeof document !== 'undefined') {
        this._onVis = () => {
          if (!this.ctx || this._disposed || this.ctx.state === 'closed') return;
          if (document.hidden) this.ctx.suspend().catch(() => {});
          else this.ctx.resume().then(() => this._resync()).catch(() => {});
        };
        document.addEventListener('visibilitychange', this._onVis);
      }
    }
    const st = this.ctx.state;
    if (st !== 'running' && st !== 'closed') {
      try {
        await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 800))]);
      } catch (e) { /* ignore */ }
      // Silent buffer kick (older WebViews need a source started inside the gesture).
      try {
        const s = this.ctx.createBufferSource();
        s.buffer = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
        s.connect(this.ctx.destination); s.start();
      } catch (e) { /* ignore */ }
    }
    return this.ready;
  }

  get ready() {
    return !!this.ctx && this._built && !this._disposed && (this._offline || this.ctx.state === 'running');
  }

  _ok() { return this._built && !this._disposed && (this._offline || this.ctx.state === 'running'); }

  /** Earliest safe time for discrete automation / source starts (never in the render thread's past). */
  _now() { return this.ctx.currentTime + this._lead; }

  /** After a resume: drop any scheduler backlog so nothing tries to "catch up" in the past. */
  _resync() {
    if (!this._built) return;
    const t = this._now();
    for (const k of ['_hbNext', '_brNext', '_chaseNext', '_ebNext', '_streamNext', '_gutNext', '_sightNext']) if (this[k] && this[k] < t) this[k] = 0;
    if (this.crickets) for (const c of this.crickets) if (c.next < t) { c.next = t + rand(0.2, 2); c.songEnd = c.next + rand(3, 10); c.resting = false; }
  }

  /** Engine bookkeeping for leak tests. */
  debugStats() {
    let vn = 0; for (const v of this._voices) vn += v.nodes.length;
    let ln = 0; if (this._layers) for (const k in this._layers) if (this._layers[k].on) ln += this._layers[k].on.nodes.length;
    return { pooled: this._voices.length, live: this._liveVoices, voiceNodes: vn, layerNodes: ln, lanterns: this._lanterns.size, lastMap: this._last.size,
      sightBed: !!this._sightBed, gutter: !!this._gut, hrtf: this._hrtfCount, maxVoices: this._maxVoices };
  }

  setVolumes(v = {}) {
    if (!v) return;
    if (v.master !== undefined) this._vol.master = c01(v.master, this._vol.master);
    if (v.music !== undefined) this._vol.music = c01(v.music, this._vol.music);
    if (v.sfx !== undefined) this._vol.sfx = c01(v.sfx, this._vol.sfx);
    if (!this._built) return;
    const t = this.ctx.currentTime;
    this.masterVol.gain.setTargetAtTime(this._vol.master, t, 0.03);
    this.musicVol.gain.setTargetAtTime(this._vol.music, t, 0.03);
    this.sfxVol.gain.setTargetAtTime(this._vol.sfx, t, 0.03);
    this.verbMusicVol.gain.setTargetAtTime(this._vol.music, t, 0.03);
    this.verbSfxVol.gain.setTargetAtTime(this._vol.sfx, t, 0.03);
  }

  setPaused(p) {
    this._paused = !!p;
    if (!this._built) return;
    this.duck.gain.setTargetAtTime(this._paused ? 0.02 : 1, this.ctx.currentTime, 0.1);
    if (!this._paused) this._resync();
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this._ticker) clearInterval(this._ticker);
    if (this._onVis && typeof document !== 'undefined') document.removeEventListener('visibilitychange', this._onVis);
    for (const v of this._voices.slice()) this._free(v);
    for (const n of this._persist) { try { n.stop(); } catch (e) { /* */ } try { n.disconnect(); } catch (e) { /* */ } }
    this._persist = [];
    if (this._layers) for (const k in this._layers) { const L = this._layers[k].on; if (L) for (const o of L.srcs) { try { o.stop(); } catch (e) { /* */ } } }
    if (this._ignite) this.igniteProgress(-1);
    this._sightTeardown(true); this._gutTeardown(true);
    this._kb = null; this._kkHum = null;
    for (const l of this._lanterns.values()) { try { l.src.stop(); } catch (e) { /* */ } }
    this._lanterns.clear();
    if (this.ctx && !this._offline && this.ctx.state !== 'closed') this.ctx.close().catch(() => {});
    this._built = false;
  }

  // ------------------------------------------------------------------ offline rendering (tests / bakes)
  /**
   * Render the engine into an AudioBuffer with an OfflineAudioContext.
   * setup(engine) runs at t=0; opts.at = [{t, fn(engine)}] for timed calls;
   * opts.state(t, engine) -> update() state, called every opts.step seconds.
   */
  static async renderOffline(seconds, setup, opts = {}) {
    const sr = opts.sampleRate || 44100;
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ctx = new OAC(2, Math.ceil(seconds * sr), sr);
    const eng = new AudioEngine({ quality: opts.quality || 'high' });
    eng._offline = true;
    eng._lead = 0.01;
    eng.ctx = ctx;
    eng._build({ ambience: !!opts.ambience, music: !!opts.music });
    if (opts.volumes) eng.setVolumes(opts.volumes);
    const step = opts.step || 0.05;
    const quant = 128 / sr;
    const timeline = new Map();
    const add = (t, fn) => {
      const q = Math.round(t / quant) * quant;
      if (q <= 0 || q >= seconds) return false;
      if (!timeline.has(q)) timeline.set(q, []);
      timeline.get(q).push(fn);
      return true;
    };
    if (opts.state) {
      eng.update(0, opts.state(0, eng));
      for (let t = step; t < seconds - step; t += step) { const tt = t; add(tt, () => eng.update(step, opts.state(tt, eng))); }
    }
    for (const ev of opts.at || []) add(ev.t, () => ev.fn(eng));
    for (const [q, fns] of timeline) {
      ctx.suspend(q).then(() => { for (const f of fns) f(); ctx.resume(); });
    }
    if (setup) await setup(eng);
    const buf = await ctx.startRendering();
    eng._disposed = true;
    return buf;
  }

  // ------------------------------------------------------------------ graph
  _build({ ambience = true, music = true } = {}) {
    const ctx = this.ctx;
    this._liveVoices = 0; this._hrtfCount = 0; this._bufCache = new Map();
    this.white = makeWhite(ctx, 2);
    this.pink = makePink(ctx, 4);
    this.brown = makeBrown(ctx, 4);
    this.fireBuf = makeFireLoop(ctx, 4);
    this.distSoft = this._curve('d2.5', () => makeDistCurve(2.5));
    this.distHard = this._curve('d12', () => makeDistCurve(12));

    // master chain: masterVol -> DC/subsonic block -> headroom trim -> glue comp -> limiter -> pre 0.5 -> soft clip -> dest
    // The summed buses reach +12 dB in a chase; the trim keeps the compressors in their gentle range (no pumping).
    this.masterVol = ctx.createGain(); this.masterVol.gain.value = this._vol.master;
    const dcb = ctx.createBiquadFilter(); dcb.type = 'highpass'; dcb.frequency.value = 18; dcb.Q.value = 0.6;
    const trim = ctx.createGain(); trim.gain.value = 0.8;
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -24; glue.knee.value = 12; glue.ratio.value = 3; glue.attack.value = 0.015; glue.release.value = 0.3;
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -6; lim.knee.value = 3; lim.ratio.value = 14; lim.attack.value = 0.003; lim.release.value = 0.25;
    const pre = ctx.createGain(); pre.gain.value = 0.5;
    const clip = ctx.createWaveShaper(); clip.curve = this._curve('softclip', makeSoftClipCurve); clip.oversample = 'none';
    this.masterVol.connect(dcb); dcb.connect(trim); trim.connect(glue); glue.connect(lim); lim.connect(pre); pre.connect(clip); clip.connect(ctx.destination);
    this._masterTrim = trim;
    this.master = this.masterVol;

    this.duck = ctx.createGain(); this.duck.gain.value = this._paused ? 0.02 : 1;
    this.duck.connect(this.masterVol);
    this.uiBus = ctx.createGain(); this.uiBus.gain.value = 0.8; this.uiBus.connect(this.masterVol);

    this.musicVol = ctx.createGain(); this.musicVol.gain.value = this._vol.music; this.musicVol.connect(this.duck);
    this.sfxVol = ctx.createGain(); this.sfxVol.gain.value = this._vol.sfx; this.sfxVol.connect(this.duck);
    // spirit-sight muffle: lowpass on the music / ambience / reverb returns (fully open = 20 kHz)
    this.musLP = this._f('lowpass', 20000, 0.6); this.musLP.connect(this.musicVol);
    this.ambLP = this._f('lowpass', 20000, 0.6); this.ambLP.connect(this.sfxVol);
    this.musicBus = ctx.createGain(); this.musicBus.gain.value = 0.55; this.musicBus.connect(this.musLP);
    this.sfxBus = ctx.createGain(); this.sfxBus.gain.value = 1; this.sfxBus.connect(this.sfxVol);
    this.ambBus = ctx.createGain(); this.ambBus.gain.value = 0.8; this.ambBus.connect(this.ambLP);

    // reverb: one shared convolver, two input mixes following their volume
    this.convolver = ctx.createConvolver();
    // short IR: convolution cost scales with length; 3.5 s stereo IRs glitch on Android's background reverb thread
    this.convolver.buffer = makeForestIR(ctx, this._quality === 'low' ? 1.4 : 2.2);
    // mono in -> stereo IR: 2 convolutions instead of 4 (true-stereo)
    this.convolver.channelCount = 1; this.convolver.channelCountMode = 'explicit';
    const verbRet = ctx.createGain(); verbRet.gain.value = 0.5;
    const verbHP = ctx.createBiquadFilter(); verbHP.type = 'highpass'; verbHP.frequency.value = 120;
    this.verbLP = this._f('lowpass', 20000, 0.6);
    this.convolver.connect(verbHP); verbHP.connect(this.verbLP); this.verbLP.connect(verbRet); verbRet.connect(this.duck);
    this.verbSfx = ctx.createGain(); this.verbSfxVol = ctx.createGain(); this.verbSfxVol.gain.value = this._vol.sfx;
    this.verbMusic = ctx.createGain(); this.verbMusicVol = ctx.createGain(); this.verbMusicVol.gain.value = this._vol.music;
    this.verbSfx.connect(this.verbSfxVol); this.verbSfxVol.connect(this.convolver);
    this.verbMusic.connect(this.verbMusicVol); this.verbMusicVol.connect(this.convolver);
    const mSend = ctx.createGain(); mSend.gain.value = 0.45; this.musicBus.connect(mSend); mSend.connect(this.verbMusic);

    // heart / body bus: lowpass + saturation so phone speakers hear the thump
    this.heartBus = ctx.createGain(); this.heartBus.gain.value = 0.9;
    const hs = ctx.createWaveShaper(); hs.curve = this.distSoft; hs.oversample = 'none';
    const hl = ctx.createBiquadFilter(); hl.type = 'lowpass'; hl.frequency.value = 420;
    this.heartBus.connect(hs); hs.connect(hl); hl.connect(this.sfxVol);

    this._built = true;
    this._hbNext = 0; this._brNext = 0; this._musNext = 0; this._shakuNext = 0; this._chaseNext = 0; this._chaseStep = 0;
    this._ambNext = ctx.currentTime + rand(12, 25); this._windNext = 0; this._streamNext = 0; this._ebNext = 0;
    this._birdNext = 0; this._swellNext = 0;
    this._sightS = 0; this._sightOn = false; this._sightBed = null; this._sightNext = 0; this._sightLast = 0;
    this._gutS = 0; this._gut = null; this._gutNext = 0; this._gutLast = 0;
    this._breathHeld = false; this._breathVoices = new Set();
    this._gust = 0; this._gustT = 0; this._gustNextAt = ctx.currentTime + rand(4, 10); this._gustPhase = 0;

    if (ambience) { this._buildWind(); this._buildCrickets(); this._buildStream(); this._buildRustle(); }
    this._buildErrantBreath();
    if (music) this._buildMusic();
  }

  /** Shaper curves are shared Float32Arrays, built once per engine. */
  _curve(key, make) {
    AudioEngine._curves = AudioEngine._curves || new Map();
    if (!AudioEngine._curves.has(key)) AudioEngine._curves.set(key, make());
    return AudioEngine._curves.get(key);
  }
  /** Pool of up to n pre-generated variations of a procedural buffer (avoids per-call allocation / GC jank). */
  _cached(key, n, make) {
    let pool = this._bufCache.get(key);
    if (!pool) { pool = []; this._bufCache.set(key, pool); }
    if (pool.length < n) { const b = make(); pool.push(b); return b; }
    return pool[Math.floor(Math.random() * pool.length)];
  }

  // persistent source helpers
  _loop(buf, rate = 1) {
    const s = this.ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
    s.start(this.ctx.currentTime, Math.random() * buf.duration * 0.9);
    this._persist.push(s); return s;
  }
  /** Gain that fades in from silence (persistent loops start at a random, non-zero sample). */
  _fadeIn(v, tau = 0.4) { const g = this._g(0); g.gain.setTargetAtTime(v, this.ctx.currentTime, tau); return g; }
  _osc(type, f, detune = 0) {
    const o = this.ctx.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = detune;
    o.start(); this._persist.push(o); return o;
  }
  _g(v = 1) { const g = this.ctx.createGain(); g.gain.value = fin(v, 0); return g; }
  _f(type, f, Q = 0.707) { const b = this.ctx.createBiquadFilter(); b.type = type; b.frequency.value = clamp(fin(f, 1000), 10, 22000); b.Q.value = fin(Q, 0.707); return b; }
  _chain(...nodes) { for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]); return nodes[nodes.length - 1]; }

  /** Smoothed param set that skips redundant automation events. */
  _set(p, v, tau = 0.08) {
    v = fin(v, 0);
    const last = this._last.get(p);
    if (last !== undefined && Math.abs(last - v) <= Math.max(1e-4, Math.abs(v) * 0.004)) return;
    this._last.set(p, v);
    p.setTargetAtTime(v, this.ctx.currentTime, tau);
  }

  /**
   * Spatial panner. HRTF (2 FFT convolutions per block, more while moving) is reserved for the few voices
   * that matter for gameplay (model 'HRTF', the creature) and only in high quality; everything else is equal-power.
   */
  _panner(ref = 2, rolloff = 1, model) {
    const p = this.ctx.createPanner();
    const hrtf = model === 'HRTF' && this._quality === 'high';
    if (hrtf) this._hrtfCount++;
    p.panningModel = hrtf ? 'HRTF' : 'equalpower'; p.distanceModel = 'inverse';
    p.refDistance = ref; p.maxDistance = 1000; p.rolloffFactor = rolloff;
    return p;
  }
  /**
   * Positions are set as plain values (no automation): automated position/listener params force Chrome's
   * per-sample panning path on every panner, a large CPU cost on phones. NaN/Infinity never reach the param.
   */
  _setPos(p, v) {
    if (!vecOk(v)) return;
    const x = clamp(v.x, -1e5, 1e5), y = clamp(v.y, -1e5, 1e5), z = clamp(v.z, -1e5, 1e5);
    if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } else p.setPosition(x, y, z);
  }
  _airCut(d) { return clamp(18000 / (1 + fin(d, 0) / 14), 700, 18000); }

  // ------------------------------------------------------------------ voices
  /**
   * Create a one-shot voice. Returns null if the pool is full of higher-priority voices.
   * opts: pos (Vector3), bus, verb (send level), verbBus, ref, rolloff, pan, gain, system (not pooled)
   */
  _voice(prio, dur, o = {}) {
    if (!this._ok()) return null;
    const ctx = this.ctx;
    if (!o.system) {
      this._reap();
      if (this._voices.length >= this._maxVoices) {
        let victim = null;
        for (const v of this._voices) {
          if (!victim || v.prio < victim.prio || (v.prio === victim.prio && v.t0 < victim.t0)) victim = v;
        }
        if (!victim || victim.prio > prio) return null;
        this._kill(victim);
      }
    }
    // never start in the render thread's past: a late envelope would jump straight to its peak (click)
    const t0 = Math.max(this._now(), ctx.currentTime + fin(o.delay, 0));
    const v = { prio, t0, end: t0 + dur, nodes: [], srcs: [], live: 0, freed: false, system: !!o.system };
    this._liveVoices++;
    const out = this._g(fin(o.gain, 1));
    v.out = out; v.nodes.push(out);
    let tail = out;
    let dist = 0;
    if (o.pos && vecOk(o.pos)) {
      dist = o.pos.distanceTo(this._lp);
      const lp = this._f('lowpass', this._airCut(dist), 0.5); v.nodes.push(lp);
      tail.connect(lp); tail = lp;
      const p = this._panner(o.ref ?? 3, o.rolloff ?? 1, o.model); v.nodes.push(p);
      this._setPos(p, o.pos);
      tail.connect(p);
      p.connect(o.bus || this.sfxBus);
    } else if (o.pan !== undefined) {
      const sp = this.ctx.createStereoPanner(); sp.pan.value = clamp(fin(o.pan), -1, 1); v.nodes.push(sp);
      tail.connect(sp); sp.connect(o.bus || this.sfxBus);
    } else {
      tail.connect(o.bus || this.sfxBus);
    }
    if (o.verb > 0) {
      const s = this._g(o.verb / (1 + dist / 45)); v.nodes.push(s);
      tail.connect(s); s.connect(o.verbBus || (o.bus === this.musicBus ? this.verbMusic : this.verbSfx));
    }
    if (!o.system) this._voices.push(v);
    // safety: a voice with no sources still gets freed
    v.t = t0;
    return v;
  }
  _n(v, node) { v.nodes.push(node); return node; }
  _src(v, node, start, stop) {
    v.nodes.push(node); v.srcs.push(node); v.live++;
    node.onended = () => { if (--v.live <= 0) this._free(v); };
    node.start(Math.max(start, this.ctx.currentTime));
    node.stop(Math.max(stop, start + 0.01));
    v.end = Math.max(v.end, stop);
    return node;
  }
  _free(v) {
    if (v.freed) return;
    v.freed = true;
    for (const n of v.nodes) { try { n.disconnect(); } catch (e) { /* */ } }
    v.nodes.length = 0; v.srcs.length = 0;
    this._liveVoices--;
    if (this._breathVoices) this._breathVoices.delete(v);
    const i = this._voices.indexOf(v);
    if (i >= 0) this._voices.splice(i, 1);
  }
  /** Fade a voice out (no click) and stop its sources once silent; nodes are freed on 'ended'. */
  _kill(v, fade = 0.04) {
    if (v.freed || v.killed) return;
    v.killed = true;
    const t = this._now();
    this._holdRamp(v.out.gain, t, 0, fade);
    for (const s of v.srcs) { try { s.stop(t + fade + 0.02); } catch (e) { /* */ } }
    v.end = Math.min(v.end, t + fade + 0.05);
    const i = this._voices.indexOf(v);
    if (i >= 0) this._voices.splice(i, 1);
  }
  /** Freeze a param at its current trajectory at time t, then ramp linearly to `to` (cancelAndHold where available). */
  _holdRamp(p, t, to, dur) {
    try {
      if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t);
      else { p.cancelScheduledValues(t); p.setValueAtTime(p.value, t); }
      p.linearRampToValueAtTime(to, t + dur);
    } catch (e) { try { p.setTargetAtTime(to, t, dur / 4); } catch (e2) { /* */ } }
  }
  /** Exponential decay from v0 (value held at ts) that lands exactly on 0 at tEnd (setTarget never reaches 0). */
  _decay(p, ts, v0, tau, tEnd) {
    p.setTargetAtTime(0, ts, tau);
    const tk = Math.max(ts, tEnd - Math.min(0.06, (tEnd - ts) * 0.25));
    p.setValueAtTime(v0 * Math.exp(-(tk - ts) / tau), tk);
    p.linearRampToValueAtTime(0, tEnd);
  }
  _reap() {
    const t = this.ctx.currentTime;
    for (let i = this._voices.length - 1; i >= 0; i--) if (this._voices[i].end + 0.5 < t) this._free(this._voices[i]);
  }
  get activeVoices() { return this._voices.length; }

  // building blocks ---------------------------------------------------
  _noise(v, t, dur, buf = this.white, rate = 1) {
    const s = this.ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
    v.nodes.push(s); v.srcs.push(s); v.live++;
    s.onended = () => { if (--v.live <= 0) this._free(v); };
    s.start(Math.max(t, this.ctx.currentTime), Math.random() * (buf.duration - 0.1));
    s.stop(t + dur);
    v.end = Math.max(v.end, t + dur);
    return s;
  }
  _play(v, buf, t, rate = 1) {
    const s = this.ctx.createBufferSource(); s.buffer = buf; s.playbackRate.value = rate;
    return this._src(v, s, t, t + buf.duration / rate + 0.02);
  }
  /** Envelope: 0 -> peak (attack) -> hold -> exponential release that reaches exactly 0. Returns end time. */
  _env(p, t, a, peak, hold, rel) {
    p.setValueAtTime(0, t);
    p.linearRampToValueAtTime(peak, t + a);
    const ts = t + a + hold;
    if (hold > 0) p.setValueAtTime(peak, ts);
    this._decay(p, ts, peak, rel / 5, ts + rel);
    return ts + rel * 1.05;
  }
  /** Filtered noise burst into dest. */
  _burst(v, t, { type = 'bandpass', f = 1000, Q = 1, a = 0.002, hold = 0, rel = 0.05, amp = 0.5, buf, f2, dest, rate = 1 }) {
    const end = t + a + hold + rel * 1.15;
    const s = this._noise(v, t, end - t + 0.01, buf || this.white, rate);
    const fl = this._n(v, this._f(type, f, Q));
    if (f2) { fl.frequency.setValueAtTime(f, t); fl.frequency.exponentialRampToValueAtTime(Math.max(20, f2), end); }
    const g = this._n(v, this._g(0));
    this._env(g.gain, t, a, amp, hold, rel);
    s.connect(fl); fl.connect(g); g.connect(dest || v.out);
    return { s, fl, g, end };
  }
  /** Pitched thump (sine with exponential pitch drop). */
  _thump(v, t, f0, f1, rel, amp, dest, type = 'sine') {
    const o = this.ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(10, f1), t + rel * 0.8);
    const g = this._n(v, this._g(0));
    this._env(g.gain, t, 0.003, amp, 0, rel);
    o.connect(g); g.connect(dest || v.out);
    return this._src(v, o, t, t + rel * 1.2);
  }
  _bufThrough(v, buf, t, filters, amp, dest) {
    const s = this.ctx.createBufferSource(); s.buffer = buf;
    let tail = s;
    for (const [type, f, Q] of filters) { const fl = this._n(v, this._f(type, f, Q)); tail.connect(fl); tail = fl; }
    const g = this._n(v, this._g(amp)); tail.connect(g); g.connect(dest || v.out);
    this._src(v, s, t, t + buf.duration + 0.01);
    return g;
  }
  /** Cached clickTrain variations (8 per call site). */
  _ct(key, dur, events) { return this._cached(key, 8, () => clickTrain(this.ctx, dur, events())); }
  _shaper(v, curve) {
    const w = this._n(v, this.ctx.createWaveShaper()); w.curve = curve || this.distSoft;
    // hard clipping without oversampling aliases into a gritty digital crackle; rare voices, so 2x is affordable
    w.oversample = w.curve === this.distHard ? '2x' : 'none';
    return w;
  }

  // ------------------------------------------------------------------ ambience
  _buildWind() {
    const src = this._loop(this.pink);
    const out = this._g(0.0); out.connect(this.ambBus);
    this.windOut = out;
    const bands = [
      { type: 'lowpass', f: 260, Q: 0.6, g: 0.9, pan: 0 },
      { type: 'bandpass', f: 520, Q: 0.9, g: 0.7, pan: -0.4 },
      { type: 'bandpass', f: 1300, Q: 1.2, g: 0.45, pan: 0.45 },
      { type: 'bandpass', f: 3200, Q: 1.6, g: 0.22, pan: 0.1 }, // needles hiss
      { type: 'bandpass', f: 900, Q: 14, g: 0.35, pan: -0.15 }, // faint whistle
    ];
    this.windBands = bands.map((b) => {
      const f = this._f(b.type, b.f, b.Q);
      const g = this._g(b.g * 0.5);
      const p = this.ctx.createStereoPanner(); p.pan.value = b.pan;
      src.connect(f); f.connect(g); g.connect(p); p.connect(out);
      return { ...b, filter: f, gain: g, panner: p, wander: Math.random() * 10 };
    });
    // brown rumble of the canopy
    const br = this._loop(this.brown, 0.7);
    const bl = this._f('lowpass', 140, 0.7); const bg = this._g(0.35);
    br.connect(bl); bl.connect(bg); bg.connect(out);
    this.windRumble = bg;
    this.windOut.gain.setTargetAtTime(0.5, this.ctx.currentTime, 1.5);
  }

  _buildCrickets() {
    const ctx = this.ctx;
    this.cricketBus = this._g(1); this.cricketBus.connect(this.ambBus);
    const cv = this._g(0.12); this.cricketBus.connect(cv); cv.connect(this.verbSfx);
    this._cricketMuted = false; this._cricketResumeAt = 0;
    this.crickets = [];
    const n = this._quality === 'low' ? 3 : 5;
    for (let i = 0; i < n; i++) {
      const fc = rand(4200, 5200);
      const car = this._osc('sine', fc);
      const mod = this._osc('sine', fc * rand(1.98, 2.02));
      const mg = this._g(fc * 0.18); mod.connect(mg); mg.connect(car.frequency); // FM index ~0.18 -> buzzy partials
      const gate = this._g(0);
      const lp = this._f('lowpass', rand(5000, 9000), 0.7);
      const pan = ctx.createStereoPanner(); pan.pan.value = rand(-0.9, 0.9);
      const lvl = this._g(rand(0.025, 0.06));
      car.connect(gate); gate.connect(lp); lp.connect(lvl); lvl.connect(pan); pan.connect(this.cricketBus);
      this.crickets.push({
        car, gate, fc,
        pulses: Math.random() < 0.5 ? 3 : 4,
        pulseGap: rand(0.026, 0.036),
        period: rand(0.45, 0.85),
        next: ctx.currentTime + rand(0.2, 3),
        songEnd: ctx.currentTime + rand(3, 12),
        resting: false,
      });
    }
    // distant chorus: noise band at 4.6k, amplitude modulated at ~30 Hz
    const ns = this._loop(this.white);
    const bp = this._f('bandpass', 4600, 7);
    const am = this._g(0.5);
    const lfo = this._osc('sine', 31); const lg = this._g(0.5); lfo.connect(lg); lg.connect(am.gain);
    const lfo2 = this._osc('sine', 0.37); const lg2 = this._g(0.25);
    this.chorusLvl = this._g(0.5); lfo2.connect(lg2); lg2.connect(this.chorusLvl.gain);
    const cg = this._fadeIn(0.5, 0.6);
    ns.connect(bp); bp.connect(am); am.connect(this.chorusLvl); this.chorusLvl.connect(cg); cg.connect(this.cricketBus);
  }

  _schedCrickets(now, ahead) {
    if (!this.crickets) return;
    const threat = c01(this._s.threat), dawn = this._dawnS;
    if (!this._cricketMuted && threat > 0.6) {
      this._cricketMuted = true;
      this.cricketBus.gain.cancelScheduledValues(now);
      this.cricketBus.gain.setTargetAtTime(0, now, 0.25);
    } else if (this._cricketMuted && threat < 0.45) {
      if (!this._cricketResumeAt) this._cricketResumeAt = now + rand(3, 6);
      else if (now >= this._cricketResumeAt) {
        this._cricketMuted = false; this._cricketResumeAt = 0;
        this.cricketBus.gain.setTargetAtTime(1, now, 1.6);
        for (const c of this.crickets) { c.next = now + rand(0.5, 6); c.resting = false; c.songEnd = c.next + rand(3, 10); }
      }
    }
    if (this._cricketMuted && threat > 0.6) this._cricketResumeAt = 0;
    this._set(this.chorusLvl.gain, 0.5 * (1 - dawn), 1);
    if (this._cricketMuted || dawn > 0.85) return;
    for (const c of this.crickets) {
      while (c.next < ahead) {
        if (c.next < now + this._lead) c.next = now + this._lead + rand(0, 0.05);
        if (c.resting) { c.resting = false; c.songEnd = c.next + rand(3, 12); }
        if (c.next >= c.songEnd) { c.resting = true; c.next += rand(1, 6); continue; }
        if (Math.random() > dawn) {
          const t = Math.max(c.next, now + this._lead);
          const a = rand(0.7, 1);
          for (let k = 0; k < c.pulses; k++) {
            const tp = t + k * c.pulseGap;
            c.gate.gain.setValueAtTime(0, tp);
            c.gate.gain.linearRampToValueAtTime(a, tp + 0.004);
            c.gate.gain.linearRampToValueAtTime(a * 0.7, tp + 0.013);
            c.gate.gain.linearRampToValueAtTime(0, tp + 0.019);
            c.car.frequency.setValueAtTime(c.fc * 1.012, tp);
            c.car.frequency.linearRampToValueAtTime(c.fc * 0.985, tp + 0.019);
          }
        }
        c.next += c.period * rand(0.95, 1.06);
      }
    }
  }

  _buildStream() {
    const out = this._fadeIn(1, 0.6);
    const air = this._f('lowpass', 8000, 0.5);
    const p = this._panner(8, 1);
    this._setPos(p, STREAM_POS);
    out.connect(air); air.connect(p); p.connect(this.ambBus);
    this.streamAir = air;
    const w = this._loop(this.white);
    this.streamBands = [];
    for (let i = 0; i < 4; i++) {
      const bp = this._f('bandpass', rand(400, 1800), rand(4, 9));
      const g = this._g(0.5);
      w.connect(bp); bp.connect(g); g.connect(out);
      this.streamBands.push({ bp, g });
    }
    const b = this._loop(this.pink, 0.8);
    const lp = this._f('lowpass', 600, 0.7); const bg = this._g(0.6);
    b.connect(lp); lp.connect(bg); bg.connect(out);
    const hs = this._f('highpass', 3500, 0.7); const hg = this._g(0.08);
    w.connect(hs); hs.connect(hg); hg.connect(out);
  }

  _schedStream(now, ahead) {
    if (!this.streamBands) return;
    if (this._streamNext < now + this._lead) this._streamNext = now + this._lead;
    while (this._streamNext < ahead) {
      const t = this._streamNext;
      for (const b of this.streamBands) {
        if (Math.random() < 0.6) {
          b.bp.frequency.setTargetAtTime(rand(350, 2200), t, rand(0.01, 0.04));
          b.g.gain.setTargetAtTime(rand(0.15, 0.9), t, 0.03);
        }
      }
      this._streamNext += rand(0.04, 0.12);
    }
  }

  _buildRustle() {
    const w = this._loop(this.white, 0.9);
    const hp = this._f('highpass', 1600, 0.7);
    const bp = this._f('bandpass', 4200, 0.6);
    this.rustleGain = this._g(0);
    w.connect(hp); hp.connect(bp); bp.connect(this.rustleGain); this.rustleGain.connect(this.ambBus);
    this.rustleBP = bp;
  }

  _schedWind(now) {
    if (!this.windBands || now < this._windNext) return;
    const dt = this._windNext ? Math.min(0.5, now - this._windNext + 0.2) : 0.2;
    this._windNext = now + 0.2;
    const W = c01(this._s.wind, 0.4);
    // gust process
    if (now > this._gustNextAt && this._gustPhase === 0) {
      this._gustPhase = 1; this._gustT = rand(0.5, 1) * (0.5 + W); this._gustRise = rand(1.2, 3); this._gustFall = rand(3, 6);
    }
    if (this._gustPhase === 1) {
      this._gust += dt / this._gustRise * this._gustT;
      if (this._gust >= this._gustT) { this._gust = this._gustT; this._gustPhase = 2; }
    } else if (this._gustPhase === 2) {
      this._gust -= dt / this._gustFall * this._gustT;
      if (this._gust <= 0) { this._gust = 0; this._gustPhase = 0; this._gustNextAt = now + rand(5, 18) * (1.4 - W); }
    }
    const g = this._gust;
    const level = (0.12 + 0.88 * W) * (1 - 0.4 * this._dawnS);
    this._set(this.windOut.gain, level * (0.75 + 0.6 * g), 0.5);
    this._set(this.windRumble.gain, 0.25 + 0.5 * g * W, 0.6);
    for (const b of this.windBands) {
      b.wander += dt * rand(0.1, 0.5);
      const m = Math.sin(b.wander) * 0.5 + Math.sin(b.wander * 2.3 + 1) * 0.25;
      const f = b.f * (1 + 0.35 * m + 0.5 * g);
      this._set(b.filter.frequency, f, 0.6);
      this._set(b.gain.gain, b.g * 0.5 * (0.6 + 0.4 * m + 0.8 * g), 0.5);
      this._set(b.panner.pan, clamp(b.pan + 0.3 * Math.sin(b.wander * 0.7), -1, 1), 1);
    }
  }

  _schedAmbient(now) {
    if (this._paused || now < this._ambNext) return;
    this._ambNext = now + rand(15, 40);
    if (this._dawnS > 0.7 || c01(this._s.threat) > 0.85) return;
    const types = ['owl', 'owl', 'owl', 'branch_crack', 'branch_crack', 'bell_far', 'bamboo_knock', 'bamboo_knock', 'crow'];
    const type = pick(types);
    const a = Math.random() * Math.PI * 2, d = rand(18, 55);
    const pos = new THREE.Vector3(this._lp.x + Math.cos(a) * d, this._lp.y + (type === 'owl' || type === 'crow' ? rand(4, 12) : 0), this._lp.z + Math.sin(a) * d);
    this.ambientEvent(type, pos);
  }

  // ------------------------------------------------------------------ errant breathing (persistent spatial loop)
  _buildErrantBreath() {
    const n = this._loop(this.pink, 0.9);
    this.ebBP = this._f('bandpass', 600, 0.9);
    const lp = this._f('lowpass', 1800, 0.7);
    this.ebNoise = this._g(0);
    n.connect(this.ebBP); this.ebBP.connect(lp); lp.connect(this.ebNoise);
    // wet gurgle: narrow low band amplitude-modulated
    const gb = this._f('bandpass', 260, 5);
    const gAM = this._g(0.4);
    // gurgle LFO: a square wave smoothed by a 45 Hz lowpass (a raw square on a gain = clicks 24x per second)
    this.ebLFO = this._osc('square', 12);
    const lfoS = this._f('lowpass', 45, 0.5); this.ebLFO.connect(lfoS);
    const lg = this._g(0.4); lfoS.connect(lg); lg.connect(gAM.gain);
    n.connect(gb); gb.connect(gAM); gAM.connect(this.ebNoise);
    // growl
    this.ebOsc = this._osc('sawtooth', 44);
    const sh = this.ctx.createWaveShaper(); sh.curve = this.distSoft;
    const glp = this._f('lowpass', 380, 2);
    const am = this._g(0.5); const lg2 = this._g(0.5); lfoS.connect(lg2); lg2.connect(am.gain);
    this.ebGrowl = this._g(0);
    this.ebOsc.connect(sh); sh.connect(glp); glp.connect(am); am.connect(this.ebGrowl);
    const mix = this._g(1);
    this.ebNoise.connect(mix); this.ebGrowl.connect(mix);
    this.ebOut = this._g(0);
    this.ebAir = this._f('lowpass', 12000, 0.5);
    this.ebPanner = this._panner(3, 1.1, 'HRTF');
    this._setPos(this.ebPanner, new THREE.Vector3(0, -100, 0));
    mix.connect(this.ebOut); this.ebOut.connect(this.ebAir); this.ebAir.connect(this.ebPanner); this.ebPanner.connect(this.sfxBus);
    const vs = this._g(0.25); this.ebOut.connect(vs); vs.connect(this.verbSfx);
  }

  _schedErrantBreath(now, ahead) {
    const lvl = c01(this._s.errantBreathing);
    if (lvl < 0.01 || !this._hasErrant) { if (this._ebNext < now) this._ebNext = now; return; }
    if (this._ebNext < now + this._lead) this._ebNext = now + this._lead;
    while (this._ebNext < ahead) {
      const t = this._ebNext;
      const inh = rand(1.3, 2.0), gap = rand(0.12, 0.3), exh = rand(1.7, 2.6), rest = rand(0.3, 1.1);
      const bp = this.ebBP.frequency, ng = this.ebNoise.gain, gg = this.ebGrowl.gain;
      // inhale: rising, airy, sucked through the stitched mouth
      bp.setTargetAtTime(500, t, 0.05); bp.setTargetAtTime(1100, t + 0.1, inh / 2);
      ng.setTargetAtTime(0.55, t, inh / 3); ng.setTargetAtTime(0, t + inh * 0.85, 0.08);
      gg.setTargetAtTime(0.08, t, 0.2);
      // exhale: deep, wet, growling
      const te = t + inh + gap;
      this.ebOsc.frequency.setValueAtTime(rand(38, 52), te);
      this.ebOsc.frequency.linearRampToValueAtTime(rand(32, 40), te + exh);
      this.ebLFO.frequency.setValueAtTime(rand(8, 16), te);
      bp.setTargetAtTime(900, te, 0.05); bp.setTargetAtTime(330, te + 0.1, exh / 2);
      ng.setTargetAtTime(0.85, te, 0.12); ng.setTargetAtTime(0, te + exh * 0.75, exh / 6);
      gg.setTargetAtTime(0.75, te, 0.15); gg.setTargetAtTime(0, te + exh * 0.7, exh / 6);
      if (lvl > 0.3 && Math.random() < 0.3) {
        const delay = te + exh - this.ctx.currentTime;
        this._chatter(this._ep.clone(), 0.45 * lvl, Math.max(0, delay));
      }
      this._ebNext = t + inh + gap + exh + rest;
    }
  }

  // ------------------------------------------------------------------ music
  _buildMusic() {
    const B = this.musicBus;
    // base drone on A (always on)
    const dLP = this._f('lowpass', 220, 2.5);
    this.droneLP = dLP;
    const dlfo = this._osc('sine', 0.07); const dlg = this._g(70); dlfo.connect(dlg); dlg.connect(dLP.frequency);
    this.droneGain = this._g(0); dLP.connect(this.droneGain); this.droneGain.connect(B);
    for (const [type, f, dt, g] of [['sawtooth', 55, -6, 0.5], ['sawtooth', 55, 7, 0.5], ['sine', 27.5, 0, 0.3], ['triangle', 110, 3, 0.4], ['sawtooth', 165, -3, 0.12]]) {
      const o = this._osc(type, f, dt); const og = this._g(g); o.connect(og); og.connect(dLP);
    }
    const tri = this._osc('sawtooth', 77.78, 0); this.droneTritone = this._g(0); tri.connect(this.droneTritone); this.droneTritone.connect(dLP);
    this.droneGain.gain.setTargetAtTime(0.16, this.ctx.currentTime, 2);
    // the other layers are built lazily and torn down when silent (saves CPU on phones)
    this._layers = { pad: { on: null, last: 0 }, str: { on: null, last: 0 }, chase: { on: null, last: 0 }, dawn: { on: null, last: 0 } };
  }

  _makeLayer(name) {
    const L = { srcs: [], nodes: [], params: [] };
    const ctx = this.ctx;
    const osc = (type, f, dt = 0) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = dt; o.start(); L.srcs.push(o); L.nodes.push(o); return o; };
    const g = (v) => { const n = this._g(v); L.nodes.push(n); return n; };
    const f = (t, fr, q) => { const n = this._f(t, fr, q); L.nodes.push(n); return n; };
    L.out = g(0); L.out.connect(this.musicBus);
    if (name === 'pad') { // calm: soft fifths, slowly breathing
      const pLP = f('lowpass', 650, 0.7);
      const pAM = g(0.6); const plfo = osc('sine', 0.09); const plg = g(0.35); plfo.connect(plg); plg.connect(pAM.gain);
      pLP.connect(pAM); pAM.connect(L.out);
      for (const [fr, dt] of [[164.81, -4], [220, 5], [329.63, -3], [110, 0]]) { const o = osc('triangle', fr, dt); const og = g(0.25); o.connect(og); og.connect(pLP); }
    } else if (name === 'str') { // stalked: dissonant string cluster with vibrato
      const hp = f('highpass', 200, 0.7); L.lp = f('lowpass', 2000, 0.9); L.swell = g(0.6);
      this._chain(hp, L.lp, L.swell, L.out);
      const vg = g(10), vg2 = g(8); osc('sine', 5.3).connect(vg); osc('sine', 4.7).connect(vg2);
      L.oscs = [];
      [[220, -6], [233.08, 5], [311.13, -4], [329.63, 7], [466.16, 0]].forEach(([fr, dt], i) => {
        const o = osc('sawtooth', fr, dt); o.base = fr; (i % 2 ? vg : vg2).connect(o.detune);
        const og = g(i === 4 ? 0.12 : 0.22); o.connect(og); og.connect(hp); L.oscs.push(o);
      });
    } else if (name === 'chase') { // chase: high tremolo cluster
      const tBP = f('bandpass', 1900, 0.9);
      const trem = g(0.5); const tlg = g(0.5); const tsm = f('lowpass', 50, 0.5); osc('square', 11).connect(tsm); tsm.connect(tlg); tlg.connect(trem.gain);
      this._chain(tBP, trem, L.out);
      for (const [fr, dt] of [[880, -8], [932.33, 6], [1244.5, 0]]) { const o = osc('sawtooth', fr, dt); const og = g(0.2); o.connect(og); og.connect(tBP); }
    } else if (name === 'dawn') { // dawn: A major add9, warm and slow
      const daLP = f('lowpass', 1400, 0.6);
      const daAM = g(0.7); const dalg = g(0.3); osc('sine', 0.06).connect(dalg); dalg.connect(daAM.gain);
      this._chain(daLP, daAM, L.out);
      for (const [type, fr, a] of [['triangle', 110, 0.35], ['triangle', 164.81, 0.3], ['sine', 220, 0.3], ['triangle', 277.18, 0.22], ['sine', 329.63, 0.2], ['sine', 493.88, 0.1]]) {
        const o = osc(type, fr, rand(-4, 4)); const og = g(a); o.connect(og); og.connect(daLP);
      }
    }
    return L;
  }

  _layerSet(name, target, tau) {
    const S = this._layers[name];
    const now = this.ctx.currentTime;
    if (target > 0.0005) {
      if (!S.on) S.on = this._makeLayer(name);
      S.last = now;
      this._set(S.on.out.gain, target, tau);
    } else if (S.on) {
      this._set(S.on.out.gain, 0, tau);
      // tear down only once the setTarget tail is inaudible (7 tau), then a final short ramp to exact 0
      if (now - S.last > Math.max(3, tau * 7)) {
        const L = S.on; S.on = null;
        const t = this._now();
        this._holdRamp(L.out.gain, t, 0, 0.05);
        for (const o of L.srcs) { try { o.stop(t + 0.08); } catch (e) { /* */ } }
        const nodes = L.nodes;
        if (L.srcs[0]) L.srcs[0].onended = () => { for (const n of nodes) { try { n.disconnect(); } catch (e) { /* */ } } };
        this._last.delete(L.out.gain); if (L.lp) this._last.delete(L.lp.frequency);
      }
    }
    return S.on;
  }

  _musicMix(dt) {
    if (!this.droneGain) return;
    const T = this._threatS, D = this._dawnS;
    const stalk = smooth(0.2, 0.6, T) * (1 - D);
    const chase = smooth(0.7, 0.95, T) * (1 - D);
    const calm = (1 - smooth(0.05, 0.45, T)) * (1 - D);
    this._stalkW = stalk; this._chaseW = chase;
    this._set(this.droneGain.gain, 0.16 * (1 - D * 0.9) * (0.8 + 0.4 * T), 0.4);
    this._set(this.droneLP.frequency, 200 + 380 * T, 0.5);
    this._set(this.droneTritone.gain, 0.45 * smooth(0.3, 0.9, T), 0.5);
    this._layerSet('pad', 0.10 * calm, 0.6);
    const str = this._layerSet('str', 0.10 * stalk, 0.5);
    if (str) this._set(str.lp.frequency, 1600 + 3400 * T, 0.5);
    this._layerSet('chase', 0.05 * chase, 0.25);
    this._layerSet('dawn', 0.18 * D, 1.0);
  }

  _schedMusic(now, ahead) {
    if (!this.droneGain) return;
    // string swells / slow cluster detune drift
    const str = this._layers.str.on;
    if (str && now >= this._swellNext) {
      this._swellNext = now + rand(2, 5);
      str.swell.gain.setTargetAtTime(rand(0.35, 1), now, rand(0.8, 2));
      for (const o of str.oscs) o.frequency.setTargetAtTime(o.base * rand(0.996, 1.004), now, 2);
    }
    // shakuhachi phrases while stalked
    if ((this._stalkW > 0.25 || this._dawnS > 0.6) && now >= this._shakuNext) {
      const calmMode = this._dawnS > 0.6;
      let t = now + 0.1;
      const notes = 1 + Math.floor(Math.random() * 3);
      const scale = calmMode ? [220, 246.94, 277.18, 329.63, 369.99, 440] : IN_SCALE;
      for (let i = 0; i < notes; i++) {
        const d = rand(1.3, 3);
        this._shaku(t - now, pick(scale), d, (calmMode ? 0.12 : 0.16) * Math.max(this._stalkW, this._dawnS * 0.6));
        t += d + rand(0.1, 0.6);
      }
      this._shakuNext = t + rand(5, 12);
    } else if (this._stalkW <= 0.25 && this._dawnS <= 0.6) this._shakuNext = Math.max(this._shakuNext, now + rand(1, 4));
    // chase percussion: 16-step pattern at 150 bpm
    if (this._chaseW > 0.05) {
      const step = 60 / 150 / 2;
      if (this._chaseNext < now - 0.3) { this._chaseNext = now + this._lead; this._chaseStep = 0; }
      while (this._chaseNext < now + this._lead) { this._chaseNext += step; this._chaseStep++; } // late: skip, never play in the past
      while (this._chaseNext < ahead) {
        const s = this._chaseStep % 16, t = this._chaseNext, w = this._chaseW;
        if ([0, 3, 6, 8, 11, 14].includes(s)) this._taiko(t - now, (s === 0 || s === 8 ? 0.9 : 0.55) * w);
        if (s % 2 === 0) this._pulse(t - now, 0.35 * w);
        if (s === 4 || s === 12 || (Math.random() < 0.25 && (s === 7 || s === 15))) this._woodClick(t - now, 0.4 * w);
        this._chaseStep++; this._chaseNext += step;
      }
    }
    // dawn birds
    if (this._dawnS > 0.15 && now >= this._birdNext) {
      this._birdNext = now + rand(0.8, 2.5) / this._dawnS;
      const a = Math.random() * Math.PI * 2, d = rand(12, 40);
      this._bird(new THREE.Vector3(this._lp.x + Math.cos(a) * d, this._lp.y + rand(3, 10), this._lp.z + Math.sin(a) * d), this._dawnS);
    }
  }

  _shaku(delay, f, dur, level) {
    const v = this._voice(1, dur + 1, { bus: this.musicBus, verb: 0.7, delay });
    if (!v) return;
    const t = v.t0;
    const lp = this._n(v, this._f('lowpass', 3200, 0.7)); lp.connect(v.out);
    const o = this.ctx.createOscillator(); o.type = 'triangle';
    o.frequency.setValueAtTime(f * 0.965, t);
    o.frequency.setTargetAtTime(f, t + 0.05, 0.12); // meri -> kari bend up
    if (Math.random() < 0.4) { o.frequency.setTargetAtTime(f * 0.94, t + dur * 0.75, 0.15); }
    const vib = this.ctx.createOscillator(); vib.frequency.value = rand(4.5, 5.8);
    const vg = this._n(v, this._g(0));
    vg.gain.setValueAtTime(0, t); vg.gain.linearRampToValueAtTime(rand(10, 22), t + dur);
    vib.connect(vg); vg.connect(o.detune);
    const tg = this._n(v, this._g(0));
    tg.gain.setValueAtTime(0, t);
    tg.gain.linearRampToValueAtTime(level * 0.6, t + 0.2);
    tg.gain.linearRampToValueAtTime(level, t + dur * 0.6);
    this._decay(tg.gain, t + dur * 0.85, level, 0.12, t + dur + 0.55);
    o.connect(tg); tg.connect(lp);
    this._src(v, o, t, t + dur + 0.6);
    this._src(v, vib, t, t + dur + 0.6);
    // pitched breath + chiff
    const br = this._burst(v, t, { type: 'bandpass', f, Q: 10, a: 0.15, hold: dur * 0.7, rel: 0.4, amp: level * 2.2, dest: lp });
    br.fl.frequency.setValueAtTime(f * 0.965, t); br.fl.frequency.setTargetAtTime(f, t + 0.05, 0.12);
    this._burst(v, t, { type: 'highpass', f: 1800, Q: 0.7, a: 0.02, hold: 0.03, rel: 0.25, amp: level * 0.35, dest: lp });
    this._burst(v, t, { type: 'bandpass', f: 2600, Q: 0.8, a: 0.3, hold: dur * 0.6, rel: 0.4, amp: level * 0.12, dest: lp });
  }

  _taiko(delay, amp) {
    const v = this._voice(2, 0.8, { bus: this.musicBus, verb: 0.35, delay });
    if (!v) return;
    const t = v.t0;
    const sh = this._shaper(v); sh.connect(v.out);
    this._thump(v, t, 130, 52, 0.45, amp * 0.9, sh);
    this._burst(v, t, { type: 'lowpass', f: 450, Q: 0.8, rel: 0.12, amp: amp * 0.7, dest: sh });
    this._burst(v, t, { type: 'bandpass', f: 1400, Q: 1, rel: 0.025, amp: amp * 0.25 });
  }
  _pulse(delay, amp) {
    const v = this._voice(1, 0.4, { bus: this.musicBus, delay });
    if (!v) return;
    const sh = this._shaper(v); sh.connect(v.out);
    this._thump(v, v.t0, 75, 45, 0.22, amp, sh);
  }
  _woodClick(delay, amp) {
    const v = this._voice(1, 0.3, { bus: this.musicBus, verb: 0.4, delay, pan: rand(-0.3, 0.3) });
    if (!v) return;
    const f = rand(1900, 2300);
    const buf = this._ct('_woodClick14', 0.25, () => [{ t: 0, amp: 1, noise: 0.0015, rings: [[f, 1.2, 0.03], [f * 1.63, 0.6, 0.02]] }]);
    this._bufThrough(v, buf, v.t0, [['highpass', 600, 0.7]], amp * 0.6);
  }

  _bird(pos, level) {
    const v = this._voice(0, 2.5, { pos, ref: 4, verb: 0.25 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'sine';
    const m = ctx.createOscillator(); m.frequency.value = rand(25, 70);
    const mg = this._n(v, this._g(0)); m.connect(mg); mg.connect(o.frequency);
    const g = this._n(v, this._g(0));
    o.connect(g); g.connect(v.out);
    const base = rand(2600, 4200);
    const syl = 3 + Math.floor(Math.random() * 6);
    let tt = t;
    const kind = Math.floor(Math.random() * 3);
    for (let i = 0; i < syl; i++) {
      const d = rand(0.05, 0.13);
      const f0 = base * rand(0.85, 1.15);
      o.frequency.setValueAtTime(kind === 0 ? f0 * 0.8 : f0 * 1.2, tt);
      o.frequency.exponentialRampToValueAtTime(kind === 0 ? f0 * 1.3 : f0 * 0.75, tt + d);
      mg.gain.setValueAtTime(kind === 2 ? rand(200, 500) : 0, tt);
      g.gain.setValueAtTime(0, tt);
      g.gain.linearRampToValueAtTime(0.7 * level, tt + 0.01);
      g.gain.linearRampToValueAtTime(0, tt + d);
      tt += d + rand(0.03, 0.12);
    }
    this._src(v, o, t, tt + 0.05);
    this._src(v, m, t, tt + 0.05);
  }

  // ------------------------------------------------------------------ heartbeat & breathing
  _schedHeart(now, ahead) {
    const hb = Math.max(c01(this._s.heartbeat), 0.4 * this._sightS);
    if (hb < 0.03) { this._hbNext = 0; return; }
    if (this._hbNext < now + this._lead) this._hbNext = now + this._lead;
    while (this._hbNext < ahead) {
      const t = this._hbNext;
      const period = 60 / (60 + 90 * hb);
      this._beat(t - now, hb, period);
      this._hbNext = t + period * rand(0.98, 1.02);
    }
  }
  _beat(delay, hb, period) {
    const v = this._voice(5, 0.7, { bus: this.heartBus, system: true, delay });
    if (!v) return;
    const t = v.t0;
    const a = 0.25 + 0.75 * Math.pow(hb, 0.8);
    this._thump(v, t, 64, 36, 0.16, a * 0.9);
    this._burst(v, t, { type: 'lowpass', f: 140, Q: 1, a: 0.004, rel: 0.08, amp: a * 0.6, buf: this.brown });
    const t2 = t + clamp(period * 0.32, 0.11, 0.22);
    this._thump(v, t2, 72, 40, 0.14, a * 0.6);
    this._burst(v, t2, { type: 'lowpass', f: 160, Q: 1, a: 0.004, rel: 0.06, amp: a * 0.4, buf: this.brown });
  }

  _schedBreath(now, ahead) {
    const st = c01(this._s.stamina, 1);
    const lvl = 1 - smooth(0.04, 0.35, st);
    if (lvl < 0.02 || this._breathHeld) { if (this._breathHeld) this._brNext = Math.max(this._brNext, now + 0.5); else this._brNext = 0; return; }
    if (this._brNext < now + this._lead) this._brNext = now + this._lead;
    while (this._brNext < ahead) {
      const t = this._brNext;
      const ex = 1 - clamp(st / 0.35, 0, 1);
      const cycle = (2.3 - 1.5 * ex) * rand(0.9, 1.1);
      const inD = cycle * 0.4, exD = cycle * 0.52;
      this._breathGrain(t - now, inD, true, lvl, ex);
      this._breathGrain(t - now + inD + cycle * 0.03, exD, false, lvl, ex);
      this._brNext = t + cycle;
    }
  }
  _breathGrain(delay, d, inhale, lvl, ex) {
    const v = this._voice(4, d + 0.4, { system: true, delay, verb: 0.05 });
    if (!v) return;
    this._breathVoices.add(v);
    const t = v.t0;
    const amp = lvl * (inhale ? 0.22 : 0.3) * rand(0.85, 1.1);
    const hp = this._n(v, this._f('highpass', 350, 0.7)); hp.connect(v.out);
    const f1 = inhale ? rand(1300, 1600) : rand(800, 1000);
    const f2 = inhale ? f1 * 1.25 : f1 * 0.75;
    this._burst(v, t, { type: 'bandpass', f: f1, f2, Q: 1.1, a: d * (inhale ? 0.55 : 0.2), hold: d * 0.1, rel: d * 0.6, amp, dest: hp });
    this._burst(v, t, { type: 'bandpass', f: inhale ? 2700 : 1900, Q: 3, a: d * 0.4, hold: 0, rel: d * 0.6, amp: amp * 0.5, dest: hp });
    if (!inhale && ex > 0.5) {
      // strained voiced edge on exhausted exhales
      const o = this.ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(rand(105, 125), t);
      o.frequency.linearRampToValueAtTime(rand(90, 100), t + d);
      const fm = this._n(v, this._f('bandpass', 750, 4)); const g = this._n(v, this._g(0));
      this._env(g.gain, t, d * 0.15, amp * 0.18 * (ex - 0.4), d * 0.2, d * 0.5);
      o.connect(fm); fm.connect(g); g.connect(hp);
      this._src(v, o, t, t + d + 0.2);
    }
  }

  // ------------------------------------------------------------------ per-frame update
  update(dt, s) {
    if (!this._built || this._disposed) return;
    dt = clamp(fin(dt, 0.016), 0, 0.5);
    if (s) {
      const S = this._s;
      for (const k of ['threat', 'heartbeat', 'stamina', 'wind', 'playerSpeed', 'errantBreathing', 'dawn']) if (s[k] !== undefined) S[k] = fin(s[k], S[k]);
      // new-feature fields: absent => 0
      S.sight = c01(s.sight, 0); S.gutter = c01(s.gutter, 0);
      if (s.inGrass !== undefined) S.inGrass = !!s.inGrass;
      if (s.errantVisible !== undefined) S.errantVisible = !!s.errantVisible;
      if (Array.isArray(s.litLanterns)) S.litLanterns = s.litLanterns;
      if (vecOk(s.errantPos) && Math.abs(s.errantPos.x) + Math.abs(s.errantPos.z) < 1e5) { this._ep.copy(s.errantPos); this._hasErrant = true; } else if (s.errantPos === null) this._hasErrant = false;
      this._updateListener(s);
    }
    const S = this._s;
    const k = 1 - Math.exp(-dt * 1.8);
    this._threatS += (c01(S.threat) - this._threatS) * k;
    this._dawnS += (c01(S.dawn) - this._dawnS) * (1 - Math.exp(-dt * 0.8));
    this._musicMix(dt);
    this._sightMix(dt);
    this._gutterMix(dt);
    // grass rustle
    if (this.rustleGain) {
      const sp = clamp(fin(S.playerSpeed) / 4, 0, 1.2);
      const target = S.inGrass && sp > 0.05 ? sp * 0.22 * rand(0.6, 1.2) : 0;
      this._set(this.rustleGain.gain, target, 0.08);
      this._set(this.rustleBP.frequency, 3500 + 1500 * sp, 0.2);
    }
    if (this.streamAir) this._set(this.streamAir.frequency, this._airCut(this._lp.distanceTo(STREAM_POS)), 0.3);
    // errant breathing loop
    const eb = this._hasErrant ? c01(S.errantBreathing) : 0;
    this._set(this.ebOut.gain, eb * 1.3, 0.15);
    if (this._hasErrant) {
      this._setPos(this.ebPanner, this._ep);
      this._set(this.ebAir.frequency, this._airCut(this._lp.distanceTo(this._ep)), 0.2);
    }
    this._syncLanterns(S.litLanterns);
    // ward drone left running by a caller that stopped calling kekkaiHum()
    if (this._kkHum && this.ctx.currentTime - this._kkHum.call > 1.5) this._kkHumStop(0.4);
    if (this._ok()) this._schedule();
  }

  _updateListener(s) {
    const L = this.ctx.listener;
    if (vecOk(s.listenerPos) && Math.abs(s.listenerPos.x) + Math.abs(s.listenerPos.y) + Math.abs(s.listenerPos.z) < 1e5) this._lp.copy(s.listenerPos);
    if (vecOk(s.listenerForward) && s.listenerForward.lengthSq() > 1e-6) this._lf.copy(s.listenerForward).normalize();
    if (vecOk(s.listenerUp) && s.listenerUp.lengthSq() > 1e-6) this._lu.copy(s.listenerUp).normalize();
    const p = this._lp, f = this._lf, u = this._lu;
    if (L.positionX) {
      // plain values (see _setPos): no per-sample panning on every panner
      L.positionX.value = p.x; L.positionY.value = p.y; L.positionZ.value = p.z;
      L.forwardX.value = f.x; L.forwardY.value = f.y; L.forwardZ.value = f.z;
      L.upX.value = u.x; L.upY.value = u.y; L.upZ.value = u.z;
    } else {
      L.setPosition(p.x, p.y, p.z);
      L.setOrientation(f.x, f.y, f.z, u.x, u.y, u.z);
    }
  }

  _syncLanterns(list) {
    const seen = new Set();
    const now = this.ctx.currentTime;
    let arr = (list || []).filter(vecOk);
    if (arr.length > MAX_LANTERNS) { // only the nearest few get a live fire loop (each costs a source + panner)
      arr = arr.map((p) => [p, p.distanceToSquared(this._lp)]).sort((a, b) => a[1] - b[1]).slice(0, MAX_LANTERNS).map((x) => x[0]);
    }
    for (const p of arr) {
      const key = `${Math.round(p.x * 2)}_${Math.round(p.y * 2)}_${Math.round(p.z * 2)}`;
      seen.add(key);
      let l = this._lanterns.get(key);
      if (!l) {
        const src = this.ctx.createBufferSource(); src.buffer = this.fireBuf; src.loop = true; src.playbackRate.value = rand(0.85, 1.15);
        const bp = this._f('highpass', 120, 0.7);
        const air = this._f('lowpass', 8000, 0.5);
        const g = this._g(0);
        const pan = this._panner(1.2, 1.3);
        this._setPos(pan, p);
        src.connect(bp); bp.connect(g); g.connect(air); air.connect(pan); pan.connect(this.ambBus);
        const vs = this._g(0.06); g.connect(vs); vs.connect(this.verbSfx);
        src.start(now, Math.random() * 3.5);
        g.gain.setTargetAtTime(0.55, now, 0.3);
        l = { src, g, air, pan, pos: p.clone(), nodes: [src, bp, air, g, pan, vs] };
        this._lanterns.set(key, l);
      }
      this._set(l.air.frequency, this._airCut(this._lp.distanceTo(l.pos)), 0.3);
    }
    for (const [key, l] of this._lanterns) {
      if (seen.has(key)) continue;
      this._lanterns.delete(key);
      const t = Math.max(now, this._now());
      this._holdRamp(l.g.gain, t, 0, 0.35);
      l.src.stop(t + 0.4);
      l.src.onended = () => { for (const n of l.nodes) { try { n.disconnect(); } catch (e) { /* */ } } };
      this._last.delete(l.air.frequency);
    }
  }

  _schedule() {
    const now = this.ctx.currentTime, ahead = now + this._lead + 0.22;
    this._schedWind(now);
    this._schedCrickets(now, ahead);
    this._schedStream(now, ahead);
    this._schedHeart(now, ahead);
    this._schedBreath(now, ahead);
    this._schedErrantBreath(now, ahead);
    this._schedMusic(now, ahead);
    this._schedAmbient(now);
    this._schedSight(now, ahead);
    this._schedGutter(now, ahead);
    this._schedKitsune(now, ahead);
  }

  // ------------------------------------------------------------------ player foley
  footstep(surface = 'dirt', intensity = 1) {
    const I = clamp(fin(intensity, 1), 0, 1.5);
    if (I <= 0) return;
    this._stepSide = -this._stepSide;
    const v = this._voice(2, 0.5, { pan: this._stepSide * 0.13 + rand(-0.04, 0.04), verb: 0.06, gain: I * rand(0.85, 1.1) * (surface === 'moss' ? 1.6 : surface === 'dirt' ? 1.35 : 1) });
    if (!v) return;
    const t = v.t0, ctx = this.ctx, r = (a, b) => rand(a, b);
    switch (surface) {
      case 'moss': {
        this._thump(v, t, r(65, 80), 42, r(0.09, 0.13), 0.16);
        this._burst(v, t, { type: 'lowpass', f: r(300, 450), Q: 1.3, a: r(0.01, 0.02), hold: 0.02, rel: r(0.1, 0.15), amp: 0.45, buf: this.pink });
        this._bufThrough(v, this._ct('footstep1', 0.2, () => grainEvents(5, r(0.06, 0.12), { amp: 0.5, noise: [0.002, 0.006] })), t + 0.01, [['bandpass', r(600, 1000), 2.5]], 0.3);
        break;
      }
      case 'stone': {
        this._burst(v, t, { type: 'bandpass', f: r(2200, 3200), Q: 2, a: 0.001, rel: r(0.01, 0.018), amp: 0.9 });
        this._burst(v, t, { type: 'bandpass', f: r(1100, 1500), Q: 9, a: 0.001, rel: r(0.025, 0.04), amp: 0.5 });
        this._thump(v, t, r(130, 160), 90, 0.05, 0.35);
        this._bufThrough(v, this._ct('footstep2', 0.15, () => grainEvents(Math.floor(r(3, 7)), r(0.05, 0.1), { amp: 0.5, noise: [0.0005, 0.002], rings: [3000, 6000, 0.6, 0.004] })), t + r(0.005, 0.02), [['highpass', 2500, 0.7]], 0.14);
        break;
      }
      case 'wood': {
        const f = r(150, 210);
        const buf = this._ct('footstep3', 0.35, () => [{ t: 0, amp: 1, noise: 0.002, rings: [[f, 0.7, r(0.03, 0.05)], [f * r(2.2, 2.5), 0.7, 0.03], [f * r(4.8, 5.4), 0.45, 0.015], [f * r(8.5, 9.5), 0.2, 0.008]] }]);
        this._bufThrough(v, buf, t, [['lowpass', 3500, 0.7]], 0.45);
        this._thump(v, t, 110, 70, 0.07, 0.12);
        this._burst(v, t, { type: 'bandpass', f: 3200, Q: 1.5, a: 0.001, rel: 0.006, amp: 0.2 });
        if (Math.random() < 0.28) { // plank creak: stick-slip pulse train through a body resonance
          const o = ctx.createOscillator(); o.type = 'sawtooth';
          const ct = t + r(0.02, 0.06), cd = r(0.15, 0.3);
          o.frequency.setValueAtTime(r(16, 26), ct); o.frequency.linearRampToValueAtTime(r(30, 45), ct + cd);
          const bp = this._n(v, this._f('bandpass', r(550, 850), 6)); const g = this._n(v, this._g(0));
          this._env(g.gain, ct, cd * 0.3, 0.22, cd * 0.3, cd * 0.4);
          o.connect(bp); bp.connect(g); g.connect(v.out);
          this._src(v, o, ct, ct + cd + 0.1);
        }
        break;
      }
      case 'grass': {
        this._burst(v, t, { type: 'bandpass', f: r(1800, 2600), Q: 0.7, a: r(0.03, 0.06), hold: 0.02, rel: r(0.12, 0.2), amp: 0.4 });
        this._burst(v, t, { type: 'bandpass', f: r(3500, 4800), Q: 1, a: 0.04, rel: 0.12, amp: 0.12 });
        this._bufThrough(v, this._ct('footstep4', 0.25, () => grainEvents(Math.floor(r(6, 11)), r(0.12, 0.18), { amp: 0.4, noise: [0.001, 0.004], shape: 1 })), t, [['bandpass', r(2500, 3500), 0.8]], 0.14);
        this._thump(v, t, 75, 50, 0.06, 0.13);
        break;
      }
      case 'leaves': {
        this._bufThrough(v, this._ct('footstep5', 0.3, () => grainEvents(Math.floor(r(12, 22)), r(0.14, 0.22), { amp: 0.7, noise: [0.002, 0.008], shape: 1.3 })), t, [['bandpass', r(2200, 3400), 1.1], ['lowpass', 7000, 0.7]], 0.6);
        this._burst(v, t, { type: 'highpass', f: 2000, Q: 0.7, a: 0.02, rel: r(0.1, 0.15), amp: 0.12 });
        this._thump(v, t, 80, 55, 0.05, 0.16);
        break;
      }
      case 'gravel': {
        this._bufThrough(v, this._ct('footstep6', 0.32, () => grainEvents(Math.floor(r(18, 30)), r(0.16, 0.24), { amp: 0.8, noise: [0.0008, 0.004], rings: [1800, 4500, 0.5, 0.005] })), t, [['bandpass', r(1800, 2800), 0.9]], 0.5);
        this._bufThrough(v, this._ct('footstep7', 0.3, () => grainEvents(Math.floor(r(5, 9)), 0.15, { amp: 0.8, noise: [0.003, 0.008] })), t, [['lowpass', 900, 0.9]], 0.28);
        this._thump(v, t, 90, 60, 0.06, 0.24);
        break;
      }
      case 'dirt':
      default: {
        this._thump(v, t, r(80, 95), 55, r(0.07, 0.09), 0.22);
        this._burst(v, t, { type: 'lowpass', f: r(550, 850), Q: 0.8, a: 0.003, rel: r(0.06, 0.09), amp: 0.45 });
        this._bufThrough(v, this._ct('footstep8', 0.2, () => grainEvents(Math.floor(r(6, 11)), r(0.06, 0.11), { amp: 0.6, noise: [0.0008, 0.003] })), t, [['bandpass', r(1200, 2000), 0.8]], 0.3);
      }
    }
  }

  playerLand(intensity = 1) {
    const I = clamp(fin(intensity, 1), 0, 1.5);
    const v = this._voice(3, 0.8, { verb: 0.1, gain: 0.5 + 0.6 * I });
    if (!v) return;
    const t = v.t0;
    const sh = this._shaper(v); sh.connect(v.out);
    this._thump(v, t, 75, 34, 0.2, 0.7, sh);
    this._burst(v, t, { type: 'lowpass', f: 500, Q: 0.8, a: 0.003, rel: 0.15, amp: 0.45, buf: this.pink });
    this._bufThrough(v, this._ct('playerLand9', 0.3, () => grainEvents(12, 0.14, { amp: 0.6, noise: [0.001, 0.004] })), t, [['bandpass', 1800, 0.8]], 0.2);
    this._burst(v, t + 0.01, { type: 'bandpass', f: 2400, Q: 0.6, a: 0.02, rel: 0.16, amp: 0.1 }); // cloth
  }

  // ------------------------------------------------------------------ the Errant
  errantStep(pos, intensity = 1) {
    if (!vecOk(pos)) return;
    const I = clamp(fin(intensity, 1), 0, 1.5);
    const v = this._voice(3, 1, { pos, ref: 4, verb: 0.35, gain: 0.4 + 0.8 * I, model: 'HRTF' });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    const sh = this._shaper(v); sh.connect(v.out);
    this._thump(v, t, rand(60, 72), 28, rand(0.25, 0.32), 0.85, sh);
    this._burst(v, t, { type: 'lowpass', f: 190, Q: 1, a: 0.008, rel: 0.22, amp: 0.8, buf: this.brown, dest: sh });
    this._burst(v, t, { type: 'lowpass', f: 650, Q: 0.7, a: 0.004, rel: 0.06, amp: 0.25 });
    const ev = [];
    const n = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < n; i++) ev.push({ t: rand(0.02, 0.08), amp: rand(0.5, 1), noise: 0.0006, rings: [[rand(2800, 4600), 0.7, rand(0.003, 0.007)]] });
    this._bufThrough(v, this._ct('errantStep10', 0.2, () => ev), t, [['highpass', 1800, 0.7]], 0.3);
  }

  errantClick(pos) {
    if (!vecOk(pos)) return;
    const v = this._voice(2, 1, { pos, ref: 3, verb: 0.35, model: 'HRTF' });
    if (!v) return;
    const ev = [];
    let tt = 0;
    const n = 3 + Math.floor(Math.random() * 5);
    for (let i = 0; i < n; i++) {
      if (Math.random() < 0.6) { // claw tap
        ev.push({ t: tt, amp: rand(0.5, 0.9), noise: 0.0005, rings: [[rand(2600, 4200), 0.8, rand(0.004, 0.01)], [rand(900, 1300), 0.3, 0.01]] });
      } else { // bone crack: micro-burst cluster with a hollow body
        const m = 3 + Math.floor(Math.random() * 4);
        for (let j = 0; j < m; j++) ev.push({ t: tt + j * rand(0.002, 0.006), amp: rand(0.6, 1), noise: rand(0.0005, 0.0015), rings: [[rand(280, 420), 0.6, 0.03]] });
      }
      tt += rand(0.05, 0.16);
    }
    this._bufThrough(v, clickTrain(this.ctx, tt + 0.2, ev), v.t0, [['highpass', 200, 0.7]], 0.55);
  }

  errantChatter(pos) { this._chatter(pos, 1, 0); }

  _chatter(pos, level = 1, delay = 0) {
    if (!vecOk(pos)) return;
    const dur = rand(0.45, 0.9);
    const v = this._voice(2, dur + 0.5, { pos, ref: 3, verb: 0.3, delay, gain: level, model: 'HRTF' });
    if (!v) return;
    const ev = [];
    let tt = 0;
    const rate = rand(19, 28);
    while (tt < dur) {
      const env = Math.sin(Math.PI * tt / dur);
      ev.push({ t: tt, amp: (0.35 + 0.65 * env) * rand(0.6, 1), noise: 0.0008, rings: [[rand(1800, 3300), 0.9, rand(0.002, 0.005)], [rand(600, 900), 0.4, 0.008]] });
      tt += (1 / rate) * rand(0.7, 1.3);
    }
    const buf = clickTrain(this.ctx, dur + 0.1, ev);
    // muffled by the sewn mouth: bandpassed + chest cavity resonance
    this._bufThrough(v, buf, v.t0, [['bandpass', 2300, 0.8], ['lowpass', 3800, 0.7]], 0.55);
    this._bufThrough(v, buf, v.t0, [['bandpass', 720, 4]], 0.35);
    this._burst(v, v.t0, { type: 'lowpass', f: 700, Q: 1, a: 0.05, hold: dur * 0.6, rel: 0.2, amp: 0.12, buf: this.pink });
  }

  /** Formant-filtered saw + noise scream, routed into dest. */
  _screamInto(v, t, D, pitch = 1, amp = 1) {
    const ctx = this.ctx;
    const pre = this._n(v, this._g(0.9));
    const sh = this._shaper(v, this.distHard);
    const sum = this._n(v, this._g(1));
    const env = this._n(v, this._g(0));
    const lp = this._n(v, this._f('lowpass', 7000, 0.7));
    pre.connect(sh);
    const fset = [[520, 900, 2500], [820, 1250, 2700], [430, 2250, 3200], [800, 1200, 2600], [500, 900, 2400]];
    const times = [0, 0.3, 0.55 * D, 0.8 * D, D];
    const fgain = [1, 0.75, 0.5];
    const fq = [6, 8, 10];
    for (let k = 0; k < 3; k++) {
      const bp = this._n(v, this._f('bandpass', fset[0][k], fq[k]));
      bp.frequency.setValueAtTime(fset[0][k], t);
      for (let i = 1; i < times.length; i++) bp.frequency.linearRampToValueAtTime(fset[i][k], t + times[i]);
      const g = this._n(v, this._g(fgain[k] * 2.2));
      sh.connect(bp); bp.connect(g); g.connect(sum);
    }
    const dry = this._n(v, this._g(0.15)); sh.connect(dry); dry.connect(sum);
    sum.connect(lp); lp.connect(env); env.connect(v.out);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(amp, t + 0.12);
    env.gain.linearRampToValueAtTime(amp * 0.75, t + 0.45 * D);
    env.gain.linearRampToValueAtTime(amp * 0.95, t + 0.62 * D);
    this._decay(env.gain, t + 0.75 * D, amp * 0.95, D * 0.08, t + D + 0.05);
    const f0 = 165 * pitch;
    const curve = [[0, f0], [0.32, f0 * 3.2], [0.45 * D, f0 * 2.5], [0.62 * D, f0 * 3.6], [D, f0 * 1.1]];
    const mk = (type, mul, det, g) => {
      const o = ctx.createOscillator(); o.type = type; o.detune.value = det;
      o.frequency.setValueAtTime(curve[0][1] * mul, t);
      for (let i = 1; i < curve.length; i++) o.frequency.exponentialRampToValueAtTime(curve[i][1] * mul, t + curve[i][0]);
      const og = this._n(v, this._g(g)); o.connect(og); og.connect(pre);
      return this._src(v, o, t, t + D + 0.1);
    };
    const o1 = mk('sawtooth', 1, 0, 0.3), o2 = mk('sawtooth', 1, 14, 0.25), o3 = mk('square', 0.5, -8, 0.18);
    // jitter / vibrato
    const j1 = ctx.createOscillator(); j1.frequency.value = rand(6, 8);
    const j2 = ctx.createOscillator(); j2.type = 'triangle'; j2.frequency.value = rand(12, 17);
    const jg1 = this._n(v, this._g(35)), jg2 = this._n(v, this._g(22));
    j1.connect(jg1); j2.connect(jg2);
    for (const o of [o1, o2, o3]) { jg1.connect(o.detune); jg2.connect(o.detune); }
    this._src(v, j1, t, t + D + 0.1); this._src(v, j2, t, t + D + 0.1);
    // ring-mod growl
    const rm = this._n(v, this._g(0));
    const rmo = ctx.createOscillator(); rmo.frequency.value = rand(60, 80);
    const rmg = this._n(v, this._g(0.5)); rmo.connect(rmg); rmg.connect(rm.gain);
    o1.connect(rm); rm.connect(pre);
    this._src(v, rmo, t, t + D + 0.1);
    // breath / rasp noise through same formants
    const nz = this._noise(v, t, D + 0.1);
    const nh = this._n(v, this._f('highpass', 500, 0.7));
    const ng = this._n(v, this._g(0));
    ng.gain.setValueAtTime(0, t); ng.gain.linearRampToValueAtTime(0.35, t + 0.1); ng.gain.linearRampToValueAtTime(0.25, t + D);
    nz.connect(nh); nh.connect(ng); ng.connect(pre);
  }

  errantScream(pos) {
    const spatial = vecOk(pos);
    const D = 2.5;
    const v = this._voice(4, D + 0.5, spatial ? { pos, ref: 7, rolloff: 0.8, verb: 0.7, model: 'HRTF' } : { verb: 0.7 });
    if (!v) return;
    this._screamInto(v, v.t0, D, rand(0.92, 1.08), 0.55);
    // sub layer for weight
    const sh = this._shaper(v); sh.connect(v.out);
    this._thump(v, v.t0 + 0.05, 90, 40, 1.4, 0.35, sh, 'sawtooth');
  }

  errantWhisper(pos) {
    const spatial = vecOk(pos);
    const D = rand(1.6, 2.6);
    const v = this._voice(2, D + 0.6, spatial ? { pos, ref: 2, verb: 0.5, model: 'HRTF' } : { verb: 0.5 });
    if (!v) return;
    const t = v.t0;
    const nz = this._noise(v, t, D + 0.3);
    const hp = this._n(v, this._f('highpass', 400, 0.7));
    nz.connect(hp);
    const F1 = this._n(v, this._f('bandpass', 500, 5)), F2 = this._n(v, this._f('bandpass', 1500, 7));
    const g1 = this._n(v, this._g(1.4)), g2 = this._n(v, this._g(1.0));
    const vow = this._n(v, this._g(0));
    hp.connect(F1); hp.connect(F2); F1.connect(g1); F2.connect(g2); g1.connect(vow); g2.connect(vow);
    const sib = this._n(v, this._f('highpass', 4800, 0.8)); const sg = this._n(v, this._g(0));
    hp.connect(sib); sib.connect(sg);
    const master = this._n(v, this._g(0));
    vow.connect(master); sg.connect(master);
    const lp = this._n(v, this._f('lowpass', 7000, 0.6)); master.connect(lp); lp.connect(v.out);
    master.gain.setValueAtTime(0, t); master.gain.linearRampToValueAtTime(0.9, t + 0.15);
    master.gain.setValueAtTime(0.9, t + D - 0.3); master.gain.linearRampToValueAtTime(0, t + D);
    let tt = t;
    while (tt < t + D - 0.1) {
      const sd = rand(0.1, 0.24);
      const [a, b] = pick(VOWELS);
      F1.frequency.setTargetAtTime(a * rand(0.9, 1.1), tt, 0.025);
      F2.frequency.setTargetAtTime(b * rand(0.9, 1.1), tt, 0.025);
      vow.gain.setValueAtTime(0.0001, tt);
      vow.gain.linearRampToValueAtTime(rand(0.35, 0.8), tt + sd * 0.35);
      vow.gain.linearRampToValueAtTime(0.03, tt + sd);
      if (Math.random() < 0.3) { sg.gain.setValueAtTime(0, tt); sg.gain.linearRampToValueAtTime(rand(0.08, 0.16), tt + 0.03); sg.gain.linearRampToValueAtTime(0, tt + sd * 0.8); }
      tt += sd + (Math.random() < 0.2 ? rand(0.05, 0.2) : 0);
    }
  }

  // ------------------------------------------------------------------ bells
  /** Additive inharmonic bell. partials: [ratio, amp, decay, beatHz] */
  _bell(v, t, f, amp, partials, dest) {
    let end = t;
    for (const [r, a, d, beat] of partials) {
      const fr = f * r;
      if (fr > 16000) continue;
      const add = (ff, aa) => {
        const o = this.ctx.createOscillator(); o.frequency.value = ff;
        const g = this._n(v, this._g(0));
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(aa * amp, t + 0.004);
        this._decay(g.gain, t + 0.004, aa * amp, d / 4.5, t + d * 1.1);
        o.connect(g); g.connect(dest || v.out);
        this._src(v, o, t, t + d * 1.15);
      };
      add(fr, a);
      if (beat) add(fr + beat, a * 0.5);
      end = Math.max(end, t + d);
    }
    return end;
  }

  static BONSHO = [[0.5, 0.55, 9, 0.35], [1, 0.9, 7.5, 0.7], [1.5, 0.35, 5, 0], [2, 0.4, 4.5, 1.1], [2.5, 0.22, 3.2, 0], [3, 0.18, 2.4, 0], [4.18, 0.1, 1.4, 0], [5.43, 0.06, 0.8, 0]];
  static RIN = [[1, 0.8, 4.5, 1.3], [2.71, 0.4, 2.6, 0], [5.15, 0.18, 1.4, 0], [8.5, 0.06, 0.6, 0]];

  // ------------------------------------------------------------------ stings
  sting(type) {
    switch (type) {
      case 'spotted': return this._stingSpotted();
      case 'lantern_lit': return this._stingLantern();
      case 'jumpscare': return this._stingJumpscare();
      case 'victory': return this._stingVictory();
      case 'threadSnap': return this._stingThread();
      case 'lost': return this._stingLost();
      default: return undefined;
    }
  }

  _stingSpotted() {
    const v = this._voice(5, 2.4, { bus: this.musicBus, verb: 0.5, gain: 1.6 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    const sh = this._shaper(v); sh.connect(v.out);
    this._thump(v, t, 140, 45, 0.9, 1.0, sh);
    this._burst(v, t, { type: 'lowpass', f: 500, Q: 0.8, rel: 0.25, amp: 0.8, dest: sh, buf: this.pink });
    this._burst(v, t, { type: 'bandpass', f: 1200, Q: 1, rel: 0.04, amp: 0.35 });
    // rising string screech
    const bp = this._n(v, this._f('bandpass', 1400, 1.2)); bp.frequency.setValueAtTime(1400, t); bp.frequency.exponentialRampToValueAtTime(5200, t + 1.4);
    const hp = this._n(v, this._f('highpass', 500, 0.7));
    const trem = this._n(v, this._g(0.6)); const tl = ctx.createOscillator(); tl.frequency.value = 14;
    const tlg = this._n(v, this._g(0.4)); tl.connect(tlg); tlg.connect(trem.gain);
    const g = this._n(v, this._g(0));
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.32, t + 1.25); this._decay(g.gain, t + 1.3, 0.32, 0.06, t + 1.75);
    hp.connect(bp); bp.connect(trem); trem.connect(g); g.connect(v.out);
    this._src(v, tl, t, t + 1.8);
    for (const [f, dt] of [[440, -10], [466.16, 8], [622.25, 0], [659.25, -5], [932.33, 12]]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.detune.value = dt;
      o.frequency.setValueAtTime(f * 0.85, t); o.frequency.exponentialRampToValueAtTime(f * 2.3, t + 1.35);
      const og = this._n(v, this._g(0.25)); o.connect(og); og.connect(hp);
      this._src(v, o, t, t + 1.8);
    }
  }

  _stingLantern() {
    const v = this._voice(5, 9.5, { verb: 0.55, gain: 0.55 });
    if (!v) return;
    const t = v.t0;
    const lp = this._n(v, this._f('lowpass', 3500, 0.6)); lp.connect(v.out);
    this._burst(v, t, { type: 'lowpass', f: 700, Q: 0.8, a: 0.002, rel: 0.08, amp: 0.5, dest: lp, buf: this.pink });
    this._thump(v, t, 95, 60, 0.15, 0.35, lp);
    this._bell(v, t + 0.003, 110, 0.32, AudioEngine.BONSHO, lp);
  }

  _stingJumpscare() {
    const v = this._voice(6, 1.8, { verb: 0.45, gain: 1.4 });
    if (!v) return;
    const t = v.t0;
    const sh = this._shaper(v, this.distHard); sh.connect(v.out);
    this._thump(v, t, 120, 28, 0.9, 1.2, sh);
    this._burst(v, t, { type: 'lowpass', f: 9000, Q: 0.5, a: 0.002, rel: 0.35, amp: 1.0, dest: sh });
    this._burst(v, t, { type: 'bandpass', f: 300, Q: 0.8, a: 0.002, rel: 0.5, amp: 0.8, dest: sh, buf: this.brown });
    this._bell(v, t, 311, 0.15, [[1, 1, 0.8, 7], [1.89, 0.7, 0.6, 0], [3.95, 0.5, 0.4, 0], [6.01, 0.3, 0.3, 0]], sh);
    this._screamInto(v, t + 0.02, 1.4, 1.35, 0.6);
  }

  _stingVictory() {
    const v = this._voice(5, 8, { bus: this.musicBus, verb: 0.6, gain: 1.2 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    [[440, 0], [659.25, 0.9], [880, 1.8]].forEach(([f, d]) => this._bell(v, t + d, f, 0.12, AudioEngine.RIN));
    const lp = this._n(v, this._f('lowpass', 700, 0.7)); lp.frequency.setValueAtTime(700, t); lp.frequency.exponentialRampToValueAtTime(1800, t + 2.5);
    const g = this._n(v, this._g(0));
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.4, t + 1.6); g.gain.setValueAtTime(0.4, t + 3.8); this._decay(g.gain, t + 3.8, 0.4, 0.7, t + 7.4);
    lp.connect(g); g.connect(v.out);
    for (const f of [110, 164.81, 220, 277.18, 329.63, 493.88]) {
      for (const [type, dt, a] of [['sawtooth', -5, 0.06], ['triangle', 4, 0.12]]) {
        const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = dt;
        const og = this._n(v, this._g(a)); o.connect(og); og.connect(lp);
        this._src(v, o, t, t + 7.5);
      }
    }
  }

  _stingThread() {
    const v = this._voice(5, 1.4, { verb: 0.3, gain: 0.9 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    this._play(v, karplus(ctx, rand(1000, 1200), 0.7, { f1: rand(600, 700), decay: 0.993, damp: 0.75, excite: 0.002, amp: 0.55 }), t);
    this._play(v, karplus(ctx, rand(210, 240), 1.1, { f1: 170, decay: 0.997, damp: 0.4, excite: 0.004, amp: 0.25 }), t + 0.005);
    this._burst(v, t, { type: 'highpass', f: 3000, Q: 0.7, a: 0.0005, rel: 0.02, amp: 0.7 });
    this._burst(v, t, { type: 'bandpass', f: 320, Q: 2, a: 0.001, rel: 0.05, amp: 0.35 });
    this._bell(v, t, 2310, 0.1, [[1, 0.8, 0.5, 9], [1.61, 0.6, 0.4, 0], [2.22, 0.4, 0.3, 0], [3.01, 0.25, 0.25, 0]]);
  }

  _stingLost() {
    const v = this._voice(4, 4, { bus: this.musicBus, verb: 0.6 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    const g = this._n(v, this._g(0));
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.25, t + 1.2); this._decay(g.gain, t + 2.2, 0.25, 0.4, t + 3.7);
    const lp = this._n(v, this._f('lowpass', 900, 0.6)); lp.connect(g); g.connect(v.out);
    for (const f of [110, 164.81, 220]) { const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = f; const og = this._n(v, this._g(0.3)); o.connect(og); og.connect(lp); this._src(v, o, t, t + 3.8); }
    this._shaku(0.3, 329.63, 2.2, 0.14);
  }

  // ------------------------------------------------------------------ lantern / match foley
  matchStrike() {
    const v = this._voice(4, 1.6, { verb: 0.1, pan: 0.15 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    const scratch = this._ct('matchStrike11', 0.22, () => grainEvents(70, 0.18, { amp: 0.6, noise: [0.0005, 0.002], shape: 1 }));
    this._bufThrough(v, scratch, t, [['bandpass', 3200, 0.7], ['highpass', 1200, 0.7]], 0.5);
    this._burst(v, t, { type: 'bandpass', f: 2500, Q: 0.6, a: 0.03, hold: 0.1, rel: 0.05, amp: 0.15 });
    const tf = t + 0.17;
    this._burst(v, tf, { type: 'bandpass', f: 1500, Q: 1, a: 0.001, rel: 0.03, amp: 0.45 });
    this._burst(v, tf, { type: 'bandpass', f: 600, f2: 2200, Q: 0.8, a: 0.04, hold: 0.05, rel: 0.35, amp: 0.4, buf: this.pink });
    const fire = this.ctx.createBufferSource(); fire.buffer = this.fireBuf; fire.playbackRate.value = 1.4;
    const fh = this._n(v, this._f('highpass', 1500, 0.7)); const fg = this._n(v, this._g(0));
    this._env(fg.gain, tf, 0.05, 0.3, 0.3, 0.6);
    fire.connect(fh); fh.connect(fg); fg.connect(v.out);
    this._src(v, fire, tf, tf + 1.2);
  }

  lanternToggle(on = true) {
    const v = this._voice(3, 0.6, { verb: 0.05, pan: -0.1 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    this._bufThrough(v, this._ct('lanternToggle12', 0.12, () => [
      { t: 0, amp: 0.8, noise: 0.0006, rings: [[rand(2800, 3300), 0.7, 0.004]] },
      { t: 0.025, amp: 0.5, noise: 0.0005, rings: [[rand(2000, 2400), 0.6, 0.004]] },
    ]), t, [['highpass', 900, 0.7]], 0.4);
    this._bufThrough(v, this._ct('lanternToggle13', 0.2, () => grainEvents(9, 0.1, { amp: 0.4, noise: [0.001, 0.003] })), t, [['highpass', 3000, 0.7]], 0.12);
    if (on) this._burst(v, t + 0.02, { type: 'bandpass', f: 300, f2: 1300, Q: 0.9, a: 0.06, rel: 0.25, amp: 0.25, buf: this.pink });
    else this._burst(v, t + 0.01, { type: 'lowpass', f: 900, f2: 280, Q: 0.8, a: 0.01, rel: 0.18, amp: 0.3, buf: this.pink });
  }

  igniteProgress(p) {
    p = fin(p, -1);
    if (!this._ok()) return;
    const now = this.ctx.currentTime;
    if (p < 0) {
      if (this._ignite) {
        const ig = this._ignite; this._ignite = null;
        const t = this._now();
        for (const g of ig.gains) { this._holdRamp(g.gain, t, 0, 0.25); this._last.delete(g.gain); }
        this._last.delete(ig.hbp.frequency); this._last.delete(ig.rl.frequency);
        for (const s of ig.srcs) s.stop(t + 0.3);
        ig.srcs[0].onended = () => { for (const n of ig.nodes) { try { n.disconnect(); } catch (e) { /* */ } } };
      }
      return;
    }
    p = clamp(p, 0, 1);
    if (!this._ignite) {
      const ctx = this.ctx;
      const out = this._g(1); out.connect(this.sfxBus);
      const vs = this._g(0.08); out.connect(vs); vs.connect(this.verbSfx);
      const hissSrc = ctx.createBufferSource(); hissSrc.buffer = this.white; hissSrc.loop = true;
      const hbp = this._f('bandpass', 1200, 1.5); const hg = this._g(0);
      hissSrc.connect(hbp); hbp.connect(hg); hg.connect(out);
      const fire = ctx.createBufferSource(); fire.buffer = this.fireBuf; fire.loop = true; fire.playbackRate.value = 1.25;
      const fg = this._g(0); fire.connect(fg); fg.connect(out);
      const rum = ctx.createBufferSource(); rum.buffer = this.brown; rum.loop = true;
      const rl = this._f('lowpass', 200, 0.8); const rg = this._g(0);
      rum.connect(rl); rl.connect(rg); rg.connect(out);
      for (const s of [hissSrc, fire, rum]) s.start(now, Math.random() * 1.5);
      this._ignite = { hbp, hg, fg, rl, rg, gains: [hg, fg, rg], srcs: [hissSrc, fire, rum], nodes: [out, vs, hissSrc, hbp, hg, fire, fg, rum, rl, rg] };
    }
    const ig = this._ignite;
    this._set(ig.hbp.frequency, 1000 + 3800 * p, 0.05);
    this._set(ig.hg.gain, 0.05 + 0.2 * p, 0.05);
    this._set(ig.fg.gain, 0.5 * Math.pow(p, 1.5), 0.05);
    this._set(ig.rl.frequency, 180 + 450 * p, 0.05);
    this._set(ig.rg.gain, 0.35 * p, 0.05);
  }

  // ------------------------------------------------------------------ ambient one-shots
  ambientEvent(type, pos) {
    if (!vecOk(pos)) {
      if (!this._built) return;
      const a = Math.random() * Math.PI * 2;
      pos = new THREE.Vector3(this._lp.x + Math.cos(a) * 30, this._lp.y + 4, this._lp.z + Math.sin(a) * 30);
    }
    const ctx = this.ctx;
    switch (type) {
      case 'owl': {
        const v = this._voice(1, 3.2, { pos, ref: 8, verb: 0.5, bus: this.ambBus });
        if (!v) return;
        const t = v.t0, f = rand(330, 420);
        const o = ctx.createOscillator(); const o2 = ctx.createOscillator();
        const g = this._n(v, this._g(0)), g2 = this._n(v, this._g(0.1));
        o.connect(g); o2.connect(g2); g2.connect(g); g.connect(v.out);
        const pat = [[0, 0.45], [1.05, 0.22], [1.4, 0.22], [1.8, 0.75]];
        for (const [d, len] of pat) {
          const ts = t + d;
          for (const osc of [o, o2]) {
            const m = osc === o ? 1 : 2;
            osc.frequency.setValueAtTime(f * 0.9 * m, ts);
            osc.frequency.linearRampToValueAtTime(f * m, ts + 0.06);
            osc.frequency.linearRampToValueAtTime(f * 0.86 * m, ts + len);
          }
          g.gain.setValueAtTime(0, ts); g.gain.linearRampToValueAtTime(0.24, ts + 0.05);
          g.gain.setValueAtTime(0.24, ts + len * 0.6); g.gain.linearRampToValueAtTime(0, ts + len);
          this._burst(v, ts, { type: 'lowpass', f: 900, Q: 0.7, a: 0.05, hold: len * 0.4, rel: len * 0.4, amp: 0.02 });
        }
        this._src(v, o, t, t + 2.7); this._src(v, o2, t, t + 2.7);
        return;
      }
      case 'branch_crack': {
        const v = this._voice(1, 1.4, { pos, ref: 6, verb: 0.6, bus: this.ambBus });
        if (!v) return;
        const ev = [];
        const n1 = 8 + Math.floor(Math.random() * 8);
        for (let i = 0; i < n1; i++) ev.push({ t: Math.pow(Math.random(), 1.5) * 0.06, amp: rand(0.4, 1), noise: rand(0.0005, 0.002), rings: [[rand(700, 2600), 0.5, rand(0.004, 0.012)]] });
        const n2 = 4 + Math.floor(Math.random() * 7);
        for (let i = 0; i < n2; i++) ev.push({ t: rand(0.1, 0.6), amp: rand(0.15, 0.5), noise: 0.001, rings: [[rand(1200, 3500), 0.4, 0.005]] });
        this._bufThrough(v, clickTrain(ctx, 0.9, ev), v.t0, [['bandpass', 1500, 0.5]], 0.9);
        this._thump(v, v.t0, 170, 90, 0.08, 0.45);
        return;
      }
      case 'bamboo_knock': {
        const v = this._voice(1, 1.2, { pos, ref: 6, verb: 0.5, bus: this.ambBus });
        if (!v) return;
        const f = rand(380, 520);
        const rings = [[f, 1, 0.09], [f * 2.08, 0.5, 0.05], [f * 3.9, 0.25, 0.025]];
        this._bufThrough(v, clickTrain(ctx, 0.8, [{ t: 0, amp: 1, noise: 0.0015, rings }, { t: rand(0.15, 0.22), amp: 0.3, noise: 0.001, rings }]), v.t0, [['highpass', 200, 0.7]], 0.7);
        return;
      }
      case 'bell_far': {
        const v = this._voice(1, 8, { pos, ref: 12, rolloff: 0.6, verb: 1.0, bus: this.ambBus });
        if (!v) return;
        const lp = this._n(v, this._f('lowpass', 1200, 0.6)); lp.connect(v.out);
        this._bell(v, v.t0, rand(125, 140), 0.11, AudioEngine.BONSHO.map(([r, a, d, b]) => [r, a, d * 0.9, b]), lp);
        return;
      }
      case 'crow': {
        const v = this._voice(1, 2.2, { pos, ref: 7, verb: 0.45, bus: this.ambBus });
        if (!v) return;
        const t = v.t0;
        const o = ctx.createOscillator(); o.type = 'sawtooth';
        const sh = this._shaper(v);
        const env = this._n(v, this._g(0));
        const sum = this._n(v, this._g(1));
        o.connect(sh);
        for (const [ff, q, a] of [[650, 3, 0.8], [1150, 4, 1], [1800, 5, 0.6]]) { const bp = this._n(v, this._f('bandpass', ff, q)); const g = this._n(v, this._g(a)); sh.connect(bp); bp.connect(g); g.connect(sum); }
        const nz = this._noise(v, t, 2); const nb = this._n(v, this._f('bandpass', 1400, 2)); const ng = this._n(v, this._g(0.25));
        nz.connect(nb); nb.connect(ng); ng.connect(sum);
        sum.connect(env); env.connect(v.out);
        const caws = 2 + Math.floor(Math.random() * 3);
        let tt = t;
        for (let i = 0; i < caws; i++) {
          const d = rand(0.25, 0.35), f0 = rand(480, 560);
          o.frequency.setValueAtTime(f0, tt); o.frequency.linearRampToValueAtTime(f0 * 1.2, tt + d * 0.3); o.frequency.linearRampToValueAtTime(f0 * 0.8, tt + d);
          env.gain.setValueAtTime(0, tt); env.gain.linearRampToValueAtTime(0.3, tt + 0.03); env.gain.setValueAtTime(0.3, tt + d * 0.6); env.gain.linearRampToValueAtTime(0, tt + d);
          tt += d + rand(0.18, 0.3);
        }
        this._src(v, o, t, tt);
        return;
      }
      default:
    }
  }

  // ------------------------------------------------------------------ talismans (ofuda)
  /** Player flings a paper talisman: paper snap + whoosh + whispered syllable. Close and dry. */
  ofudaThrow() {
    const v = this._voice(4, 1.0, { verb: 0.04, pan: 0.12 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    // paper snap
    this._bufThrough(v, this._ct('ofudaSnap', 0.08, () => [
      { t: 0, amp: 0.9, noise: 0.0012, rings: [[rand(2600, 3400), 0.25, 0.004]] },
      { t: rand(0.006, 0.012), amp: 0.5, noise: 0.0008 },
      { t: rand(0.018, 0.03), amp: 0.25, noise: 0.002 },
    ]), t, [['highpass', 1400, 0.7], ['lowpass', 9000, 0.7]], 0.32);
    this._burst(v, t, { type: 'bandpass', f: 2800, Q: 0.9, a: 0.002, rel: 0.05, amp: 0.12 });
    // whoosh, sweeping across to the right
    const sp = this._n(v, ctx.createStereoPanner()); sp.connect(v.out);
    sp.pan.setValueAtTime(-0.15, t); sp.pan.linearRampToValueAtTime(0.6, t + 0.35);
    this._burst(v, t + 0.015, { type: 'bandpass', f: 450, f2: 2600, Q: 1.3, a: 0.11, rel: 0.24, amp: 0.34, dest: sp });
    this._burst(v, t + 0.03, { type: 'highpass', f: 3500, Q: 0.7, a: 0.08, rel: 0.12, amp: 0.05, dest: sp });
    // whispered syllable ("ha" / "on" / "kan")
    const ts = t + 0.05, [F1, F2] = pick([[720, 1240], [480, 820], [650, 1100]]);
    const vow = this._n(v, this._g(0)); vow.connect(v.out);
    const hp = this._n(v, this._f('highpass', 380, 0.7));
    const b1 = this._n(v, this._f('bandpass', F1, 5)), b2 = this._n(v, this._f('bandpass', F2, 7));
    const g1 = this._n(v, this._g(1.5)), g2 = this._n(v, this._g(1.0));
    hp.connect(b1); hp.connect(b2); b1.connect(g1); b2.connect(g2); g1.connect(vow); g2.connect(vow);
    this._noise(v, ts, 0.4).connect(hp);
    this._env(vow.gain, ts, 0.03, 0.42, 0.07, 0.18);
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(rand(140, 160), ts); o.frequency.linearRampToValueAtTime(rand(115, 128), ts + 0.28);
    const ob = this._n(v, this._f('bandpass', F1, 3)); const og = this._n(v, this._g(0));
    this._env(og.gain, ts, 0.04, 0.035, 0.06, 0.16);
    o.connect(ob); ob.connect(og); og.connect(v.out);
    this._src(v, o, ts, ts + 0.35);
  }

  /** Talisman strikes the creature at pos: paper burning, struck rin bell (long decay), pained hiss/groan. */
  ofudaSeal(pos) {
    const spatial = vecOk(pos);
    const base = { ref: 4, rolloff: 0.9, verb: 0.45, model: 'HRTF' };
    const v = this._voice(5, 5.2, spatial ? { pos, ...base } : { verb: 0.45 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    // ignition "fwump"
    this._burst(v, t, { type: 'lowpass', f: 300, f2: 1600, Q: 0.8, a: 0.03, rel: 0.35, amp: 0.38, buf: this.pink });
    // burning paper: soft fire crackle sped up, bandlimited (no harsh digital edge)
    const fire = ctx.createBufferSource(); fire.buffer = this.fireBuf; fire.loop = true; fire.playbackRate.value = rand(1.5, 1.8);
    const fh = this._n(v, this._f('highpass', 700, 0.7)), fl = this._n(v, this._f('lowpass', 5500, 0.6)), fg = this._n(v, this._g(0));
    this._env(fg.gain, t, 0.06, 0.32, 0.9, 1.3);
    fire.connect(fh); fh.connect(fl); fl.connect(fg); fg.connect(v.out);
    this._src(v, fire, t, t + 2.5);
    this._burst(v, t + 0.02, { type: 'bandpass', f: 4500, Q: 0.6, a: 0.15, hold: 0.6, rel: 1.0, amp: 0.035 });
    // struck rin
    this._bell(v, t + 0.015, rand(990, 1060), 0.17, AudioEngine.RIN);
    // pained hiss
    const th = t + 0.08;
    this._burst(v, th, { type: 'bandpass', f: 3300, f2: 2200, Q: 1.4, a: 0.05, hold: 0.35, rel: 0.6, amp: 0.3 });
    // groan: falling saw through soft saturation and two formants
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(rand(95, 110), th + 0.1); o.frequency.exponentialRampToValueAtTime(rand(50, 58), th + 1.4);
    const jit = ctx.createOscillator(); jit.frequency.value = rand(7, 11); const jg = this._n(v, this._g(25)); jit.connect(jg); jg.connect(o.detune);
    const sh = this._shaper(v);
    const sum = this._n(v, this._g(1)), env = this._n(v, this._g(0));
    for (const [f, q, a] of [[450, 4, 1], [1100, 5, 0.55]]) { const bp = this._n(v, this._f('bandpass', f, q)); const g = this._n(v, this._g(a)); sh.connect(bp); bp.connect(g); g.connect(sum); }
    const pre = this._n(v, this._g(0.6)); o.connect(pre); pre.connect(sh);
    sum.connect(env); env.connect(v.out);
    this._env(env.gain, th + 0.1, 0.18, 0.32, 0.5, 0.7);
    this._src(v, o, th + 0.1, th + 1.6); this._src(v, jit, th + 0.1, th + 1.6);
  }

  /** Picking up a talisman at a jizō: paper rustle + tiny bell. */
  ofudaPickup() {
    const v = this._voice(3, 1.6, { verb: 0.1, pan: 0.05 });
    if (!v) return;
    const t = v.t0;
    this._bufThrough(v, this._ct('ofudaRustle', 0.3, () => grainEvents(24, 0.24, { amp: 0.4, noise: [0.001, 0.004], shape: 1 })), t, [['bandpass', 3000, 0.8], ['lowpass', 8000, 0.7]], 0.22);
    this._burst(v, t, { type: 'bandpass', f: 2400, Q: 0.8, a: 0.05, hold: 0.06, rel: 0.15, amp: 0.07 });
    this._bell(v, t + 0.12, rand(2300, 2500), 0.05, AudioEngine.RIN.map(([r, a, d, b]) => [r, a, d * 0.32, b]));
  }

  // ------------------------------------------------------------------ spirit sight (霊視)
  /** Toggle spirit sight. One-shot inhale (on) / exhale (off); the continuous layer follows s.sight in update(). */
  spiritSight(on) {
    this._sightOn = !!on;
    const v = this._voice(4, 1.6, { verb: 0.15 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    if (on) {
      this._burst(v, t, { type: 'bandpass', f: 320, f2: 1900, Q: 1.1, a: 0.55, rel: 0.3, amp: 0.26, buf: this.pink });
      this._burst(v, t + 0.1, { type: 'highpass', f: 2500, Q: 0.7, a: 0.5, rel: 0.2, amp: 0.05 });
      const o = ctx.createOscillator(); o.frequency.setValueAtTime(55, t); o.frequency.exponentialRampToValueAtTime(105, t + 0.7);
      const g = this._n(v, this._g(0)); this._env(g.gain, t, 0.5, 0.12, 0.05, 0.4);
      o.connect(g); g.connect(v.out); this._src(v, o, t, t + 1.1);
    } else {
      this._burst(v, t, { type: 'bandpass', f: 1500, f2: 420, Q: 1.0, a: 0.05, hold: 0.25, rel: 0.7, amp: 0.22, buf: this.pink });
      this._burst(v, t + 0.02, { type: 'highpass', f: 1800, Q: 0.7, a: 0.08, hold: 0.1, rel: 0.4, amp: 0.035 });
    }
  }

  _sightMix(dt) {
    if (!this.musLP) return;
    const target = this._sightOn === false ? 0 : c01(this._s.sight);
    this._sightS += (target - this._sightS) * (1 - Math.exp(-dt * 5));
    if (Math.abs(target - this._sightS) < 1e-3) this._sightS = target;
    const S = this._sightS;
    const f = 20000 * Math.pow(800 / 20000, S);
    this._set(this.musLP.frequency, f, 0.12); this._set(this.ambLP.frequency, f, 0.12); this._set(this.verbLP.frequency, f, 0.12);
    this._set(this.heartBus.gain, 0.9 * (1 + 0.7 * S), 0.2);
    const now = this.ctx.currentTime;
    if (S > 0.002) {
      if (!this._sightBed) this._sightBuild();
      this._sightLast = now;
      this._set(this._sightBed.out.gain, 0.09 * S, 0.15);
      this._set(this._sightBed.tin.gain, 0.0045 * S * S, 0.3);
    } else if (this._sightBed) {
      this._set(this._sightBed.out.gain, 0, 0.15); this._set(this._sightBed.tin.gain, 0, 0.15);
      if (now - this._sightLast > 1.5) this._sightTeardown(false);
    }
  }

  _sightBuild() {
    const ctx = this.ctx, B = { nodes: [], srcs: [], whis: [] };
    const g = (v) => { const n = this._g(v); B.nodes.push(n); return n; };
    const f = (t, fr, q) => { const n = this._f(t, fr, q); B.nodes.push(n); return n; };
    B.out = g(0);
    const lp = f('lowpass', 5500, 0.6); B.out.connect(lp); lp.connect(this.sfxBus);
    const vs = g(0.45); B.out.connect(vs); vs.connect(this.verbSfx);
    // faint tinnitus
    const o = ctx.createOscillator(); o.frequency.value = rand(6600, 7200);
    const vib = ctx.createOscillator(); vib.frequency.value = 0.27; const vg = g(12); vib.connect(vg); vg.connect(o.detune);
    B.tin = g(0); o.connect(B.tin); B.tin.connect(this.sfxBus);
    B.srcs.push(o, vib); B.nodes.push(o, vib);
    // bed of indistinct whispers, panned around
    const nz = ctx.createBufferSource(); nz.buffer = this.white; nz.loop = true; B.srcs.push(nz); B.nodes.push(nz);
    const hp = f('highpass', 450, 0.7); nz.connect(hp);
    for (let i = 0; i < 3; i++) {
      const F1 = f('bandpass', 500, 5), F2 = f('bandpass', 1500, 7), g1 = g(1.4), g2 = g(1.0), vow = g(0);
      const pan = ctx.createStereoPanner(); pan.pan.value = rand(-0.9, 0.9); B.nodes.push(pan);
      hp.connect(F1); hp.connect(F2); F1.connect(g1); F2.connect(g2); g1.connect(vow); g2.connect(vow); vow.connect(pan); pan.connect(B.out);
      B.whis.push({ F1, F2, vow, pan, next: 0 });
    }
    const t = ctx.currentTime;
    for (const s of B.srcs) s.start(t, s.buffer ? Math.random() * 1.5 : 0);
    this._sightBed = B;
  }

  _sightTeardown(immediate) {
    const B = this._sightBed; if (!B) return;
    this._sightBed = null;
    if (!this.ctx) return;
    const t = this._now();
    this._holdRamp(B.out.gain, t, 0, 0.08); this._holdRamp(B.tin.gain, t, 0, 0.08);
    for (const s of B.srcs) { try { s.stop(immediate ? undefined : t + 0.12); } catch (e) { /* */ } }
    const nodes = B.nodes;
    B.srcs[0].onended = () => { for (const n of nodes) { try { n.disconnect(); } catch (e) { /* */ } } };
    this._last.delete(B.out.gain); this._last.delete(B.tin.gain);
  }

  _schedSight(now, ahead) {
    const B = this._sightBed; if (!B) return;
    for (const w of B.whis) {
      if (w.next < now + this._lead) w.next = now + this._lead + rand(0, 0.4);
      while (w.next < ahead) {
        const tt = w.next;
        if (Math.random() < 0.18) { // pause between phrases; drift to another place around the player
          w.pan.pan.setTargetAtTime(rand(-0.95, 0.95), tt, 0.8);
          w.vow.gain.setTargetAtTime(0, tt, 0.05);
          w.next = tt + rand(0.4, 1.5);
          continue;
        }
        const sd = rand(0.1, 0.24), [a, b] = pick(VOWELS);
        w.F1.frequency.setTargetAtTime(a * rand(0.9, 1.1), tt, 0.025);
        w.F2.frequency.setTargetAtTime(b * rand(0.9, 1.1), tt, 0.025);
        // setTarget-only syllable envelope: continuous even when syllables overlap
        w.vow.gain.setTargetAtTime(rand(0.35, 0.8), tt, sd * 0.12);
        w.vow.gain.setTargetAtTime(0.03, tt + sd * 0.4, sd * 0.2);
        w.next = tt + sd;
      }
    }
  }

  // ------------------------------------------------------------------ apparition
  /** Creature glimpsed at the fog edge: low sub swell + breathy reversed whisper rising (dread, not a jumpscare). */
  apparition(pos) {
    const spatial = vecOk(pos);
    const v = this._voice(4, 2.0, spatial ? { pos, ref: 8, rolloff: 0.7, verb: 0.6, model: 'HRTF' } : { verb: 0.6 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx, D = 1.5;
    // sub swell (+ octave and soft saturation so phone speakers get a hint of it)
    const sh = this._shaper(v); const lp = this._n(v, this._f('lowpass', 260, 0.7)); sh.connect(lp);
    const sg = this._n(v, this._g(0)); lp.connect(sg); sg.connect(v.out);
    sg.gain.setValueAtTime(0, t); sg.gain.linearRampToValueAtTime(0.32, t + 1.1);
    this._decay(sg.gain, t + 1.1, 0.32, 0.12, t + D + 0.05);
    for (const [fr, a] of [[rand(34, 38), 0.8], [rand(68, 74), 0.4]]) {
      const o = ctx.createOscillator(); o.frequency.value = fr; const og = this._n(v, this._g(a)); o.connect(og); og.connect(sh);
      this._src(v, o, t, t + D + 0.1);
    }
    // reversed whisper: exponential swell, formants gliding, then a soft cut
    const hp = this._n(v, this._f('highpass', 500, 0.7));
    this._noise(v, t, D + 0.1).connect(hp);
    const F1 = this._n(v, this._f('bandpass', 380, 5)), F2 = this._n(v, this._f('bandpass', 2100, 6));
    F1.frequency.setValueAtTime(380, t); F1.frequency.linearRampToValueAtTime(720, t + D);
    F2.frequency.setValueAtTime(2100, t); F2.frequency.linearRampToValueAtTime(1150, t + D);
    const env = this._n(v, this._g(0));
    const g1 = this._n(v, this._g(1.4)), g2 = this._n(v, this._g(1.0));
    hp.connect(F1); hp.connect(F2); F1.connect(g1); F2.connect(g2); g1.connect(env); g2.connect(env);
    const sib = this._n(v, this._f('highpass', 5000, 0.7)), sbg = this._n(v, this._g(0.12)); hp.connect(sib); sib.connect(sbg); sbg.connect(env);
    env.connect(v.out);
    const N = 64, curve = new Float32Array(N);
    for (let i = 0; i < N; i++) { const x = i / (N - 1); curve[i] = 0.4 * (Math.exp(3.2 * x) - 1) / (Math.exp(3.2) - 1); }
    env.gain.setValueCurveAtTime(curve, t, D - 0.12);
    env.gain.setValueAtTime(0.4, t + D - 0.12 + 1e-4);
    env.gain.linearRampToValueAtTime(0, t + D);
  }

  /** The apparition disappears: inhaled "fwoop" + air sucked away. */
  vanish(pos) {
    const spatial = vecOk(pos);
    const v = this._voice(3, 1.3, spatial ? { pos, ref: 6, rolloff: 0.8, verb: 0.5, model: 'HRTF' } : { verb: 0.5 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    this._burst(v, t, { type: 'bandpass', f: 600, f2: 2600, Q: 1.1, a: 0.28, rel: 0.14, amp: 0.3, buf: this.pink });
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(170, t + 0.1); o.frequency.exponentialRampToValueAtTime(55, t + 0.45);
    const og = this._n(v, this._g(0)); this._env(og.gain, t + 0.1, 0.12, 0.18, 0, 0.25);
    o.connect(og); og.connect(v.out); this._src(v, o, t + 0.1, t + 0.5);
    const air = this._burst(v, t + 0.25, { type: 'lowpass', f: 8000, f2: 1200, Q: 0.6, a: 0.02, rel: 0.6, amp: 0.07 });
    air.fl.Q.value = 0.6;
  }

  // ------------------------------------------------------------------ lantern guttering
  _gutterMix(dt) {
    if (!this._built) return;
    const target = c01(this._s.gutter);
    this._gutS += (target - this._gutS) * (1 - Math.exp(-dt * 4));
    if (target === 0 && this._gutS < 1e-3) this._gutS = 0;
    const now = this.ctx.currentTime;
    if (this._gutS > 0.01) {
      if (!this._gut) this._gutBuild();
      this._gutLast = now;
    } else if (this._gut && now - this._gutLast > 2) this._gutTeardown(false);
  }

  _gutBuild() {
    const ctx = this.ctx, G = { nodes: [], srcs: [] };
    const g = (v) => { const n = this._g(v); G.nodes.push(n); return n; };
    const f = (t, fr, q) => { const n = this._f(t, fr, q); G.nodes.push(n); return n; };
    G.out = g(0); G.out.gain.setTargetAtTime(1, ctx.currentTime, 0.1);
    const pan = ctx.createStereoPanner(); pan.pan.value = -0.12; G.nodes.push(pan);
    G.out.connect(pan); pan.connect(this.sfxBus);
    const vs = g(0.05); G.out.connect(vs); vs.connect(this.verbSfx);
    // puffs: brown noise through a low band (flame "whoomp")
    const br = ctx.createBufferSource(); br.buffer = this.brown; br.loop = true;
    G.bp = f('bandpass', 380, 0.8); G.puff = g(0);
    br.connect(G.bp); G.bp.connect(G.puff); G.puff.connect(G.out);
    // flutter: soft pink band, amplitude fluttered with smooth setTarget steps
    const pk = ctx.createBufferSource(); pk.buffer = this.pink; pk.loop = true;
    const lp = f('lowpass', 1100, 0.6), hp = f('highpass', 180, 0.6); G.flut = g(0);
    pk.connect(hp); hp.connect(lp); lp.connect(G.flut); G.flut.connect(G.out);
    G.srcs.push(br, pk); G.nodes.push(br, pk);
    for (const s of G.srcs) s.start(ctx.currentTime, Math.random() * 3);
    this._gut = G;
  }

  _gutTeardown(immediate) {
    const G = this._gut; if (!G) return;
    this._gut = null;
    if (!this.ctx) return;
    const t = this._now();
    this._holdRamp(G.out.gain, t, 0, 0.1);
    for (const s of G.srcs) { try { s.stop(immediate ? undefined : t + 0.15); } catch (e) { /* */ } }
    const nodes = G.nodes;
    G.srcs[0].onended = () => { for (const n of nodes) { try { n.disconnect(); } catch (e) { /* */ } } };
  }

  _schedGutter(now, ahead) {
    const G = this._gut; if (!G) return;
    if (this._gutNext < now + this._lead) this._gutNext = now + this._lead;
    while (this._gutNext < ahead) {
      const t = this._gutNext, k = this._gutS;
      if (k > 0.02) {
        // a puff: smooth rise and fall (setTarget only: overlapping puffs never jump)
        const att = rand(0.015, 0.04), dec = rand(0.07, 0.2), peak = rand(0.45, 1) * 0.5 * k;
        G.puff.gain.setTargetAtTime(peak, t, att / 2.5);
        G.puff.gain.setTargetAtTime(0, t + att, dec / 3);
        G.bp.frequency.setTargetAtTime(rand(260, 560), t, 0.03);
        // sometimes a short flutter of the flame
        if (Math.random() < 0.35 + 0.4 * k) {
          const n = 3 + Math.floor(Math.random() * 4), per = 1 / rand(9, 14);
          for (let i = 0; i < n; i++) G.flut.gain.setTargetAtTime((i % 2 ? 0.25 : 1) * 0.12 * k * rand(0.6, 1), t + i * per * 0.5, 0.012);
          G.flut.gain.setTargetAtTime(0, t + n * per * 0.5, 0.04);
        }
      } else { G.puff.gain.setTargetAtTime(0, t, 0.05); G.flut.gain.setTargetAtTime(0, t, 0.05); }
      this._gutNext = t + rand(0.09, 0.45) / (0.35 + k);
    }
  }

  // ------------------------------------------------------------------ hand gestures / kitsunebi / kekkai
  static GLASS = [[1, 0.6, 0.8, 2.1], [2.32, 0.35, 0.55, 0], [4.25, 0.18, 0.3, 0], [6.8, 0.07, 0.18, 0]];
  static GLASS_LO = [[1, 0.6, 0.8, 0], [2.32, 0.35, 0.55, 0], [4.25, 0.18, 0.3, 0]];
  // kane (temple bowl bell): sub hum tone, strike tone, inharmonic upper modes; decays fit a 2.5 s cast
  static KANE = [[0.5, 0.35, 2.4, 0.4], [1, 0.9, 2.3, 0.8], [2.76, 0.45, 1.6, 0], [5.4, 0.2, 1.0, 0], [8.93, 0.08, 0.5, 0]];
  static KANE_LO = [[0.5, 0.35, 2.4, 0], [1, 0.9, 2.3, 0], [2.76, 0.45, 1.6, 0], [5.4, 0.2, 1.0, 0]];
  // struck ward: tritone partials with fast beating
  static BELL_DISS = [[1, 0.7, 0.85, 5.5], [1.414, 0.55, 0.7, 0], [2.13, 0.35, 0.5, 7.3], [3.73, 0.18, 0.3, 0]];
  static BELL_DISS_LO = [[1, 0.7, 0.85, 0], [1.414, 0.55, 0.7, 0], [2.13, 0.35, 0.5, 0]];

  /** Any {x,y,z} -> shared scratch Vector3 (only read during voice creation), or null. */
  _v3(p) { return vecOk(p) ? this._pv.set(p.x, p.y, p.z) : null; }

  /**
   * The player's own hand: kimono sleeve + skin. kind: 'raise' (slow, 0.35 s), 'flick' (0.15 s snap),
   * 'slam' (palm slapping a paper talisman onto the ground). Quiet, centered.
   */
  handGesture(kind = 'raise') {
    const k = kind === 'flick' || kind === 'slam' ? kind : 'raise';
    const v = this._voice(2, k === 'slam' ? 0.7 : 0.5, { verb: k === 'slam' ? 0.06 : 0.03, gain: 0.8 });
    if (!v) return;
    const t = v.t0;
    if (k === 'raise') {
      // silk swell brightening as the arm lifts, fibre grain, low skin brush
      this._burst(v, t, { type: 'bandpass', f: 700, f2: 1900, Q: 0.9, a: 0.16, hold: 0.04, rel: 0.17, amp: 0.07, buf: this.pink });
      this._bufThrough(v, this._ct('gestRaise', 0.36, () => grainEvents(16, 0.32, { amp: 0.3, noise: [0.002, 0.006], shape: 1 })), t, [['bandpass', 2600, 0.7], ['lowpass', 6000, 0.7]], 0.05);
      this._burst(v, t + 0.03, { type: 'lowpass', f: 520, Q: 0.6, a: 0.12, rel: 0.2, amp: 0.05, buf: this.pink });
    } else if (k === 'flick') {
      this._burst(v, t, { type: 'bandpass', f: 1100, f2: 3400, Q: 1.0, a: 0.035, rel: 0.1, amp: 0.1, buf: this.pink });
      this._bufThrough(v, this._ct('gestFlick', 0.16, () => grainEvents(10, 0.1, { amp: 0.4, noise: [0.001, 0.003], shape: 1.3 })), t, [['bandpass', 3200, 0.8]], 0.06);
      this._burst(v, t + 0.07, { type: 'bandpass', f: 2200, Q: 1.2, a: 0.004, rel: 0.035, amp: 0.05 }); // hem snapping taut
      this._burst(v, t, { type: 'lowpass', f: 700, Q: 0.6, a: 0.03, rel: 0.08, amp: 0.04, buf: this.pink });
    } else {
      // arm swinging down, then the palm slapping the paper flat on the earth
      this._burst(v, t, { type: 'bandpass', f: 1600, f2: 800, Q: 0.9, a: 0.06, rel: 0.1, amp: 0.08, buf: this.pink });
      const ts = t + 0.11;
      this._bufThrough(v, this._ct('gestSlap', 0.1, () => [
        { t: 0, amp: 0.8, noise: 0.003, rings: [[rand(900, 1200), 0.18, 0.006]] },
        { t: rand(0.004, 0.008), amp: 0.35, noise: 0.004 },
      ]), ts, [['bandpass', 1500, 0.6], ['lowpass', 4500, 0.7]], 0.16);
      this._thump(v, ts, 120, 52, 0.14, 0.18);
      this._burst(v, ts, { type: 'lowpass', f: 380, Q: 0.7, a: 0.003, rel: 0.14, amp: 0.16, buf: this.brown });
      // paper edges settling, a little grit
      this._bufThrough(v, this._ct('gestSettle', 0.3, () => grainEvents(9, 0.22, { amp: 0.3, noise: [0.0008, 0.003], t0: 0.02 })), ts, [['highpass', 2200, 0.7], ['lowpass', 7000, 0.7]], 0.05);
    }
  }

  /** Blue fox-fire blooming in the palm: inhaled swell, soft "fwoomp", airy breath, cold crackle, glass chimes. Centered. */
  kitsunebiSummon() {
    const v = this._voice(4, 1.3, { verb: 0.25, gain: 0.9 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx, lo = this._quality === 'low';
    this._burst(v, t, { type: 'bandpass', f: 380, f2: 1500, Q: 1.0, a: 0.2, rel: 0.12, amp: 0.16, buf: this.pink });
    const ti = t + 0.18;
    this._burst(v, ti, { type: 'lowpass', f: 220, f2: 900, Q: 0.8, a: 0.05, hold: 0.05, rel: 0.45, amp: 0.4, buf: this.brown });
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(62, ti); o.frequency.exponentialRampToValueAtTime(118, ti + 0.25);
    const og = this._n(v, this._g(0)); this._env(og.gain, ti, 0.04, 0.12, 0.05, 0.3);
    o.connect(og); og.connect(v.out); this._src(v, o, ti, ti + 0.45);
    this._burst(v, ti, { type: 'highpass', f: 3800, Q: 0.6, a: 0.12, hold: 0.12, rel: 0.4, amp: 0.035 });
    this._bufThrough(v, this._ct('kbCrackle', 0.7, () => grainEvents(12, 0.6, { amp: 0.5, noise: [0.0004, 0.0012], rings: [3200, 6400, 0.6, 0.004], shape: 1.4 })), ti + 0.02, [['highpass', 2400, 0.7]], 0.09);
    const f = rand(1480, 1620);
    this._bell(v, ti + 0.06, f, 0.045, lo ? AudioEngine.GLASS_LO : AudioEngine.GLASS);
    if (!lo) this._bell(v, ti + 0.17, f * 1.5, 0.028, AudioEngine.GLASS);
  }

  /** The flame tossed away: whoosh + receding flutter, lowpass sweeping down (moving away). */
  kitsunebiThrow() {
    const v = this._voice(3, 0.8, { verb: 0.12, gain: 0.9 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx, D = 0.6;
    const lp = this._n(v, this._f('lowpass', 9000, 0.6)); lp.connect(v.out);
    lp.frequency.setValueAtTime(9000, t); lp.frequency.exponentialRampToValueAtTime(650, t + D);
    this._burst(v, t, { type: 'bandpass', f: 2000, f2: 520, Q: 1.1, a: 0.06, hold: 0.04, rel: 0.45, amp: 0.3, buf: this.pink, dest: lp });
    this._burst(v, t + 0.01, { type: 'highpass', f: 4000, Q: 0.6, a: 0.04, rel: 0.25, amp: 0.05, dest: lp });
    const fire = ctx.createBufferSource(); fire.buffer = this.fireBuf; fire.loop = true; fire.playbackRate.value = 1.3;
    const fh = this._n(v, this._f('highpass', 900, 0.7)), fg = this._n(v, this._g(0));
    this._env(fg.gain, t, 0.03, 0.14, 0.05, 0.42);
    fire.connect(fh); fh.connect(fg); fg.connect(lp);
    this._src(v, fire, t, t + D + 0.05);
  }

  /** Distance gate of the floating flame: full to ~11 m, gone by ~17 m. */
  _kbDist(d) { return 1 - smooth(11, 17, d); }

  /** Start the floating fox-fire presence at pos (fade in 0.3 s). Replaces a running one cleanly. */
  kitsunebiLoop(pos) {
    if (!this._ok()) return;
    const P = this._v3(pos);
    if (!P) return;
    if (this._kb) this._kbStop(0.3);
    const v = this._voice(5, 3600, { pos: P, ref: 2, rolloff: 1.3, verb: 0.2 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx;
    // _voice with pos: nodes = [out, air lowpass, panner, verb send]
    const K = { v, lp: v.nodes[1], pan: v.nodes[2], pos: new THREE.Vector3().copy(P), next: t, tickNext: t + rand(0.6, 2), tickFree: 0, gustEnd: 0 };
    v.out.gain.setValueAtTime(0, t); v.out.gain.linearRampToValueAtTime(1, t + 0.3);
    K.dg = this._n(v, this._g(this._kbDist(P.distanceTo(this._lp)))); K.dg.connect(v.out);
    // breathy flicker: pink band, amplitude stepped with setTarget only (always continuous)
    const pk = this._noise(v, t, 3600, this.pink);
    K.bp = this._n(v, this._f('bandpass', 1000, 0.7)); K.flick = this._n(v, this._g(0));
    pk.connect(K.bp); K.bp.connect(K.flick); K.flick.connect(K.dg);
    // soft low breath of the flame (gusts)
    const br = this._noise(v, t, 3600, this.brown);
    const bl = this._n(v, this._f('lowpass', 340, 0.7)); K.gust = this._n(v, this._g(0));
    br.connect(bl); bl.connect(K.gust); K.gust.connect(K.dg);
    // tiny glass ticks: two inharmonic sines, exactly silent between pings (no per-tick nodes)
    K.tg = this._n(v, this._g(0)); K.tg.connect(K.dg);
    K.o1 = ctx.createOscillator(); K.o2 = ctx.createOscillator();
    K.o1.frequency.value = 5000; K.o2.frequency.value = 7550;
    const g2 = this._n(v, this._g(0.4)); K.o1.connect(K.tg); K.o2.connect(g2); g2.connect(K.tg);
    this._src(v, K.o1, t, t + 3600); this._src(v, K.o2, t, t + 3600);
    K.flick.gain.setTargetAtTime(0.1, t, 0.1); K.gust.gain.setTargetAtTime(0.05, t, 0.2);
    this._kb = K;
  }

  /** Per-frame position of the floating flame (no allocation). */
  kitsunebiLoopPos(pos) {
    const K = this._kb;
    if (!K || !this._ok() || !vecOk(pos)) return;
    if (K.v.freed || K.v.killed) { this._kbForget(K); this._kb = null; return; }
    K.pos.set(pos.x, pos.y, pos.z);
    this._setPos(K.pan, K.pos);
    const d = K.pos.distanceTo(this._lp);
    this._set(K.lp.frequency, this._airCut(d), 0.1);
    this._set(K.dg.gain, this._kbDist(d), 0.1);
  }

  /** Fade the floating flame out over 0.4 s and free it. */
  kitsunebiLoopStop() { if (this._kb) this._kbStop(0.4); }

  _kbForget(K) { this._last.delete(K.lp.frequency); this._last.delete(K.dg.gain); }
  _kbStop(fade) {
    const K = this._kb; if (!K) return;
    this._kb = null;
    this._kbForget(K);
    if (this._built && !this._disposed && !K.v.freed) this._kill(K.v, fade);
  }

  _schedKitsune(now, ahead) {
    const K = this._kb; if (!K) return;
    if (K.v.freed || K.v.killed) { this._kbForget(K); this._kb = null; return; }
    const t0 = now + this._lead;
    if (K.next < t0) K.next = t0;
    while (K.next < ahead) {
      const tt = K.next;
      const gusting = tt < K.gustEnd;
      if (!gusting && Math.random() < 0.04) { // slow gust: the flame swells and leans
        const gd = rand(0.5, 1.4); K.gustEnd = tt + gd;
        K.gust.gain.setTargetAtTime(rand(0.22, 0.38), tt, gd * 0.25);
        K.gust.gain.setTargetAtTime(0.05, tt + gd * 0.6, gd * 0.35);
      }
      K.flick.gain.setTargetAtTime(0.1 * (gusting ? 1.6 : 1) * rand(0.4, 1), tt, rand(0.02, 0.05));
      K.bp.frequency.setTargetAtTime(rand(650, 1500) * (gusting ? 0.8 : 1), tt, 0.06);
      if (tt >= K.tickNext && tt >= K.tickFree) {
        // frequency changes only while the tick gain is exactly 0
        const f = rand(4200, 6400), pk = rand(0.012, 0.03), te = tt + rand(0.12, 0.2);
        K.o1.frequency.setValueAtTime(f, tt); K.o2.frequency.setValueAtTime(f * 1.51, tt);
        K.tg.gain.setValueAtTime(0, tt); K.tg.gain.linearRampToValueAtTime(pk, tt + 0.002);
        this._decay(K.tg.gain, tt + 0.002, pk, 0.025, te);
        K.tickFree = te + 0.01; K.tickNext = tt + rand(1.2, 4.5);
      }
      K.next = tt + rand(0.05, 0.14);
    }
  }

  /** The flame snuffed / eaten at pos: soft pop + hiss + falling glass sparkle. */
  kitsunebiDie(pos) {
    const P = this._v3(pos);
    const v = this._voice(4, 1.0, P ? { pos: P, ref: 3, rolloff: 1, verb: 0.35 } : { verb: 0.35 });
    if (!v) return;
    const t = v.t0;
    this._thump(v, t, 380, 110, 0.07, 0.2);
    this._burst(v, t, { type: 'bandpass', f: 1600, Q: 0.8, a: 0.0015, rel: 0.035, amp: 0.26, buf: this.pink });
    this._burst(v, t, { type: 'lowpass', f: 600, Q: 0.7, a: 0.002, rel: 0.12, amp: 0.2, buf: this.brown });
    this._burst(v, t + 0.01, { type: 'bandpass', f: 5200, f2: 2400, Q: 0.9, a: 0.012, hold: 0.06, rel: 0.4, amp: 0.1 });
    this._bufThrough(v, this._ct('kbSparkle', 0.8, () => {
      const ev = [], n = 11;
      for (let i = 0; i < n; i++) {
        const x = i / (n - 1);
        ev.push({ t: 0.03 + 0.55 * Math.pow(x, 1.3) + rand(0, 0.015), amp: (1 - 0.7 * x) * rand(0.5, 1), noise: 0.0003, rings: [[5600 * Math.pow(0.4, x) * rand(0.92, 1.08), 0.8, rand(0.01, 0.025)]] });
      }
      return ev;
    }), t, [['highpass', 1500, 0.7]], 0.08);
  }

  /** Ward circle traced on the ground: kane bell + rising shimmer of light + low hum fading in (~2.5 s). */
  kekkaiCast(pos) {
    const P = this._v3(pos);
    const v = this._voice(5, 2.8, P ? { pos: P, ref: 4, rolloff: 0.8, verb: 0.55 } : { verb: 0.55 });
    if (!v) return;
    const t = v.t0, ctx = this.ctx, lo = this._quality === 'low', D = 2.5;
    this._thump(v, t, 150, 90, 0.08, 0.12); // felt mallet
    const f = rand(176, 190);
    this._bell(v, t + 0.004, f, 0.2, lo ? AudioEngine.KANE_LO : AudioEngine.KANE);
    // rising shimmer: air band sweeping up + an open 4:5:6 chord of sines gliding up a fifth
    this._burst(v, t + 0.15, { type: 'bandpass', f: 1800, f2: 7000, Q: 1.4, a: 1.1, rel: 0.9, amp: 0.05, buf: this.pink });
    const sh = this._n(v, this._g(0)); sh.connect(v.out);
    sh.gain.setValueAtTime(0, t + 0.1); sh.gain.linearRampToValueAtTime(0.022, t + 1.2); this._decay(sh.gain, t + 1.2, 0.022, 0.25, t + D);
    for (const [r, dt] of lo ? [[8, 0]] : [[8, -6], [10, 5], [12, 0]]) {
      const o = ctx.createOscillator(); o.detune.value = dt;
      o.frequency.setValueAtTime(f * r, t + 0.1); o.frequency.exponentialRampToValueAtTime(f * r * 1.5, t + D);
      o.connect(sh); this._src(v, o, t + 0.1, t + D + 0.02);
    }
    // low hum fading in (kekkaiHum carries the sustained drone)
    const hl = this._n(v, this._f('lowpass', 420, 0.7)), hg = this._n(v, this._g(0)); hl.connect(hg); hg.connect(v.out);
    hg.gain.setValueAtTime(0, t); hg.gain.linearRampToValueAtTime(0.11, t + 1.3); hg.gain.setValueAtTime(0.11, t + 1.7);
    this._decay(hg.gain, t + 1.7, 0.11, 0.18, t + D);
    for (const [r, a] of lo ? [[0.5, 1], [1, 0.35]] : [[0.5, 1], [0.503, 0.7], [1, 0.35]]) {
      const o = ctx.createOscillator(); o.frequency.value = f * r;
      const og = this._n(v, this._g(a)); o.connect(og); og.connect(hl);
      this._src(v, o, t, t + D + 0.02);
    }
  }

  /** Active ward drone, called every frame with its strength 0..1 (0 = off). Created lazily, freed after ~1.2 s at 0. */
  kekkaiHum(level) {
    if (!this._ok()) return;
    const L = c01(level, 0), now = this.ctx.currentTime;
    let H = this._kkHum;
    if (H && (H.v.freed || H.v.killed)) { this._last.delete(H.lvl.gain); H = this._kkHum = null; }
    if (L <= 0.001) {
      if (!H) return;
      H.call = now;
      this._set(H.lvl.gain, 0, 0.3);
      if (now - H.active > 1.2) this._kkHumStop(0.2);
      return;
    }
    if (!H) H = this._kkHumBuild();
    if (!H) return;
    H.call = now; H.active = now;
    this._set(H.lvl.gain, 0.1 * L, 0.3);
  }

  _kkHumBuild() {
    const v = this._voice(5, 3600, { verb: 0.15 });
    if (!v) return null;
    const t = v.t0, ctx = this.ctx, lo = this._quality === 'low';
    const H = { v, call: 0, active: 0 };
    v.out.gain.setValueAtTime(0, t); v.out.gain.linearRampToValueAtTime(1, t + 0.05);
    H.lvl = this._n(v, this._g(0)); H.lvl.connect(v.out);
    const lp = this._n(v, this._f('lowpass', 520, 0.7)); lp.connect(H.lvl);
    // slow breathing: 0.72 +- 0.28 at ~0.13 Hz
    const br = this._n(v, this._g(0.72)); br.connect(lp);
    const lfo = ctx.createOscillator(); lfo.frequency.value = rand(0.11, 0.15);
    const lg = this._n(v, this._g(0.28)); lfo.connect(lg); lg.connect(br.gain);
    this._src(v, lfo, t, t + 3600);
    const tones = lo ? [[55, 1, 'sine'], [110.3, 0.35, 'sine'], [165, 0.1, 'triangle']]
      : [[55, 0.8, 'sine'], [55.37, 0.6, 'sine'], [110.3, 0.35, 'sine'], [165.2, 0.1, 'triangle']];
    for (const [f, a, type] of tones) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
      const g = this._n(v, this._g(a)); o.connect(g); g.connect(br);
      this._src(v, o, t, t + 3600);
    }
    // air breathing through the ward
    const nz = this._noise(v, t, 3600, this.pink);
    const nl = this._n(v, this._f('bandpass', 300, 0.7)), ng = this._n(v, this._g(0.5));
    nz.connect(nl); nl.connect(ng); ng.connect(br);
    this._kkHum = H;
    return H;
  }

  _kkHumStop(fade) {
    const H = this._kkHum; if (!H) return;
    this._kkHum = null;
    this._last.delete(H.lvl.gain);
    if (this._built && !this._disposed && !H.v.freed) this._kill(H.v, fade);
  }

  /** Creature colliding with the ward: electric crack + sizzle + dissonant bell. Rate-limited to one per 0.35 s. */
  kekkaiHit(pos) {
    if (!this._ok()) return;
    const now = this.ctx.currentTime;
    if (now - this._kkHitLast < 0.35) return;
    const P = this._v3(pos);
    const v = this._voice(4, 1.1, P ? { pos: P, ref: 4, rolloff: 0.9, verb: 0.4 } : { verb: 0.4 });
    if (!v) return;
    this._kkHitLast = now;
    const t = v.t0, ctx = this.ctx;
    this._burst(v, t, { type: 'bandpass', f: 3000, Q: 0.6, a: 0.004, rel: 0.06, amp: 0.3 });
    this._thump(v, t, 260, 70, 0.1, 0.22);
    this._bufThrough(v, this._ct('kkSizzle', 0.55, () => grainEvents(55, 0.5, { amp: 0.6, noise: [0.0006, 0.0016], rings: [2400, 4800, 0.3, 0.003], shape: 1.8 })), t, [['highpass', 1300, 0.7], ['lowpass', 4600, 0.6]], 0.17);
    // electric buzz: saturated (band-limited) saw through a resonant band, fast decay
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(rand(110, 124), t); o.frequency.exponentialRampToValueAtTime(rand(80, 90), t + 0.4);
    const pre = this._n(v, this._g(0.5)), shp = this._shaper(v), bp = this._n(v, this._f('bandpass', 2200, 1.4)), bg = this._n(v, this._g(0));
    o.connect(pre); pre.connect(shp); shp.connect(bp); bp.connect(bg); bg.connect(v.out);
    this._env(bg.gain, t, 0.003, 0.12, 0.04, 0.35);
    this._src(v, o, t, t + 0.45);
    this._bell(v, t + 0.005, rand(610, 660), 0.06, this._quality === 'low' ? AudioEngine.BELL_DISS_LO : AudioEngine.BELL_DISS);
  }

  /** The ward ends: glass dissolving, air rushing out, falling bell tones (~1.5 s). Also releases the drone. */
  kekkaiBreak() {
    if (!this._ok()) return;
    if (this._kkHum) this._kkHumStop(0.5);
    const v = this._voice(5, 1.8, { verb: 0.55 });
    if (!v) return;
    const t = v.t0, lo = this._quality === 'low';
    this._bufThrough(v, this._ct('kkShatter', 1.2, () => {
      const ev = [], n = 40;
      for (let i = 0; i < n; i++) {
        const x = Math.pow(Math.random(), 1.8);
        ev.push({ t: x * 1.0, amp: (1 - 0.75 * x) * rand(0.3, 1), noise: rand(0.0003, 0.001), rings: [[rand(3000, 8500), 0.7, rand(0.006, 0.02)]] });
      }
      return ev;
    }), t, [['highpass', 2000, 0.7]], 0.12);
    this._burst(v, t, { type: 'highpass', f: 6000, f2: 1800, Q: 0.6, a: 0.02, hold: 0.1, rel: 1.0, amp: 0.045 });
    this._burst(v, t, { type: 'bandpass', f: 2400, f2: 420, Q: 0.9, a: 0.04, hold: 0.05, rel: 0.9, amp: 0.12, buf: this.pink });
    // falling bell tones (In scale on A, descending)
    [1760, 1396.91, 1174.66, 880].forEach((f, i) => {
      if (lo && i === 2) return;
      this._bell(v, t + 0.04 + i * 0.24 + rand(0, 0.03), f * rand(0.995, 1.005), 0.05 * (1 - i * 0.15), lo ? AudioEngine.GLASS_LO : AudioEngine.GLASS);
    });
  }

  // ------------------------------------------------------------------ breath hold
  /** Hiding with the creature close: on = quick breath catch, then the breathing layer stays silent; off = shaky exhale. */
  breathHold(on) {
    on = !!on;
    if (!this._ok() || on === this._breathHeld) { if (this._built) this._breathHeld = on; return; }
    this._breathHeld = on;
    if (on) {
      for (const bv of Array.from(this._breathVoices)) this._kill(bv, 0.08);
      const v = this._voice(4, 0.5, { system: true, verb: 0.03 });
      if (!v) return;
      const t = v.t0;
      this._burst(v, t, { type: 'bandpass', f: 1500, f2: 2500, Q: 1.2, a: 0.04, hold: 0.04, rel: 0.09, amp: 0.2 });
      this._burst(v, t + 0.01, { type: 'bandpass', f: 2900, Q: 3, a: 0.03, rel: 0.08, amp: 0.06 });
      this._thump(v, t + 0.12, 110, 80, 0.06, 0.04); // glottis closing, soft
    } else {
      const v = this._voice(4, 1.8, { system: true, verb: 0.05 });
      if (!v) return;
      const t = v.t0, D = rand(1.1, 1.4);
      const shake = this._n(v, this._g(0)); shake.connect(v.out);
      shake.gain.setValueAtTime(0.7, t);
      for (let tt = t + 0.05; tt < t + D; tt += rand(0.06, 0.11)) shake.gain.setTargetAtTime(rand(0.45, 1), tt, 0.018);
      this._burst(v, t, { type: 'bandpass', f: 1000, f2: 620, Q: 1.1, a: 0.12, hold: D * 0.35, rel: D * 0.5, amp: 0.26, dest: shake });
      this._burst(v, t, { type: 'bandpass', f: 1900, Q: 3, a: 0.15, hold: D * 0.2, rel: D * 0.5, amp: 0.08, dest: shake });
      this._brNext = t + D + 0.6; // normal breathing resumes after the release
    }
  }

  uiClick() {
    const v = this._voice(6, 0.15, { bus: this.uiBus, system: true });
    if (!v) return;
    const t = v.t0;
    const o = this.ctx.createOscillator(); o.frequency.setValueAtTime(1500, t); o.frequency.exponentialRampToValueAtTime(900, t + 0.025);
    const g = this._n(v, this._g(0)); this._env(g.gain, t, 0.001, 0.35, 0, 0.03);
    o.connect(g); g.connect(v.out);
    this._src(v, o, t, t + 0.06);
    this._burst(v, t, { type: 'bandpass', f: 4000, Q: 1.5, a: 0.0005, rel: 0.006, amp: 0.15 });
  }
}

export default AudioEngine;

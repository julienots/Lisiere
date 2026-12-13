// Procedural DSP helpers for LISIÈRE's AudioEngine.
// Everything here generates AudioBuffers / curves at runtime (no audio files).

const TAU = Math.PI * 2;

export function rand(a = 0, b = 1) { return a + Math.random() * (b - a); }

/** White noise, mono. */
export function makeWhite(ctx, seconds = 2) {
  const n = Math.floor(seconds * ctx.sampleRate);
  const b = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

// Crossfade (equal power, uncorrelated noise) the tail into the head so a looped buffer has no seam,
// then remove the DC offset (a lowpassed brown loop with DC = constant offset / thump at start-stop).
function makeLoopable(src, n, fade) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = src[i];
  for (let i = 0; i < fade; i++) {
    const g = (i + 0.5) / fade;
    out[i] = src[i] * Math.sin(g * Math.PI / 2) + src[n + i] * Math.cos(g * Math.PI / 2);
  }
  removeDC(out);
  return out;
}
function removeDC(d) {
  let m = 0; for (let i = 0; i < d.length; i++) m += d[i];
  m /= d.length || 1;
  for (let i = 0; i < d.length; i++) d[i] -= m;
}

/** Pink noise (Paul Kellet's refined filter), mono, seamless loop. */
export function makePink(ctx, seconds = 4) {
  const sr = ctx.sampleRate;
  const n = Math.floor(seconds * sr), fade = Math.floor(0.05 * sr);
  const tmp = new Float32Array(n + fade);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n + fade; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    tmp[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
  const b = ctx.createBuffer(1, n, sr);
  b.copyToChannel(makeLoopable(tmp, n, fade), 0);
  return b;
}

/** Brown (red) noise, leaky integrator, mono, seamless loop. */
export function makeBrown(ctx, seconds = 4) {
  const sr = ctx.sampleRate;
  const n = Math.floor(seconds * sr), fade = Math.floor(0.05 * sr);
  const tmp = new Float32Array(n + fade);
  let y = 0;
  for (let i = 0; i < n + fade; i++) {
    y = (y + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    tmp[i] = y * 3.5;
  }
  const b = ctx.createBuffer(1, n, sr);
  b.copyToChannel(makeLoopable(tmp, n, fade), 0);
  return b;
}

/**
 * Forest convolution impulse: pre-delay, sparse early reflections (trunks),
 * then a diffuse decorrelated stereo tail that darkens over time.
 */
export function makeForestIR(ctx, seconds = 3.5) {
  const sr = ctx.sampleRate;
  const n = Math.floor(seconds * sr);
  const b = ctx.createBuffer(2, n, sr);
  const pre = Math.floor(0.018 * sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    let lp = 0, lp2 = 0;
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sr;
      const env = Math.exp(-6.9 * t / seconds) * Math.min(1, t / 0.06 + 0.15);
      const fc = 6500 * Math.exp(-t * 1.6) + 350;
      const a = Math.exp(-TAU * fc / sr);
      const x = Math.random() * 2 - 1;
      lp = (1 - a) * x + a * lp;
      lp2 = (1 - a) * lp + a * lp2;
      d[i] = lp2 * env * Math.pow(7000 / fc, 0.45);
    }
    // early reflections (tree trunks / ground)
    const taps = 14;
    for (let k = 0; k < taps; k++) {
      const ti = pre + Math.floor(rand(0.004, 0.11) * sr);
      const amp = rand(0.2, 0.7) * (1 - k / taps) * (Math.random() < 0.5 ? -1 : 1);
      for (let j = 0; j < 40 && ti + j < n; j++) d[ti + j] += amp * Math.exp(-j / 8) * (Math.random() * 0.6 + 0.4);
    }
  }
  return b;
}

/**
 * Loopable fire buffer: low flame rumble + hiss + random crackles and pops.
 */
export function makeFireLoop(ctx, seconds = 4) {
  const sr = ctx.sampleRate;
  const n = Math.floor(seconds * sr), fade = Math.floor(0.08 * sr);
  const tmp = new Float32Array(n + fade);
  let br = 0, lp = 0, hp = 0, flick = 0.5, flickT = 0.5;
  for (let i = 0; i < n + fade; i++) {
    if (i % 512 === 0) flickT = rand(0.25, 1);
    flick += (flickT - flick) * 0.0008;
    br = (br + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    lp += 0.03 * (br - lp);
    const w = Math.random() * 2 - 1;
    hp = 0.85 * hp + 0.15 * w;
    tmp[i] = lp * 6 * flick + (w - hp) * 0.035 * (0.4 + flick);
  }
  const d = makeLoopable(tmp, n, fade);
  // crackles placed circularly so the loop stays seamless
  // (soft ~0.4-1.5 ms attacks: a pop that starts at full amplitude reads as a digital click on phone speakers)
  const count = Math.floor(seconds * 11);
  for (let k = 0; k < count; k++) {
    const start = Math.floor(Math.random() * n);
    const big = Math.random() < 0.06;
    const amp = (big ? rand(0.35, 0.6) : Math.pow(Math.random(), 2.2) * 0.35);
    const len = Math.floor((big ? rand(0.012, 0.028) : rand(0.002, 0.007)) * sr);
    const f = big ? rand(500, 1400) : rand(1800, 5000);
    const dec = len / 4, att = Math.max(4, Math.floor((big ? 0.0015 : 0.0004) * sr));
    for (let j = 0; j < len; j++) {
      const e = Math.exp(-j / dec) * (j < att ? 0.5 - 0.5 * Math.cos(Math.PI * j / att) : 1);
      const v = amp * e * ((Math.random() * 2 - 1) * 0.7 + 0.5 * Math.sin(TAU * f * j / sr));
      d[(start + j) % n] += v;
    }
  }
  removeDC(d);
  // normalise
  let pk = 0;
  for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(d[i]));
  const g = 0.9 / (pk || 1);
  for (let i = 0; i < n; i++) d[i] *= g;
  const b = ctx.createBuffer(1, n, sr);
  b.copyToChannel(d, 0);
  return b;
}

/** Final safety soft clipper. Input pre-scaled by 0.5, so domain covers +-2. Output bounded to 0.98. */
export function makeSoftClipCurve(n = 4096) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * 2;
    const ax = Math.abs(x);
    const y = ax < 0.6 ? ax : 0.6 + 0.38 * Math.tanh((ax - 0.6) / 0.38);
    c[i] = Math.sign(x) * y;
  }
  return c;
}

/** Generic saturating distortion curve. */
export function makeDistCurve(k = 4, n = 2048) {
  const c = new Float32Array(n);
  const norm = (1 + k) / (1 + k);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = ((1 + k) * x / (1 + k * Math.abs(x))) * norm;
  }
  return c;
}

/**
 * Karplus-Strong with fractional delay and a pitch glide f0 -> f1.
 * Returns mono AudioBuffer.
 */
export function karplus(ctx, f0, dur, { f1 = f0, decay = 0.996, damp = 0.5, excite = 0.006, amp = 1 } = {}) {
  const sr = ctx.sampleRate;
  const n = Math.max(2, Math.ceil(dur * sr));
  const out = new Float32Array(n);
  const exN = Math.max(1, Math.floor(excite * sr));
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const f = f0 * Math.pow(f1 / f0, Math.min(1, t * 2.5));
    const D = Math.max(2, sr / f);
    const x = i < exN ? (Math.random() * 2 - 1) * (1 - i / exN) : 0;
    const rp = i - D;
    let dl = 0;
    if (rp >= 0) {
      const i0 = Math.floor(rp), fr = rp - i0;
      dl = out[i0] * (1 - fr) + out[i0 + 1] * fr;
    }
    lp += damp * (dl - lp);
    out[i] = x + decay * lp;
  }
  let pk = 0;
  for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(out[i]));
  const g = amp / (pk || 1);
  // fade the very end to avoid a click
  const fo = Math.min(n, Math.floor(0.01 * sr));
  for (let i = 0; i < n; i++) out[i] *= g * (i > n - fo ? (n - i) / fo : 1);
  const b = ctx.createBuffer(1, n, sr);
  b.copyToChannel(out, 0);
  return b;
}

/**
 * Event-based transient renderer. Each event: { t, amp, noise (s), rings: [[f, amp, decay(s)]...] }.
 * Used for grains (gravel, leaves), teeth chatter, claw taps, branch cracks, knocks.
 */
export function clickTrain(ctx, dur, events) {
  const sr = ctx.sampleRate;
  const n = Math.max(2, Math.ceil(dur * sr));
  const d = new Float32Array(n);
  for (const e of events) {
    const s0 = Math.floor(e.t * sr);
    if (s0 >= n) continue;
    const amp = e.amp ?? 1;
    const nl = Math.max(1, Math.floor((e.noise ?? 0.002) * sr));
    const nd = nl / 3;
    // ~0.2 ms raised-cosine attack: still a crisp transient, but no single-sample step
    const att = Math.max(3, Math.floor(0.0002 * sr));
    const A = (j) => (j < att ? 0.5 - 0.5 * Math.cos(Math.PI * (j + 1) / (att + 1)) : 1);
    for (let j = 0; j < nl * 2 && s0 + j < n; j++) d[s0 + j] += amp * A(j) * Math.exp(-j / nd) * (Math.random() * 2 - 1);
    if (e.rings) {
      for (const [f, ra, dec] of e.rings) {
        const len = Math.min(n - s0, Math.floor(dec * 5 * sr));
        const k = 1 / (dec * sr), w = TAU * f / sr, ph = Math.random() * TAU;
        const att2 = Math.max(att, Math.floor(sr / f / 4));
        for (let j = 0; j < len; j++) d[s0 + j] += amp * ra * (j < att2 ? (j + 1) / (att2 + 1) : 1) * Math.exp(-j * k) * Math.sin(w * j + ph);
      }
    }
  }
  // fade the tail so a truncated ring never ends on a step
  const fo = Math.min(n, Math.floor(0.004 * sr));
  for (let i = 0; i < fo; i++) d[n - 1 - i] *= i / fo;
  const b = ctx.createBuffer(1, n, sr);
  b.copyToChannel(d, 0);
  return b;
}

/** Grain cloud events helper (front-loaded random times). */
export function grainEvents(count, spread, { amp = 1, noise = [0.001, 0.004], rings = null, shape = 1.6, t0 = 0 } = {}) {
  const ev = [];
  for (let i = 0; i < count; i++) {
    const e = {
      t: t0 + spread * Math.pow(Math.random(), shape),
      amp: amp * (0.25 + 0.75 * Math.pow(Math.random(), 1.5)),
      noise: rand(noise[0], noise[1]),
    };
    if (rings) e.rings = [[rand(rings[0], rings[1]), rings[2] ?? 0.5, rand(0.002, rings[3] ?? 0.006)]];
    ev.push(e);
  }
  return ev;
}

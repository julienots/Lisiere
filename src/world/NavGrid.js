// Walkability grid + A* with path smoothing, used by the creature. 1 m cells over the play area.
import { PLAY_RADIUS } from './Layout.js';

const CELL = 1.0;

// binary min-heap over typed arrays, reused between searches (no garbage while the creature chases)
class Heap {
  constructor(cap) { this.a = new Int32Array(cap); this.f = new Float32Array(cap); this.size = 0; }
  clear() { this.size = 0; }
  push(i, f) {
    if (this.size >= this.a.length) { const a = new Int32Array(this.a.length * 2), F = new Float32Array(this.a.length * 2); a.set(this.a); F.set(this.f); this.a = a; this.f = F; }
    const a = this.a, F = this.f; let n = this.size++;
    while (n > 0) { const p = (n - 1) >> 1; if (F[p] <= f) break; a[n] = a[p]; F[n] = F[p]; n = p; }
    a[n] = i; F[n] = f;
  }
  pop() {
    const a = this.a, F = this.f; const top = a[0];
    const li = a[--this.size], lf = F[this.size];
    let n = 0; const N = this.size;
    for (;;) {
      const l = n * 2 + 1, r = l + 1; let m = -1, mf = lf;
      if (l < N && F[l] < mf) { m = l; mf = F[l]; }
      if (r < N && F[r] < mf) { m = r; mf = F[r]; }
      if (m < 0) break;
      a[n] = a[m]; F[n] = F[m]; n = m;
    }
    a[n] = li; F[n] = lf;
    return top;
  }
}

const DI = [1, -1, 0, 0, 1, 1, -1, -1], DJ = [0, 0, 1, -1, 1, -1, 1, -1], DC = [1, 1, 1, 1, 1.4142, 1.4142, 1.4142, 1.4142];

export class NavGrid {
  constructor(terrain, colliders, clearance = 0.55) {
    this.terrain = terrain; this.colliders = colliders;
    this.half = Math.ceil(PLAY_RADIUS + 4);
    this.n = Math.ceil((this.half * 2) / CELL);
    const n = this.n;
    this.walk = new Uint8Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = -this.half + (i + 0.5) * CELL, z = -this.half + (j + 0.5) * CELL;
      let ok = Math.hypot(x, z) < PLAY_RADIUS + 2;
      if (ok && colliders.blockedAt(x, z, clearance)) ok = false;
      if (ok) { const nrm = terrain.normalAt(x, z); if (nrm.y < 0.72) ok = false; }
      this.walk[j * n + i] = ok ? 1 : 0;
    }
    this.g = new Float32Array(n * n);
    this.parent = new Int32Array(n * n);
    this.stamp = new Uint32Array(n * n);
    this.closed = new Uint32Array(n * n);
    this.gen = 1;
    this.heap = new Heap(4096);
  }
  cell(x, z) {
    const i = Math.floor((x + this.half) / CELL), j = Math.floor((z + this.half) / CELL);
    if (i < 0 || j < 0 || i >= this.n || j >= this.n) return -1;
    return j * this.n + i;
  }
  center(c) { const i = c % this.n, j = (c / this.n) | 0; return [-this.half + (i + 0.5) * CELL, -this.half + (j + 0.5) * CELL]; }
  walkable(x, z) { const c = this.cell(x, z); return c >= 0 && this.walk[c] === 1; }

  nearestWalkable(x, z, maxR = 8) {
    const c0 = this.cell(x, z);
    if (c0 >= 0 && this.walk[c0]) return c0;
    const n = this.n, i0 = Math.floor((x + this.half) / CELL), j0 = Math.floor((z + this.half) / CELL);
    for (let r = 1; r <= maxR; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
      const i = i0 + di, j = j0 + dj;
      if (i < 0 || j < 0 || i >= n || j >= n) continue;
      if (this.walk[j * n + i]) return j * n + i;
    }
    return -1;
  }

  // straight walkable line between two points (grid ray march)
  lineWalkable(ax, az, bx, bz) {
    const L = Math.hypot(bx - ax, bz - az);
    const steps = Math.ceil(L / (CELL * 0.5));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      if (!this.walkable(ax + (bx - ax) * t, az + (bz - az) * t)) return false;
    }
    return true;
  }

  findPath(ax, az, bx, bz, maxNodes = 12000) {
    const start = this.nearestWalkable(ax, az), goal = this.nearestWalkable(bx, bz);
    if (start < 0 || goal < 0) return null;
    // open ground: no search needed
    if (this.walk[this.cell(ax, az)] && this.walk[this.cell(bx, bz)] && this.lineWalkable(ax, az, bx, bz)) return { points: [[ax, az], [bx, bz]], complete: true };
    const n = this.n, gen = ++this.gen;
    const gi = goal % n, gj = (goal / n) | 0;
    const heap = this.heap; heap.clear();
    const G = this.g, ST = this.stamp, PA = this.parent, CL = this.closed, W = this.walk;
    G[start] = 0; ST[start] = gen; PA[start] = -1;
    heap.push(start, 0);
    let found = false, expanded = 0, best = start, bestH = Infinity;
    while (heap.size) {
      const c = heap.pop();
      if (CL[c] === gen) continue;
      CL[c] = gen;
      if (c === goal) { found = true; break; }
      if (++expanded > maxNodes) break;
      const ci = c % n, cj = (c / n) | 0;
      const hh = Math.hypot(gi - ci, gj - cj) * CELL;
      if (hh < bestH) { bestH = hh; best = c; }
      const gc = G[c];
      for (let k = 0; k < 8; k++) {
        const di = DI[k], dj = DJ[k], i = ci + di, j = cj + dj;
        if (i < 0 || j < 0 || i >= n || j >= n) continue;
        const nc = j * n + i;
        if (!W[nc]) continue;
        if (di && dj && (!W[cj * n + i] || !W[j * n + ci])) continue; // no corner cutting
        const ng = gc + DC[k] * CELL;
        if (ST[nc] === gen && ng >= G[nc]) continue;
        ST[nc] = gen; G[nc] = ng; PA[nc] = c;
        heap.push(nc, ng + Math.hypot(gi - i, gj - j) * CELL * 1.1);
      }
    }
    const end = found ? goal : best;
    const raw = [];
    for (let c = end; c !== -1; c = this.parent[c]) raw.push(this.center(c));
    raw.reverse();
    // string pulling
    const out = [raw[0]];
    let k = 0;
    while (k < raw.length - 1) {
      let far = k + 1;
      for (let m = Math.min(raw.length - 1, k + 28); m > k + 1; m--) {
        if (this.lineWalkable(raw[k][0], raw[k][1], raw[m][0], raw[m][1])) { far = m; break; }
      }
      out.push(raw[far]); k = far;
    }
    if (found) out[out.length - 1] = [bx, bz];
    return { points: out, complete: found };
  }
}

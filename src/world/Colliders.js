// Circle colliders in a uniform spatial hash. Used by the player, the creature and line-of-sight tests.
const CELL = 4;

export class Colliders {
  constructor() { this.cells = new Map(); this.all = []; }

  _key(ix, iz) { return ix * 73856093 ^ iz * 19349663; }

  add(x, z, r, tag = '') {
    const c = { x, z, r, tag };
    this.all.push(c);
    const x0 = Math.floor((x - r) / CELL), x1 = Math.floor((x + r) / CELL);
    const z0 = Math.floor((z - r) / CELL), z1 = Math.floor((z + r) / CELL);
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const k = this._key(ix, iz);
      let list = this.cells.get(k);
      if (!list) this.cells.set(k, (list = []));
      list.push(c);
    }
    return c;
  }

  query(x, z, r, out = []) {
    out.length = 0;
    const x0 = Math.floor((x - r) / CELL), x1 = Math.floor((x + r) / CELL);
    const z0 = Math.floor((z - r) / CELL), z1 = Math.floor((z + r) / CELL);
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const list = this.cells.get(this._key(ix, iz));
      if (!list) continue;
      for (const c of list) if (!out.includes(c)) out.push(c);
    }
    return out;
  }

  // pushes a circle (x, z, radius) out of every collider; returns the corrected position
  resolve(pos, radius, iterations = 3) {
    const tmp = this._tmp || (this._tmp = []);
    for (let it = 0; it < iterations; it++) {
      let moved = false;
      this.query(pos.x, pos.z, radius + 0.5, tmp);
      for (const c of tmp) {
        const dx = pos.x - c.x, dz = pos.z - c.z;
        const min = c.r + radius;
        const d2 = dx * dx + dz * dz;
        if (d2 < min * min) {
          const d = Math.sqrt(d2) || 1e-4;
          const push = min - d;
          pos.x += (dx / d) * push; pos.z += (dz / d) * push;
          moved = true;
        }
      }
      if (!moved) break;
    }
    return pos;
  }

  // true when the segment a->b at height is not crossed by a collider of radius > minR (trees, rocks, walls)
  segmentClear(ax, az, bx, bz, minR = 0.2, shrink = 0) {
    const dx = bx - ax, dz = bz - az;
    const L = Math.hypot(dx, dz);
    const steps = Math.ceil(L / CELL) + 1;
    const seen = new Set();
    const tmp = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      this.query(ax + dx * t, az + dz * t, CELL * 0.75, tmp);
      for (const c of tmp) {
        if (seen.has(c) || c.r < minR) continue;
        seen.add(c);
        // distance from circle center to segment
        const l2 = L * L || 1;
        let u = ((c.x - ax) * dx + (c.z - az) * dz) / l2;
        if (u <= 0.02 || u >= 0.98) continue;
        const qx = ax + dx * u - c.x, qz = az + dz * u - c.z;
        if (qx * qx + qz * qz < (c.r - shrink) * (c.r - shrink)) return false;
      }
    }
    return true;
  }

  blockedAt(x, z, r) {
    const tmp = this.query(x, z, r + 0.5, this._tmp2 || (this._tmp2 = []));
    for (const c of tmp) if ((x - c.x) ** 2 + (z - c.z) ** 2 < (c.r + r) ** 2) return true;
    return false;
  }
}

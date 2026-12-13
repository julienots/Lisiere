// Curved Japanese roof generator (irimoya / kirizuma with concave slopes & upturned corners).
import * as THREE from 'three';

/**
 * opts:
 *  halfW, halfD   : half extents of the eave rectangle (x along ridge, z front/back)
 *  eaveY, ridgeY  : top-surface heights at the eave edge and at the ridge
 *  gable          : dx (from the side eave) where the side hips stop and the gable wall stands.
 *                   0 => kirizuma (pure gable, no hips)
 *  power          : slope profile exponent (>1 concave temple curve, ~1 straight)
 *  upturn         : corner lift in metres
 *  thick          : roof thickness (vertical)
 *  sag(x,z)       : extra downward displacement (old sagging roofs)
 *  nu, nv         : grid resolution
 *  uvScale        : metres per texture tile
 */
export function buildRoof(opts) {
  const {
    halfW, halfD, eaveY, ridgeY, gable = 0, power = 1.4, upturn = 0.2, thick = 0.12,
    sag = null, nu = 10, nv = 7, uvScale = 1, eaveDrop = 0,
  } = opts;
  const H = ridgeY - eaveY;
  const f = (d) => eaveY + H * Math.pow(Math.max(0, d) / halfD, power);
  const upf = (x, z) => {
    const c = Math.min(Math.abs(x) / halfW, Math.abs(z) / halfD);
    const t = Math.min(1, Math.max(0, (c - 0.35) / 0.65));
    return upturn * Math.pow(t, 2.2);
  };
  const Y = (x, z, d) => f(d) + upf(x, z) - (sag ? sag(x, z) : 0);
  const dg = Math.min(gable, halfD * 0.95);

  const surfaces = []; // list of geometries
  const edges = [];

  // sample distances for the main slope (with an exact break at dg)
  const dsMain = [];
  if (dg > 0) {
    const k1 = Math.max(2, Math.round(nv * (dg / halfD)));
    for (let i = 0; i < k1; i++) dsMain.push((i / k1) * dg);
  }
  const k2 = Math.max(2, nv - dsMain.length);
  for (let i = 0; i <= k2; i++) dsMain.push(dg + (i / k2) * (halfD - dg));

  // grid -> geometry (top + underside), plus eave/gable edge strips
  function grid(pointFn, ds, uCount, uvFn, edgeRows) {
    const rows = ds.length, cols = uCount + 1;
    const top = [], bot = [], uvs = [];
    const slen = [0];
    for (let j = 1; j < rows; j++) {
      const a = pointFn(0.5, ds[j - 1]), b = pointFn(0.5, ds[j]);
      slen.push(slen[j - 1] + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    }
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const p = pointFn(i / uCount, ds[j]);
      top.push(p[0], p[1], p[2]);
      bot.push(p[0], p[1] - thick, p[2]);
      const [u] = uvFn(p);
      uvs.push(u / uvScale, -slen[j] / uvScale);
    }
    const mk = (arr, flip) => {
      const idx = [];
      for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
        const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs.slice(), 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      // ensure the top faces up
      const n = g.attributes.normal;
      let sy = 0;
      for (let i = 0; i < n.count; i++) sy += n.getY(i);
      if ((sy < 0) !== flip) {
        for (let k = 0; k < idx.length; k += 3) { const t = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = t; }
        g.setIndex(idx);
        g.computeVertexNormals();
      }
      return g;
    };
    surfaces.push(mk(top, false), mk(bot, true));
    // edge strips: list of index sequences in the grid
    for (const seq of edgeRows(rows, cols)) {
      const pos = [], uv = [], idx = [];
      let acc = 0;
      for (let k = 0; k < seq.length; k++) {
        const id = seq[k];
        if (k > 0) {
          const p = seq[k - 1];
          acc += Math.hypot(top[id * 3] - top[p * 3], top[id * 3 + 1] - top[p * 3 + 1], top[id * 3 + 2] - top[p * 3 + 2]);
        }
        pos.push(top[id * 3], top[id * 3 + 1], top[id * 3 + 2], bot[id * 3], bot[id * 3 + 1], bot[id * 3 + 2]);
        uv.push(acc / uvScale, 0, acc / uvScale, thick / uvScale);
      }
      for (let k = 0; k < seq.length - 1; k++) {
        const a = k * 2, b = a + 1, c = a + 2, d = a + 3;
        idx.push(a, b, c, b, d, c);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      edges.push(g);
    }
  }

  // front (+z) and back (-z) slopes
  for (const sz of [1, -1]) {
    const pt = (u, d) => {
      const ext = d < dg ? halfW - d : halfW - dg;
      const x = (2 * u - 1) * ext;
      const z = sz * (halfD - d);
      return [x, Y(x, z, d), z];
    };
    grid(pt, dsMain, nu, (p) => [p[0] * sz], (rows, cols) => {
      const seqs = [];
      seqs.push(Array.from({ length: cols }, (_, i) => i)); // eave row
      // gable edges (u=0 and u=1 columns from the dg row upward)
      const jg = dsMain.indexOf(dg);
      if (jg >= 0) {
        seqs.push(Array.from({ length: rows - jg }, (_, k) => (jg + k) * cols));
        seqs.push(Array.from({ length: rows - jg }, (_, k) => (jg + k) * cols + cols - 1));
      }
      return seqs;
    });
  }
  // side hips
  if (dg > 0) {
    const kd = Math.max(2, Math.round(nv * (dg / halfD)));
    const ds = Array.from({ length: kd + 1 }, (_, i) => (i / kd) * dg);
    for (const sx of [1, -1]) {
      const pt = (u, d) => {
        const ext = halfD - d;
        const z = (2 * u - 1) * ext;
        const x = sx * (halfW - d);
        return [x, Y(x, z, d), z];
      };
      grid(pt, ds, Math.max(4, Math.round(nu * halfD / halfW)), (p) => [-p[2] * sx], (rows, cols) => [
        Array.from({ length: cols }, (_, i) => i),
        Array.from({ length: cols }, (_, i) => (rows - 1) * cols + i),
      ]);
    }
  }

  // gable walls (tsuma): fill between the hip top line and the underside of the main slopes
  const gables = [];
  const gx = halfW - dg;
  if (dg > 0) {
    const zs = [];
    const steps = 8;
    const zMax = halfD - dg;
    for (let i = 0; i <= steps; i++) zs.push(-zMax + (2 * zMax * i) / steps);
    for (const sx of [1, -1]) {
      const x = sx * (gx - 0.02);
      const pos = [], uv = [], idx = [];
      for (const z of zs) {
        const d = halfD - Math.abs(z);
        const yt = Y(x, z, d) - thick;
        const yb = Math.min(Y(x, z, dg) - thick, yt);
        pos.push(x, yt, z, x, yb, z);
        uv.push(z, yt, z, yb);
      }
      for (let k = 0; k < zs.length - 1; k++) {
        const a = k * 2, b = a + 1, c = a + 2, d = a + 3;
        if (sx < 0) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      gables.push(g);
    }
  }

  return {
    surfaces, edges, gables,
    Y, f, gx, dg,
    ridgeAt: (x) => Y(x, 0, halfD),
  };
}

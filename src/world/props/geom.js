// Geometry helpers shared by prop builders.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from './textures.js';

export { mulberry32 };

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

/** Non-indexed geometry with exactly position/normal/uv. */
export function prep(g) {
  let out = g.index ? g.toNonIndexed() : g;
  if (!out.attributes.normal) out.computeVertexNormals();
  if (!out.attributes.uv) out.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(out.attributes.position.count * 2), 2));
  for (const k of Object.keys(out.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') out.deleteAttribute(k);
  out.morphAttributes = {};
  out.clearGroups();
  return out;
}

/** Applies translation / rotation(Euler xyz, radians) / scale. Returns g. */
export function place(g, pos = [0, 0, 0], rot = [0, 0, 0], scl = [1, 1, 1]) {
  _e.set(rot[0], rot[1], rot[2]);
  _q.setFromEuler(_e);
  _m.compose(_v.set(pos[0], pos[1], pos[2]), _q, _s.set(scl[0], scl[1], scl[2]));
  g.applyMatrix4(_m);
  return g;
}

export function merge(list) {
  const ok = list.filter(Boolean).map(prep);
  if (!ok.length) return null;
  return mergeGeometries(ok, false);
}

/** Box projection UVs on a non-indexed geometry, in metres / scale.
 *  grain: axis ('x'|'y'|'z') that maps to V when visible on a face. */
export function boxUV(g, scale = 1, grain = 'y', ou = 0, ov = 0) {
  g = prep(g);
  const p = g.attributes.position.array;
  const uv = g.attributes.uv.array;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const n = new THREE.Vector3();
  const gi = { x: 0, y: 1, z: 2 }[grain];
  for (let t = 0; t < p.length / 9; t++) {
    a.fromArray(p, t * 9); b.fromArray(p, t * 9 + 3); c.fromArray(p, t * 9 + 6);
    n.subVectors(c, b).cross(_v.subVectors(a, b));
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    const d = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    const others = [0, 1, 2].filter((k) => k !== d);
    let ui, vi;
    if (others.includes(gi)) { vi = gi; ui = others[0] === gi ? others[1] : others[0]; }
    else { ui = others[0]; vi = others[1]; }
    for (let k = 0; k < 3; k++) {
      uv[(t * 3 + k) * 2] = p[t * 9 + k * 3 + ui] / scale + ou;
      uv[(t * 3 + k) * 2 + 1] = p[t * 9 + k * 3 + vi] / scale + ov;
    }
  }
  g.attributes.uv.needsUpdate = true;
  return g;
}

export function scaleUV(g, su, sv, ou = 0, ov = 0) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su + ou, uv.getY(i) * sv + ov);
  uv.needsUpdate = true;
  return g;
}

/** Maps [0,1] uv into an atlas rectangle. */
export function atlasUV(g, u0, v0, u1, v1) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  uv.needsUpdate = true;
  return g;
}

// 3D value noise (hash) for deterministic vertex jitter
function hash3(x, y, z, s) {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647 + s * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export function noise3(x, y, z, s = 0) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  let r = 0;
  for (let dz = 0; dz < 2; dz++) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const wt = (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w);
    r += wt * hash3(xi + dx, yi + dy, zi + dz, s);
  }
  return r;
}

/** Displaces vertices by noise of their position (crack-free for duplicated verts). */
export function jitter(g, amp, freq = 3, seed = 0, yScale = 1) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const nx = noise3(x * freq, y * freq, z * freq, seed) - 0.5;
    const ny = noise3(x * freq + 17, y * freq, z * freq, seed + 1) - 0.5;
    const nz = noise3(x * freq, y * freq + 31, z * freq, seed + 2) - 0.5;
    p.setXYZ(i, x + nx * amp * 2, y + ny * amp * 2 * yScale, z + nz * amp * 2);
  }
  p.needsUpdate = true;
  return g;
}

/** Irregular stone: weld, displace, smooth normals, box-project UVs. */
export function stoneify(g, amp, freq, seed, uvScale = 0.8, yScale = 1) {
  let w = g.index ? g.toNonIndexed() : g.clone();
  w.deleteAttribute('normal');
  w.deleteAttribute('uv');
  w = mergeVertices(w, 1e-4);
  jitter(w, amp, freq, seed, yScale);
  w.computeVertexNormals();
  const ni = w.toNonIndexed();
  const nrm = ni.attributes.normal.clone();
  const out = boxUV(ni, uvScale, 'y', seed * 0.137, seed * 0.291);
  out.setAttribute('normal', nrm);
  return out;
}

/**
 * Lathe with polygonal sides. profile: [[r, y], ...] from bottom to top.
 * flat: sides are flat facets (hexagonal lantern) while the profile stays smooth.
 */
export function polyLathe(profile, sides, { flat = false, phase = 0, uvScale = 1, capTop = false, capBottom = false, arc = Math.PI * 2 } = {}) {
  const pos = [], nrm = [], uv = [], idx = [];
  const P = profile.length;
  // 2D profile normals (smooth along profile)
  const pn = [];
  let len = [0];
  for (let j = 0; j < P; j++) {
    const a = profile[Math.max(0, j - 1)], b = profile[Math.min(P - 1, j + 1)];
    const dr = b[0] - a[0], dy = b[1] - a[1];
    const l = Math.hypot(dr, dy) || 1;
    pn.push([dy / l, -dr / l]); // outward (r), y
    if (j > 0) len.push(len[j - 1] + Math.hypot(profile[j][0] - profile[j - 1][0], profile[j][1] - profile[j - 1][1]));
  }
  const full = Math.abs(arc - Math.PI * 2) < 1e-6;
  const ang = (i) => phase + (i / sides) * arc;
  const avgR = profile.reduce((s, p) => s + p[0], 0) / P;
  const circ = avgR * arc;
  if (flat) {
    const apo = Math.cos(Math.PI / sides);
    for (let i = 0; i < sides; i++) {
      const a0 = ang(i), a1 = ang(i + 1), am = (a0 + a1) / 2;
      const base = pos.length / 3;
      for (let j = 0; j < P; j++) {
        const [r, y] = profile[j];
        const [nr, ny] = pn[j];
        for (const [k, a] of [[0, a0], [1, a1]]) {
          pos.push(r * Math.cos(a), y, r * Math.sin(a));
          // flat facet normal: facet direction am; normal radial component scaled by apothem
          const fx = Math.cos(am), fz = Math.sin(am);
          const l = Math.hypot(nr, ny * apo) || 1;
          nrm.push((nr / l) * fx, (ny * apo) / l, (nr / l) * fz);
          const side = 2 * r * Math.sin(Math.PI / sides);
          uv.push(((i + k) * side) / uvScale, len[j] / uvScale);
        }
      }
      for (let j = 0; j < P - 1; j++) {
        const a = base + j * 2, b = a + 1, c = a + 2, d = a + 3;
        idx.push(a, c, b, b, c, d);
      }
    }
  } else {
    const cols = full ? sides + 1 : sides + 1;
    for (let i = 0; i < cols; i++) {
      const a = ang(i);
      for (let j = 0; j < P; j++) {
        const [r, y] = profile[j];
        const [nr, ny] = pn[j];
        pos.push(r * Math.cos(a), y, r * Math.sin(a));
        nrm.push(nr * Math.cos(a), ny, nr * Math.sin(a));
        uv.push(((i / sides) * circ) / uvScale, len[j] / uvScale);
      }
    }
    for (let i = 0; i < sides; i++) for (let j = 0; j < P - 1; j++) {
      const a = i * P + j, b = (i + 1) * P + j, c = a + 1, d = b + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const cap = (j, up) => {
    const [r, y] = profile[j];
    if (r < 1e-4) return;
    const base = pos.length / 3;
    pos.push(0, y, 0); nrm.push(0, up ? 1 : -1, 0); uv.push(0.5, 0.5);
    for (let i = 0; i <= sides; i++) {
      const a = ang(i);
      pos.push(r * Math.cos(a), y, r * Math.sin(a));
      nrm.push(0, up ? 1 : -1, 0);
      uv.push((r * Math.cos(a)) / uvScale, (r * Math.sin(a)) / uvScale);
    }
    for (let i = 0; i < sides; i++) {
      if (up) idx.push(base, base + 2 + i, base + 1 + i);
      else idx.push(base, base + 1 + i, base + 2 + i);
    }
  };
  if (capBottom) cap(0, false);
  if (capTop) cap(P - 1, true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/**
 * Sweeps a closed polygonal section along a polyline (roughly horizontal paths).
 * section: [[up, side], ...] counter-clockwise when looking along the path.
 * UV: u = section perimeter, v = path length (wood grain follows the beam).
 */
export function sweep(path, section, { uvScale = 1, caps = true, up = new THREE.Vector3(0, 1, 0) } = {}) {
  const N = path.length, S = section.length;
  const frames = [];
  const T = new THREE.Vector3(), B = new THREE.Vector3(), Nn = new THREE.Vector3();
  let along = [0];
  for (let i = 0; i < N; i++) {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(N - 1, i + 1)];
    T.subVectors(b, a).normalize();
    const upv = Math.abs(T.dot(up)) > 0.95 ? new THREE.Vector3(1, 0, 0) : up;
    B.crossVectors(T, upv).normalize();
    Nn.crossVectors(B, T).normalize();
    frames.push([T.clone(), Nn.clone(), B.clone()]);
    if (i > 0) along.push(along[i - 1] + path[i].distanceTo(path[i - 1]));
  }
  const per = [0];
  for (let k = 1; k <= S; k++) {
    const p0 = section[k - 1], p1 = section[k % S];
    per.push(per[k - 1] + Math.hypot(p1[0] - p0[0], p1[1] - p0[1]));
  }
  const pos = [], uv = [], idx = [];
  const pt = (i, s) => {
    const [, Nv, Bv] = frames[i];
    const [a, b] = section[s % S];
    return new THREE.Vector3().copy(path[i]).addScaledVector(Nv, a).addScaledVector(Bv, b);
  };
  for (let k = 0; k < S; k++) {
    const base = pos.length / 3;
    for (let i = 0; i < N; i++) {
      for (const kk of [k, k + 1]) {
        const p = pt(i, kk);
        pos.push(p.x, p.y, p.z);
        uv.push(per[kk] / uvScale, along[i] / uvScale);
      }
    }
    // orientation check against the outward direction
    const p0 = pt(0, k), p1 = pt(0, k + 1), p2 = pt(Math.min(1, N - 1), k);
    const fn = new THREE.Vector3().subVectors(p1, p0).cross(new THREE.Vector3().subVectors(p2, p0));
    const mid = new THREE.Vector3().addVectors(p0, p1).multiplyScalar(0.5).sub(path[0]);
    const flip = fn.dot(mid) < 0;
    for (let i = 0; i < N - 1; i++) {
      const a = base + i * 2, b = a + 1, c = a + 2, d = a + 3;
      if (!flip) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
    }
  }
  if (caps) {
    for (const [i, sign] of [[0, -1], [N - 1, 1]]) {
      const base = pos.length / 3;
      const c = path[i];
      pos.push(c.x, c.y, c.z); uv.push(0, 0);
      for (let k = 0; k < S; k++) {
        const p = pt(i, k);
        pos.push(p.x, p.y, p.z); uv.push(section[k][1] / uvScale, section[k][0] / uvScale);
      }
      const p0 = pt(i, 0), p1 = pt(i, 1);
      const fn = new THREE.Vector3().subVectors(p0, c).cross(new THREE.Vector3().subVectors(p1, c));
      const flip = fn.dot(frames[i][0]) * sign < 0;
      for (let k = 0; k < S; k++) {
        const a = base + 1 + k, b = base + 1 + ((k + 1) % S);
        if (!flip) idx.push(base, a, b); else idx.push(base, b, a);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Rectangular section with chamfered corners, [up, side] CCW. */
export function chamferSection(h, d, c) {
  const a = h / 2, b = d / 2;
  return [
    [-a + c, b], [a - c, b], [a, b - c], [a, -b + c], [a - c, -b], [-a + c, -b], [-a, -b + c], [-a, b - c],
  ];
}

/** Straight chamfered beam along X centred on origin. */
export function beam(len, h, d, c = 0.015, uvScale = 1) {
  return sweep([new THREE.Vector3(-len / 2, 0, 0), new THREE.Vector3(len / 2, 0, 0)], chamferSection(h, d, c), { uvScale });
}

/** Simple box with metric box-projected UVs; grain axis to V. */
export function box(w, h, d, grain = 'y', uvScale = 1) {
  return boxUV(new THREE.BoxGeometry(w, h, d), uvScale, grain);
}

/** Tube with varying radius along a curve. U along the length (metres/uvScale). */
export function tube(curve, segs, radial, radiusFn, { uvScale = 1, uAlong = true } = {}) {
  const frames = curve.computeFrenetFrames(segs, false);
  const pos = [], nrm = [], uv = [], idx = [];
  let length = 0, prev = curve.getPointAt(0);
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const p = curve.getPointAt(t);
    length += p.distanceTo(prev); prev = p;
    const r = radiusFn(t);
    const N = frames.normals[i], B = frames.binormals[i];
    for (let k = 0; k <= radial; k++) {
      const a = (k / radial) * Math.PI * 2;
      const nx = Math.cos(a) * N.x + Math.sin(a) * B.x;
      const ny = Math.cos(a) * N.y + Math.sin(a) * B.y;
      const nz = Math.cos(a) * N.z + Math.sin(a) * B.z;
      pos.push(p.x + nx * r, p.y + ny * r, p.z + nz * r);
      nrm.push(nx, ny, nz);
      if (uAlong) uv.push(length / uvScale, k / radial);
      else uv.push(k / radial, length / uvScale);
    }
  }
  for (let i = 0; i < segs; i++) for (let k = 0; k < radial; k++) {
    const a = i * (radial + 1) + k, b = a + radial + 1;
    idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** Bent paper strip (ofuda / shide segment) hanging down -Y from origin, in XY plane facing +Z. */
export function strip(w, h, segs = 2, bend = 0.02, uvRect = [0, 0, 1, 1]) {
  const g = new THREE.PlaneGeometry(w, h, 1, segs);
  g.translate(0, -h / 2, 0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    p.setZ(i, Math.sin((-y / h) * Math.PI) * bend + (-y / h) * bend * 0.5);
  }
  g.computeVertexNormals();
  atlasUV(g, ...uvRect);
  return g;
}

/** Builds a Group of meshes from { materialKey: [geometries] }. */
export function assemble(parts, mats, { cast = true, receive = true } = {}) {
  const group = new THREE.Group();
  let tris = 0, calls = 0;
  for (const [key, list] of Object.entries(parts)) {
    if (!list || !list.length) continue;
    const mat = typeof key === 'string' && mats[key] ? mats[key] : null;
    const g = merge(list);
    if (!g) continue;
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = key;
    mesh.castShadow = cast; mesh.receiveShadow = receive;
    group.add(mesh);
    tris += g.attributes.position.count / 3;
    calls++;
  }
  group.userData.triangles = tris;
  group.userData.drawCalls = calls;
  return group;
}

export function countTriangles(obj) {
  let tris = 0, calls = 0;
  obj.traverse((o) => {
    if (o.isMesh) {
      const g = o.geometry;
      tris += g.index ? g.index.count / 3 : g.attributes.position.count / 3;
      calls++;
    }
  });
  return { tris, calls };
}

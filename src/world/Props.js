// LISIÈRE — procedural props for the satoyama village / cedar forest edge.
// All builders return { group, colliders: [{x,z,r}], anchors: {...} }.
// Units: metres, Y up, origin on the ground, front = +Z. Bases are sunk ~10 cm.
import * as THREE from 'three';
import { createPropMaterials as _createLib, graniteWithMoss } from './props/materials.js';
import {
  mulberry32, place, boxUV, scaleUV, atlasUV, jitter, stoneify, polyLathe, sweep, chamferSection,
  beam, box, tube, strip, assemble, countTriangles,
} from './props/geom.js';
import { buildRoof } from './props/roof.js';

const PI = Math.PI;
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

export function createPropMaterials() {
  return _createLib();
}
export { countTriangles };

function anchor(name, x, y, z, parent) {
  const o = new THREE.Object3D();
  o.name = name;
  o.position.set(x, y, z);
  parent.add(o);
  return o;
}

function finish(group, name) {
  group.name = name;
  const { tris, calls } = countTriangles(group);
  group.userData.triangles = tris;
  group.userData.drawCalls = calls;
  return group;
}

/** vertical chamfered post from (x,y0,z) of height h. */
function post(x, y0, z, h, w, d = w, c = 0.012, uvScale = 1, segs = 1) {
  const pts = [];
  for (let i = 0; i <= segs; i++) pts.push(V3(x, y0 + (h * i) / segs, z));
  return sweep(pts, chamferSection(w, d, c), { uvScale });
}

/** zig-zag shide paper hanging from origin (in XY plane). */
function shide(w = 0.045, h = 0.06, n = 4, rnd = Math.random) {
  const parts = [];
  for (let k = 0; k < n; k++) {
    const g = new THREE.PlaneGeometry(w, h);
    const x = (k % 2 === 0 ? 0 : w * 0.55) - w * 0.25;
    place(g, [x, -h * (k + 0.5) * 0.92, k * 0.004 + (rnd() - 0.5) * 0.01], [(rnd() - 0.5) * 0.3, (rnd() - 0.5) * 0.4, 0]);
    atlasUV(g, 0.05 + k * 0.1, 0.05, 0.13 + k * 0.1, 0.2);
    parts.push(g);
  }
  return parts;
}

/** sagging rope between two points (catenary-ish), radius varies with t. */
function hangingRope(A, B, sag, segs, radial, rFn, uvScale = 0.25) {
  const pts = [];
  const n = 8;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push(new THREE.Vector3().lerpVectors(A, B, t).add(V3(0, -sag * 4 * t * (1 - t), 0)));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return { geo: tube(curve, segs, radial, rFn, { uvScale }), curve };
}

// ===========================================================================
// TŌRŌ (Kasuga style stone lantern)
// ===========================================================================
export function buildToro(seed = 1) {
  const lib = createPropMaterials();
  const rnd = mulberry32(seed * 7919 + 13);
  const stone = [], paper = [], rope = [], glow = [];
  const J = (g, a = 0.006) => jitter(g, a, 7, seed);

  // kiso (hexagonal base with stepped koza)
  stone.push(J(polyLathe([[0.38, -0.1], [0.38, 0.06], [0.36, 0.1], [0.33, 0.115], [0.33, 0.15], [0.29, 0.18],
    [0.22, 0.215], [0.16, 0.245], [0.13, 0.27]], 6, { flat: true, capTop: true, uvScale: 0.6 })));
  // sao (round shaft with fushi nodes)
  stone.push(J(polyLathe([[0.125, 0.25], [0.115, 0.32], [0.112, 0.58], [0.128, 0.6], [0.128, 0.64], [0.112, 0.66],
    [0.112, 0.7], [0.124, 0.715], [0.112, 0.73], [0.105, 0.98], [0.12, 1.02], [0.13, 1.05]], 12, { uvScale: 0.6 }), 0.004));
  // chūdai (platform, lotus underside)
  stone.push(J(polyLathe([[0.12, 1.035], [0.17, 1.05], [0.235, 1.085], [0.285, 1.125], [0.31, 1.16], [0.315, 1.2],
    [0.315, 1.235], [0.29, 1.255], [0.255, 1.265], [0.25, 1.275]], 6, { flat: true, capTop: true, uvScale: 0.6 })));
  // hibukuro (firebox)
  const yb = 1.275, yt = 1.63, Rh = 0.22, ap = Rh * Math.cos(PI / 6);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * PI * 2;
    const g = box(0.06, yt - yb, 0.06, 'y', 0.6);
    place(g, [Rh * 0.97 * Math.cos(a), (yb + yt) / 2, Rh * 0.97 * Math.sin(a)], [0, PI / 2 - a, 0]);
    stone.push(J(g, 0.003));
  }
  for (let k = 0; k < 6; k++) {
    const am = PI / 6 + (k / 6) * PI * 2;
    const big = k === 1 || k === 4; // +Z and -Z faces
    const sill = big ? 0.06 : 0.13, lint = big ? 0.055 : 0.075;
    const rot = [0, PI / 2 - am, 0];
    const w = Rh * 0.98;
    const gs = box(w, sill, 0.045, 'x', 0.6);
    place(gs, [ap * Math.cos(am), yb + sill / 2, ap * Math.sin(am)], rot);
    const gl = box(w, lint, 0.045, 'x', 0.6);
    place(gl, [ap * Math.cos(am), yt - lint / 2, ap * Math.sin(am)], rot);
    stone.push(J(gs, 0.003), J(gl, 0.003));
    // glowing paper pane recessed in the window
    const hOpen = yt - lint - (yb + sill);
    const q = new THREE.PlaneGeometry(w * 0.86, hOpen * 1.02);
    place(q, [(ap - 0.012) * Math.cos(am), yb + sill + hOpen / 2, (ap - 0.012) * Math.sin(am)], rot);
    glow.push(q);
  }
  // roof plate
  stone.push(J(polyLathe([[Rh + 0.025, yt - 0.005], [Rh + 0.03, yt + 0.02], [Rh + 0.02, 1.68]], 6, { flat: true, capTop: true, uvScale: 0.6 })));

  // kasa (hexagonal roof with concave faces, hip ridges and warabide curls)
  {
    const Rk = 0.5, yE = 1.70, yTop = 1.9, thE = 0.05, s0 = 0.13;
    const per = 4;
    const rings = [s0, 0.32, 0.52, 0.7, 0.85, 0.95, 1.0];
    const rhex = (m) => (Rk * Math.cos(PI / 6)) / Math.cos(m - PI / 6); // m in [0, PI/3]
    const corner = (m) => Math.abs(m - PI / 6) / (PI / 6);
    const up = (s, m) => 0.06 * Math.pow(corner(m), 5) * Math.pow(s, 5);
    const topY = (s, m) => yE + (yTop - yE) * Math.pow(1 - s, 1.6) + up(s, m);
    const botY = (s, m) => yE - thE + 0.04 * (1 - s) + up(s, m);
    const yaw = (rnd() - 0.5) * 0.06;
    for (let k = 0; k < 6; k++) {
      const pos = [], idx = [];
      const posB = [], idxB = [];
      for (let j = 0; j < rings.length; j++) {
        for (let i = 0; i <= per; i++) {
          const m = (i / per) * (PI / 3);
          const a = (k * PI) / 3 + m + yaw;
          const s = rings[j];
          const r = rhex(m) * s;
          pos.push(r * Math.cos(a), topY(s, m), r * Math.sin(a));
          posB.push(r * Math.cos(a), botY(Math.max(s, 0.3), m), r * Math.sin(a));
        }
      }
      const C = per + 1;
      for (let j = 0; j < rings.length - 1; j++) for (let i = 0; i < per; i++) {
        const a = j * C + i, b = a + 1, c = a + C, d = c + 1;
        idx.push(a, b, c, b, d, c);
        idxB.push(a, c, b, b, c, d);
      }
      const gt = new THREE.BufferGeometry();
      gt.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      gt.setIndex(idx); gt.computeVertexNormals();
      const gb = new THREE.BufferGeometry();
      gb.setAttribute('position', new THREE.Float32BufferAttribute(posB, 3));
      gb.setIndex(idxB); gb.computeVertexNormals();
      // fix orientation (top must face up)
      for (const [g, wantUp] of [[gt, true], [gb, false]]) {
        const n = g.attributes.normal; let sy = 0;
        for (let i = 0; i < n.count; i++) sy += n.getY(i);
        if ((sy > 0) !== wantUp) {
          const ix = g.index.array;
          for (let t = 0; t < ix.length; t += 3) { const tmp = ix[t + 1]; ix[t + 1] = ix[t + 2]; ix[t + 2] = tmp; }
          g.computeVertexNormals();
        }
      }
      // eave rim strip
      const rim = [], rimIdx = [];
      const jr = rings.length - 1;
      for (let i = 0; i <= per; i++) {
        const o = (jr * C + i) * 3;
        rim.push(pos[o], pos[o + 1], pos[o + 2], posB[o], posB[o + 1], posB[o + 2]);
      }
      for (let i = 0; i < per; i++) { const a = i * 2; rimIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      const gr = new THREE.BufferGeometry();
      gr.setAttribute('position', new THREE.Float32BufferAttribute(rim, 3));
      gr.setIndex(rimIdx); gr.computeVertexNormals();
      for (const g of [gt, gb, gr]) stone.push(J(boxUV(g, 0.6), 0.004));
      // hip ridge + warabide curl at the corner k
      const a = (k * PI) / 3 + yaw;
      const ca = Math.cos(a), sa = Math.sin(a);
      const P = (s, dy = 0, dr = 0) => {
        const r = Rk * s + dr;
        return V3(r * ca, topY(s, 0) + dy, r * sa);
      };
      const curve = new THREE.CatmullRomCurve3([
        P(0.2, 0.0), P(0.55, 0.012), P(0.88, 0.016), P(1.0, 0.04, 0.015), P(1.0, 0.075, -0.005),
        P(0.95, 0.07, 0), P(0.955, 0.045, 0),
      ]);
      const tg = tube(curve, 12, 4, (t) => (0.013 + 0.02 * Math.pow(t, 1.2)) * (1 - 0.8 * Math.max(0, (t - 0.86) / 0.14) ** 2), { uvScale: 0.6 });
      stone.push(J(tg, 0.002));
    }
    // small cap over the apex
    stone.push(polyLathe([[Rk * s0 * 1.02, topY(s0, PI / 6) - 0.01], [Rk * s0 * 0.9, topY(s0, PI / 6) + 0.02], [0.0, topY(s0, PI / 6) + 0.03]], 6, { flat: true, uvScale: 0.6 }));
  }
  // ukebana + hōju
  stone.push(J(polyLathe([[0.06, 1.85], [0.095, 1.88], [0.11, 1.915], [0.1, 1.945], [0.07, 1.955], [0.05, 1.96],
    [0.075, 1.99], [0.09, 2.03], [0.085, 2.07], [0.06, 2.11], [0.03, 2.14], [0.0, 2.165]], 10, { uvScale: 0.6 }), 0.003));

  // paper ofuda tied to the shaft with straw cord
  {
    const yR = 0.86;
    const ring = new THREE.CatmullRomCurve3(Array.from({ length: 12 }, (_, i) => {
      const a = (i / 12) * PI * 2;
      return V3(0.118 * Math.cos(a), yR + Math.sin(a * 3) * 0.004, 0.118 * Math.sin(a));
    }), true);
    rope.push(tube(ring, 14, 4, () => 0.011, { uvScale: 0.15 }));
    // knot + dangling tail at the front
    const tail = new THREE.CatmullRomCurve3([V3(0.03, yR, 0.12), V3(0.05, yR - 0.08, 0.135), V3(0.04, yR - 0.17, 0.14)]);
    rope.push(tube(tail, 5, 4, () => 0.009, { uvScale: 0.15 }));
    const n = 2 + Math.floor(rnd() * 2);
    for (let i = 0; i < n; i++) {
      const a = PI / 2 + (i - (n - 1) / 2) * 0.75 + (rnd() - 0.5) * 0.2;
      const k = Math.floor(rnd() * 8);
      const g = strip(0.065, 0.24, 3, 0.012, [k / 8 + 0.005, 0.505, (k + 1) / 8 - 0.005, 0.995]);
      place(g, [0.124 * Math.cos(a), yR + 0.015, 0.124 * Math.sin(a)], [(rnd() - 0.5) * 0.12, PI / 2 - a, (rnd() - 0.5) * 0.1]);
      paper.push(g);
    }
    const sh = shide(0.04, 0.05, 4, rnd);
    for (const g of sh) { place(g, [-0.06, yR - 0.01, 0.112], [0, -0.45, 0]); paper.push(g); }
  }

  const glowMat = lib.glow.clone();
  glowMat.name = 'toroGlow';
  const mats = { stone: graniteWithMoss(0.45 + rnd() * 0.55), paper: lib.ofuda, rope: lib.rope, glow: glowMat };
  const group = assemble({ stone, paper, rope, glow }, mats);
  const glowMesh = group.getObjectByName('glow');
  glowMesh.castShadow = false;
  // slight lean (settled ground)
  group.rotation.set((rnd() - 0.5) * 0.025, rnd() * 0.0, (rnd() - 0.5) * 0.025);
  const root = new THREE.Group();
  root.add(group);
  const flame = anchor('flame', 0, (yb + yt) / 2, 0, group);
  return { group: finish(root, 'toro'), colliders: [{ x: 0, z: 0, r: 0.42 }], anchors: { flame, windowGlow: glowMesh } };
}

// ===========================================================================
// TORII (myōjin)
// ===========================================================================
export function buildTorii(scale = 1) {
  const lib = createPropMaterials();
  const red = [], black = [], stone = [], plaque = [];
  const px = 1.85, lean = 0.026;
  const yPillarTop = 4.4, yNuki = 3.3;
  const sori = (x) => 0.3 * Math.pow(Math.max(0, (Math.abs(x) - 0.8) / 2.2), 2.2) + 0.015 * (x * x) / 9;

  for (const s of [-1, 1]) {
    // pillar (slight taper + inward lean = uchikorobi)
    const p = polyLathe([[0.24, -0.1], [0.235, 1.0], [0.225, 2.5], [0.212, yPillarTop]], 16, { uvScale: 1.2 });
    place(p, [0, 0, 0], [0, 0, s * lean]);
    place(p, [s * px, 0, 0]);
    red.push(p);
    // daiwa (ring at pillar top)
    const topX = s * px - s * Math.sin(lean) * 4.3;
    const d = polyLathe([[0.25, 4.2], [0.262, 4.23], [0.262, 4.37], [0.25, 4.4]], 16, { uvScale: 1 });
    place(d, [0, 0, 0], [0, 0, s * lean * 0.3]);
    place(d, [topX, 0, 0]);
    black.push(d);
    // kamebara stone base
    stone.push(jitter(polyLathe([[0.46, -0.1], [0.46, 0.05], [0.43, 0.15], [0.37, 0.25], [0.3, 0.31], [0.255, 0.335], [0.24, 0.34]], 12, { uvScale: 0.8, capTop: true }), 0.012, 3, 5 + s));
    place(stone[stone.length - 1], [s * px, 0, 0]);
    // black nemaki collar above the stone
    const nm = polyLathe([[0.25, 0.3], [0.255, 0.33], [0.255, 0.46], [0.245, 0.48]], 16, { uvScale: 1 });
    place(nm, [s * px, 0, 0]);
    black.push(nm);
    // kusabi wedges at nuki
    const xn = s * px - s * Math.sin(lean) * yNuki + s * 0.27;
    red.push(place(box(0.07, 0.2, 0.17, 'y', 1), [xn, yNuki, 0]));
  }
  // nuki (tie beam passing through)
  red.push(place(beam(5.0, 0.26, 0.15, 0.02, 1.2), [0, yNuki, 0]));
  // shimaki + kasagi (curved, upturned ends)
  const mk = (halfL, y0, sect, n = 14) => {
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const x = -halfL + (2 * halfL * i) / n;
      pts.push(V3(x, y0 + sori(x), 0));
    }
    return sweep(pts, sect, { uvScale: 1.2 });
  };
  red.push(mk(2.75, 4.52, chamferSection(0.26, 0.3, 0.02)));
  red.push(mk(3.0, 4.75, chamferSection(0.22, 0.36, 0.02)));
  // black top (uwa-kasagi): slightly wider, gently peaked top face
  black.push(mk(3.08, 4.9, [[-0.08, 0.215], [0.05, 0.215], [0.085, 0.12], [0.095, 0], [0.085, -0.12], [0.05, -0.215], [-0.08, -0.215]]));
  // gakuzuka (central strut)
  red.push(place(post(0, yNuki + 0.12, 0, 4.4 - yNuki - 0.1, 0.2, 0.15, 0.015), [0, 0, 0]));
  // gaku (tablet with kanji) leaning forward
  {
    const yc = 3.9, W = 0.56, H = 0.74, tilt = -0.12;
    const g = new THREE.PlaneGeometry(W - 0.08, H - 0.08);
    atlasUV(g, 0.5 + 0.02, 0.02, 0.98, 0.48);
    place(g, [0, 0, 0.045]);
    const fr = [
      place(beam(W, 0.06, 0.07, 0.01), [0, H / 2 - 0.03, 0.02]),
      place(beam(W, 0.06, 0.07, 0.01), [0, -H / 2 + 0.03, 0.02]),
      place(beam(H - 0.08, 0.06, 0.07, 0.01), [W / 2 - 0.03, 0, 0.02], [0, 0, PI / 2]),
      place(beam(H - 0.08, 0.06, 0.07, 0.01), [-W / 2 + 0.03, 0, 0.02], [0, 0, PI / 2]),
      place(box(W - 0.06, H - 0.06, 0.03, 'y'), [0, 0, 0.02]),
    ];
    for (const f of [g, ...fr]) place(f, [0, 0, 0], [tilt, 0, 0]);
    for (const f of [g, ...fr]) place(f, [0, yc, 0.075]);
    plaque.push(g);
    black.push(...fr);
  }
  const all = { red, black, stone, plaque };
  if (scale !== 1) for (const list of Object.values(all)) for (const g of list) g.scale(scale, scale, scale);
  const group = assemble(all, { red: lib.lacquer, black: lib.lacquerBlack, stone: lib.granite, plaque: lib.ofuda });
  const center = anchor('center', 0, 0, 0, group);
  const r = 0.45 * scale;
  return {
    group: finish(group, 'torii'),
    colliders: [{ x: -px * scale, z: 0, r }, { x: px * scale, z: 0, r }],
    anchors: { center },
  };
}

// ===========================================================================
// SHRINE (small honden)
// ===========================================================================
export function buildShrine(opts = {}) {
  const lib = createPropMaterials();
  const rnd = mulberry32(4242);
  const wood = [], stone = [], roof = [], rope = [], paper = [], bronze = [];
  const yP = 0.3; // stone platform top
  const pz0 = -2.05, pz1 = 1.9, px1 = 1.85;

  // --- kidan: stone platform (kerb blocks + fill) and steps
  {
    const fill = new THREE.BoxGeometry(2 * px1 - 0.3, 0.38, pz1 - pz0 - 0.3, 3, 1, 3);
    place(fill, [0, yP - 0.21, (pz0 + pz1) / 2]);
    stone.push(stoneify(fill, 0.01, 1.5, 3, 0.9));
    let seedK = 10;
    const kerb = (x0, z0, x1, z1) => {
      const L = Math.hypot(x1 - x0, z1 - z0);
      const n = Math.max(1, Math.round(L / 0.9));
      for (let i = 0; i < n; i++) {
        const t0 = i / n, t1 = (i + 1) / n;
        const cx = x0 + (x1 - x0) * (t0 + t1) / 2, cz = z0 + (z1 - z0) * (t0 + t1) / 2;
        const g = new THREE.BoxGeometry(L / n - 0.02, 0.42, 0.3, 2, 1, 1);
        const ang = Math.atan2(z1 - z0, x1 - x0);
        place(g, [cx, yP - 0.2 + (rnd() - 0.5) * 0.02, cz], [0, -ang, 0]);
        stone.push(stoneify(g, 0.018, 3, seedK++, 0.8));
      }
    };
    kerb(-px1 + 0.15, pz1 - 0.15, px1 - 0.15, pz1 - 0.15);
    kerb(-px1 + 0.15, pz0 + 0.15, px1 - 0.15, pz0 + 0.15);
    kerb(-px1 + 0.15, pz0 + 0.45, -px1 + 0.15, pz1 - 0.45);
    kerb(px1 - 0.15, pz0 + 0.45, px1 - 0.15, pz1 - 0.45);
    // front stone steps (two risers)
    for (let s = 0; s < 2; s++) {
      const top = yP - 0.1 * (s + 1);
      const z = pz1 + 0.2 + s * 0.4;
      const parts = 2;
      for (let k = 0; k < parts; k++) {
        const w = 1.6 / parts;
        const g = new THREE.BoxGeometry(w - 0.03, top + 0.1, 0.4, 2, 1, 1);
        place(g, [-0.8 + w * (k + 0.5), (top - 0.1) / 2, z], [0, (rnd() - 0.5) * 0.04, 0]);
        stone.push(stoneify(g, 0.015, 3, 40 + s * 3 + k, 0.8));
      }
    }
  }

  // --- honden body
  const bx = 0.95, bz0 = -1.45, bz1 = 0.15; // walls
  const yF = 0.88; // floor level
  const yE = 2.32; // top of wall / eave beam
  const vx = 1.25, vz1 = 0.6; // veranda extents
  {
    // foundation stones + stilts under the floor
    const stilts = [];
    for (const x of [-bx, 0, bx]) for (const z of [bz0, (bz0 + bz1) / 2, bz1]) stilts.push([x, z]);
    for (const x of [-vx + 0.05, vx - 0.05]) for (const z of [vz1 - 0.05, bz0 + 0.3]) stilts.push([x, z]);
    stilts.push([-0.55, vz1 - 0.05], [0.55, vz1 - 0.05]);
    let sk = 60;
    for (const [x, z] of stilts) {
      const st = new THREE.CylinderGeometry(0.13, 0.15, 0.1, 7);
      place(st, [x, yP + 0.03, z]);
      stone.push(stoneify(st, 0.01, 5, sk++, 0.6));
      wood.push(post(x, yP + 0.06, z, yF - yP - 0.06, 0.12, 0.12, 0.012));
    }
    // main pillars (corners + front middle)
    for (const [x, z] of [[-bx, bz0], [bx, bz0], [-bx, bz1], [bx, bz1], [-bx, (bz0 + bz1) / 2], [bx, (bz0 + bz1) / 2]]) {
      wood.push(post(x, yF, z, yE - yF + 0.05, 0.14, 0.14, 0.015));
    }
    // sills and head beams
    const ring = (y, h, d) => {
      wood.push(place(beam(2 * bx + 0.14, h, d, 0.012), [0, y, bz1]));
      wood.push(place(beam(2 * bx + 0.14, h, d, 0.012), [0, y, bz0]));
      wood.push(place(beam(bz1 - bz0, h, d, 0.012), [bx, y, (bz0 + bz1) / 2], [0, PI / 2, 0]));
      wood.push(place(beam(bz1 - bz0, h, d, 0.012), [-bx, y, (bz0 + bz1) / 2], [0, PI / 2, 0]));
    };
    ring(yF + 0.05, 0.1, 0.16);
    ring(yE - 0.06, 0.14, 0.17);
    ring(yE - 0.5, 0.08, 0.15);
    // floor slab + veranda boards
    wood.push(place(box(2 * bx, 0.06, bz1 - bz0, 'x', 1), [0, yF - 0.03, (bz0 + bz1) / 2]));
    const nB = 7;
    for (let i = 0; i < nB; i++) {
      const z = bz1 + 0.04 + ((vz1 - bz1 - 0.04) * (i + 0.5)) / nB;
      wood.push(place(box(2 * vx, 0.04, (vz1 - bz1) / nB - 0.008, 'x', 1), [0, yF - 0.02 + (rnd() - 0.5) * 0.006, z]));
    }
    for (const s of [-1, 1]) {
      wood.push(place(box(vx - bx - 0.07, 0.04, bz1 - bz0 - 0.6, 'z', 1), [s * (bx + (vx - bx) / 2 + 0.035), yF - 0.02, (bz0 + 0.3 + bz1) / 2]));
    }
    // plank walls (sides + back), vertical boards with battens
    const wallH = yE - yF - 0.12;
    const boards = (x0, z0, x1, z1, outward) => {
      const L = Math.hypot(x1 - x0, z1 - z0);
      const n = Math.round(L / 0.22);
      const ang = Math.atan2(z1 - z0, x1 - x0);
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        const g = box(L / n - 0.006, wallH, 0.025, 'y', 1);
        place(g, [x0 + (x1 - x0) * t, yF + 0.1 + wallH / 2, z0 + (z1 - z0) * t], [0, -ang, 0]);
        wood.push(g);
      }
      const bt = beam(L, 0.06, 0.03, 0.006);
      place(bt, [(x0 + x1) / 2 + outward[0] * 0.025, yF + 0.1 + wallH * 0.62, (z0 + z1) / 2 + outward[1] * 0.025], [0, -ang, 0]);
      wood.push(bt);
    };
    boards(-bx, bz0, bx, bz0, [0, -1]);
    boards(-bx, bz0, -bx, bz1, [-1, 0]);
    boards(bx, bz0, bx, bz1, [1, 0]);
    // front: two lattice doors between the corner pillars (one slightly ajar)
    const dW = bx - 0.07, dH = wallH - 0.02;
    for (const s of [-1, 1]) {
      const cx = s * (dW / 2 + 0.005);
      const parts = [];
      parts.push(place(beam(dW, 0.06, 0.04, 0.006), [0, dH / 2 - 0.03, 0]));
      parts.push(place(beam(dW, 0.08, 0.04, 0.006), [0, -dH / 2 + 0.04, 0]));
      parts.push(place(beam(dH, 0.06, 0.04, 0.006), [dW / 2 - 0.03, 0, 0], [0, 0, PI / 2]));
      parts.push(place(beam(dH, 0.06, 0.04, 0.006), [-dW / 2 + 0.03, 0, 0], [0, 0, PI / 2]));
      for (let k = 1; k < 5; k++) parts.push(place(box(0.025, dH - 0.1, 0.025, 'y'), [-dW / 2 + (dW * k) / 5, 0, 0]));
      for (let k = 1; k < 7; k++) parts.push(place(box(dW - 0.08, 0.025, 0.02, 'x'), [0, -dH / 2 + (dH * k) / 7, 0]));
      // lower solid panel + dark back board
      parts.push(place(box(dW - 0.08, dH * 0.28, 0.02, 'x'), [0, -dH / 2 + dH * 0.16, 0]));
      const ajar = s > 0 ? 0.0 : 0.0;
      for (const p of parts) place(p, [cx, yF + 0.1 + dH / 2, bz1 + 0.02], [0, ajar, 0]);
      wood.push(...parts);
    }
    // back board behind doors (dark interior)
    wood.push(place(box(2 * bx - 0.1, wallH, 0.02, 'x'), [0, yF + 0.1 + wallH / 2, bz1 - 0.15]));
    // balustrade (kōran) on the sides of the veranda + front corners
    const rail = (x0, z0, x1, z1) => {
      const L = Math.hypot(x1 - x0, z1 - z0), ang = Math.atan2(z1 - z0, x1 - x0);
      for (const [y, h] of [[yF + 0.5, 0.05], [yF + 0.25, 0.035]]) {
        wood.push(place(beam(L, h, 0.05, 0.008), [(x0 + x1) / 2, y, (z0 + z1) / 2], [0, -ang, 0]));
      }
    };
    for (const s of [-1, 1]) {
      rail(s * (vx - 0.03), bz0 + 0.3, s * (vx - 0.03), vz1 - 0.03);
      rail(s * (vx - 0.03), vz1 - 0.03, s * 0.5, vz1 - 0.03);
      wood.push(post(s * (vx - 0.03), yF, vz1 - 0.03, 0.56, 0.06, 0.06, 0.008));
      wood.push(post(s * (vx - 0.03), yF, bz0 + 0.3, 0.56, 0.06, 0.06, 0.008));
      wood.push(post(s * 0.5, yF, vz1 - 0.03, 0.62, 0.07, 0.07, 0.008));
      // giboshi caps on the stair posts
      const gb = polyLathe([[0.04, 0], [0.045, 0.03], [0.035, 0.07], [0.0, 0.11]], 8, { uvScale: 0.5 });
      bronze.push(place(gb, [s * 0.5, yF + 0.62, vz1 - 0.03]));
    }
    // kizahashi: wooden stairs from the platform to the veranda
    const nS = 4, run = 0.17, z0s = vz1;
    const rise = (yF - yP) / (nS + 1);
    for (let i = 0; i < nS; i++) {
      const y = yF - rise * (i + 1);
      wood.push(place(box(0.95, 0.04, run + 0.03, 'x', 1), [0, y - 0.02, z0s + run * (i + 0.5)]));
    }
    const sl = Math.hypot(run * nS + 0.1, yF - yP);
    for (const s of [-1, 1]) {
      const g = beam(sl, 0.16, 0.05, 0.008);
      place(g, [0, 0, 0], [0, -PI / 2, -Math.atan2(yF - yP, run * nS + 0.1)]);
      place(g, [s * 0.5, (yF + yP) / 2 - 0.04, z0s + (run * nS + 0.1) / 2]);
      wood.push(g);
    }
    // front kōhai pillars carrying the eave, shimenawa and bell
    for (const s of [-1, 1]) {
      const st = new THREE.CylinderGeometry(0.15, 0.17, 0.12, 8);
      place(st, [s * 0.95, yP + 0.03, 1.22]);
      stone.push(stoneify(st, 0.01, 5, 80 + s, 0.6));
      wood.push(post(s * 0.95, yP + 0.08, 1.22, 2.05 - yP, 0.13, 0.13, 0.015));
      // tie beam back to the body
      wood.push(place(beam(1.22 - bz1, 0.1, 0.08, 0.01), [s * 0.95, 2.0, (1.22 + bz1) / 2], [0, PI / 2, 0]));
    }
    wood.push(place(beam(2.3, 0.14, 0.13, 0.015), [0, 2.08, 1.22]));
    wood.push(place(beam(2.3, 0.09, 0.1, 0.01), [0, 1.86, 1.22]));
  }

  // --- roof: irimoya, copper, concave with upturned corners
  const rf = buildRoof({
    halfW: 1.85, halfD: 1.95, eaveY: 2.2, ridgeY: 3.55, gable: 0.75, power: 1.7, upturn: 0.28, thick: 0.11,
    nu: 12, nv: 8, uvScale: 1,
  });
  const rz = -0.45;
  for (const g of [...rf.surfaces, ...rf.edges]) roof.push(place(g, [0, 0, rz]));
  for (const g of rf.gables) wood.push(place(scaleUV(g, 1, 1), [0, 0, rz]));
  {
    // gable bargeboards (hafu) with slight curve, following the slope edge
    const n = 8;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const pts = [];
      for (let i = 0; i <= n; i++) {
        const d = rf.dg + ((1.95 - rf.dg) * i) / n;
        const z = sz * (1.95 - d);
        pts.push(V3(sx * (rf.gx + 0.02), rf.Y(sx * rf.gx, z, d) - 0.11, z + rz));
      }
      wood.push(sweep(pts, chamferSection(0.14, 0.05, 0.01), { uvScale: 1 }));
    }
    // ridge (copper box) with oni ends
    const rL = rf.gx + 0.15;
    const ry = rf.ridgeAt(0);
    roof.push(place(beam(2 * rL, 0.2, 0.24, 0.04, 1), [0, ry + 0.06, rz]));
    roof.push(place(beam(2 * rL - 0.1, 0.06, 0.32, 0.02, 1), [0, ry + 0.17, rz]));
    for (const s of [-1, 1]) {
      const oni = polyLathe([[0.16, 0], [0.17, 0.1], [0.14, 0.22], [0.0, 0.26]], 6, { flat: true, phase: PI / 6, uvScale: 0.5 });
      place(oni, [0, 0, 0], [0, 0, s * PI / 2]);
      place(oni, [s * (rL - 0.02), ry + 0.08, rz], [0, 0, 0], [1, 1, 0.8]);
      roof.push(oni);
    }
    // under-eave rafters (taruki) visible at the front
    for (let i = -4; i <= 4; i++) {
      const x = i * 0.25;
      const zA = 0.15, zB = 1.45;
      const yA = rf.Y(x, zA - rz, 1.95 - (zA - rz)) - 0.16, yB = rf.Y(x, zB - rz, 1.95 - (zB - rz)) - 0.16;
      const L = Math.hypot(zB - zA, yB - yA);
      const g = beam(L, 0.06, 0.05, 0.006);
      place(g, [0, 0, 0], [0, -PI / 2, Math.atan2(yB - yA, zB - zA)]);
      place(g, [x, (yA + yB) / 2, (zA + zB) / 2]);
      wood.push(g);
    }
  }

  // --- shimenawa between the front pillars, with shide
  {
    const A = V3(-0.9, 1.97, 1.12), B = V3(0.9, 1.97, 1.12);
    const { geo, curve } = hangingRope(A, B, 0.22, 26, 8, (t) => 0.025 + 0.075 * Math.pow(Math.sin(PI * t), 0.9), 0.3);
    rope.push(geo);
    for (const s of [-1, 1]) {
      // tied ends wrapping the pillars
      rope.push(place(tube(new THREE.CatmullRomCurve3([V3(-0.09, 0, 0.08), V3(0.09, 0, 0.08), V3(0.09, 0, -0.09), V3(-0.09, 0, -0.09)], true), 10, 4, () => 0.018, { uvScale: 0.2 }), [s * 0.95, 1.97, 1.22]));
    }
    // short hanging straw tassels (shimenawa fringes) and shide
    for (const t of [0.22, 0.4, 0.6, 0.78]) {
      const p = curve.getPointAt(t);
      for (const g of shide(0.065, 0.08, 4, rnd)) { place(g, [p.x, p.y - 0.05, p.z + 0.05]); paper.push(g); }
    }
    for (const t of [0.31, 0.5, 0.69]) {
      const p = curve.getPointAt(t);
      const tassel = polyLathe([[0.03, 0], [0.045, -0.08], [0.04, -0.2], [0.02, -0.25]], 6, { uvScale: 0.15 });
      rope.push(place(tassel, [p.x, p.y - 0.05, p.z]));
    }
  }
  // --- suzu bell with rope
  const bellY = 1.55, bellZ = 1.37;
  {
    const sp = new THREE.SphereGeometry(0.11, 12, 8);
    const pp = sp.attributes.position;
    for (let i = 0; i < pp.count; i++) { if (pp.getY(i) < -0.06) pp.setY(i, -0.06 + (pp.getY(i) + 0.06) * 0.6); }
    sp.computeVertexNormals();
    bronze.push(place(sp, [0, bellY, bellZ]));
    bronze.push(place(new THREE.TorusGeometry(0.03, 0.009, 4, 8), [0, bellY + 0.12, bellZ]));
    bronze.push(place(new THREE.TorusGeometry(0.111, 0.006, 4, 16), [0, bellY - 0.015, bellZ], [PI / 2, 0, 0]));
    // bracket on the beam + hanger cord
    wood.push(place(box(0.08, 0.06, 0.18, 'z'), [0, 2.0, 1.33]));
    rope.push(tube(new THREE.LineCurve3(V3(0, bellY + 0.14, bellZ), V3(0, 1.98, bellZ)), 1, 5, () => 0.012, { uvScale: 0.15 }));
    // bell rope (thick, slightly swinging)
    const rc = new THREE.CatmullRomCurve3([V3(0, bellY - 0.1, bellZ), V3(0.01, 1.25, bellZ + 0.01), V3(0.03, 0.98, bellZ + 0.02), V3(0.04, 0.82, bellZ + 0.03)]);
    rope.push(tube(rc, 10, 6, (t) => 0.026 - 0.004 * t, { uvScale: 0.2 }));
    rope.push(place(polyLathe([[0.03, 0], [0.04, -0.06], [0.035, -0.16], [0.0, -0.18]], 6, { uvScale: 0.15 }), [0.04, 0.83, bellZ + 0.03]));
  }
  // --- saisen offering box (slatted top)
  {
    const z = 1.6, w = 0.78, d = 0.42, h = 0.48;
    wood.push(place(box(w, h - 0.06, d, 'x', 0.8), [0, yP + (h - 0.06) / 2, z]));
    wood.push(place(beam(w + 0.06, 0.05, d + 0.06, 0.008, 0.8), [0, yP + h - 0.035, z]));
    for (let i = 0; i < 6; i++) {
      const g = beam(w - 0.06, 0.06, 0.04, 0.006, 0.8);
      place(g, [0, 0, 0], [PI / 4, 0, 0]);
      place(g, [0, yP + h - 0.005, z - d / 2 + 0.06 + (i * (d - 0.12)) / 5]);
      wood.push(g);
    }
    // little feet
    for (const sx of [-1, 1]) wood.push(place(box(0.05, 0.04, d + 0.02, 'z'), [sx * (w / 2 - 0.06), yP + 0.02, z]));
  }
  // --- koma-inu pair on pedestals
  for (const s of [-1, 1]) {
    const x = s * 1.4, z = 1.45;
    const ped = new THREE.BoxGeometry(0.42, 0.5, 0.42, 1, 1, 1);
    place(ped, [x, yP + 0.25 - 0.02, z]);
    stone.push(stoneify(ped, 0.012, 4, 90 + s, 0.6));
    const cap = new THREE.BoxGeometry(0.48, 0.07, 0.48);
    place(cap, [x, yP + 0.5, z]);
    stone.push(stoneify(cap, 0.008, 4, 92 + s, 0.6));
    const y0 = yP + 0.535;
    const parts = [];
    const ell = (rx, ry, rz2, px2, py, pz, ws = 8, hs = 6, rot = [0, 0, 0]) => {
      const g = new THREE.SphereGeometry(1, ws, hs);
      place(g, [px2, py, pz], rot, [rx, ry, rz2]);
      parts.push(g);
    };
    ell(0.13, 0.12, 0.17, 0, 0.12, -0.03);          // haunches
    ell(0.12, 0.17, 0.12, 0, 0.27, 0.03, 8, 6, [0.3, 0, 0]); // chest
    ell(0.12, 0.11, 0.11, 0, 0.47, 0.08, 9, 7);      // head
    ell(0.065, 0.055, 0.06, 0, 0.44, 0.17);          // muzzle
    ell(0.14, 0.13, 0.08, 0, 0.45, 0.0, 8, 5);       // mane
    ell(0.05, 0.08, 0.05, 0, 0.27, -0.17, 6, 4);     // tail flame
    for (const k of [-1, 1]) {
      const leg = new THREE.CylinderGeometry(0.035, 0.045, 0.24, 6);
      place(leg, [k * 0.06, 0.12, 0.11]);
      parts.push(leg);
      ell(0.035, 0.03, 0.05, k * 0.065, 0.53, 0.06, 5, 4); // ears
    }
    let seedI = 100 + s * 5;
    for (const g of parts) {
      place(g, [0, 0, 0], [0, -s * 0.35, 0]);
      place(g, [x, y0, z]);
      stone.push(stoneify(g, 0.006, 12, seedI++, 0.4));
    }
  }

  const group = assemble({ wood, stone, roof, rope, paper, bronze },
    { wood: lib.wood, stone: lib.granite, roof: lib.copperRoof, rope: lib.rope, paper: lib.ofuda, bronze: lib.bronze });
  const anchors = {
    bell: anchor('bell', 0, bellY, bellZ, group),
    door: anchor('door', 0, yF + 0.1, bz1 + 0.05, group),
    offering: anchor('offering', 0, yP + 0.5, 1.6, group),
  };
  return {
    group: finish(group, 'shrine'),
    colliders: [
      { x: -1.0, z: -1.2, r: 1.05 }, { x: 1.0, z: -1.2, r: 1.05 },
      { x: -1.0, z: 0.1, r: 0.95 }, { x: 1.0, z: 0.1, r: 0.95 },
      { x: -1.4, z: 1.45, r: 0.32 }, { x: 1.4, z: 1.45, r: 0.32 },
      { x: 0, z: 1.6, r: 0.42 },
    ],
    anchors,
  };
}

// ===========================================================================
// HOUSE (abandoned minka)
// ===========================================================================
export function buildHouse(seed = 1, opts = {}) {
  const lib = createPropMaterials();
  const rnd = mulberry32(seed * 104729 + 7);
  const G = opts.ground || (() => 0);
  const wood = [], thatch = [], paper = [], stone = [];
  const bx = 3.0, bz0 = -2.0, bz1 = 1.4, ez = 2.3; // body & engawa
  const yF = 0.55, yW = 2.35;

  // foundation stones + posts
  const posts = [];
  for (const x of [-bx, -1, 1, bx]) { posts.push([x, bz0], [x, bz1]); }
  for (const x of [-bx, bx]) posts.push([x, (bz0 + bz1) / 2]);
  for (const x of [-bx + 0.1, -1, 1, bx - 0.1]) posts.push([x, ez - 0.08, 'eng']);
  let sk = seed * 31;
  for (const [x, z, kind] of posts) {
    const gy = G(x, z);
    const st = new THREE.IcosahedronGeometry(0.17, 0);
    place(st, [x, gy + 0.02, z], [rnd(), rnd(), rnd()], [1.1, 0.55, 1.1]);
    stone.push(stoneify(st, 0.02, 6, sk++, 0.5));
    const top = kind === 'eng' ? 2.95 : yW + 0.05;
    const leanP = kind === 'eng' && x > 0.5 && rnd() < 0.7 ? 0.05 : 0;
    const p = post(0, 0, 0, top - (gy + 0.08), kind === 'eng' ? 0.13 : 0.15, kind === 'eng' ? 0.13 : 0.15, 0.015, 1);
    place(p, [0, 0, 0], [leanP, 0, leanP * 0.6]);
    place(p, [x, gy + 0.08, z]);
    wood.push(p);
  }
  // sill beams, top plates, floor
  const ringBeam = (y, h, d) => {
    wood.push(place(beam(2 * bx + 0.2, h, d, 0.015), [0, y, bz1]));
    wood.push(place(beam(2 * bx + 0.2, h, d, 0.015), [0, y, bz0]));
    wood.push(place(beam(bz1 - bz0 + 0.2, h, d, 0.015), [bx, y, (bz0 + bz1) / 2], [0, PI / 2, 0]));
    wood.push(place(beam(bz1 - bz0 + 0.2, h, d, 0.015), [-bx, y, (bz0 + bz1) / 2], [0, PI / 2, 0]));
  };
  ringBeam(yF - 0.04, 0.14, 0.17);
  ringBeam(yW, 0.2, 0.18);
  wood.push(place(box(2 * bx, 0.06, bz1 - bz0, 'x', 1.2), [0, yF - 0.02, (bz0 + bz1) / 2]));
  // ceiling (hides the attic, dark)
  wood.push(place(box(2 * bx, 0.04, bz1 - bz0, 'x', 1.2), [0, yW - 0.12, (bz0 + bz1) / 2]));
  // engawa edge beam + boards (a broken / missing one)
  wood.push(place(beam(2 * bx + 0.3, 0.12, 0.12, 0.015), [0, yF - 0.05, ez - 0.08]));
  wood.push(place(beam(2 * bx + 0.3, 0.16, 0.14, 0.015), [0, 2.88, ez - 0.08]));
  {
    const nB = 6;
    const brokenB = 1 + Math.floor(rnd() * 3);
    for (let i = 0; i < nB; i++) {
      const z = bz1 + 0.05 + ((ez - bz1 - 0.05) * (i + 0.5)) / nB;
      const w = (ez - bz1 - 0.05) / nB - 0.012;
      if (i === brokenB) {
        // broken board: two pieces, one snapped down into the gap
        const L1 = 2.2 + rnd() * 1.2;
        wood.push(place(box(L1, 0.035, w, 'x', 1.2), [-bx - 0.1 + L1 / 2, yF + 0.0, z]));
        const L2 = 1.6;
        const g = box(L2, 0.035, w, 'x', 1.2);
        place(g, [L2 / 2, 0, 0], [0, 0, -0.28]);
        place(g, [-bx - 0.1 + L1 + 0.05, yF, z], [0, 0.04, 0]);
        wood.push(g);
        const L3 = 2 * bx + 0.2 - L1 - L2 - 0.4;
        if (L3 > 0.3) wood.push(place(box(L3, 0.035, w, 'x', 1.2), [bx + 0.1 - L3 / 2, yF, z]));
        continue;
      }
      wood.push(place(box(2 * bx + 0.2, 0.035, w, 'x', 1.2), [0, yF + (rnd() - 0.5) * 0.01, z]));
    }
    // joists under engawa
    for (const x of [-bx + 0.1, -1, 1, bx - 0.1]) wood.push(place(beam(ez - bz1, 0.1, 0.08, 0.01), [x, yF - 0.09, (bz1 + ez) / 2], [0, PI / 2, 0]));
  }
  // plank walls on back and sides (some boards missing / broken)
  const wallH = yW - yF - 0.1;
  const boards = (x0, z0, x1, z1, out) => {
    const L = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.round(L / 0.26);
    const ang = Math.atan2(z1 - z0, x1 - x0);
    for (let i = 0; i < n; i++) {
      const r = rnd();
      if (r < 0.06) continue; // missing board
      const t = (i + 0.5) / n;
      let h = wallH, y0 = yF + 0.04;
      if (r < 0.14) { h = wallH * (0.35 + rnd() * 0.35); } // broken short
      const g = box(L / n - 0.008, h, 0.025, 'y', 1.2);
      place(g, [0, 0, 0], [0, 0, (rnd() - 0.5) * 0.015]);
      place(g, [x0 + (x1 - x0) * t, y0 + h / 2, z0 + (z1 - z0) * t], [0, -ang, 0]);
      wood.push(g);
    }
    for (const yy of [0.35, 0.75]) {
      const bt = beam(L, 0.07, 0.03, 0.006);
      place(bt, [(x0 + x1) / 2 + out[0] * 0.028, yF + wallH * yy, (z0 + z1) / 2 + out[1] * 0.028], [0, -ang, 0]);
      wood.push(bt);
    }
  };
  boards(-bx, bz0, bx, bz0, [0, -1]);
  boards(-bx, bz0, -bx, bz1, [-1, 0]);
  boards(bx, bz0, bx, bz1, [1, 0]);
  // interior back face darkness: inner partition in dark wood a bit behind the front
  wood.push(place(box(2 * bx - 0.2, wallH, 0.03, 'x', 1.2), [0, yF + wallH / 2, bz0 + 1.1]));
  // front: 6 shoji (3 bays x 2); one missing (door), torn ones, one fallen on the engawa
  let doorX = 0;
  {
    const sw = (2 * bx) / 6, sh = wallH - 0.04;
    const missing = Math.floor(rnd() * 6);
    let fallen = (missing + 2 + Math.floor(rnd() * 3)) % 6;
    // rails (shikii / kamoi)
    wood.push(place(beam(2 * bx, 0.05, 0.12, 0.008), [0, yF + 0.025, bz1 + 0.02]));
    wood.push(place(beam(2 * bx, 0.08, 0.12, 0.008), [0, yF + sh + 0.06, bz1 + 0.02]));
    for (let i = 0; i < 6; i++) {
      const cx = -bx + sw * (i + 0.5);
      if (i === missing) { doorX = cx; continue; }
      const q = i === fallen ? 2 : [0, 1, 2, 3, 1, 0][(i + seed) % 6];
      const parts = [], pparts = [];
      const fw = 0.045;
      parts.push(place(box(sw, fw, 0.035, 'x'), [0, sh / 2 - fw / 2, 0]));
      parts.push(place(box(sw, 0.2, 0.035, 'x'), [0, -sh / 2 + 0.1, 0])); // koshi board
      parts.push(place(box(fw, sh, 0.035, 'y'), [sw / 2 - fw / 2, 0, 0]));
      parts.push(place(box(fw, sh, 0.035, 'y'), [-sw / 2 + fw / 2, 0, 0]));
      const pg = new THREE.PlaneGeometry(sw - 2 * fw + 0.01, sh - fw - 0.2 + 0.01);
      const u0 = q % 2 ? 0.5 : 0, v0 = q >= 2 ? 0 : 0.5;
      atlasUV(pg, u0 + 0.01, v0 + 0.01, u0 + 0.49, v0 + 0.49);
      place(pg, [0, (0.2 - fw) / 2, 0]);
      pparts.push(pg);
      const zOff = (i % 2 ? 0.03 : -0.01);
      if (i === fallen) {
        // fallen panel leaning against the edge of the engawa / lying on boards
        for (const p of [...parts, ...pparts]) {
          place(p, [0, sh / 2, 0]);
          place(p, [0, 0, 0], [-1.28, 0.12 * (rnd() - 0.5), 0]);
          place(p, [cx + 0.1, yF + 0.02, bz1 + 0.15]);
        }
      } else {
        const slide = (rnd() - 0.5) * 0.1;
        for (const p of [...parts, ...pparts]) place(p, [cx + slide, yF + 0.05 + sh / 2, bz1 + zOff], [0, 0, i === (missing + 1) % 6 ? 0.02 : 0]);
      }
      wood.push(...parts);
      paper.push(...pparts);
    }
  }
  // roof: thatched irimoya, sagging
  const halfW = 3.75, halfD = 2.85, rz = 0.15;
  const sagAmt = 0.18 + rnd() * 0.18;
  const sagCorner = rnd() < 0.5 ? 1 : -1;
  const rf = buildRoof({
    halfW, halfD, eaveY: 2.8, ridgeY: 6.2, gable: 1.25, power: 1.08, upturn: 0.08, thick: 0.45,
    nu: 12, nv: 8, uvScale: 1.6,
    sag: (x, z) => sagAmt * Math.max(0, 1 - (x / halfW) ** 2) * (0.4 + 0.6 * (1 - Math.abs(z) / halfD))
      + 0.15 * Math.max(0, (sagCorner * x / halfW - 0.4) / 0.6) ** 2 * Math.max(0, z / halfD),
  });
  for (const g of [...rf.surfaces, ...rf.edges]) thatch.push(place(g, [0, 0, rz]));
  for (const g of rf.gables) wood.push(place(scaleUV(g, 1 / 1.2, 1 / 1.2), [0, 0, rz]));
  {
    // smoke vent lattice on the gables
    for (const s of [-1, 1]) {
      const yv = rf.Y(s * rf.gx, 0, rf.dg) + 0.35;
      for (let k = -2; k <= 2; k++) wood.push(place(box(0.04, 0.5, 0.04, 'y'), [s * (rf.gx + 0.01), yv + 0.2, rz + k * 0.15]));
      wood.push(place(box(0.05, 0.05, 0.75, 'z'), [s * (rf.gx + 0.02), yv, rz]));
      wood.push(place(box(0.05, 0.05, 0.75, 'z'), [s * (rf.gx + 0.02), yv + 0.45, rz]));
    }
    // ridge bundle + saddle pieces (umanori)
    const pts = [];
    const rL = rf.gx + 0.35;
    for (let i = 0; i <= 10; i++) {
      const x = -rL + (2 * rL * i) / 10;
      pts.push(V3(x, rf.Y(Math.min(Math.abs(x), rf.gx) * Math.sign(x), 0, halfD) - 0.05, rz));
    }
    const sect = [[-0.15, 0.55], [0.1, 0.5], [0.25, 0.32], [0.3, 0], [0.25, -0.32], [0.1, -0.5], [-0.15, -0.55]];
    thatch.push(sweep(pts, sect, { uvScale: 1.6 }));
    const nSad = 7;
    for (let i = 0; i < nSad; i++) {
      const x = -rL + 0.4 + ((2 * rL - 0.8) * i) / (nSad - 1);
      const y = rf.Y(Math.min(Math.abs(x), rf.gx) * Math.sign(x), 0, halfD) + 0.2;
      const g = polyLathe([[0.4, -0.13], [0.47, -0.13], [0.47, 0.13], [0.4, 0.13], [0.4, -0.13]], 8, { arc: PI, uvScale: 1 });
      g.rotateZ(-PI / 2);
      g.rotateX(-PI / 2);
      place(g, [x, y - 0.25, rz]);
      wood.push(g);
    }
  }
  // amado (storm shutter) leaning against a side wall
  {
    const side = rnd() < 0.5 ? 1 : -1;
    const z = -0.6 + rnd() * 0.8;
    const g = box(0.03, 1.7, 0.9, 'y', 1.2);
    place(g, [0, 0.85, 0]);
    place(g, [0, 0, 0], [0, 0, side * 0.25]);
    place(g, [side * (bx + 0.5), G(side * (bx + 0.5), z) - 0.04, z]);
    wood.push(g);
  }

  const group = assemble({ wood, thatch, paper, stone },
    { wood: lib.woodWeathered, thatch: lib.thatch, paper: lib.paper, stone: lib.granite });
  const door = anchor('door', doorX, yF, bz1 + 0.3, group);
  const colliders = [];
  for (const x of [-2.1, 0, 2.1]) for (const z of [-1.1, 0.6]) colliders.push({ x, z, r: 1.45 });
  colliders.push({ x: -bx, z: 1.9, r: 0.35 }, { x: bx, z: 1.9, r: 0.35 });
  return { group: finish(group, 'house'), colliders, anchors: { door } };
}

// ===========================================================================
// JIZŌ
// ===========================================================================
export function buildJizo(seed = 1) {
  const lib = createPropMaterials();
  const rnd = mulberry32(seed * 6151 + 3);
  const stone = [], cloth = [];
  const sd = seed * 13;
  // base: rough octagonal block + lotus seat
  const base = polyLathe([[0.2, -0.1], [0.2, 0.08], [0.19, 0.11], [0.165, 0.125]], 8, { flat: true, capTop: true, phase: rnd(), uvScale: 0.5 });
  stone.push(stoneify(base, 0.012, 7, sd, 0.5));
  const seat = polyLathe([[0.15, 0.12], [0.16, 0.14], [0.15, 0.17], [0.12, 0.18]], 10, { capTop: true, uvScale: 0.5 });
  stone.push(stoneify(seat, 0.006, 10, sd + 1, 0.5));
  // body (robe)
  const body = polyLathe([[0.105, 0.175], [0.118, 0.2], [0.12, 0.3], [0.118, 0.4], [0.114, 0.46], [0.105, 0.5],
    [0.08, 0.525], [0.05, 0.535], [0.04, 0.55]], 12, { capTop: true, uvScale: 0.5 });
  place(body, [0, 0, 0], [0, 0, 0], [1, 1, 0.82]);
  stone.push(stoneify(body, 0.005, 14, sd + 2, 0.5));
  // head (shaved), ears, nose, hands
  const head = new THREE.SphereGeometry(0.088, 12, 9);
  place(head, [0, 0.625, 0.005], [0, 0, 0], [1, 1.1, 0.98]);
  stone.push(stoneify(head, 0.004, 18, sd + 3, 0.5));
  for (const s of [-1, 1]) {
    const ear = new THREE.SphereGeometry(1, 5, 4);
    place(ear, [s * 0.085, 0.6, 0.0], [0, 0, 0], [0.013, 0.04, 0.02]);
    stone.push(stoneify(ear, 0.002, 30, sd + 4 + s, 0.5));
  }
  const nose = new THREE.SphereGeometry(1, 5, 4);
  place(nose, [0, 0.612, 0.085], [0, 0, 0], [0.013, 0.02, 0.013]);
  stone.push(stoneify(nose, 0.0, 30, sd + 7, 0.5));
  // brow ridge (worn)
  const brow = new THREE.SphereGeometry(1, 7, 3, 0, PI * 2, 0, PI / 2);
  place(brow, [0, 0.635, 0.074], [PI / 2 - 0.2, 0, 0], [0.05, 0.012, 0.008]);
  stone.push(brow);
  const hands = new THREE.SphereGeometry(1, 7, 5);
  place(hands, [0, 0.36, 0.088], [0.4, 0, 0], [0.04, 0.06, 0.035]);
  stone.push(stoneify(hands, 0.003, 25, sd + 8, 0.5));
  // shakujō staff for some seeds
  if (rnd() < 0.5) {
    const st = polyLathe([[0.009, 0.18], [0.009, 0.7], [0.018, 0.72], [0.022, 0.76], [0.0, 0.79]], 5, { uvScale: 0.5 });
    place(st, [0.11, 0, 0.06], [0, 0, -0.05]);
    stone.push(st);
  }
  // red bib (yodarekake) hanging over the chest
  const arc = PI * 0.95;
  const bib = polyLathe([[0.055, 0.548], [0.085, 0.53], [0.112, 0.49], [0.124, 0.44], [0.126, 0.39], [0.127, 0.36]], 10, { arc, phase: PI / 2 - arc / 2, uvScale: 0.25 });
  // round the bottom hem: lift the sides so the bib reads as an apron
  {
    const p = bib.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i);
      if (y < 0.5) p.setY(i, y + (0.5 - y) * Math.pow(Math.abs(x) / 0.13, 2) * 0.6);
    }
    bib.computeVertexNormals();
  }
  place(bib, [0, 0, 0.004], [0, 0, 0], [1.02, 1, 0.86]);
  cloth.push(bib);
  // knitted cap for some seeds
  if (rnd() < 0.55) {
    const cap = new THREE.SphereGeometry(0.095, 10, 5, 0, PI * 2, 0, PI * 0.45);
    place(cap, [0, 0.645, -0.005], [-0.2, 0, 0], [1, 1.05, 1]);
    cloth.push(cap);
  }
  const mats = { stone: graniteWithMoss(0.3 + rnd() * 0.7), cloth: lib.cloth };
  const inner = assemble({ stone, cloth }, mats);
  inner.rotation.set((rnd() - 0.5) * 0.12, (rnd() - 0.5) * 0.4, (rnd() - 0.5) * 0.12);
  const root = new THREE.Group();
  root.add(inner);
  return { group: finish(root, 'jizo'), colliders: [{ x: 0, z: 0, r: 0.25 }], anchors: { head: anchor('head', 0, 0.65, 0, inner) } };
}

// ===========================================================================
// WELL
// ===========================================================================
export function buildWell() {
  const lib = createPropMaterials();
  const rnd = mulberry32(777);
  const stone = [], wood = [], iron = [], rope = [];
  const ri = 0.43, ro = 0.64, courses = 3, ch = 0.25, perC = 9;
  const rMid = (ri + ro) / 2;
  let sk = 300;
  for (let c = 0; c < courses; c++) {
    const off = (c % 2) * (PI / perC);
    for (let k = 0; k < perC; k++) {
      const a0 = off + (k / perC) * PI * 2;
      const arcLen = ((PI * 2) / perC) * rMid - 0.015;
      const g = new THREE.BoxGeometry(arcLen, ch - 0.01, ro - ri, 3, 1, 1);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const ang = a0 + x / rMid + PI / perC;
        const r = rMid + z;
        p.setXYZ(i, Math.sin(ang) * r, y + c * ch + ch / 2 - 0.1, Math.cos(ang) * r);
      }
      stone.push(stoneify(g, 0.014, 5, sk++, 0.5));
    }
  }
  // inner shaft (goes deep -> reads dark) and water
  stone.push(polyLathe([[ri + 0.01, -1.6], [ri + 0.01, 0.6]], 12, { uvScale: 0.8 }).scale(1, 1, 1));
  {
    const sh = stone[stone.length - 1];
    const ix = sh.index.array; // flip to face inward
    for (let t = 0; t < ix.length; t += 3) { const tmp = ix[t + 1]; ix[t + 1] = ix[t + 2]; ix[t + 2] = tmp; }
    const n = sh.attributes.normal;
    for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  }
  iron.push(place(new THREE.CircleGeometry(ri + 0.02, 12), [0, -1.2, 0], [-PI / 2, 0, 0]));
  const yTop = courses * ch - 0.1;
  // wooden lid planks over the back half
  for (let i = 0; i < 4; i++) {
    const z = -0.08 - i * 0.13;
    const half = Math.sqrt(Math.max(0.01, ro * ro - z * z)) - 0.02;
    wood.push(place(box(2 * half, 0.035, 0.12, 'x', 0.8), [0, yTop + 0.02, z], [0, (rnd() - 0.5) * 0.04, 0]));
  }
  wood.push(place(box(0.05, 0.03, 0.55, 'z', 0.8), [0.25, yTop + 0.05, -0.28]));
  wood.push(place(box(0.05, 0.03, 0.55, 'z', 0.8), [-0.25, yTop + 0.05, -0.28]));
  // frame: two posts, cross beam, small gabled roof
  const fx = 0.8, yb = 1.95;
  for (const s of [-1, 1]) {
    wood.push(post(s * fx, -0.1, 0, yb + 0.12, 0.11, 0.11, 0.012));
    // diagonal braces into the ground stones
    const st = new THREE.IcosahedronGeometry(0.13, 0);
    place(st, [s * fx, 0.0, 0], [rnd(), rnd(), rnd()], [1, 0.6, 1]);
    stone.push(stoneify(st, 0.015, 6, 400 + s, 0.5));
  }
  wood.push(place(beam(2 * fx + 0.4, 0.13, 0.12, 0.015), [0, yb, 0]));
  wood.push(place(beam(2 * fx + 0.1, 0.07, 0.07, 0.01), [0, yb - 0.45, 0]));
  // little roof (kirizuma) boards
  for (const s of [-1, 1]) {
    const g = box(2 * fx + 0.7, 0.04, 0.62, 'x', 0.8);
    place(g, [0, 0, s * 0.27], [s * 0.5, 0, 0]);
    place(g, [0, yb + 0.32, 0]);
    wood.push(g);
  }
  wood.push(place(beam(2 * fx + 0.75, 0.08, 0.1, 0.01), [0, yb + 0.47, 0]));
  for (const s of [-1, 1]) {
    const g = box(0.05, 0.42, 0.05, 'y');
    place(g, [s * fx, yb + 0.25, 0]);
    wood.push(g);
  }
  // pulley (kassha)
  const py = yb - 0.24;
  iron.push(place(new THREE.TorusGeometry(0.09, 0.022, 6, 14), [0, py, 0]));
  iron.push(place(new THREE.CylinderGeometry(0.075, 0.075, 0.025, 12), [0, py, 0], [PI / 2, 0, 0]));
  iron.push(place(box(0.025, 0.2, 0.06, 'y'), [0.105, py + 0.1, 0]));
  iron.push(place(box(0.025, 0.2, 0.06, 'y'), [-0.105, py + 0.1, 0]));
  iron.push(place(box(0.24, 0.025, 0.06, 'x'), [0, yb - 0.065, 0]));
  // bucket hanging on the rope
  const bkY = 0.98, bx = -0.11;
  wood.push(place(polyLathe([[0.115, 0], [0.13, 0.02], [0.145, 0.26], [0.13, 0.26], [0.115, 0.03], [0.0, 0.03]], 12, { uvScale: 0.4 }), [bx, bkY, 0]));
  for (const y of [0.05, 0.21]) iron.push(place(polyLathe([[0.122 + y * 0.09, y], [0.124 + y * 0.09, y + 0.03]], 12, { uvScale: 0.3 }).scale(1.02, 1, 1.02), [bx, bkY, 0]));
  const hc = new THREE.CatmullRomCurve3([V3(-0.14, 0.25, 0), V3(-0.1, 0.36, 0), V3(0, 0.4, 0), V3(0.1, 0.36, 0), V3(0.14, 0.25, 0)]);
  iron.push(place(tube(hc, 8, 4, () => 0.007, { uvScale: 0.3 }), [bx, bkY, 0]));
  rope.push(tube(new THREE.LineCurve3(V3(-0.09, py, 0), V3(bx, bkY + 0.4, 0)), 1, 5, () => 0.011, { uvScale: 0.15 }));
  // other end of the rope hanging down, tied off on the post
  const oc = new THREE.CatmullRomCurve3([V3(0.09, py, 0), V3(0.12, 1.3, 0.02), V3(0.25, 0.95, 0.06), V3(fx - 0.06, 0.9, 0.05)]);
  rope.push(tube(oc, 10, 5, () => 0.011, { uvScale: 0.15 }));
  rope.push(place(tube(new THREE.CatmullRomCurve3([V3(-0.07, 0, 0.07), V3(0.07, 0, 0.07), V3(0.07, 0, -0.07), V3(-0.07, 0, -0.07)], true), 8, 4, () => 0.012, { uvScale: 0.15 }), [fx, 0.9, 0]));

  const group = assemble({ stone, wood, iron, rope }, { stone: lib.granite, wood: lib.woodWeathered, iron: lib.iron, rope: lib.rope });
  return {
    group: finish(group, 'well'),
    colliders: [{ x: 0, z: 0, r: 0.68 }, { x: -fx, z: 0, r: 0.12 }, { x: fx, z: 0, r: 0.12 }],
    anchors: { bucket: anchor('bucket', bx, bkY + 0.15, 0, group), mouth: anchor('mouth', 0, yTop, 0.2, group) },
  };
}

// ===========================================================================
// STONE STEPS / PATH SLABS
// ===========================================================================
/** n slabs laid along +Z. opts.rise (m per step, 0 = flat stepping stones), opts.spacing, opts.ground(x,z), opts.seed */
export function buildStoneSteps(n = 6, opts = {}) {
  const { rise = 0, ground = null, seed = 1 } = opts;
  const spacing = opts.spacing ?? (rise > 0 ? 0.42 : 0.72);
  const rnd = mulberry32(seed * 911 + n);
  const stone = [];
  let last = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const x = (rnd() - 0.5) * 0.18, z = i * spacing + (rnd() - 0.5) * 0.08;
    const gy = ground ? ground(x, z) : 0;
    const top = gy + 0.05 + i * rise;
    const h = 0.16 + i * rise;
    if (rise > 0) {
      // stair block: wide, roughly rectangular, reaching down into the ground
      const w = 1.0 + rnd() * 0.2, split = 0.35 + rnd() * 0.3;
      for (const [a, b] of [[0, split], [split, 1]]) {
        const ww = (b - a) * w - 0.025;
        const g = new THREE.BoxGeometry(ww, h + (rnd() - 0.5) * 0.03, spacing + 0.04 + (rnd() - 0.5) * 0.06, 2, 1, 2);
        place(g, [x * 0.3 - w / 2 + ((a + b) / 2) * w, top - h / 2, z + (rnd() - 0.5) * 0.04], [0, (rnd() - 0.5) * 0.08, 0]);
        stone.push(stoneify(g, 0.035, 2.5, seed * 50 + i * 2 + (a > 0 ? 1 : 0), 0.6, 0.4));
      }
    } else {
      const g = polyLathe([[1, 0], [1, 0.8], [0.88, 1.0], [0.0, 1.04]], 9, { flat: true, phase: rnd() });
      const sx = 0.3 + rnd() * 0.08, sz = 0.22 + rnd() * 0.06;
      place(g, [x, top - h, z], [(rnd() - 0.5) * 0.04, rnd() * PI, (rnd() - 0.5) * 0.04], [sx, h, sz]);
      stone.push(stoneify(g, 0.045, 2.6, seed * 50 + i, 0.6, 0.25));
    }
    last.set(x, top, z);
  }
  const lib = createPropMaterials();
  const group = assemble({ stone }, { stone: graniteWithMoss(0.3) });
  return {
    group: finish(group, 'stoneSteps'),
    colliders: [],
    anchors: { start: anchor('start', 0, 0.05, 0, group), end: anchor('end', last.x, last.y, last.z, group) },
  };
}

// ===========================================================================
// OFUDA POST
// ===========================================================================
export function buildOfudaPost(seed = 1) {
  const lib = createPropMaterials();
  const rnd = mulberry32(seed * 3301 + 5);
  const wood = [], paper = [], rope = [];
  const H = 1.3;
  // square stake with pyramidal head (phase 45deg -> faces on ±X/±Z)
  wood.push(polyLathe([[0.062, -0.15], [0.062, H - 0.1], [0.058, H - 0.08], [0.0, H]], 4, { flat: true, phase: PI / 4, uvScale: 0.6 }));
  const ap = 0.062 * Math.cos(PI / 4);
  // talismans on front and sides
  const spots = [[0, 0.95, 0], [0, 0.66, 0.03], [PI / 2, 0.82, -0.02], [-PI / 2, 0.74, 0.04]];
  for (const [a, y, r] of spots) {
    const k = Math.floor(rnd() * 8);
    const g = strip(0.075, 0.27, 3, 0.008, [k / 8 + 0.005, 0.505, (k + 1) / 8 - 0.005, 0.995]);
    place(g, [0, 0.135, 0]);
    place(g, [0, 0, 0], [0, 0, r]);
    place(g, [Math.sin(a) * (ap + 0.004), y, Math.cos(a) * (ap + 0.004)], [0, a, 0]);
    paper.push(g);
  }
  // cord with shide
  const yR = 1.1;
  const ring = new THREE.CatmullRomCurve3([V3(-0.05, yR, 0.05), V3(0.05, yR + 0.005, 0.05), V3(0.05, yR, -0.05), V3(-0.05, yR - 0.005, -0.05)], true);
  rope.push(tube(ring, 10, 4, () => 0.009, { uvScale: 0.15 }));
  for (const g of shide(0.035, 0.045, 4, rnd)) { place(g, [0.0, yR, 0.058]); paper.push(g); }
  const group = assemble({ wood, paper, rope }, { wood: lib.woodWeathered, paper: lib.ofuda, rope: lib.rope });
  group.rotation.set((rnd() - 0.5) * 0.1, (rnd() - 0.5) * 0.5, (rnd() - 0.5) * 0.1);
  const root = new THREE.Group();
  root.add(group);
  return { group: finish(root, 'ofudaPost'), colliders: [{ x: 0, z: 0, r: 0.08 }], anchors: { top: anchor('top', 0, H, 0, group) } };
}

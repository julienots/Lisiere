// World layout: every point of interest, path and zone of the map. Meters, Y up, map spans [-HALF, HALF].
import * as THREE from 'three';

export const MAP_HALF = 130;          // terrain extends to +-130 m
export const PLAY_RADIUS = 104;       // walkable radius (soft wall beyond)

export const START = { x: 4, z: 92, yaw: 0 };          // village edge, looking north (-Z)

export const SHRINE = { x: 0, z: -96, yaw: 0 };        // honden faces +Z (south)
export const TORII = { x: 0, z: -70, yaw: 0 };

// The four tōrō. Order is not imposed; names show in the HUD.
export const TORO = [
  { id: 0, name: 'Tōrō du ruisseau', x: -62, z: 30, yaw: 0.9 },
  { id: 1, name: 'Tōrō du puits', x: 64, z: 38, yaw: -0.6 },
  { id: 2, name: 'Tōrō des cèdres', x: -50, z: -40, yaw: 0.4 },
  { id: 3, name: 'Tōrō de la crête', x: 56, z: -44, yaw: -0.8 },
];

export const HOUSES = [
  { x: -18, z: 88, yaw: 0.25, seed: 3 },
  { x: 26, z: 100, yaw: -0.35, seed: 7 },
  { x: 36, z: 76, yaw: -1.4, seed: 11 },
  { x: -36, z: 70, yaw: 1.2, seed: 5 },
];

export const WELL = { x: 70, z: 46 };

export const JIZO = [
  { x: 9, z: 70, yaw: 0.3, seed: 1 }, { x: 11, z: 69.2, yaw: 0.1, seed: 2 }, { x: 13, z: 68.8, yaw: -0.2, seed: 4 },
  { x: -32, z: 40, yaw: 0.8, seed: 6 }, { x: 34, z: -10, yaw: -0.9, seed: 8 }, { x: -6, z: -58, yaw: 0, seed: 9 },
  { x: 5, z: -58, yaw: 0, seed: 12 },
];

// Paths: polylines (x, z). Width in meters. Carved into the terrain, cleared of trees, drawn as packed earth.
export const PATHS = [
  { w: 2.6, pts: [[4, 104], [4, 92], [2, 78], [-4, 60], [-10, 44], [-8, 26], [-2, 6], [0, -16], [-1, -38], [0, -60], [0, -72], [0, -86]] },
  { w: 1.8, pts: [[-10, 44], [-26, 40], [-44, 34], [-58, 31]] },
  { w: 1.8, pts: [[-2, 60], [18, 56], [38, 48], [58, 40], [66, 42], [70, 46]] },
  { w: 1.6, pts: [[0, -16], [-18, -24], [-34, -34], [-48, -38]] },
  { w: 1.6, pts: [[-1, -38], [18, -40], [36, -46], [52, -45]] },
  { w: 1.4, pts: [[-26, 72], [-18, 82], [-10, 88], [2, 92], [14, 96], [24, 98]] },
  { w: 1.3, pts: [[18, 56], [26, 66], [34, 74]] },
];

// Stream: shallow channel with water, from the NW hills down past the west tōrō to the SW.
export const STREAM = { w: 3.2, pts: [[-112, -30], [-96, -12], [-82, 6], [-74, 22], [-70, 34], [-72, 52], [-80, 70], [-92, 88], [-108, 104]] };

// Hiding zones: tall susuki grass. The player is hidden while crouched inside with the lantern off.
export const GRASS_ZONES = [
  { x: -24, z: 58, r: 9 }, { x: 22, z: 30, r: 11 }, { x: -40, z: 6, r: 10 }, { x: 44, z: 8, r: 9 },
  { x: -70, z: -4, r: 8 }, { x: 76, z: 10, r: 8 }, { x: -22, z: -56, r: 9 }, { x: 28, z: -66, r: 8 },
  { x: 8, z: 40, r: 6 }, { x: -58, z: 56, r: 7 }, { x: 52, z: 64, r: 8 }, { x: -6, z: -28, r: 6 },
];

// Bamboo grove (west, around the stream) and the rocky ridge (north-east).
export const BAMBOO = { x: -78, z: 30, r: 26 };
export const RIDGE = { x: 62, z: -54, r: 26 };

// Places the terrain is flattened to (center, radius, blend).
export const FLATS = [
  { x: SHRINE.x, z: SHRINE.z, r: 14, b: 10, lift: 2.2 },
  { x: TORII.x, z: TORII.z, r: 5, b: 6, lift: 0 },
  ...TORO.map(t => ({ x: t.x, z: t.z, r: 4.5, b: 6, lift: 0 })),
  ...HOUSES.map(h => ({ x: h.x, z: h.z, r: 6.5, b: 6, lift: 0 })),
  { x: WELL.x, z: WELL.z, r: 3, b: 4, lift: 0 },
  { x: START.x, z: START.z, r: 6, b: 8, lift: 0 },
];

// ---------------------------------------------------------------- geometry helpers

function segDist2(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = ax + dx * t - px, qz = az + dz * t - pz;
  return { d2: qx * qx + qz * qz, t };
}

export function distToPolyline(x, z, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const r = segDist2(x, z, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    if (r.d2 < best) best = r.d2;
  }
  return Math.sqrt(best);
}

// distance to the nearest path edge (negative inside), and that path's width
export function pathField(x, z) {
  let best = Infinity;
  for (const p of PATHS) {
    const d = distToPolyline(x, z, p.pts) - p.w * 0.5;
    if (d < best) best = d;
  }
  return best;
}

export function streamField(x, z) {
  return distToPolyline(x, z, STREAM.pts) - STREAM.w * 0.5;
}

export function grassAt(x, z) {
  let m = 0;
  for (const g of GRASS_ZONES) {
    const d = Math.hypot(x - g.x, z - g.z);
    const v = 1 - d / g.r;
    if (v > m) m = v;
  }
  return m; // >0 inside a zone, 1 at the center
}

export const v3 = (x, y, z) => new THREE.Vector3(x, y, z);

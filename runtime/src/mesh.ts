// Grid meshes for the parts, plus the per-vertex data the vertex shader needs for eyelids and ears (computed once at load).
import type { EyeCurve, FaceOutline, LidTuning, Rect } from './format';
import type { Rig } from './rig';
import { clamp, sampleCurve, sstep } from './math';

export interface Mesh {
  n: number;
  /** Rest position of each vertex in package px (x, y). */
  rest: Float32Array;
  idx: Uint16Array | Uint32Array;
  // eyelid (eye / iris layers, and the face skin around the outer corners)
  ya?: Float32Array; yl?: Float32Array; ym?: Float32Array; sq?: Float32Array; fall?: Float32Array;
  // face outline position the vertex rides on (ears)
  ue?: Float32Array;
}

/** Regular grid over rect; the cell size grows if the vertex count would not fit the index type. */
export function makeMesh(rect: Rect, step: [number, number], maxVerts: number): Mesh {
  const [x0, y0, w, h] = rect;
  let [sx, sy] = step;
  let cols = 0, rows = 0;
  for (;;) {
    cols = Math.max(1, Math.ceil(w / sx)); rows = Math.max(1, Math.ceil(h / sy));
    if ((cols + 1) * (rows + 1) <= maxVerts) break;
    sx *= 1.25; sy *= 1.25;
  }
  const nx = cols + 1, ny = rows + 1, n = nx * ny;
  const rest = new Float32Array(n * 2);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, x = Math.min(i * sx, w), y = Math.min(j * sy, h);
    rest[2 * k] = x0 + x; rest[2 * k + 1] = y0 + y;
  }
  const idx = n > 65535 ? new Uint32Array(cols * rows * 6) : new Uint16Array(cols * rows * 6);
  let p = 0;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
    idx[p++] = a; idx[p++] = b; idx[p++] = c; idx[p++] = b; idx[p++] = d; idx[p++] = c;
  }
  return { n, rest, idx };
}

/**
 * Eyelid data per vertex: ya = upper lid edge, yl = lower lid line, ym = where the upper lid lands when closed.
 * The drop (ym - ya) is smooth along the eye and never falls below a floor near the corners, so the outer
 * corner and its lash wing come down with the lid instead of staying put while the lash next to them drops.
 * skin = the face layer: it follows the lid only around the outer corner, where the wing hid the end of the
 * under-eye shading.
 */
export function attachEye(m: Mesh, eyes: EyeCurve[], T: LidTuning, skin: boolean): void {
  m.ya = new Float32Array(m.n); m.yl = new Float32Array(m.n); m.ym = new Float32Array(m.n);
  m.sq = new Float32Array(m.n); m.fall = new Float32Array(m.n);
  const mid = eyes.reduce((s, e) => s + e.x0 + e.x1, 0) / (2 * eyes.length);
  const info = eyes.map(e => ({
    dmid: Math.max(...e.yu.map((v, i) => (0.94 - T.rise) * (e.yl[i] - v))),
    outerLeft: eyes.length > 1 ? (e.x0 + e.x1) / 2 < mid : true,
  }));
  for (let k = 0; k < m.n; k++) {
    const x = m.rest[2 * k];
    let ei = 0, best = Infinity;
    eyes.forEach((c, i) => { const d = Math.abs(x - (c.x0 + c.x1) / 2); if (d < best) { best = d; ei = i; } });
    const e = eyes[ei], { dmid, outerLeft } = info[ei];
    let yu = sampleCurve(e.yu, e.x0, e.x1, x), yl = sampleCurve(e.yl, e.x0, e.x1, x);
    const out = x < e.x0 ? e.x0 - x : x > e.x1 ? x - e.x1 : 0;
    if (out > 0) { // past a corner the opening pinches shut; the lash wing just rides along
      const g = (yl - yu) * (1 - sstep(0, 6, out)), c = (yu + yl) / 2;
      yu = c - g / 2; yl = c + g / 2;
    }
    const h = yl - yu, a = yu + 0.06 * h;
    const need = yl - T.rise * h - a;
    const u = (clamp(x, e.x0, e.x1) - e.x0) / (e.x1 - e.x0), fromOuter = outerLeft ? u : 1 - u;
    const pastOuter = fromOuter === 0 ? out : 0;
    const floor = dmid * (T.cornerOut + (T.cornerIn - T.cornerOut) * fromOuter) - T.wingTilt * pastOuter;
    const drop = 0.5 * (need + floor + Math.sqrt((need - floor) ** 2 + 16)); // soft max
    m.ya[k] = a; m.yl[k] = yl; m.ym[k] = a + drop;
    if (skin) {
      const wx = out > 0 ? (pastOuter > 0 ? 1 - sstep(16, 36, out) : 0) : 1 - sstep(0.12, 0.4, fromOuter);
      m.sq[k] = 0;
      m.fall[k] = wx * sstep(a - 50, a - 16, m.rest[2 * k + 1]);
    } else {
      m.sq[k] = T.squashMid + (T.squashCorner - T.squashMid) * (1 - sstep(0.04, 0.3, Math.min(u, 1 - u)));
      m.fall[k] = 1 - sstep(36, 60, out);
    }
  }
}

/** The ears ride on the face outline at their own height, so they turn and nod exactly like the cheek edge. */
export function attachOutline(m: Mesh, R: Rig, F: FaceOutline): void {
  m.ue = new Float32Array(m.n);
  const rows = F.left.length;
  for (let k = 0; k < m.n; k++) {
    const x = m.rest[2 * k], side = x < R.cx ? F.left : F.right;
    const r = clamp(Math.round(m.rest[2 * k + 1] - F.y0), 0, rows - 1);
    let ex = side[r];
    for (let s = 1; ex == null && s < rows; s++) { // nearest row that has face
      if (r - s >= 0 && side[r - s] != null) ex = side[r - s];
      else if (r + s < rows && side[r + s] != null) ex = side[r + s];
    }
    m.ue[k] = clamp(((ex ?? x) - R.cx) / R.rx, -1, 1);
  }
}

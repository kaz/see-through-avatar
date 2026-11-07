// Geometry derived from the landmarks, the per-frame pose, and the head / body transforms.
import type { AvatarPackage } from './format';
import { clamp, sstep } from './math';

export interface MouthRig {
  x0: number;
  x1: number;
  ys: number[];
  cx: number;
  /** Half width of the closed mouth. */
  hw: number;
  /** How far the lower lip drops at full open with height 1. */
  baseD: number;
  /** y of the lip line at the middle. */
  mid: number;
}

export interface Rig {
  W: number;
  H: number;
  /** Face cylinder: centre and radii. */
  cx: number; cy: number; rx: number; ry: number;
  /** Pivot of the head tilt. */
  px: number; py: number;
  /** Hair sways from rootY down to the tips. */
  rootY: number; tipFront: number; tipBack: number;
  /** Body: bottom of the frame, shoulder band that lifts with the breath. */
  by: number; sy0: number; sy1: number;
  /** Neck band blending from body (below) to head (above). */
  nb0: number; nb1: number;
  mouth: MouthRig;
}

export function deriveRig(p: AvatarPackage): Rig {
  const L = p.landmarks;
  const [fx0, fy0, fx1, fy1] = L.face, fh = fy1 - fy0;
  const top = Math.min(L.frontHair[1], L.backHair[1]);
  const ml = L.mouthLine, mw = ml.x1 - ml.x0;
  return {
    W: p.size[0], H: p.size[1],
    cx: (fx0 + fx1) / 2, cy: fy0 + fh * 0.45, rx: (fx1 - fx0) / 2, ry: fh / 2,
    px: (fx0 + fx1) / 2, py: fy1 - fh * 0.05,
    rootY: top + (fy0 - top) * 0.55,
    tipFront: L.frontHair[3], tipBack: Math.max(L.backHair[3], L.frontHair[3]),
    by: p.size[1], sy0: L.topwear[1], sy1: L.topwear[1] + (L.topwear[3] - L.topwear[1]) * 0.6,
    nb0: fy1 - fh * 0.12, nb1: fy1 + fh * 0.12,
    mouth: {
      x0: ml.x0, x1: ml.x1, ys: ml.ys, cx: (ml.x0 + ml.x1) / 2, hw: mw / 2, baseD: mw * 0.17,
      mid: ml.ys[ml.ys.length >> 1],
    },
  };
}

/** Values the motion produces every frame and the deformers read. */
export interface Pose {
  breath: number;
  roll: number;
  yaw: number;
  pitch: number;
  /** Body sway (px) and head offset (px). */
  bx: number; hx: number; hy: number;
  /** 0 = open, 1 = closed. */
  blink: number;
  /** Iris offset (px). */
  gx: number; gy: number;
  hairLag: number;
  breezeA: number; breezePh: number; breezePh2: number;
  /** 0..1 */
  mouthOpen: number;
  /** cos / sin of roll, kept in sync by syncRoll(). */
  cos: number; sin: number;
}

export const neutralPose = (): Pose => ({
  breath: 0, roll: 0, yaw: 0, pitch: 0, bx: 0, hx: 0, hy: 0, blink: 0, gx: 0, gy: 0,
  hairLag: 0, breezeA: 0, breezePh: 0, breezePh2: 0, mouthOpen: 0, cos: 1, sin: 0,
});

export function syncRoll(P: Pose): void { P.cos = Math.cos(P.roll); P.sin = Math.sin(P.roll); }

/** Output of the transforms below (avoids allocating per vertex). */
export const OUT = { x: 0, y: 0 };

/**
 * Head: a point on the face cylinder shifts with yaw / pitch by how far it sits toward the viewer,
 * then everything turns around the pivot. uo overrides the point's own cylinder position.
 */
export function head(R: Rig, P: Pose, x: number, y: number, cyl: number, z: number, uo?: number): void {
  const u = uo ?? clamp((x - R.cx) / R.rx, -1, 1), v = clamp((y - R.cy) / R.ry, -1, 1);
  x += P.yaw * R.rx * (0.9 * cyl * Math.sqrt(1 - u * u) + z);
  y += P.pitch * (R.ry * 0.9 * cyl * Math.sqrt(1 - v * v) + R.rx * z);
  const dx = x - R.px, dy = y - R.py;
  OUT.x = R.px + dx * P.cos - dy * P.sin + P.hx;
  OUT.y = R.py + dx * P.sin + dy * P.cos + P.hy;
}

/** Head without the cylinder (used for the top of the neck). */
export function headRigid(R: Rig, P: Pose, x: number, y: number): void {
  x += P.yaw * R.rx * 0.2;
  const dx = x - R.px, dy = y - R.py;
  OUT.x = R.px + dx * P.cos - dy * P.sin + P.hx;
  OUT.y = R.py + dx * P.sin + dy * P.cos + P.hy;
}

/** Body: breathes from the bottom of the frame, shoulders lift a little. */
export function torso(R: Rig, P: Pose, x: number, y: number, intensity: number): void {
  const b = P.breath * intensity;
  const lift = 1 - sstep(R.sy0, R.sy1, y);
  OUT.x = R.cx + (x - R.cx) * (1 + 0.0025 * b) + P.bx;
  OUT.y = R.by - (R.by - y) * (1 + 0.006 * b) - 1.4 * b * lift;
}

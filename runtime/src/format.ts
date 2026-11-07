// Avatar package format (avatar.json). See ARCHITECTURE.md.

export const FORMAT = 'see-through-avatar/1';

/** [x0, y0, x1, y1] in package pixels. */
export type Box = [number, number, number, number];
/** [x, y, w, h] in package pixels. */
export type Rect = [number, number, number, number];

export type Role = 'torso' | 'neck' | 'head' | 'hair' | 'eye' | 'iris' | 'brow' | 'lipU' | 'lipL';

export interface PartSpec {
  name: string;
  /** Image path relative to avatar.json, or a data: URL. */
  file: string;
  rect: Rect;
  role: Role;
  /** For role "hair": which hair mass it is (front hair sways from the root down to its own tips). */
  hair?: 'front' | 'back';
  /** How much the part follows the face cylinder when the head turns (0..1). */
  cyl?: number;
  /** Depth offset in face radii, + toward the viewer. */
  z?: number;
  /** Mesh cell size in px [x, y]. */
  mesh?: [number, number];
  /** Face: the chin drops with the jaw. */
  jaw?: boolean;
  /** Face: skin around the outer eye corners follows the eyelid. */
  lidSkin?: boolean;
  /** Ears: move exactly like the face outline at the same height. */
  followOutline?: boolean;
}

export interface EyeCurve {
  x0: number;
  x1: number;
  /** Top edge of the eye opening, sampled evenly from x0 to x1. */
  yu: number[];
  /** Bottom edge (lower lid line), same sampling. */
  yl: number[];
}

export interface MouthLine {
  x0: number;
  x1: number;
  /** y of the line between the lips, sampled evenly from x0 to x1. */
  ys: number[];
}

export interface FaceOutline {
  y0: number;
  /** Left / right edge of the face on each row from y0 (null where the row has no face). */
  left: (number | null)[];
  right: (number | null)[];
}

export interface Landmarks {
  face: Box;
  frontHair: Box;
  backHair: Box;
  topwear: Box;
  eyes: EyeCurve[];
  mouthLine: MouthLine;
  faceOutline?: FaceOutline;
}

export interface LidTuning {
  /** Share of the eye opening the lower lid comes up when closing. */
  rise: number;
  /** Minimum upper-lid drop at the outer / inner corner, as a share of the middle drop. */
  cornerOut: number;
  cornerIn: number;
  /** Per px past the outer corner, how much less the lash wing drops. */
  wingTilt: number;
  /** Height (px) of the lash band above the lid edge that flattens while closing. */
  band: number;
  squashMid: number;
  squashCorner: number;
}

export interface MouthSize {
  /** Share of the closed mouth's width that opens (0.3..1). */
  width: number;
  /** Multiplier on how far the lower lip drops (0..2). */
  height: number;
}

export interface Tuning {
  motion?: { intensity?: number; hairGain?: number };
  mouth?: Partial<MouthSize>;
  lid?: Partial<LidTuning>;
}

export interface AvatarPackage {
  format: typeof FORMAT;
  name: string;
  size: [number, number];
  parts: PartSpec[];
  landmarks: Landmarks;
  tuning?: Tuning;
}

export const DEFAULT_LID: LidTuning = {
  rise: 0.2, cornerOut: 0.45, cornerIn: 0.2, wingTilt: 0.15, band: 22, squashMid: 0.15, squashCorner: 0.55,
};
export const DEFAULT_MOUTH: MouthSize = { width: 0.8, height: 1 };

const ROLES: Role[] = ['torso', 'neck', 'head', 'hair', 'eye', 'iris', 'brow', 'lipU', 'lipL'];

/** Throws with a readable message when the package is not something this runtime can draw. */
export function validatePackage(p: unknown): AvatarPackage {
  const fail = (msg: string): never => { throw new Error(`avatar package: ${msg}`); };
  if (!p || typeof p !== 'object') fail('not an object');
  const a = p as AvatarPackage;
  if (a.format !== FORMAT) fail(`unsupported format "${String(a.format)}" (expected ${FORMAT})`);
  if (!Array.isArray(a.size) || a.size.length !== 2) fail('size must be [w, h]');
  if (!Array.isArray(a.parts) || a.parts.length === 0) fail('parts is empty');
  for (const part of a.parts) {
    if (!part.name || !part.file) fail('every part needs name and file');
    if (!Array.isArray(part.rect) || part.rect.length !== 4) fail(`part "${part.name}" needs rect [x, y, w, h]`);
    if (!ROLES.includes(part.role)) fail(`part "${part.name}" has unknown role "${String(part.role)}"`);
  }
  const L = a.landmarks;
  if (!L) fail('landmarks missing');
  for (const k of ['face', 'frontHair', 'backHair', 'topwear'] as const) {
    if (!Array.isArray(L[k]) || L[k].length !== 4) fail(`landmarks.${k} must be [x0, y0, x1, y1]`);
  }
  if (!Array.isArray(L.eyes) || L.eyes.length === 0) fail('landmarks.eyes is empty');
  if (!L.mouthLine || !Array.isArray(L.mouthLine.ys) || L.mouthLine.ys.length < 2) fail('landmarks.mouthLine missing');
  if (a.parts.some(q => q.followOutline) && !L.faceOutline) fail('a part follows the face outline but landmarks.faceOutline is missing');
  return a;
}

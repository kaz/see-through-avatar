// CPU counterparts of the vertex shaders in runtime/src/deform.ts.
import { lipDrop, type DeformCtx } from '../deform';
import type { PartSpec } from '../format';
import type { Mesh } from '../mesh';
import type { Rig, Pose, MouthRig } from '../rig';
import { clamp, sampleCurve, sstep } from '../math';

interface DeformPart { spec: PartSpec; mesh: Mesh; positions: Float32Array }

/** Output of the transforms below (avoids allocating per vertex). */
const OUT = { x: 0, y: 0 };

/**
 * Head: a point on the face cylinder shifts with yaw / pitch by how far it sits toward the viewer,
 * then everything turns around the pivot. uo overrides the point's own cylinder position.
 */
function head(R: Rig, P: Pose, x: number, y: number, cyl: number, z: number, uo?: number): void {
  const u = uo ?? clamp((x - R.cx) / R.rx, -1, 1), v = clamp((y - R.cy) / R.ry, -1, 1);
  x += P.yaw * R.rx * (0.9 * cyl * Math.sqrt(1 - u * u) + z);
  y += P.pitch * (R.ry * 0.9 * cyl * Math.sqrt(1 - v * v) + R.rx * z);
  const dx = x - R.px, dy = y - R.py;
  OUT.x = R.px + dx * P.cos - dy * P.sin + P.hx;
  OUT.y = R.py + dx * P.sin + dy * P.cos + P.hy;
}

/** Head without the cylinder (used for the top of the neck). */
function headRigid(R: Rig, P: Pose, x: number, y: number): void {
  x += P.yaw * R.rx * 0.2;
  const dx = x - R.px, dy = y - R.py;
  OUT.x = R.px + dx * P.cos - dy * P.sin + P.hx;
  OUT.y = R.py + dx * P.sin + dy * P.cos + P.hy;
}

/** Body: breathes from the bottom of the frame, shoulders lift a little. */
function torso(R: Rig, P: Pose, x: number, y: number, intensity: number): void {
  const b = P.breath * intensity;
  const lift = 1 - sstep(R.sy0, R.sy1, y);
  OUT.x = R.cx + (x - R.cx) * (1 + 0.0025 * b) + P.bx;
  OUT.y = R.by - (R.by - y) * (1 + 0.006 * b) - 1.4 * b * lift;
}

function lid(y: number, ya: number, yl: number, ym: number, sq: number, c: number, band: number): number {
  if (c <= 0) return y;
  const sTop = c * (ym - ya), sBot = c * (ym - yl);
  if (y <= ya) return y + sTop + c * sq * Math.min(ya - y, band);
  if (y < yl) return y + sTop + ((sBot - sTop) * (y - ya)) / (yl - ya);
  const fade = Math.max(10, 2 * Math.abs(ym - yl));
  return y + sBot * (1 - sstep(yl + 3, yl + 3 + fade, y));
}

/** How much each column of the mouth opens: 1 in the middle, 0 before the corners (the outer part stays closed). */
function mouthProf(M: MouthRig, x: number, span: number): number {
  const t = (x - M.cx) / (M.hw * span);
  if (t <= -1 || t >= 1) return 0;
  return Math.pow(1 - t * t, 0.75);
}
/** As the jaw drops the corners draw in a little. */
const mouthNarrow = (o: number): number => 1 - 0.1 * o;


export function deformPart(part: DeformPart, C: DeformCtx): void {
  const { spec, mesh: m, positions: pos } = part, { R, P } = C, role = spec.role;
  const rest = m.rest, cyl = spec.cyl ?? 1, z = spec.z ?? 0;
  const tip = spec.hair === 'front' ? R.tipFront : R.tipBack;
  const M = R.mouth, D = lipDrop(M, C.mouth), o = P.mouthOpen;
  for (let k = 0; k < m.n; k++) {
    let x = rest[2 * k], y = rest[2 * k + 1];
    if (role === 'torso') {
      torso(R, P, x, y, C.intensity);
    } else if (role === 'neck') {
      torso(R, P, x, y, C.intensity);
      const tx = OUT.x, ty = OUT.y, w = 1 - sstep(R.nb0, R.nb1, y);
      headRigid(R, P, x, y);
      OUT.x = tx + (OUT.x - tx) * w; OUT.y = ty + (OUT.y - ty) * w;
    } else {
      if (role === 'hair') {
        const w = Math.pow(sstep(R.rootY, tip, y), 1.4);
        if (w > 0) x += w * (P.hairLag + P.breezeA * (0.65 * Math.sin(P.breezePh + x * 0.0065) + 0.35 * Math.sin(P.breezePh2 + y * 0.012)));
      } else if (role === 'eye' || role === 'iris') {
        if (role === 'iris') { x += P.gx; y += P.gy; }
        if (m.ya) y = lid(y, m.ya[k], m.yl![k], m.ym![k], m.sq![k], P.blink * m.fall![k], C.lid.band);
      } else if (role === 'brow') {
        y += P.blink * 1.3;
      } else if (role === 'lipU' || role === 'lipL') {
        if (o > 0) {
          const pr = mouthProf(M, x, C.mouth.width);
          y += role === 'lipL' ? o * D * pr : -o * D * 0.14 * pr;
          x = M.cx + (x - M.cx) * mouthNarrow(o);
        }
      } else {
        if (spec.lidSkin && m.ya && P.blink > 0) y = lid(y, m.ya[k], m.yl![k], m.ym![k], 0, P.blink * m.fall![k], C.lid.band);
        if (spec.jaw && o > 0) {
          // the chin drops with the jaw; the face edges near the ears barely move
          y += o * D * 0.55 * sstep(M.mid - 6, M.mid + 40, y) * (1 - sstep(0.35 * R.rx, 0.95 * R.rx, Math.abs(x - M.cx)));
        }
      }
      head(R, P, x, y, cyl, z, m.ue ? m.ue[k] : undefined);
    }
    pos[2 * k] = OUT.x; pos[2 * k + 1] = OUT.y;
  }
}

/** Inside of the mouth: a strip from the upper lip edge to the lower lip edge, tucked 1.5px under each lip. */
export class InnerMouth {
  readonly N = 28;
  readonly pos = new Float32Array(this.N * 4);
  /** Per vertex (u across the mouth -1..1, px from the top edge, gap height px). */
  readonly meta = new Float32Array(this.N * 6);
  readonly idx: Uint16Array;
  visible = false;

  constructor() {
    this.idx = new Uint16Array((this.N - 1) * 6);
    for (let i = 0; i < this.N - 1; i++) { const a = 2 * i; this.idx.set([a, a + 2, a + 1, a + 1, a + 2, a + 3], i * 6); }
  }

  update(C: DeformCtx): void {
    const { R, P } = C, M = R.mouth, o = P.mouthOpen, D = lipDrop(M, C.mouth);
    this.visible = o > 0.02;
    if (!this.visible) return;
    for (let i = 0; i < this.N; i++) {
      const x = M.x0 + ((M.x1 - M.x0) * i) / (this.N - 1), ly = sampleCurve(M.ys, M.x0, M.x1, x), pr = mouthProf(M, x, C.mouth.width);
      const top = ly - o * D * 0.14 * pr - 1.5, bot = ly + o * D * pr + 1.5, gap = bot - top;
      const xs = M.cx + (x - M.cx) * mouthNarrow(o), u = (x - M.cx) / (M.hw * C.mouth.width);
      head(R, P, xs, top, 1, 0.03); this.pos[4 * i] = OUT.x; this.pos[4 * i + 1] = OUT.y;
      head(R, P, xs, bot, 1, 0.03); this.pos[4 * i + 2] = OUT.x; this.pos[4 * i + 3] = OUT.y;
      this.meta.set([u, 0, gap, u, gap, gap], 6 * i);
    }
  }
}

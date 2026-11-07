// Moves every vertex for the current pose.
import type { LidTuning, MouthSize, PartSpec } from './format';
import { lid, type Mesh } from './mesh';
import { sampleCurve, sstep } from './math';
import { head, headRigid, OUT, torso, type MouthRig, type Pose, type Rig } from './rig';

export interface DeformPart { spec: PartSpec; mesh: Mesh }

export interface DeformCtx {
  R: Rig;
  P: Pose;
  intensity: number;
  mouth: MouthSize;
  lid: LidTuning;
}

/** How much each column of the mouth opens: 1 in the middle, 0 before the corners (the outer part stays closed). */
export function mouthProf(M: MouthRig, x: number, span: number): number {
  const t = (x - M.cx) / (M.hw * span);
  if (t <= -1 || t >= 1) return 0;
  return Math.pow(1 - t * t, 0.75);
}
/** As the jaw drops the corners draw in a little. */
export const mouthNarrow = (o: number): number => 1 - 0.1 * o;
export const lipDrop = (M: MouthRig, size: MouthSize): number => M.baseD * size.height;

export function deformPart(part: DeformPart, C: DeformCtx): void {
  const { spec, mesh: m } = part, { R, P } = C, role = spec.role;
  const rest = m.rest, pos = m.pos, cyl = spec.cyl ?? 1, z = spec.z ?? 0;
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

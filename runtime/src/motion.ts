// Idle motion: breathing, head sway, blinks, glances, hair on a spring, and the mouth following its target.
import { between, clamp, makeRng, TAU, type Rng } from './math';
import { syncRoll, type Pose, type Rig } from './rig';

interface BlinkState { start: number; next: number; dbl: boolean }

export class Motion {
  private rng: Rng;
  private phase: number[];
  private blinkS: BlinkState;
  private gaze = { x: 0, y: 0, tx: 0, ty: 0, next: 0 };
  private hair = { p: null as number | null, v: 0 };
  /** Smoothed mouth opening (0..1). */
  mouth = 0;
  /** How fast the mouth follows its target (1 = opens in ~35 ms, closes in ~75 ms; 0.5 = twice as slow). */
  mouthSpeed = 1;

  constructor(private R: Rig, private hairGain: number, seed?: number) {
    this.rng = makeRng(seed);
    this.phase = Array.from({ length: 9 }, () => this.rng());
    this.blinkS = { start: -1, next: between(this.rng, 0.8, 2.6), dbl: false };
  }

  /** Blink curve: quick close, short hold, slower open; sometimes a second blink right after. */
  private blink(t: number): number {
    const s = this.blinkS;
    if (s.start < 0) { if (t < s.next) return 0; s.start = t; }
    const e = t - s.start, C = 0.07, Hd = 0.04, Op = 0.15;
    if (e < C) { const u = e / C; return u * u; }
    if (e < C + Hd) return 1;
    if (e < C + Hd + Op) { const u = (e - C - Hd) / Op; return (1 - u) * (1 - u); }
    s.start = -1;
    if (!s.dbl && this.rng() < 0.2) { s.next = t + 0.12; s.dbl = true; }
    else { s.next = t + between(this.rng, 2.2, 5.6); s.dbl = false; }
    return 0;
  }

  /**
   * t: motion clock (stops while paused), dt: its step (0 while paused), rdt: real frame time (the mouth keeps
   * following the audio while paused). mouthTarget: 0..1.
   */
  update(P: Pose, t: number, dt: number, rdt: number, I: number, mouthTarget: number): void {
    const ph = this.phase, R = this.R;
    const bp = TAU * (t / 4.6 + ph[0]);
    const b = 0.5 - 0.5 * Math.cos(bp + 0.35 * Math.sin(bp)); // inhale a little quicker than exhale
    P.breath = b;
    P.roll = I * (0.021 * Math.sin(TAU * (0.058 * t + ph[1])) + 0.011 * Math.sin(TAU * (0.137 * t + ph[2])));
    P.yaw = I * (0.042 * Math.sin(TAU * (0.044 * t + ph[3])) + 0.018 * Math.sin(TAU * (0.109 * t + ph[4])));
    P.pitch = I * (0.014 * Math.sin(TAU * (0.067 * t + ph[5])) + 0.010 * (b - 0.5));
    P.bx = I * 1.8 * Math.sin(TAU * (0.029 * t + ph[6]));
    P.hx = P.bx * 1.25;
    P.hy = -I * 2.4 * b;

    P.blink = this.blink(t);

    const g = this.gaze;
    if (t >= g.next) {
      const look = this.rng() < 0.55;
      g.tx = look ? between(this.rng, -2.6, 2.6) : 0; g.ty = look ? between(this.rng, -0.8, 0.5) : 0;
      g.next = t + between(this.rng, 1.4, 4.2);
    }
    const a = dt > 0 ? 1 - Math.exp(-dt / 0.045) : 0;
    g.x += (g.tx - g.x) * a; g.y += (g.ty - g.y) * a;
    P.gx = clamp(g.x - P.yaw * R.rx * 0.35, -3.4, 3.4); P.gy = g.y;

    // Hair mass trails the crown on a soft spring, plus a slow breeze.
    const crown = P.roll * (R.py - R.rootY) + P.yaw * R.rx * 0.6 + P.hx;
    const hs = this.hair;
    if (hs.p === null) { hs.p = crown; hs.v = 0; }
    if (dt > 0) {
      const w0 = TAU * 0.6, z = 0.3, steps = Math.ceil(dt * 120), h = dt / steps;
      for (let i = 0; i < steps; i++) { hs.v += (w0 * w0 * (crown - hs.p) - 2 * z * w0 * hs.v) * h; hs.p += hs.v * h; }
    }
    P.hairLag = (hs.p - crown) * this.hairGain * 1.6;
    P.breezeA = I * this.hairGain * 2.4;
    P.breezePh = TAU * (0.23 * t + ph[7]);
    P.breezePh2 = TAU * (0.41 * t + ph[8]);

    // The mouth opens quickly and closes a little slower.
    if (rdt > 0) {
      const tau = (mouthTarget > this.mouth ? 0.035 : 0.075) / this.mouthSpeed;
      this.mouth += (mouthTarget - this.mouth) * (1 - Math.exp(-rdt / tau));
    }
    P.mouthOpen = this.mouth;
    P.pitch += 0.008 * this.mouth * I; // a slight nod on louder syllables
    syncRoll(P);
  }
}

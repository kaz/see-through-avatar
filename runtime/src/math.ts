export const TAU = Math.PI * 2;

export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);

/** Smoothstep from a to b. */
export const sstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export type Rng = () => number;

/** Math.random, or a small seeded generator (mulberry32) when a seed is given. */
export function makeRng(seed?: number): Rng {
  if (seed === undefined) return Math.random;
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const between = (rng: Rng, a: number, b: number): number => a + rng() * (b - a);

/** Linear sample of evenly spaced values over [x0, x1]. */
export function sampleCurve(ys: ArrayLike<number>, x0: number, x1: number, x: number): number {
  const n = ys.length, t = ((clamp(x, x0, x1) - x0) / (x1 - x0)) * (n - 1);
  const i = Math.min(n - 2, Math.floor(t)), f = t - i;
  return ys[i] + (ys[i + 1] - ys[i]) * f;
}

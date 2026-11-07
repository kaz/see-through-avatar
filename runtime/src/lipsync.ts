// Volume-based lip-sync: how loud the connected audio is → how far the mouth opens.
import { clamp } from './math';

export class VolumeLipSync {
  private node: AudioNode | null = null;
  private analyser: AnalyserNode | null = null;
  private buf: Float32Array<ArrayBuffer> = new Float32Array(0);
  private peak = -30;

  get active(): boolean { return this.analyser !== null; }

  connect(node: AudioNode): void {
    this.disconnect();
    const an = node.context.createAnalyser();
    an.fftSize = 2048; an.smoothingTimeConstant = 0.3;
    node.connect(an);
    this.node = node; this.analyser = an;
    this.buf = new Float32Array(an.fftSize);
    this.peak = -30;
  }

  disconnect(): void {
    if (this.node && this.analyser) { try { this.node.disconnect(this.analyser); } catch { /* already gone */ } }
    this.node = null; this.analyser = null;
  }

  /**
   * Mouth target 0..1. The level is measured against the recent peak, so quiet and loud sources both
   * open the mouth fully on their louder syllables.
   */
  sample(dt: number): number {
    const an = this.analyser;
    if (!an) return 0;
    an.getFloatTimeDomainData(this.buf);
    let s = 0;
    for (let i = 0; i < this.buf.length; i++) s += this.buf[i] * this.buf[i];
    const db = 20 * Math.log10(Math.sqrt(s / this.buf.length) + 1e-9);
    this.peak = Math.max(db, this.peak - 4 * dt, -40);
    const floor = this.peak - 30;
    return db < -58 ? 0 : Math.pow(clamp((db - floor) / 30, 0, 1), 1.15);
  }
}

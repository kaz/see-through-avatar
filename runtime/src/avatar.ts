// Avatar: loads a package, runs the motion loop, draws into a canvas.
import { DEFAULT_LID, DEFAULT_MOUTH, validatePackage, type AvatarPackage, type Landmarks, type LidTuning, type MouthSize, type Rect, type Role } from './format';
import type { DeformCtx } from './deform';
import { VolumeLipSync } from './lipsync';
import { attachEye, attachOutline, makeMesh } from './mesh';
import { clamp } from './math';
import { Motion } from './motion';
import { Renderer } from './render';
import { deriveRig, neutralPose, syncRoll, type Pose, type Rig } from './rig';

export type AvatarRenderer = Pick<Renderer, 'maxIndex' | 'addPart' | 'addInner' | 'draw' | 'renderPixels' | 'dispose'>;

export interface AvatarOptions {
  /** Built-in drawing backend. Default: 'webgl'. CPU mode loads CanvasKit on demand. */
  renderer?: 'webgl' | 'cpu';
  /** Supply a custom backend in place of the selected built-in renderer. */
  createRenderer?: (canvas: HTMLCanvasElement) => AvatarRenderer;
  /** Called after a live frame is drawn. Used for benchmarking. */
  onFrame?: (drawMs: number, mouthOpen: number) => void;
  /** Start moving right away. Default: true unless the OS asks to reduce motion. */
  autoplay?: boolean;
  /** Motion size (1 = as tuned). Default: the package's tuning.motion.intensity or 1. */
  intensity?: number;
  /** Cap on devicePixelRatio for the drawing buffer. Default 2. */
  maxPixelRatio?: number;
  /** Upper limit on the frames drawn per second. Default: no limit (every refresh of the display). */
  maxFps?: number;
  /**
   * Keep drawing while the canvas is not visible on the page (scrolled out of view, display: none, not in the
   * document), e.g. to feed captureStream(). Default false: nothing is drawn and the motion waits.
   */
  alwaysDraw?: boolean;
  /** Fix the random timing of blinks and glances (for screenshots and tests). */
  seed?: number;
  /** Base URL for part images when the package is passed as an object. Default: the page URL. */
  baseUrl?: string | URL;
}

/** Pose values the inspector can pin (all optional; unpinned values keep moving). */
export interface InspectPose {
  yaw?: number; pitch?: number; roll?: number; breath?: number;
  /** 0 = open, 1 = closed */
  blink?: number;
  gazeX?: number; gazeY?: number;
  /** 0..1 */
  mouthOpen?: number;
}

export interface PartInfo { name: string; role: Role; color: string }

/** For tools like preview/: pinned poses, part colours, off-screen snapshots. Apps do not need this. */
export interface Inspector {
  /** Number of animation frames drawn to the live canvas (excludes snapshots). */
  readonly framesDrawn: number;
  readonly size: [number, number];
  readonly parts: PartInfo[];
  readonly landmarks: Landmarks;
  /** Colour each part (to see how the layers are split). */
  setTint(on: boolean): void;
  /** Pin pose values; null releases them. */
  setPose(pose: InspectPose | null): void;
  /** Current pose values, for read-outs. */
  readonly pose: Readonly<Required<InspectPose>>;
  /** Renders one still frame of the given pose (everything else neutral) into a new 2D canvas. */
  snapshot(pose: InspectPose, rect?: Rect, scale?: number): HTMLCanvasElement;
}

const PREFERS_REDUCED = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function partColor(i: number): [number, number, number] {
  const h = (i * 137.508) % 360, s = 0.62, l = 0.56; // golden-angle hues
  const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}
const css = (c: [number, number, number]) => `rgb(${c.map(v => Math.round(v * 255)).join(',')})`;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error(`could not load ${src.startsWith('data:') ? 'an embedded image' : src}`));
    im.src = src;
  });
}

/** Loads an avatar package (URL of avatar.json, or the parsed object) and starts drawing into canvas. */
export async function createAvatar(canvas: HTMLCanvasElement, source: string | URL | AvatarPackage, options: AvatarOptions = {}): Promise<Avatar> {
  let raw: unknown, base: URL;
  if (typeof source === 'string' || source instanceof URL) {
    base = new URL(source, location.href);
    const res = await fetch(base);
    if (!res.ok) throw new Error(`could not load ${base.href} (${res.status})`);
    raw = await res.json();
  } else {
    raw = source;
    base = new URL(options.baseUrl ?? location.href, location.href);
  }
  const pkg = validatePackage(raw);
  const [images, createRenderer] = await Promise.all([
    Promise.all(pkg.parts.map(p => loadImage(p.file.startsWith('data:') ? p.file : new URL(p.file, base).href))),
    options.createRenderer ?? (options.renderer === 'cpu'
      ? import('./cpu/renderer.js').then(module => module.loadCpuRenderer(pkg.size))
      : undefined),
  ]);
  return new Avatar(canvas, pkg, images, { ...options, createRenderer });
}

export class Avatar {
  /** Package name. */
  readonly name: string;
  readonly inspect: Inspector;

  private renderer: AvatarRenderer;
  private onFrame?: AvatarOptions['onFrame'];
  private R: Rig;
  private P: Pose = neutralPose();
  private motion: Motion;
  private lip = new VolumeLipSync();
  private lid: LidTuning;
  private mouth: MouthSize;
  private _intensity: number;
  private _playing: boolean;
  private tint = false;
  private pinned: InspectPose | null = null;
  private clock = 0;
  private framesDrawn = 0;
  private last = performance.now();
  private dirty = true;
  /** Pending animation frame, 0 while the loop is stopped (nothing moving, or the canvas is off screen). */
  private raf = 0;
  private disposed = false;
  private resize: ResizeObserver | null = null;
  private watch: IntersectionObserver | null = null;
  /** The canvas is visible on the page (assumed until the observer says otherwise). */
  private onScreen = true;
  private _alwaysDraw: boolean;
  /** Infinity = no limit. */
  private _maxFps = Infinity;
  /** With maxFps: the time (ms) before which the next frame is skipped. */
  private due = 0;
  private maxDpr: number;

  /** Use createAvatar(). */
  constructor(private canvas: HTMLCanvasElement, private pkg: AvatarPackage, images: HTMLImageElement[], options: AvatarOptions = {}) {
    if (options.renderer === 'cpu' && !options.createRenderer) {
      throw new Error('Use await createAvatar() to initialize the CPU renderer');
    }
    this.name = pkg.name;
    const T = pkg.tuning ?? {};
    this.lid = { ...DEFAULT_LID, ...T.lid };
    this.mouth = { ...DEFAULT_MOUTH, ...T.mouth };
    this._intensity = options.intensity ?? T.motion?.intensity ?? 1;
    this._playing = options.autoplay ?? !PREFERS_REDUCED();
    this.maxDpr = options.maxPixelRatio ?? 2;
    this._alwaysDraw = options.alwaysDraw ?? false;
    if (options.maxFps !== undefined) this.maxFps = options.maxFps;
    this.R = deriveRig(pkg);
    this.motion = new Motion(this.R, T.motion?.hairGain ?? 1, options.seed);
    this.onFrame = options.onFrame;
    this.renderer = options.createRenderer?.(canvas) ?? new Renderer(canvas);

    const L = pkg.landmarks, maxVerts = this.renderer.maxIndex > 65535 ? 4_000_000 : 65535;
    const firstLowerLip = pkg.parts.findIndex(p => p.role === 'lipL');
    try {
      pkg.parts.forEach((spec, i) => {
        const mesh = makeMesh(spec.rect, spec.mesh ?? [12, 12], maxVerts);
        if (spec.role === 'eye' || spec.role === 'iris') attachEye(mesh, L.eyes, this.lid, false);
        else if (spec.lidSkin) attachEye(mesh, L.eyes, this.lid, true);
        if (spec.followOutline && L.faceOutline) attachOutline(mesh, this.R, L.faceOutline);
        this.renderer.addPart(spec, mesh, images[i], partColor(i), i === firstLowerLip);
      });
      if (firstLowerLip >= 0) this.renderer.addInner(this.R);
    } catch (err) {
      this.renderer.dispose();
      throw err;
    }

    const colors = pkg.parts.map((_, i) => css(partColor(i)));
    const self = this;
    this.inspect = {
      get framesDrawn() { return self.framesDrawn; },
      size: [pkg.size[0], pkg.size[1]],
      parts: pkg.parts.map((p, i) => ({ name: p.name, role: p.role, color: colors[i] })),
      landmarks: pkg.landmarks,
      setTint(on) { self.tint = on; self.invalidate(); },
      setPose(pose) { self.pinned = pose; self.invalidate(); },
      get pose() {
        const P = self.P;
        return { yaw: P.yaw, pitch: P.pitch, roll: P.roll, breath: P.breath, blink: P.blink, gazeX: P.gx, gazeY: P.gy, mouthOpen: P.mouthOpen };
      },
      snapshot: (pose, rect, scale) => this.snapshot(pose, rect, scale),
    };

    this.fit();
    if (typeof ResizeObserver === 'function') { this.resize = new ResizeObserver(() => this.fit()); this.resize.observe(canvas); }
    if (typeof IntersectionObserver === 'function') {
      this.watch = new IntersectionObserver(entries => { this.onScreen = entries[entries.length - 1].isIntersecting; this.syncLoop(); });
      this.watch.observe(canvas);
    }
    this.invalidate();
  }

  // ---------- playback ----------
  get playing(): boolean { return this._playing; }
  play(): void { this._playing = true; this.invalidate(); }
  pause(): void { this._playing = false; this.invalidate(); }

  /** Motion size (1 = as tuned; 0.4..4 is a sensible range). */
  get intensity(): number { return this._intensity; }
  set intensity(v: number) { this._intensity = clamp(v, 0, 8); this.invalidate(); }

  /** Upper limit on the frames drawn per second; Infinity (or 0) = no limit, every refresh of the display. */
  get maxFps(): number { return this._maxFps; }
  set maxFps(v: number) { this._maxFps = v > 0 ? v : Infinity; }

  /** Keep drawing while the canvas is not visible on the page. */
  get alwaysDraw(): boolean { return this._alwaysDraw; }
  set alwaysDraw(v: boolean) { this._alwaysDraw = v; this.syncLoop(); }

  // ---------- lip-sync ----------
  /** The mouth opens and closes with the loudness of this audio. Replaces any earlier source. */
  connectAudio(node: AudioNode): void { this.lip.connect(node); this.invalidate(); }
  /** Stop following audio; the mouth closes. */
  disconnectAudio(): void { this.lip.disconnect(); this.invalidate(); }
  /** width: share of the closed mouth that opens (0.3..1). height: how far it opens (0..2, 1 = as tuned). */
  setMouthSize(size: Partial<MouthSize>): void {
    if (size.width !== undefined) this.mouth.width = clamp(size.width, 0.3, 1);
    if (size.height !== undefined) this.mouth.height = clamp(size.height, 0, 2);
    this.invalidate();
  }
  getMouthSize(): MouthSize { return { ...this.mouth }; }
  /**
   * How quickly the mouth follows the loudness (1 = default: opens in about 35 ms, closes in about 75 ms;
   * 0.5 takes twice as long). Range 0.1..4. How lively the mouth should look is up to the app.
   */
  setMouthSpeed(speed: number): void { this.motion.mouthSpeed = clamp(speed, 0.1, 4); }
  getMouthSpeed(): number { return this.motion.mouthSpeed; }

  /** Stops the loop and releases the renderer resources. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resize?.disconnect();
    this.watch?.disconnect();
    this.lip.disconnect();
    this.renderer.dispose();
  }

  // ---------- internals ----------
  private fit(): void {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, this.maxDpr);
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; this.invalidate(); }
  }

  /** Something changed: draw a frame, starting the loop again if it had stopped. */
  private invalidate(): void {
    this.dirty = true;
    if (this.raf || !this.live || this.disposed) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  /** Whether frames are drawn at all: not while the canvas is out of sight, unless alwaysDraw. */
  private get live(): boolean { return this._alwaysDraw || this.onScreen; }

  /** After `live` may have changed: out of sight the loop stops and the motion clock waits. */
  private syncLoop(): void {
    if (!this.live) { cancelAnimationFrame(this.raf); this.raf = 0; }
    else if (!this.raf) this.invalidate();
  }

  private ctx(P: Pose): DeformCtx {
    return { R: this.R, P, intensity: this._intensity, mouth: this.mouth, lid: this.lid };
  }

  private applyPinned(P: Pose, pose: InspectPose): void {
    if (pose.yaw !== undefined) P.yaw = pose.yaw;
    if (pose.pitch !== undefined) P.pitch = pose.pitch;
    if (pose.roll !== undefined) P.roll = pose.roll;
    if (pose.breath !== undefined) P.breath = pose.breath;
    if (pose.blink !== undefined) P.blink = pose.blink;
    if (pose.gazeX !== undefined) P.gx = pose.gazeX;
    if (pose.gazeY !== undefined) P.gy = pose.gazeY;
    if (pose.mouthOpen !== undefined) P.mouthOpen = pose.mouthOpen;
    syncRoll(P);
  }

  /** The package frame, fitted inside the canvas (letterboxed). */
  private drawToCanvas(): void {
    const cw = this.canvas.width, ch = this.canvas.height, [W, H] = this.pkg.size;
    const s = Math.min(cw / W, ch / H), vw = Math.round(W * s), vh = Math.round(H * s);
    this.renderer.draw([0, 0, W, H], [Math.round((cw - vw) / 2), Math.round((ch - vh) / 2), vw, vh], [cw, ch], this.tint, this.ctx(this.P));
  }

  private frame = (now: number): void => {
    this.raf = 0;
    if (this.disposed) return;
    // maxFps: frames that come too early are skipped. `due` advances by whole intervals, so the average rate
    // holds even when the interval is not a multiple of the display's (1 ms of slack for timer jitter).
    const gap = 1000 / this._maxFps;
    if (now < this.due - 1) { this.raf = requestAnimationFrame(this.frame); return; }
    this.due = this.due + gap > now ? this.due + gap : now + gap;
    // a long pause (a background tab) does not make the motion jump
    const dt = Math.min(Math.max(0.05, 0.0015 * gap), Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (this._playing) this.clock += dt;
    const target = this.lip.active ? this.lip.sample(dt) : 0;
    const talking = this.lip.active || this.motion.mouth > 0.002;
    if (this._playing || this.dirty || talking) {
      this.motion.update(this.P, this.clock, this._playing ? dt : 0, dt, this._intensity, target);
      if (this.pinned) this.applyPinned(this.P, this.pinned);
      const start = this.onFrame ? performance.now() : 0;
      this.drawToCanvas();
      this.onFrame?.(performance.now() - start, this.P.mouthOpen);
      this.framesDrawn++;
      this.dirty = false;
    }
    // Paused with the mouth at rest: nothing moves, so the loop stops until invalidate().
    if (this._playing || this.lip.active || this.motion.mouth > 0.002) this.raf = requestAnimationFrame(this.frame);
  };

  private snapshot(pose: InspectPose, rect?: Rect, scale = 1): HTMLCanvasElement {
    const [W, H] = this.pkg.size, view: Rect = rect ?? [0, 0, W, H];
    const w = Math.max(1, Math.round(view[2] * scale)), h = Math.max(1, Math.round(view[3] * scale));
    const P = neutralPose();
    this.applyPinned(P, pose);
    const px = this.renderer.renderPixels(view, w, h, this.tint, this.ctx(P));
    this.invalidate();
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    out.getContext('2d')!.putImageData(new ImageData(px, w, h), 0, 0);
    return out;
  }
}

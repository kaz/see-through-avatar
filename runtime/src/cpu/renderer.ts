import init, { type CanvasKit, type ColorFilter, type MallocObj, type Paint, type RuntimeEffect, type Surface } from 'canvaskit-wasm';
import wasmUrl from 'canvaskit-wasm/bin/canvaskit.wasm?url';
import type { AvatarRenderer } from '../avatar';
import type { PartSpec, Rect } from '../format';
import { lipDrop, type DeformCtx } from '../deform';
import type { Mesh } from '../mesh';
import { visibleMesh } from './mesh';
import { deformPart, InnerMouth } from './deform';

let kitPromise: Promise<CanvasKit> | undefined;
export async function loadCpuRenderer(size: readonly [number, number]): Promise<(canvas: HTMLCanvasElement) => AvatarRenderer> {
  kitPromise ??= init({ locateFile: () => wasmUrl }).catch(err => {
    kitPromise = undefined;
    throw err;
  });
  const kit = await kitPromise;
  const textureScale = Math.min(1, 720 / Math.max(...size));
  return canvas => new CpuRenderer(canvas, kit, textureScale);
}

interface CpuPart {
  spec: PartSpec;
  mesh: Mesh;
  positions: Float32Array;
  uv: Float32Array;
  indices: number[];
  paint: Paint;
  tint: ColorFilter;
  innerBefore: boolean;
}

// Coordinates are mouth width (-1..1) and fraction from the upper to lower lip.
const mouthShader = `
uniform float open;
uniform float drop;
half4 main(float2 uv) {
  float u = uv.x, v = clamp(uv.y, 0.0, 1.0);
  float gap = 3.0 + open * drop * 1.14 * pow(max(0.0, 1.0-u*u), 0.75);
  float teethH = min(gap * 0.3, 7.0);
  float teeth = (1.0-smoothstep(teethH-1.2, teethH+0.6, v*gap)) * (1.0-smoothstep(0.42, 0.78, abs(u)));
  float3 col = mix(float3(0.42, 0.16, 0.18), float3(0.25, 0.08, 0.10), v);
  col = mix(col, float3(0.95, 0.93, 0.91), teeth * smoothstep(5.0, 9.0, gap));
  float2 q = float2(u/0.62, (v-1.05)/0.5);
  float tongue = (1.0-smoothstep(0.8, 1.0, dot(q,q))) * smoothstep(0.2, 0.55, open);
  return half4(mix(col, float3(0.78, 0.40, 0.42), tongue), 1.0);
}`;

class CpuRenderer implements AvatarRenderer {
  readonly maxIndex = 65535;
  private parts: CpuPart[] = [];
  private surface?: Surface;
  private pixels?: MallocObj;
  private output?: ImageData;
  private mouth?: { mesh: InnerMouth; uv: Float32Array; indices: number[]; paint: Paint; effect: RuntimeEffect; tint: ColorFilter };

  private context: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement, private k: CanvasKit, private textureScale: number) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('CPU rendering requires a canvas with a 2D context');
    this.context = context;
  }

  private tint([r, g, b]: number[]) {
    return this.k.ColorFilter.MakeBlend(this.k.Color4f(r, g, b, 0.62), this.k.BlendMode.SrcATop);
  }

  addPart(spec: PartSpec, input: Mesh, img: HTMLImageElement, tint: number[], innerBefore: boolean) {
    const k = this.k;
    // Prefilter once for the 720px camera image. Skia can then blend premultiplied texels directly.
    const bitmap = document.createElement('canvas');
    const width = bitmap.width = Math.max(1, Math.ceil(img.naturalWidth * this.textureScale));
    const height = bitmap.height = Math.max(1, Math.ceil(img.naturalHeight * this.textureScale));
    const ctx = bitmap.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);
    const texture = ctx.getImageData(0, 0, width, height);
    const mesh = visibleMesh(input, spec, texture);
    const bytes = texture.data;
    for (let i = 0; i < bytes.length; i += 4) {
      const alpha = bytes[i+3] / 255;
      bytes[i] *= alpha;
      bytes[i+1] *= alpha;
      bytes[i+2] *= alpha;
    }
    const image = k.MakeImage({width, height, colorSpace:k.ColorSpace.SRGB,
      colorType:k.ColorType.RGBA_8888, alphaType:k.AlphaType.Premul}, bytes, width * 4);
    if (!image) throw new Error(`CanvasKit could not prepare ${spec.name}`);
    const shader = image.makeShaderOptions(k.TileMode.Clamp, k.TileMode.Clamp, k.FilterMode.Linear, k.MipmapMode.None);
    const paint = new k.Paint();
    paint.setShader(shader);
    shader.delete(); image.delete();
    const [x, y, w, h] = spec.rect;
    const uv = new Float32Array(mesh.rest.length);
    for (let i = 0; i < uv.length; i += 2) {
      uv[i] = (mesh.rest[i] - x) * width / w;
      uv[i + 1] = (mesh.rest[i + 1] - y) * height / h;
    }
    this.parts.push({ spec, mesh, uv, positions: new Float32Array(uv.length), indices: Array.from(mesh.idx),
      paint, tint: this.tint(tint), innerBefore });
  }

  addInner() {
    const effect = this.k.RuntimeEffect.Make(mouthShader);
    if (!effect) throw new Error('CanvasKit could not compile the inner mouth shader');
    const mesh = new InnerMouth();
    this.mouth = { mesh, uv: new Float32Array(mesh.pos.length), indices: Array.from(mesh.idx),
      paint: new this.k.Paint(), effect, tint: this.tint([0.48, 0.2, 0.42]) };
  }

  private paint(surface: Surface, view: Rect, viewport: Rect, tint: boolean, C: DeformCtx) {
    const k = this.k, canvas = surface.getCanvas();
    canvas.clear(k.TRANSPARENT);
    canvas.save();
    canvas.translate(viewport[0], viewport[1]);
    canvas.scale(viewport[2] / view[2], viewport[3] / view[3]);
    canvas.translate(-view[0], -view[1]);
    const draw = (pos: Float32Array, uv: Float32Array, indices: number[], paint: Paint, filter: ColorFilter) => {
      const verts = k.MakeVertices(k.VertexMode.Triangles, pos, uv, null, indices, true);
      paint.setColorFilter(tint ? filter : null);
      canvas.drawVertices(verts, k.BlendMode.Modulate, paint);
      verts.delete();
    };
    for (const part of this.parts) {
      const mouth = this.mouth;
      if (part.innerBefore && mouth && C.P.mouthOpen > 0.02) {
        mouth.mesh.update(C);
        for (let i = 0; i < mouth.mesh.N; i++) {
          const u = mouth.mesh.meta[6 * i];
          mouth.uv[4*i] = mouth.uv[4*i+2] = u;
          mouth.uv[4*i+3] = 1;
        }
        const shader = mouth.effect.makeShader([C.P.mouthOpen, lipDrop(C.R.mouth, C.mouth)]);
        mouth.paint.setShader(shader);
        shader.delete();
        draw(mouth.mesh.pos, mouth.uv, mouth.indices, mouth.paint, mouth.tint);
      }
      deformPart(part, C);
      draw(part.positions, part.uv, part.indices, part.paint, part.tint);
    }
    canvas.restore();
  }

  draw(view: Rect, viewport: Rect, [w, h]: [number, number], tint: boolean, C: DeformCtx) {
    if (this.surface?.width() !== w || this.surface.height() !== h) {
      this.surface?.dispose();
      if (this.pixels) this.k.Free(this.pixels);
      this.pixels = this.k.Malloc(Uint8Array, w * h * 4);
      this.output = new ImageData(w, h);
      // Keep texture blending premultiplied throughout the draw, converting only at presentation.
      this.surface = this.k.MakeRasterDirectSurface({width:w, height:h, colorSpace:this.k.ColorSpace.SRGB,
        colorType:this.k.ColorType.RGBA_8888, alphaType:this.k.AlphaType.Premul}, this.pixels, w*4) ?? undefined;
      if (!this.surface) throw new Error('CanvasKit could not create the CPU surface');
    }
    this.paint(this.surface, view, [viewport[0], h - viewport[1] - viewport[3], viewport[2], viewport[3]], tint, C);
    const output = this.output!;
    const rgba = this.surface.getCanvas().readPixels(0, 0, {width:w, height:h, colorSpace:this.k.ColorSpace.SRGB,
      colorType:this.k.ColorType.RGBA_8888, alphaType:this.k.AlphaType.Unpremul});
    if (!rgba) throw new Error('CanvasKit could not present the frame');
    output.data.set(rgba);
    this.context.putImageData(output, 0, 0);
  }

  renderPixels(view: Rect, w: number, h: number, tint: boolean, C: DeformCtx) {
    const k = this.k, surface = k.MakeSurface(w, h);
    if (!surface) throw new Error('CanvasKit could not allocate a snapshot');
    try {
      this.paint(surface, view, [0, 0, w, h], tint, C);
      const pixels = surface.getCanvas().readPixels(0, 0, { width: w, height: h, colorSpace: k.ColorSpace.SRGB,
        colorType: k.ColorType.RGBA_8888, alphaType: k.AlphaType.Unpremul });
      if (!pixels) throw new Error('CanvasKit could not read the snapshot');
      return new Uint8ClampedArray(pixels);
    } finally { surface.dispose(); }
  }

  dispose() {
    this.surface?.dispose();
    if (this.pixels) this.k.Free(this.pixels);
    for (const part of this.parts) { part.paint.delete(); part.tint.delete(); }
    this.mouth?.effect.delete(); this.mouth?.paint.delete(); this.mouth?.tint.delete();
  }
}

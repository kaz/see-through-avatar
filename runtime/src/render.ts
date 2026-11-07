// WebGL drawing: textured part meshes (premultiplied alpha) and the generated inside of the mouth.
import type { InnerMouth } from './deform';
import type { Mesh } from './mesh';
import type { Rect } from './format';

type GL = WebGLRenderingContext | WebGL2RenderingContext;

// Package pixels → clip space through uView = (x, y, w, h) of the visible rect.
const VS = `
attribute vec2 aPos; attribute vec2 aUv;
uniform vec4 uView; varying vec2 vUv;
void main() { vUv = aUv; vec2 p = (aPos - uView.xy) / uView.zw; gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0); }`;
const FS = `
precision mediump float;
varying vec2 vUv; uniform sampler2D uTex; uniform vec3 uTint; uniform float uTintAmt;
void main() { vec4 c = texture2D(uTex, vUv); c.rgb = mix(c.rgb, uTint * c.a, uTintAmt); gl_FragColor = c; }`;

// Dark cavity, upper teeth under the upper lip, tongue at the bottom. aM = (u -1..1, px from top, gap px).
const VS_IN = `
attribute vec2 aPos; attribute vec3 aM;
uniform vec4 uView; varying vec3 vM;
void main() { vM = aM; vec2 p = (aPos - uView.xy) / uView.zw; gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0); }`;
const FS_IN = `
precision mediump float;
varying vec3 vM; uniform float uOpen; uniform vec3 uTint; uniform float uTintAmt;
void main() {
  float u = vM.x, px = vM.y, gap = max(vM.z, 0.001);
  float v = clamp(px / gap, 0.0, 1.0);
  vec3 col = mix(vec3(0.42, 0.16, 0.18), vec3(0.25, 0.08, 0.10), v);
  float teethH = min(gap * 0.3, 7.0);
  float teeth = (1.0 - smoothstep(teethH - 1.2, teethH + 0.6, px)) * (1.0 - smoothstep(0.42, 0.78, abs(u)));
  col = mix(col, vec3(0.95, 0.93, 0.91), teeth * smoothstep(5.0, 9.0, gap));
  float tu = u / 0.62, tv = (v - 1.05) / 0.5;
  float tongue = (1.0 - smoothstep(0.8, 1.0, tu * tu + tv * tv)) * smoothstep(0.2, 0.55, uOpen);
  col = mix(col, vec3(0.78, 0.40, 0.42), tongue);
  col = mix(col, uTint, uTintAmt);
  gl_FragColor = vec4(col, 1.0);
}`;

const INNER_TINT: [number, number, number] = [0.48, 0.2, 0.42];

export interface GpuPart {
  mesh: Mesh;
  tex: WebGLTexture;
  pbuf: WebGLBuffer;
  ubuf: WebGLBuffer;
  ibuf: WebGLBuffer;
  count: number;
  indexType: number;
  tint: [number, number, number];
  /** Draw the inside of the mouth right before this part. */
  innerBefore: boolean;
}

function compile(gl: GL, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader compile failed');
  return s;
}
function link(gl: GL, vs: string, fs: string, attribs: [number, string][]): WebGLProgram {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  for (const [i, n] of attribs) gl.bindAttribLocation(p, i, n);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'program link failed');
  return p;
}

export class Renderer {
  readonly gl: GL;
  readonly isGL2: boolean;
  readonly maxIndex: number;
  private main: { p: WebGLProgram; uView: WebGLUniformLocation; uTint: WebGLUniformLocation; uTintAmt: WebGLUniformLocation };
  private inner: { p: WebGLProgram; uView: WebGLUniformLocation; uOpen: WebGLUniformLocation; uTint: WebGLUniformLocation; uTintAmt: WebGLUniformLocation; pbuf: WebGLBuffer; mbuf: WebGLBuffer; ibuf: WebGLBuffer } | null = null;
  parts: GpuPart[] = [];

  constructor(readonly canvas: HTMLCanvasElement) {
    const opts: WebGLContextAttributes = { alpha: true, premultipliedAlpha: true, antialias: true };
    const gl2 = canvas.getContext('webgl2', opts);
    const gl = gl2 ?? canvas.getContext('webgl', opts);
    if (!gl) throw new Error('WebGL is not available');
    this.gl = gl; this.isGL2 = !!gl2;
    this.maxIndex = gl2 || gl.getExtension('OES_element_index_uint') ? 4294967295 : 65535;
    const p = link(gl, VS, FS, [[0, 'aPos'], [1, 'aUv']]);
    const u = (n: string) => gl.getUniformLocation(p, n)!;
    gl.useProgram(p);
    gl.uniform1i(u('uTex'), 0);
    this.main = { p, uView: u('uView'), uTint: u('uTint'), uTintAmt: u('uTintAmt') };
  }

  addPart(mesh: Mesh, img: TexImageSource, tint: [number, number, number], innerBefore: boolean): void {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (this.isGL2) { // mipmaps keep the parts clean when drawn much smaller than the source
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    const pbuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, pbuf); gl.bufferData(gl.ARRAY_BUFFER, mesh.pos, gl.DYNAMIC_DRAW);
    const ubuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, ubuf); gl.bufferData(gl.ARRAY_BUFFER, mesh.uv, gl.STATIC_DRAW);
    const ibuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.idx, gl.STATIC_DRAW);
    const indexType = mesh.idx instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    this.parts.push({ mesh, tex, pbuf, ubuf, ibuf, count: mesh.idx.length, indexType, tint, innerBefore });
  }

  addInner(I: InnerMouth): void {
    const gl = this.gl;
    const p = link(gl, VS_IN, FS_IN, [[0, 'aPos'], [2, 'aM']]);
    const u = (n: string) => gl.getUniformLocation(p, n)!;
    const pbuf = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, pbuf); gl.bufferData(gl.ARRAY_BUFFER, I.pos, gl.DYNAMIC_DRAW);
    const mbuf = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, mbuf); gl.bufferData(gl.ARRAY_BUFFER, I.meta, gl.DYNAMIC_DRAW);
    const ibuf = gl.createBuffer()!; gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, I.idx, gl.STATIC_DRAW);
    this.inner = { p, uView: u('uView'), uOpen: u('uOpen'), uTint: u('uTint'), uTintAmt: u('uTintAmt'), pbuf, mbuf, ibuf };
  }

  /** Draws into the bound framebuffer. view = package rect shown; viewport in framebuffer px. */
  draw(view: Rect, viewport: [number, number, number, number], clearSize: [number, number], tint: boolean, I: InnerMouth, open: number): void {
    const gl = this.gl, M = this.main, amt = tint ? 0.62 : 0;
    gl.viewport(0, 0, clearSize[0], clearSize[1]);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.viewport(...viewport);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.useProgram(M.p);
    gl.enableVertexAttribArray(0); gl.enableVertexAttribArray(1);
    gl.uniform4f(M.uView, view[0], view[1], view[2], view[3]);
    gl.uniform1f(M.uTintAmt, amt);
    for (const L of this.parts) {
      if (L.innerBefore && I.visible && this.inner) this.drawInner(view, amt, I, open);
      gl.bindBuffer(gl.ARRAY_BUFFER, L.pbuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, L.mesh.pos);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, L.ubuf);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, L.ibuf);
      gl.bindTexture(gl.TEXTURE_2D, L.tex);
      gl.uniform3fv(M.uTint, L.tint);
      gl.drawElements(gl.TRIANGLES, L.count, L.indexType, 0);
    }
  }

  private drawInner(view: Rect, amt: number, I: InnerMouth, open: number): void {
    const gl = this.gl, q = this.inner!;
    gl.useProgram(q.p);
    gl.uniform4f(q.uView, view[0], view[1], view[2], view[3]);
    gl.uniform1f(q.uOpen, open);
    gl.uniform1f(q.uTintAmt, amt);
    gl.uniform3fv(q.uTint, INNER_TINT);
    gl.disableVertexAttribArray(1); gl.enableVertexAttribArray(2);
    gl.bindBuffer(gl.ARRAY_BUFFER, q.pbuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, I.pos);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, q.mbuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, I.meta);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, q.ibuf);
    gl.drawElements(gl.TRIANGLES, I.idx.length, gl.UNSIGNED_SHORT, 0);
    gl.disableVertexAttribArray(2); gl.enableVertexAttribArray(1);
    gl.useProgram(this.main.p);
  }

  /** Renders off screen at w×h and returns straight-alpha RGBA rows top to bottom. */
  renderPixels(view: Rect, w: number, h: number, tint: boolean, I: InnerMouth, open: number): Uint8ClampedArray<ArrayBuffer> {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    this.draw(view, [0, 0, w, h], [w, h], tint, I, open);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb); gl.deleteTexture(tex);
    const out = new Uint8ClampedArray(w * h * 4);
    for (let r = 0; r < h; r++) for (let q = 0; q < w; q++) {
      const s = ((h - 1 - r) * w + q) * 4, d = (r * w + q) * 4, a = px[s + 3];
      const k = a > 0 ? 255 / a : 0;
      out[d] = px[s] * k; out[d + 1] = px[s + 1] * k; out[d + 2] = px[s + 2] * k; out[d + 3] = a;
    }
    return out;
  }

  dispose(): void {
    const gl = this.gl;
    for (const L of this.parts) { gl.deleteTexture(L.tex); gl.deleteBuffer(L.pbuf); gl.deleteBuffer(L.ubuf); gl.deleteBuffer(L.ibuf); }
    if (this.inner) { gl.deleteBuffer(this.inner.pbuf); gl.deleteBuffer(this.inner.mbuf); gl.deleteBuffer(this.inner.ibuf); gl.deleteProgram(this.inner.p); }
    gl.deleteProgram(this.main.p);
    this.parts = [];
  }
}

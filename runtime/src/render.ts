// WebGL drawing: textured part meshes (premultiplied alpha) and the generated inside of the mouth.
// The vertex shaders, which move the vertices for the pose, are in deform.ts.
import {
  INNER_MIN_OPEN, INNER_UNIFORMS, PART_UNIFORMS, VS_INNER, VS_PART, innerMouthMesh, setBodyUniforms, setHeadUniforms, setPartUniforms,
  type DeformCtx, type GL,
} from './deform';
import type { Mesh } from './mesh';
import type { PartSpec, Rect } from './format';
import type { Rig } from './rig';

const FS = `
precision mediump float;
varying vec2 vUv; uniform sampler2D uTex; uniform vec3 uTint; uniform float uTintAmt;
void main() { vec4 c = texture2D(uTex, vUv); c.rgb = mix(c.rgb, uTint * c.a, uTintAmt); gl_FragColor = c; }`;

// Dark cavity, upper teeth under the upper lip, tongue at the bottom. vM = (u -1..1, px from top, gap px).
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

interface GpuPart {
  spec: PartSpec;
  tex: WebGLTexture;
  /** Interleaved per vertex: rest position (2), then eyelid data (5) and outline position (1) when the mesh has them. */
  vbuf: WebGLBuffer;
  ibuf: WebGLBuffer;
  /** Bytes per vertex. */
  stride: number;
  lid: boolean;
  edge: boolean;
  count: number;
  indexType: number;
  tint: [number, number, number];
  /** Draw the inside of the mouth right before this part. */
  innerBefore: boolean;
}

type Locations<K extends string> = Record<K, WebGLUniformLocation | null>;
const MAIN_UNIFORMS = [...PART_UNIFORMS, 'uTex', 'uTint', 'uTintAmt'] as const;
const IN_UNIFORMS = [...INNER_UNIFORMS, 'uOpen', 'uTint', 'uTintAmt'] as const;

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

function locate<K extends string>(gl: GL, p: WebGLProgram, names: readonly K[]): Locations<K> {
  const u = {} as Locations<K>;
  for (const n of names) u[n] = gl.getUniformLocation(p, n);
  return u;
}

// Attribute slots (deform.ts): 0 = aPos (parts) / aM (inside of the mouth), 1 = aLid, 2 = aLid2, 3 = aEdge.
const A_POS = 0, A_LID = 1, A_LID2 = 2, A_EDGE = 3;

export class Renderer {
  readonly gl: GL;
  readonly isGL2: boolean;
  readonly maxIndex: number;
  private main: { p: WebGLProgram; u: Locations<typeof MAIN_UNIFORMS[number]> };
  private inner: { p: WebGLProgram; u: Locations<typeof IN_UNIFORMS[number]>; vbuf: WebGLBuffer; ibuf: WebGLBuffer; count: number } | null = null;
  private parts: GpuPart[] = [];

  constructor(readonly canvas: HTMLCanvasElement) {
    // No multisampling and no depth buffer: the outlines of the artwork are in the textures' alpha, and the
    // parts are simply drawn back to front. low-power: an avatar does not need the discrete GPU.
    const opts: WebGLContextAttributes = {
      alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power',
    };
    const gl2 = canvas.getContext('webgl2', opts);
    const gl = gl2 ?? canvas.getContext('webgl', opts);
    if (!gl) throw new Error('WebGL is not available');
    this.gl = gl; this.isGL2 = !!gl2;
    this.maxIndex = gl2 || gl.getExtension('OES_element_index_uint') ? 4294967295 : 65535;
    const p = link(gl, VS_PART, FS, [[A_POS, 'aPos'], [A_LID, 'aLid'], [A_LID2, 'aLid2'], [A_EDGE, 'aEdge']]);
    const u = locate(gl, p, MAIN_UNIFORMS);
    gl.useProgram(p);
    gl.uniform1i(u.uTex, 0);
    this.main = { p, u };
  }

  addPart(spec: PartSpec, mesh: Mesh, img: TexImageSource, tint: [number, number, number], innerBefore: boolean): void {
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
    const m = mesh, lid = !!m.ya, edge = !!m.ue, per = 2 + (lid ? 5 : 0) + (edge ? 1 : 0);
    const v = new Float32Array(m.n * per);
    for (let k = 0; k < m.n; k++) {
      let o = k * per;
      v[o++] = m.rest[2 * k]; v[o++] = m.rest[2 * k + 1];
      if (lid) { v[o++] = m.ya![k]; v[o++] = m.yl![k]; v[o++] = m.ym![k]; v[o++] = m.sq![k]; v[o++] = m.fall![k]; }
      if (edge) v[o] = m.ue![k];
    }
    const vbuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbuf); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    const ibuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.idx, gl.STATIC_DRAW);
    const indexType = m.idx instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    this.parts.push({ spec, tex, vbuf, ibuf, stride: per * 4, lid, edge, count: m.idx.length, indexType, tint, innerBefore });
  }

  addInner(R: Rig): void {
    const gl = this.gl, { verts, idx } = innerMouthMesh(R);
    const p = link(gl, VS_INNER, FS_IN, [[A_POS, 'aM']]);
    const vbuf = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, vbuf); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    const ibuf = gl.createBuffer()!; gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    this.inner = { p, u: locate(gl, p, IN_UNIFORMS), vbuf, ibuf, count: idx.length };
  }

  /** Draws the pose in C into the bound framebuffer. view = package rect shown; viewport in framebuffer px. */
  draw(view: Rect, viewport: [number, number, number, number], clearSize: [number, number], tint: boolean, C: DeformCtx): void {
    const gl = this.gl, M = this.main, amt = tint ? 0.62 : 0;
    const inner = this.inner !== null && C.P.mouthOpen > INNER_MIN_OPEN;
    gl.viewport(0, 0, clearSize[0], clearSize[1]);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.viewport(...viewport);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.useProgram(M.p);
    gl.enableVertexAttribArray(A_POS);
    setHeadUniforms(gl, M.u, view, C);
    setBodyUniforms(gl, M.u, C);
    gl.uniform1f(M.u.uTintAmt, amt);
    for (const L of this.parts) {
      if (L.innerBefore && inner) this.drawInner(view, amt, C);
      gl.bindBuffer(gl.ARRAY_BUFFER, L.vbuf);
      gl.vertexAttribPointer(A_POS, 2, gl.FLOAT, false, L.stride, 0);
      if (L.lid) {
        gl.enableVertexAttribArray(A_LID); gl.vertexAttribPointer(A_LID, 3, gl.FLOAT, false, L.stride, 8);
        gl.enableVertexAttribArray(A_LID2); gl.vertexAttribPointer(A_LID2, 2, gl.FLOAT, false, L.stride, 20);
      } else {
        gl.disableVertexAttribArray(A_LID); gl.disableVertexAttribArray(A_LID2);
      }
      if (L.edge) { gl.enableVertexAttribArray(A_EDGE); gl.vertexAttribPointer(A_EDGE, 1, gl.FLOAT, false, L.stride, L.stride - 4); }
      else gl.disableVertexAttribArray(A_EDGE);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, L.ibuf);
      gl.bindTexture(gl.TEXTURE_2D, L.tex);
      setPartUniforms(gl, M.u, L.spec, L.lid, L.edge, C);
      gl.uniform3fv(M.u.uTint, L.tint);
      gl.drawElements(gl.TRIANGLES, L.count, L.indexType, 0);
    }
  }

  private drawInner(view: Rect, amt: number, C: DeformCtx): void {
    const gl = this.gl, q = this.inner!;
    gl.useProgram(q.p);
    setHeadUniforms(gl, q.u, view, C);
    gl.uniform1f(q.u.uOpen, C.P.mouthOpen);
    gl.uniform1f(q.u.uTintAmt, amt);
    gl.uniform3fv(q.u.uTint, INNER_TINT);
    gl.disableVertexAttribArray(A_LID); gl.disableVertexAttribArray(A_LID2); gl.disableVertexAttribArray(A_EDGE);
    gl.bindBuffer(gl.ARRAY_BUFFER, q.vbuf);
    gl.vertexAttribPointer(A_POS, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, q.ibuf);
    gl.drawElements(gl.TRIANGLES, q.count, gl.UNSIGNED_SHORT, 0);
    gl.useProgram(this.main.p);
  }

  /** Renders off screen at w×h and returns straight-alpha RGBA rows top to bottom. */
  renderPixels(view: Rect, w: number, h: number, tint: boolean, C: DeformCtx): Uint8ClampedArray<ArrayBuffer> {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    this.draw(view, [0, 0, w, h], [w, h], tint, C);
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
    for (const L of this.parts) { gl.deleteTexture(L.tex); gl.deleteBuffer(L.vbuf); gl.deleteBuffer(L.ibuf); }
    if (this.inner) { gl.deleteBuffer(this.inner.vbuf); gl.deleteBuffer(this.inner.ibuf); gl.deleteProgram(this.inner.p); }
    gl.deleteProgram(this.main.p);
    this.parts = [];
  }
}

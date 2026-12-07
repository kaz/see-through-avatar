// How every vertex moves for the current pose. The meshes are uploaded once; each frame only the pose goes to
// the GPU as uniforms, and the vertex shaders below do the moving.
import type { LidTuning, MouthSize, PartSpec, Role } from './format';
import { sampleCurve, TAU } from './math';
import type { MouthRig, Pose, Rig } from './rig';

export type GL = WebGLRenderingContext | WebGL2RenderingContext;

export interface DeformCtx {
  R: Rig;
  P: Pose;
  intensity: number;
  mouth: MouthSize;
  lid: LidTuning;
}

export const lipDrop = (M: MouthRig, size: MouthSize): number => M.baseD * size.height;

const ROLE_ID: Record<Role, number> = { torso: 0, neck: 1, hair: 2, eye: 3, iris: 3, brow: 4, lipU: 5, lipL: 6, head: 7 };

// Shared by both vertex shaders: the head transform and the shape of the mouth opening.
const HEAD_GLSL = `
uniform vec4 uView;       // package rect shown (x, y, w, h)
uniform vec4 uFace;       // face cylinder: centre x, y and radii x, y
uniform vec2 uPivot;      // pivot of the head tilt
uniform vec4 uHead;       // yaw, pitch, cos(roll), sin(roll)
uniform vec2 uHeadOff;    // head offset (px)
uniform vec4 uMouth;      // centre x, half width of the part that opens, lip line y at the middle, lower-lip drop at full open
uniform float uMouthOpen; // 0..1

float sstep(float a, float b, float v) { float t = clamp((v - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }

// How much each column of the mouth opens: 1 in the middle, 0 before the corners (the outer part stays closed).
float mouthProf(float x) {
  float t = (x - uMouth.x) / uMouth.y, k = 1.0 - t * t;
  return k > 0.0 ? pow(k, 0.75) : 0.0;
}
// As the jaw drops the corners draw in a little.
float mouthNarrow(float x) { return uMouth.x + (x - uMouth.x) * (1.0 - 0.1 * uMouthOpen); }

float faceU(float x) { return clamp((x - uFace.x) / uFace.z, -1.0, 1.0); }

vec2 tilt(vec2 p) {
  vec2 d = p - uPivot;
  return uPivot + vec2(d.x * uHead.z - d.y * uHead.w, d.x * uHead.w + d.y * uHead.z) + uHeadOff;
}
// Head: a point on the face cylinder shifts with yaw / pitch by how far it sits toward the viewer, then
// everything turns around the pivot. u = the point's position across the cylinder (-1..1).
vec2 head(vec2 p, float cyl, float z, float u) {
  float v = clamp((p.y - uFace.y) / uFace.w, -1.0, 1.0);
  p.x += uHead.x * uFace.z * (0.9 * cyl * sqrt(1.0 - u * u) + z);
  p.y += uHead.y * (uFace.w * 0.9 * cyl * sqrt(1.0 - v * v) + uFace.z * z);
  return tilt(p);
}

vec4 clip(vec2 p) { vec2 q = (p - uView.xy) / uView.zw; return vec4(q.x * 2.0 - 1.0, 1.0 - q.y * 2.0, 0.0, 1.0); }
`;
const HEAD_UNIFORMS = ['uView', 'uFace', 'uPivot', 'uHead', 'uHeadOff', 'uMouth', 'uMouthOpen'] as const;

/** Parts. aPos = rest position in package px; the texture coordinate comes from the part's rect. */
export const VS_PART = `
attribute vec2 aPos;
attribute vec3 aLid;    // upper lid edge, lower lid line, where the upper lid lands when closed (see attachEye)
attribute vec2 aLid2;   // squash of the lash band, share of the blink this vertex follows
attribute float aEdge;  // cylinder position of the face outline the vertex rides on (see attachOutline)
${HEAD_GLSL}
uniform vec4 uRect;     // the part's rect (x, y, w, h)
uniform vec4 uBody;     // bottom of the frame, shoulder band top / bottom, breath
uniform float uSway;    // body sway (px)
uniform vec2 uNeck;     // neck band blending from body (below) to head (above)
uniform vec4 uHair;     // lag behind the crown (px), breeze size (px), its two phases
uniform vec2 uHairY;    // hair sways from the root (x) down to the tips (y)
uniform vec2 uLid;      // blink (0 = open, 1 = closed), height of the lash band that flattens (px)
uniform vec2 uGaze;     // iris offset (px); zero for every other part
uniform int uRole;
uniform vec2 uCylZ;     // how much the part follows the face cylinder, depth offset in face radii
uniform vec3 uFlags;    // has eyelid data, chin drops with the jaw, rides on the face outline
varying vec2 vUv;

// Body: breathes from the bottom of the frame, shoulders lift a little.
vec2 torso(vec2 p) {
  float b = uBody.w, lift = 1.0 - sstep(uBody.y, uBody.z, p.y);
  return vec2(uFace.x + (p.x - uFace.x) * (1.0 + 0.0025 * b) + uSway,
              uBody.x - (uBody.x - p.y) * (1.0 + 0.006 * b) - 1.4 * b * lift);
}
// Head without the cylinder (the top of the neck).
vec2 headRigid(vec2 p) { p.x += uHead.x * uFace.z * 0.2; return tilt(p); }

// Upper lid slides down to ym and the lower lid rises a little to meet it; the opening between them is squeezed.
// The lash band just above the lid flattens as it turns down. Just under the lower lid the lash layer's lower
// line follows, fading out over a short band.
float lid(float y) {
  float ya = aLid.x, yl = aLid.y, ym = aLid.z, c = uLid.x * aLid2.y;
  if (c <= 0.0) return y;
  float sTop = c * (ym - ya), sBot = c * (ym - yl);
  if (y <= ya) return y + sTop + c * aLid2.x * min(ya - y, uLid.y);
  if (y < yl) return y + sTop + (sBot - sTop) * (y - ya) / (yl - ya);
  float fade = max(10.0, 2.0 * abs(ym - yl));
  return y + sBot * (1.0 - sstep(yl + 3.0, yl + 3.0 + fade, y));
}

void main() {
  vec2 p = aPos, q;
  float o = uMouthOpen, D = uMouth.w;
  if (uRole == ${ROLE_ID.torso}) {
    q = torso(p);
  } else if (uRole == ${ROLE_ID.neck}) {
    vec2 t = torso(p);
    q = t + (headRigid(p) - t) * (1.0 - sstep(uNeck.x, uNeck.y, p.y));
  } else {
    if (uRole == ${ROLE_ID.hair}) {
      float w = sstep(uHairY.x, uHairY.y, p.y);
      if (w > 0.0) p.x += pow(w, 1.4) * (uHair.x + uHair.y * (0.65 * sin(uHair.z + p.x * 0.0065) + 0.35 * sin(uHair.w + p.y * 0.012)));
    } else if (uRole == ${ROLE_ID.eye}) {
      p += uGaze;
      if (uFlags.x > 0.5) p.y = lid(p.y);
    } else if (uRole == ${ROLE_ID.brow}) {
      p.y += uLid.x * 1.3;
    } else if (uRole == ${ROLE_ID.lipU} || uRole == ${ROLE_ID.lipL}) {
      if (o > 0.0) {
        float pr = mouthProf(p.x);
        p.y += uRole == ${ROLE_ID.lipL} ? o * D * pr : -o * D * 0.14 * pr;
        p.x = mouthNarrow(p.x);
      }
    } else {
      // the skin around the outer eye corners follows the lid
      if (uFlags.x > 0.5) p.y = lid(p.y);
      // the chin drops with the jaw; the face edges near the ears barely move
      if (uFlags.y > 0.5 && o > 0.0) {
        p.y += o * D * 0.55 * sstep(uMouth.z - 6.0, uMouth.z + 40.0, p.y) * (1.0 - sstep(0.35 * uFace.z, 0.95 * uFace.z, abs(p.x - uMouth.x)));
      }
    }
    q = head(p, uCylZ.x, uCylZ.y, uFlags.z > 0.5 ? aEdge : faceU(p.x));
  }
  vUv = (aPos - uRect.xy) / uRect.zw;
  gl_Position = clip(q);
}`;
export const PART_UNIFORMS = [
  ...HEAD_UNIFORMS, 'uRect', 'uBody', 'uSway', 'uNeck', 'uHair', 'uHairY', 'uLid', 'uGaze', 'uRole', 'uCylZ', 'uFlags',
] as const;

/**
 * Inside of the mouth: a strip from the upper lip edge to the lower lip edge, tucked 1.5px under each lip.
 * aM = (x along the mouth, y of the lip line there, 0 = top edge / 1 = bottom edge).
 * vM = (u across the mouth -1..1, px from the top edge, gap height px).
 */
export const VS_INNER = `
attribute vec3 aM;
${HEAD_GLSL}
varying vec3 vM;
void main() {
  float o = uMouthOpen, D = uMouth.w, pr = mouthProf(aM.x);
  float top = aM.y - o * D * 0.14 * pr - 1.5, bot = aM.y + o * D * pr + 1.5, gap = bot - top;
  vec2 p = vec2(mouthNarrow(aM.x), aM.z < 0.5 ? top : bot);
  vM = vec3((aM.x - uMouth.x) / uMouth.y, aM.z < 0.5 ? 0.0 : gap, gap);
  gl_Position = clip(head(p, 1.0, 0.03, faceU(p.x)));
}`;
export const INNER_UNIFORMS = HEAD_UNIFORMS;

/** The inside of the mouth is drawn once the mouth is open at least this much. */
export const INNER_MIN_OPEN = 0.02;

/** Vertices (aM) and indices of the strip inside the mouth. */
export function innerMouthMesh(R: Rig): { verts: Float32Array; idx: Uint16Array } {
  const M = R.mouth, N = 28;
  const verts = new Float32Array(N * 6), idx = new Uint16Array((N - 1) * 6);
  for (let i = 0; i < N; i++) {
    const x = M.x0 + ((M.x1 - M.x0) * i) / (N - 1), ly = sampleCurve(M.ys, M.x0, M.x1, x);
    verts.set([x, ly, 0, x, ly, 1], 6 * i);
  }
  for (let i = 0; i < N - 1; i++) { const a = 2 * i; idx.set([a, a + 2, a + 1, a + 1, a + 2, a + 3], i * 6); }
  return { verts, idx };
}

type Locations<K extends string> = Record<K, WebGLUniformLocation | null>;

/** Per frame, for either shader: the view and the head pose. */
export function setHeadUniforms(gl: GL, u: Locations<typeof HEAD_UNIFORMS[number]>, view: readonly number[], C: DeformCtx): void {
  const { R, P } = C, M = R.mouth;
  gl.uniform4f(u.uView, view[0], view[1], view[2], view[3]);
  gl.uniform4f(u.uFace, R.cx, R.cy, R.rx, R.ry);
  gl.uniform2f(u.uPivot, R.px, R.py);
  gl.uniform4f(u.uHead, P.yaw, P.pitch, P.cos, P.sin);
  gl.uniform2f(u.uHeadOff, P.hx, P.hy);
  gl.uniform4f(u.uMouth, M.cx, M.hw * C.mouth.width, M.mid, lipDrop(M, C.mouth));
  gl.uniform1f(u.uMouthOpen, P.mouthOpen);
}

/** Per frame, for the part shader: body, hair and eyelids. */
export function setBodyUniforms(gl: GL, u: Locations<typeof PART_UNIFORMS[number]>, C: DeformCtx): void {
  const { R, P } = C;
  gl.uniform4f(u.uBody, R.by, R.sy0, R.sy1, P.breath * C.intensity);
  gl.uniform1f(u.uSway, P.bx);
  gl.uniform2f(u.uNeck, R.nb0, R.nb1);
  // the phases grow with the clock; wrapped so they keep their precision as 32-bit floats
  gl.uniform4f(u.uHair, P.hairLag, P.breezeA, P.breezePh % TAU, P.breezePh2 % TAU);
  gl.uniform2f(u.uLid, P.blink, C.lid.band);
}

/** Per part. lid / edge: the part's mesh carries eyelid data (aLid, aLid2) / outline data (aEdge). */
export function setPartUniforms(gl: GL, u: Locations<typeof PART_UNIFORMS[number]>, spec: PartSpec, lid: boolean, edge: boolean, C: DeformCtx): void {
  const { R, P } = C, r = spec.rect, iris = spec.role === 'iris';
  gl.uniform4f(u.uRect, r[0], r[1], r[2], r[3]);
  gl.uniform1i(u.uRole, ROLE_ID[spec.role]);
  gl.uniform2f(u.uCylZ, spec.cyl ?? 1, spec.z ?? 0);
  gl.uniform2f(u.uHairY, R.rootY, spec.hair === 'front' ? R.tipFront : R.tipBack);
  gl.uniform2f(u.uGaze, iris ? P.gx : 0, iris ? P.gy : 0);
  gl.uniform3f(u.uFlags, lid ? 1 : 0, spec.jaw ? 1 : 0, edge ? 1 : 0);
}

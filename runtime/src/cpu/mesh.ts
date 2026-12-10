import type { PartSpec } from '../format';
import type { Mesh } from '../mesh';

// Decimate the package grid on its original rows/columns to keep eyelid and outline attributes aligned.
// Eyes and lips need additional rows because they can collapse vertically.
export function visibleMesh(input: Mesh, spec: PartSpec, texture: ImageData): Mesh {
  const [x0, y0, w, h] = spec.rect;
  const facial = ['eye', 'iris', 'lipU', 'lipL'].includes(spec.role);
  const minX = facial ? 14 : 32, minY = facial ? 5 : 28;
  const rest = input.rest;
  let cols = 1;
  while (cols < input.n && rest[cols * 2 + 1] === rest[1]) cols++;
  const rows = input.n / cols;
  const axis = (count: number, step: number, spacing: number) => {
    const stride = Math.max(1, Math.round(spacing / step)), result = [];
    for (let i = 0; i < count - 1; i += stride) result.push(i);
    result.push(count - 1);
    return result;
  };
  const xs = axis(cols, rest[2] - x0, minX), ys = axis(rows, rest[cols*2 + 1] - y0, minY);

  // Summed alpha occupancy lets us reject empty cells in O(1), with a margin for texture filtering.
  const {width, height, data: rgba} = texture;
  const pitch = width + 1, occupied = new Uint32Array(pitch * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3]) row++;
      occupied[(y + 1) * pitch + x + 1] = occupied[y * pitch + x + 1] + row;
    }
  }

  const ids = ys.flatMap(y => xs.map(x => cols * y + x));
  const indices: number[] = [];
  for (let y = 0; y < ys.length - 1; y++) for (let x = 0; x < xs.length - 1; x++) {
    const a = y * xs.length + x, c = a + xs.length;
    const l = Math.max(0, Math.floor((rest[2*ids[a]] - x0) * width/w) - 2);
    const t = Math.max(0, Math.floor((rest[2*ids[a]+1] - y0) * height/h) - 2);
    const r = Math.min(width, Math.ceil((rest[2*ids[c+1]] - x0) * width/w) + 2);
    const b = Math.min(height, Math.ceil((rest[2*ids[c+1]+1] - y0) * height/h) + 2);
    if (occupied[b*pitch+r] - occupied[t*pitch+r] - occupied[b*pitch+l] + occupied[t*pitch+l])
      indices.push(a, a+1, c, a+1, c+1, c);
  }
  const mesh: Mesh = { n: ids.length, idx: Uint16Array.from(indices),
    rest: Float32Array.from(ids.flatMap(i => [rest[2*i], rest[2*i+1]])) };
  for (const key of ['ya','yl','ym','sq','fall','ue'] as const) {
    const attr = input[key];
    if (attr) mesh[key] = Float32Array.from(ids, i => attr[i]);
  }
  return mesh;
}

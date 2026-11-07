# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "pillow", "scipy"]
# ///
"""Build an avatar package (avatars/NAME/) from See-through layers.

  uv run skills/create-avatar/scripts/build_avatar.py check work/NAME/seed-N
  uv run skills/create-avatar/scripts/build_avatar.py init NAME --input work/NAME/seed-N [--take TAG=DIR] [--take-depth TAG=DIR]
  uv run skills/create-avatar/scripts/build_avatar.py build NAME
  uv run skills/create-avatar/scripts/build_avatar.py index

Paths are relative to the repository root. See ARCHITECTURE.md for the input and output formats.
"""
from __future__ import annotations

import argparse
import copy
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

ROOT = Path(__file__).resolve().parents[3]
AVATARS = ROOT / 'avatars'
FORMAT = 'see-through-avatar/1'
PAD = 8

REQUIRED = ['face', 'nose', 'eyewhite', 'irides', 'eyelash', 'eyebrow', 'mouth', 'neck', 'topwear', 'front hair', 'back hair']
REQUIRED_DEPTH = ['neck', 'topwear']

# Draw order and default rigging per layer. cyl: follows the face cylinder when turning; z: depth offset in face radii.
DEFAULTS: list[tuple[str, dict]] = [
    ('back hair', {'role': 'hair', 'hair': 'back', 'cyl': 0, 'z': -0.30, 'mesh': [16, 16]}),
    ('topwear back', {'role': 'torso', 'mesh': [24, 24]}),
    ('neck', {'role': 'neck', 'mesh': [16, 12]}),
    ('topwear', {'role': 'torso', 'mesh': [24, 24]}),
    ('neckwear', {'role': 'torso', 'mesh': [16, 16]}),
    ('ears', {'role': 'head', 'cyl': 1, 'z': 0, 'followOutline': True, 'mesh': [8, 8]}),
    ('earwear', {'role': 'head', 'cyl': 1, 'z': 0, 'followOutline': True, 'mesh': [8, 8]}),
    ('face', {'role': 'head', 'cyl': 1, 'z': 0, 'jaw': True, 'lidSkin': True, 'mesh': [6, 6]}),
    ('nose', {'role': 'head', 'cyl': 1, 'z': 0.10, 'mesh': [8, 8]}),
    ('mouth lower', {'role': 'lipL', 'cyl': 1, 'z': 0.03, 'mesh': [4, 3]}),
    ('mouth upper', {'role': 'lipU', 'cyl': 1, 'z': 0.03, 'mesh': [4, 3]}),
    ('eyewhite', {'role': 'eye', 'cyl': 1, 'z': 0.025, 'mesh': [4, 2]}),
    ('irides', {'role': 'iris', 'cyl': 1, 'z': 0.03, 'mesh': [4, 2]}),
    ('eyelash', {'role': 'eye', 'cyl': 1, 'z': 0.03, 'mesh': [4, 2]}),
    ('eyebrow', {'role': 'brow', 'cyl': 1, 'z': 0.05, 'mesh': [8, 6]}),
    ('eyewear', {'role': 'head', 'cyl': 1, 'z': 0.15, 'mesh': [8, 8]}),
    ('front hair', {'role': 'hair', 'hair': 'front', 'cyl': 1, 'z': 0.12, 'mesh': [12, 12]}),
    ('headwear', {'role': 'head', 'cyl': 1, 'z': 0.10, 'mesh': [12, 12]}),
]
KNOWN = {n for n, _ in DEFAULTS} | {'mouth'}

DEFAULT_TUNING = {
    'motion': {'intensity': 1, 'hairGain': 1},
    'mouth': {'width': 0.9, 'height': 1},
    'lid': {'rise': 0.2, 'cornerOut': 0.45, 'cornerIn': 0.2, 'wingTilt': 0.15, 'band': 22, 'squashMid': 0.15, 'squashCorner': 0.55},
}


class BuildError(Exception):
    pass


def warn(msg: str) -> None:
    print(f'WARNING: {msg}')


def rel(p: Path) -> str:
    try:
        return str(p.resolve().relative_to(ROOT))
    except ValueError:
        return str(p)


def file_name(tag: str) -> str:
    return tag.replace(' ', '_')


def bbox(mask: np.ndarray) -> tuple[int, int, int, int]:
    ys, xs = np.where(mask)
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        out[k] = merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


# ---------- loading ----------

def load_rgba(path: Path) -> np.ndarray:
    return np.array(Image.open(path).convert('RGBA'))


def load_depth(path: Path) -> np.ndarray:
    d = np.array(Image.open(path)).astype(np.float32) / 255
    return d[..., 0] if d.ndim == 3 else d


def clean(rgba: np.ndarray, min_area: int = 400) -> np.ndarray:
    """Drop stray specks: small components and faint pixels away from what is kept."""
    a = rgba[..., 3]
    lab, n = ndi.label(a > 8)
    if n <= 1:
        return rgba
    areas = ndi.sum(np.ones_like(a), lab, index=range(1, n + 1))
    keep = np.zeros(n + 1, bool)
    keep[1:] = areas >= min_area
    out = rgba.copy()
    out[..., 3] = np.where(keep[lab] | (a <= 8), a, 0)
    kept = ndi.binary_dilation(keep[lab], iterations=3)
    out[..., 3] = np.where(kept, out[..., 3], 0)
    return out


def read_decomposition(d: Path) -> dict[str, Path]:
    if not (d / 'layers').is_dir():
        raise BuildError(f'{rel(d)} has no layers/ (expected the output of skills/see-through/scripts/export_layers.py)')
    return {p.stem.replace('_', ' '): p for p in sorted((d / 'layers').glob('*.png'))}


def collect(cfg: dict) -> tuple[dict[str, np.ndarray], dict[str, np.ndarray], Path]:
    """Layers and depths from the base decomposition, with per-tag replacements from others."""
    base = ROOT / cfg['input']
    files = read_decomposition(base)
    depth_dir = {t: base for t in files}
    for tag, d in (cfg.get('take') or {}).items():
        src = read_decomposition(ROOT / d)
        if tag not in src:
            raise BuildError(f'take: {d} has no layer "{tag}"')
        files[tag] = src[tag]
        depth_dir[tag] = ROOT / d
    for tag, d in (cfg.get('takeDepth') or {}).items():
        depth_dir[tag] = ROOT / d
    layers = {}
    for tag, p in files.items():
        rgba = clean(load_rgba(p))
        if (rgba[..., 3] > 8).sum() == 0:
            continue
        layers[tag] = rgba
    depths = {}
    for tag in layers:
        p = depth_dir[tag] / 'depth' / f'{file_name(tag)}.png'
        if p.exists():
            depths[tag] = load_depth(p)
    return layers, depths, base


# ---------- checks ----------

def eye_opening(layers: dict[str, np.ndarray]) -> np.ndarray:
    ew = layers['eyewhite'][..., 3] > 100
    ir = layers['irides'][..., 3] > 100
    return ndi.binary_fill_holes(ndi.binary_closing(ew | ir, iterations=2))


def eye_components(opening: np.ndarray) -> list[np.ndarray]:
    lab, k = ndi.label(opening)
    comps = [lab == i for i in range(1, k + 1)]
    return [m for m in comps if m.sum() >= 300]


def lip_line(mouth: np.ndarray, width: int) -> tuple[np.ndarray | None, float, tuple[int, int, int, int]]:
    """Darkest pixel per column of the closed mouth = the line between the lips."""
    ma = mouth[..., 3] > 100
    lum = mouth[..., :3].astype(np.float32) @ np.array([0.299, 0.587, 0.114], np.float32)
    mx0, my0, mx1, my1 = bbox(ma)
    found = {}
    for x in range(mx0, mx1):
        ys = np.where(ma[:, x])[0]
        if len(ys) == 0:
            continue
        i = int(np.argmin(lum[ys, x]))
        if lum[ys[i], x] < 120:
            found[x] = float(ys[i])
    coverage = len(found) / max(1, mx1 - mx0)
    if len(found) < 2:
        return None, coverage, (mx0, my0, mx1, my1)
    fx = np.array(sorted(found))
    fy = np.array([found[x] for x in fx])
    full = ndi.uniform_filter1d(np.interp(np.arange(width), fx, fy), 7, mode='nearest')
    return full, coverage, (int(fx.min()), my0, int(fx.max()) + 1, my1)


def check_layers(layers: dict[str, np.ndarray], depths: dict[str, np.ndarray]) -> list[str]:
    """Problems that stop the build (empty list = OK)."""
    problems = []
    missing = [t for t in REQUIRED if t not in layers]
    if missing:
        problems.append('missing required layers: ' + ', '.join(missing))
    missing_d = [t for t in REQUIRED_DEPTH if t in layers and t not in depths]
    if missing_d:
        problems.append('missing depth maps: ' + ', '.join(missing_d))
    if 'eyewhite' in layers and 'irides' in layers:
        n = len(eye_components(eye_opening(layers)))
        if n != 2:
            problems.append(f'expected 2 eyes (eyewhite + irides), found {n}')
    if 'mouth' in layers:
        line, coverage, _ = lip_line(layers['mouth'], layers['mouth'].shape[1])
        if line is None or coverage < 0.6:
            problems.append(f'no clear line between the lips (found on {coverage:.0%} of the mouth width; the mouth must be closed)')
    return problems


# ---------- processing ----------

def split_topwear(layers: dict[str, np.ndarray], depths: dict[str, np.ndarray]) -> int:
    """Part of the topwear that is behind the neck (inner collar) becomes its own layer drawn behind the neck."""
    dt, dn = depths['topwear'], depths['neck']
    na = layers['neck'][..., 3] > 5
    tw = layers['topwear']
    behind = na & (dt > dn + 0.01) & (tw[..., 3] > 0)
    lab, k = ndi.label(behind)
    if k:
        areas = ndi.sum(behind, lab, range(1, k + 1))
        behind = np.isin(lab, np.where(areas > 500)[0] + 1)
    # small slivers left in front of the neck belong to the part behind it
    front_ov = na & ~behind & (tw[..., 3] > 0)
    lab, k = ndi.label(front_ov)
    if k:
        areas = ndi.sum(front_ov, lab, range(1, k + 1))
        behind |= np.isin(lab, np.where(areas < 400)[0] + 1)
    # thin spikes (collar tips) poking over the neck go behind too; thick overlaps (shirt, lapels) stay in front
    ov = (layers['neck'][..., 3] > 128) & ~behind & (tw[..., 3] > 0)
    behind |= ov & ~ndi.binary_opening(ov, iterations=3)
    if behind.sum() == 0:
        return 0
    back = tw.copy(); back[..., 3] = np.where(behind, tw[..., 3], 0)
    front = tw.copy(); front[..., 3] = np.where(behind, 0, tw[..., 3])
    layers['topwear back'] = back
    layers['topwear'] = front
    return int(behind.sum())


def split_mouth(layers: dict[str, np.ndarray]) -> dict:
    mo = layers.pop('mouth')
    H, W = mo.shape[:2]
    full, _, (lx0, _, lx1, _) = lip_line(mo, W)
    upper = np.arange(H)[:, None] <= np.floor(full)[None, :]
    up = mo.copy(); up[..., 3] = np.where(upper, mo[..., 3], 0)
    lo = mo.copy(); lo[..., 3] = np.where(upper, 0, mo[..., 3])
    layers['mouth upper'] = up
    layers['mouth lower'] = lo
    ys = np.interp(np.linspace(lx0, lx1 - 1, 28), np.arange(W), full)
    return {'x0': lx0, 'x1': lx1, 'ys': [round(float(v), 1) for v in ys]}


def eye_curves(opening: np.ndarray, n: int = 24) -> list[dict]:
    eyes = []
    for m in eye_components(opening):
        x0, _, x1, _ = bbox(m)
        yu, yl = [], []
        for x in np.linspace(x0, x1 - 1, n):
            col = np.where(m[:, int(round(x))])[0]
            yu.append(float(col.min()))
            yl.append(float(col.max()) + 1)
        yu = np.convolve(np.pad(yu, 1, mode='edge'), [1 / 3] * 3, 'valid')
        yl = np.convolve(np.pad(yl, 1, mode='edge'), [1 / 3] * 3, 'valid')
        eyes.append({'x0': x0, 'x1': x1, 'yu': [round(float(v), 1) for v in yu], 'yl': [round(float(v), 1) for v in yl]})
    eyes.sort(key=lambda e: e['x0'])
    return eyes


def face_outline(face: np.ndarray) -> dict:
    a = face[..., 3] > 128
    _, y0, _, y1 = bbox(a)
    left, right = [], []
    for y in range(y0, y1):
        xs = np.where(a[y])[0]
        left.append(int(xs.min()) if len(xs) else None)
        right.append(int(xs.max()) + 1 if len(xs) else None)
    return {'y0': y0, 'left': left, 'right': right}


def build(name: str) -> None:
    out = AVATARS / name
    cfg_path = out / 'build.json'
    if not cfg_path.exists():
        raise BuildError(f'{rel(cfg_path)} not found (run init first)')
    cfg = json.loads(cfg_path.read_text())
    layers, depths, base = collect(cfg)
    problems = check_layers(layers, depths)
    if problems:
        raise BuildError('cannot build from these layers:\n  - ' + '\n  - '.join(problems))

    H, W = layers['face'].shape[:2]
    behind_px = split_topwear(layers, depths)
    mouth_line = split_mouth(layers)
    opening = eye_opening(layers)
    eyes = eye_curves(opening)
    outline = face_outline(layers['face'])

    order = [n for n, _ in DEFAULTS if n in layers]
    extras = [t for t in layers if t not in KNOWN]
    for t in extras:
        warn(f'layer "{t}" is not used by bust-up avatars; it only breathes with the body')
    order[order.index('topwear') + 1:order.index('topwear') + 1] = extras
    defaults = dict(DEFAULTS)
    overrides = cfg.get('parts') or {}
    for t in overrides:
        if t not in layers:
            warn(f'build.json parts.{t}: no such layer')

    (out / 'parts').mkdir(parents=True, exist_ok=True)
    for old in (out / 'parts').glob('*.webp'):
        old.unlink()
    parts = []
    comp = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    for tag in order:
        rgba = layers[tag]
        x0, y0, x1, y1 = bbox(rgba[..., 3] > 4)
        x0, y0, x1, y1 = max(0, x0 - PAD), max(0, y0 - PAD), min(W, x1 + PAD), min(H, y1 + PAD)
        crop = Image.fromarray(rgba[y0:y1, x0:x1])
        fn = f'parts/{file_name(tag)}.webp'
        crop.save(out / fn, 'WEBP', quality=92, alpha_quality=100, method=6)
        comp.alpha_composite(crop, (x0, y0))
        spec = {'name': tag, 'file': fn, 'rect': [x0, y0, x1 - x0, y1 - y0]}
        spec.update(merge(defaults.get(tag, {'role': 'torso', 'mesh': [16, 16]}), overrides.get(tag, {})))
        parts.append(spec)

    def bb(tag: str) -> list[int]:
        return list(bbox(layers[tag][..., 3] > 128))

    avatar = {
        'format': FORMAT,
        'name': name,
        'size': [W, H],
        'parts': parts,
        'landmarks': {
            'face': bb('face'), 'frontHair': bb('front hair'), 'backHair': bb('back hair'), 'topwear': bb('topwear'),
            'eyes': eyes, 'mouthLine': mouth_line, 'faceOutline': outline,
        },
        'tuning': merge(DEFAULT_TUNING, cfg.get('tuning') or {}),
    }
    (out / 'avatar.json').write_text(json.dumps(avatar, ensure_ascii=False, separators=(',', ':')))
    thumb = comp.resize((256, 256 * H // W), Image.LANCZOS)
    thumb.save(out / 'thumb.webp', 'WEBP', quality=88, alpha_quality=100)

    print(f'built avatars/{name}: {len(parts)} parts from {rel(base)}')
    print('  order: ' + ', '.join(order))
    print(f'  topwear behind the neck: {behind_px} px; eyes: ' + ', '.join(f"x {e['x0']}-{e['x1']}" for e in eyes)
          + f"; lip line: x {mouth_line['x0']}-{mouth_line['x1']}")
    write_index()


def write_index() -> None:
    # build.json stays local (it points into work/), so keep the sample flag the index already has
    index_path = AVATARS / 'index.json'
    previous = {e['name']: e for e in json.loads(index_path.read_text())['avatars']} if index_path.exists() else {}
    entries = []
    for p in sorted(AVATARS.glob('*/avatar.json')):
        d = p.parent
        meta = json.loads((d / 'build.json').read_text()) if (d / 'build.json').exists() else {}
        entries.append({
            'name': d.name,
            'avatar': f'{d.name}/avatar.json',
            'thumb': f'{d.name}/thumb.webp' if (d / 'thumb.webp').exists() else None,
            'sample': bool(meta.get('sample', previous.get(d.name, {}).get('sample', False))),
        })
    index_path.write_text(json.dumps({'avatars': entries}, ensure_ascii=False, indent=2) + '\n')
    print(f'avatars/index.json: {len(entries)} avatars')


def parse_pairs(items: list[str] | None, flag: str) -> dict[str, str]:
    out = {}
    for it in items or []:
        if '=' not in it:
            raise BuildError(f'{flag} expects TAG=DIR, got "{it}"')
        tag, d = it.split('=', 1)
        out[tag.replace('_', ' ')] = d
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    c = sub.add_parser('check', help='check that a decomposition has everything an avatar needs')
    c.add_argument('dirs', nargs='+')
    i = sub.add_parser('init', help='write avatars/NAME/build.json and build')
    i.add_argument('name')
    i.add_argument('--input', required=True, help='decomposition dir, e.g. work/NAME/seed-42')
    i.add_argument('--take', action='append', metavar='TAG=DIR', help='take this layer (and its depth) from another decomposition')
    i.add_argument('--take-depth', action='append', metavar='TAG=DIR', help='take only the depth map of this layer from another decomposition')
    i.add_argument('--force', action='store_true', help='overwrite an existing build.json')
    b = sub.add_parser('build', help='build avatars/NAME from its build.json')
    b.add_argument('name')
    sub.add_parser('index', help='rewrite avatars/index.json')
    args = ap.parse_args()
    try:
        if args.cmd == 'check':
            bad = 0
            for d in args.dirs:
                layers, depths, _ = collect({'input': d})
                problems = check_layers(layers, depths)
                extras = [t for t in layers if t not in KNOWN]
                status = 'OK' if not problems else 'NG'
                print(f'{status}  {d}  layers: {", ".join(sorted(layers))}')
                for p in problems:
                    print(f'    - {p}')
                if extras:
                    print(f'    (unused by bust-up avatars: {", ".join(extras)})')
                bad += bool(problems)
            sys.exit(1 if bad else 0)
        if args.cmd == 'init':
            out = AVATARS / args.name
            cfg_path = out / 'build.json'
            if cfg_path.exists() and not args.force:
                raise BuildError(f'{rel(cfg_path)} exists (edit it and run build, or pass --force)')
            cfg = {'name': args.name, 'input': args.input}
            take, take_depth = parse_pairs(args.take, '--take'), parse_pairs(args.take_depth, '--take-depth')
            if take:
                cfg['take'] = take
            if take_depth:
                cfg['takeDepth'] = take_depth
            cfg.update({'tuning': {}, 'parts': {}})
            out.mkdir(parents=True, exist_ok=True)
            cfg_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + '\n')
            build(args.name)
        elif args.cmd == 'build':
            build(args.name)
        elif args.cmd == 'index':
            write_index()
    except BuildError as e:
        print(f'ERROR: {e}', file=sys.stderr)
        sys.exit(2)


if __name__ == '__main__':
    main()

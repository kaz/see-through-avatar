# /// script
# requires-python = ">=3.10"
# dependencies = ["psd-tools", "numpy", "pillow"]
# ///
"""Turn one See-through result into the decomposition format create-avatar reads.

  uv run skills/see-through/scripts/export_layers.py SAVE_DIR NAME OUT_DIR [--seed N] [--source IMAGE]

SAVE_DIR is the --save_dir given to inference_psd.py; it holds NAME.psd and NAME/ (per-layer PNGs and depth maps).
Writes OUT_DIR/{meta.json, source.png, reconstruction.png, layers/TAG.png, depth/TAG.png}.

Layers come from the PSD (See-through corrects the mouth and nose colours from the source image when it writes
the PSD), placed on a full-size transparent canvas.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from psd_tools import PSDImage


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('save_dir')
    ap.add_argument('name')
    ap.add_argument('out_dir')
    ap.add_argument('--seed', type=int)
    ap.add_argument('--source', help='original input image file name, recorded in meta.json')
    args = ap.parse_args()

    save, out = Path(args.save_dir), Path(args.out_dir)
    psd_path, raw = save / f'{args.name}.psd', save / args.name
    if not psd_path.exists() or not raw.is_dir():
        sys.exit(f'ERROR: expected {psd_path} and {raw}/')

    psd = PSDImage.open(psd_path)
    W, H = psd.size
    (out / 'layers').mkdir(parents=True, exist_ok=True)
    (out / 'depth').mkdir(parents=True, exist_ok=True)
    for old in list((out / 'layers').glob('*.png')) + list((out / 'depth').glob('*.png')):
        old.unlink()

    tags = []
    for layer in psd.descendants():
        tag = layer.name
        canvas = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        canvas.paste(layer.topil(), (layer.left, layer.top))
        if (np.array(canvas)[..., 3] > 8).sum() == 0:
            continue
        fn = tag.replace(' ', '_') + '.png'
        canvas.save(out / 'layers' / fn)
        depth = raw / f'{tag}_depth.png'
        if depth.exists():
            shutil.copyfile(depth, out / 'depth' / fn)
        tags.append(tag)

    src = raw / 'src_img.png'
    if src.exists():
        Image.open(src).convert('RGBA').resize((W, H), Image.LANCZOS).save(out / 'source.png')
    if (raw / 'reconstruction.png').exists():
        shutil.copyfile(raw / 'reconstruction.png', out / 'reconstruction.png')

    meta = {'name': args.name, 'seed': args.seed, 'source': args.source, 'size': [W, H], 'layers': tags}
    info = save / f'{args.name}.psd.json'
    if info.exists():
        meta['seethrough'] = json.loads(info.read_text())
    (out / 'meta.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2) + '\n')
    print(f'{out}: {len(tags)} layers: {", ".join(tags)}')


if __name__ == '__main__':
    main()

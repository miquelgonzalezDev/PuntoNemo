"""Adjusts masks for Moon, Mercury, Venus from their 8K textures using a
percentile-based luma threshold instead of a fixed value, so that each
body ends up with a sensible ratio of 'dark plains' (search region) to
'highlands' (boundary).

Targets:
   Moon:    25% black  (lunar maria are dark basaltic plains)
   Mercury: 20% black  (smooth impact basins are darker than highlands)
   Venus:   30% black  (lowlands are slightly darker than tesserae)
"""
from __future__ import annotations
from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
TEX  = ROOT / 'frontend' / 'public' / 'textures'

TARGETS = {
    'moon':    0.25,
    'mercury': 0.20,
    'venus':   0.30,
}


def build_percentile_mask(planet_id: str, frac_black: float) -> None:
    src_path = TEX / f'{planet_id}.jpg'
    dst_path = TEX / f'{planet_id}_mask.png'
    img = Image.open(src_path).convert('RGB')
    arr = np.array(img, dtype=np.float32)
    luma = (0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2])
    threshold = float(np.quantile(luma, frac_black))
    mask = (luma > threshold).astype(np.uint8) * 255
    Image.fromarray(mask, mode='L').save(dst_path, optimize=True)
    pct_black = (mask == 0).mean() * 100
    print(f'  {planet_id:8s} thr={threshold:5.1f}  black={pct_black:5.1f}%  -> {dst_path.name}')


for planet, target in TARGETS.items():
    build_percentile_mask(planet, target)

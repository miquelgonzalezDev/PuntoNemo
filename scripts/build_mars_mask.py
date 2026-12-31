"""Builds or repairs Mars mask from the official MOLA (Mars Orbiter Laser
Altimeter) hypsometric map on Wikimedia.

The MOLA color ramp encodes elevation:
  blue / cyan  -> very low  (Hellas, Argyre, Vastitas Borealis)
  green / yellow -> mid
  orange / red  -> high
  white        -> peaks (Olympus, Tharsis)

We threshold by hue:
  low pixels (blue-dominant) -> BLACK (0, search area / fictitious "ocean")
  everything else            -> WHITE (255, boundary / "mountain")

Alignment note:
  SolarSystemScope mars.jpg has prime meridian 0° at the image center
  (lon in [-180°, +180°]), whereas the Wikimedia MOLA cylindrical dataset
  has 0° at the left edge (lon in [0°, 360°]) and is 2880x1300.
  We roll horizontally by w // 2 (180°) and resample cleanly to exact 2:1
  2048x1024 strictly binary {0, 255} mode='L' so Hellas Basin (42.4°S,
  70.5°E) aligns directly over mars.jpg and Olympus Mons (18.65°N, 133.8°W)
  stays WHITE (255).
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

import numpy as np

try:
    from PIL import Image
except ImportError:
    sys.exit('Falta Pillow.   pip install pillow')

ROOT = Path(__file__).resolve().parent.parent
TEXTURE = ROOT / 'frontend' / 'public' / 'textures' / 'mars.jpg'
MASK    = ROOT / 'frontend' / 'public' / 'textures' / 'mars_mask.png'
TEMP_TOPO = ROOT / 'frontend' / 'public' / 'textures' / '_mars_mola_temp.jpg'

TARGET_SIZE = (2048, 1024)

# Texture = natural-colour Mars photo (clean equirectangular, no labels).
TEXTURE_URL = 'https://www.solarsystemscope.com/textures/download/8k_mars.jpg'

# Topography = MOLA hypsometric, used ONLY to derive the mask.
TOPO_URL = (
    'https://commons.wikimedia.org/wiki/Special:FilePath/'
    + quote('Mars topography (MOLA dataset).jpg')
    + '?width=2048'
)
UA = 'Mozilla/5.0 NemoApp/0.2'


def download(url: str, dest: Path) -> None:
    print(f'  [get] {url}')
    req = Request(url, headers={'User-Agent': UA})
    with urlopen(req, timeout=45) as r, open(dest, 'wb') as f:
        while chunk := r.read(8192):
            f.write(chunk)
    print(f'        -> {dest.relative_to(ROOT)} ({dest.stat().st_size/1024:.0f} KB)')


def align_and_normalize_mask(arr: np.ndarray, force_roll: bool = False) -> np.ndarray:
    """Roll 0°-at-left MOLA mask by 180° (w // 2) and resize to exact 2048x1024 binary."""
    h, w = arr.shape
    # Check whether Hellas Basin (lat ~42S, lon +70.5E) is currently on the left
    # half (unrolled MOLA: x ~ 0.195*w) vs right half (aligned: x ~ 0.695*w).
    y0, y1 = int(0.65 * h), int(0.82 * h)
    left_hellas = (arr[y0:y1, int(0.12 * w):int(0.28 * w)] < 128).mean()
    right_hellas = (arr[y0:y1, int(0.62 * w):int(0.78 * w)] < 128).mean()
    if force_roll or left_hellas > right_hellas:
        arr = np.roll(arr, w // 2, axis=1)
        print(f'  rolled horizontally by {w // 2} px (180°): left_hellas={left_hellas:.3f} -> right_hellas={right_hellas:.3f}')
    else:
        print(f'  already aligned (right_hellas={right_hellas:.3f} >= left_hellas={left_hellas:.3f})')

    if (w, h) != TARGET_SIZE:
        resized = np.array(
            Image.fromarray(arr, mode='L').resize(TARGET_SIZE, Image.Resampling.BILINEAR),
            dtype=np.uint8,
        )
    else:
        resized = arr

    binary = np.where(resized > 127, 255, 0).astype(np.uint8)
    return binary


def build_mask_from_topo(src: Path, dst: Path) -> None:
    img = Image.open(src).convert('RGB')
    arr = np.array(img, dtype=np.int16)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    is_frame = ((r == 255) & (g == 255) & (b == 255)) | ((r == 0) & (g == 0) & (b == 0))
    is_low = (b > r + 20) & (b > g - 5) & (~is_frame)
    raw = np.where(is_low, 0, 255).astype(np.uint8)
    out = align_and_normalize_mask(raw, force_roll=True)
    Image.fromarray(out, mode='L').save(dst, optimize=True)
    pct = (out == 0).mean() * 100
    print(f'  mask: {TARGET_SIZE[0]}x{TARGET_SIZE[1]} low/black {pct:.2f}% -> {dst.relative_to(ROOT)}')


def repair_existing_mask(dst: Path) -> None:
    arr = np.array(Image.open(dst).convert('L'), dtype=np.uint8)
    print(f'  input mask: {arr.shape[1]}x{arr.shape[0]}')
    out = align_and_normalize_mask(arr, force_roll=False)
    Image.fromarray(out, mode='L').save(dst, optimize=True)
    pct = (out == 0).mean() * 100
    print(f'  repaired mask: {TARGET_SIZE[0]}x{TARGET_SIZE[1]} low/black {pct:.2f}% -> {dst.relative_to(ROOT)}')


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        '--redownload',
        action='store_true',
        help='Download fresh Mars texture + MOLA topography from Wikimedia.',
    )
    args = parser.parse_args()

    if args.redownload or not MASK.exists():
        if not TEXTURE.exists():
            download(TEXTURE_URL, TEXTURE)
        download(TOPO_URL, TEMP_TOPO)
        build_mask_from_topo(TEMP_TOPO, MASK)
        TEMP_TOPO.unlink(missing_ok=True)
        print('  cleaned up temp MOLA file')
    else:
        repair_existing_mask(MASK)


if __name__ == '__main__':
    main()

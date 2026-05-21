"""Builds Mars texture + mask from the official MOLA (Mars Orbiter Laser
Altimeter) hypsometric map on Wikimedia.

The MOLA color ramp encodes elevation:
  blue / cyan  -> very low  (Hellas, Argyre, Vastitas Borealis)
  green / yellow -> mid
  orange / red  -> high
  white        -> peaks (Olympus, Tharsis)

We threshold by hue:
  low pixels (blue-dominant) -> BLACK (search area / fictitious "ocean")
  everything else            -> WHITE (boundary / "mountain")

That matches the user's spec: "Nemo on Mars is the point farthest from any mountain."
"""
from __future__ import annotations

import sys
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

try:
    from PIL import Image
except ImportError:
    sys.exit('Falta Pillow.   pip install pillow')

ROOT = Path(__file__).resolve().parent.parent
TEXTURE = ROOT / 'frontend' / 'public' / 'textures' / 'mars.jpg'
MASK    = ROOT / 'frontend' / 'public' / 'textures' / 'mars_mask.png'
SOURCE_URL = (
    'https://commons.wikimedia.org/wiki/Special:FilePath/'
    + quote('Mars topography (MOLA dataset) with poles HiRes.jpg')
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


def build_mask(src: Path, dst: Path) -> None:
    img = Image.open(src).convert('RGB')
    w, h = img.size
    pix = img.load()
    out = Image.new('L', (w, h), 0)
    opx = out.load()

    low = 0
    for y in range(h):
        for x in range(w):
            r, g, b = pix[x, y]
            # "Low elevation" if blue dominates noticeably over red/green.
            # Tighter than (b>r) to avoid the equator yellow-green falling
            # into ocean.
            is_low = (b > r + 20) and (b > g - 5)
            if is_low:
                opx[x, y] = 0
                low += 1
            else:
                opx[x, y] = 255
    out.save(dst, optimize=True)
    pct = low / (w * h) * 100
    print(f'  mask: low/black {low:,} px ({pct:.1f}%)')
    print(f'        -> {dst.relative_to(ROOT)}')


def main() -> None:
    download(SOURCE_URL, TEXTURE)
    build_mask(TEXTURE, MASK)


if __name__ == '__main__':
    main()

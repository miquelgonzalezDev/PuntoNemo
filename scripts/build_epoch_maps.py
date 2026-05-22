"""Downloads paleogeographic Mollweide maps from Wikimedia, reprojects
them to equirectangular, and saves the textures + B/W masks under
frontend/public/textures/.

Source: Christopher Scotese / PALEOMAP project series uploaded to
Wikimedia under free licences. Mollweide is the original projection;
we reproject because Three.js expects equirectangular for sphere wrapping.
"""
from __future__ import annotations

import sys
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

try:
    from PIL import Image
except ImportError:
    sys.exit('pip install pillow numpy')

from mollweide_to_equirect import mollweide_to_equirect

ROOT = Path(__file__).resolve().parent.parent
DEST = ROOT / 'frontend' / 'public' / 'textures'
TMP  = DEST / '_mollweide_tmp'
TMP.mkdir(parents=True, exist_ok=True)

UA = 'Mozilla/5.0 NemoApp/0.3'


def download(url: str, dest: Path) -> None:
    print(f'  [get] {url[:80]}...')
    import time
    # Wikimedia is aggressive with rate-limiting; insert a polite delay
    # before each download.
    time.sleep(8)
    last_exc = None
    for attempt in range(4):
        try:
            req = Request(url, headers={'User-Agent': UA})
            with urlopen(req, timeout=60) as r, open(dest, 'wb') as f:
                while chunk := r.read(8192):
                    f.write(chunk)
            print(f'        -> {dest.name} ({dest.stat().st_size/1024:.0f} KB)')
            return
        except Exception as e:
            last_exc = e
            print(f'        attempt {attempt+1}: {str(e)[:60]} (retry in 15s)')
            time.sleep(15)
    raise RuntimeError(f'Failed after retries: {last_exc}')


def wm_file_url(filename: str, width: int = 3072) -> str:
    return ('https://commons.wikimedia.org/wiki/Special:FilePath/'
            + quote(filename) + f'?width={width}')


def build_mask_blue(src_path: Path, dst_path: Path) -> None:
    """Earth-style: blue-dominant pixel -> ocean (black). Same threshold
    family we use for the modern Earth photo."""
    img = Image.open(src_path).convert('RGB')
    w, h = img.size
    src = img.load()
    out = Image.new('L', (w, h), 0)
    op  = out.load()
    ocean = 0
    for y in range(h):
        for x in range(w):
            r, g, b = src[x, y]
            # Slightly looser than the modern-Earth threshold so we catch
            # paler paleographic ocean blues too.
            is_ocean = (b > r + 12) and (b > g - 8) and (r < 180)
            if is_ocean:
                op[x, y] = 0
                ocean += 1
            else:
                op[x, y] = 255
    out.save(dst_path, optimize=True)
    pct = ocean / (w * h) * 100
    print(f'        mask: {ocean:,} ocean px ({pct:.1f}%) -> {dst_path.name}')


# (planet_id, filename on Wikimedia, optional width override)
EPOCHS = [
    ('pleistocene',
     'Mollweide Paleographic Map of Earth, 21 Ka (Late Pleistocene Age).png',
     3072),
    ('triassic_pangea',
     'Mollweide Paleographic Map of Earth, 250 Ma (Olenekian Age).png',
     3072),
    ('devonian',
     'Mollweide Paleographic Map of Earth, 370 Ma (Famennian Age).png',
     3072),
    ('cambrian',
     'Mollweide Paleographic Map of Earth, 510 Ma.png',
     3072),
]


def main() -> None:
    print(f'Destination: {DEST}')
    for planet_id, filename, width in EPOCHS:
        print(f'\n== {planet_id} ==')
        src_tmp = TMP / f'{planet_id}_mollweide.png'
        equirect_out = DEST / f'{planet_id}.jpg'
        mask_out = DEST / f'{planet_id}_mask.png'

        if not src_tmp.exists():
            try:
                download(wm_file_url(filename, width), src_tmp)
            except Exception as e:
                print(f'  FAIL: {e}')
                continue

        mollweide_to_equirect(src_tmp, equirect_out, out_w=2048, out_h=1024)
        build_mask_blue(equirect_out, mask_out)


if __name__ == '__main__':
    main()

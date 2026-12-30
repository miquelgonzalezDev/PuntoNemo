"""Optimiza texturas y máscaras sobredimensionadas en frontend/public/textures/.

Reglas:
  1. Texturas `*.jpg` > 2.5 MB:
     - Redimensiona con LANCZOS a ancho máximo 4096 px (manteniendo proporción).
     - Guarda como JPEG progresivo optimizado (quality=86, optimize=True).
  2. Máscaras `*_mask.png` > 250 KB:
     - Reduce mediante max-pooling a ancho máximo 2048 px (preservando cada
       isla/frontera pequeña; blanco=255 domina cada bloque).
     - Umbralización binaria estricta (> 127 -> 255, <= 127 -> 0).
     - Guarda en modo grayscale `'L'` con optimize=True.
  3. Archivos por debajo del umbral (p.ej. `earth_mask.png`, ~27 KB) no se tocan.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = 200_000_000

ROOT = Path(__file__).resolve().parent.parent
TEX_DIR = ROOT / 'frontend' / 'public' / 'textures'

JPG_THRESHOLD_BYTES = int(2.5 * 1024 * 1024)
JPG_MAX_WIDTH = 4096
JPG_QUALITY = 86

MASK_THRESHOLD_BYTES = 250 * 1024
MASK_MAX_WIDTH = 2048


def max_pool_2d(arr: np.ndarray, target_w: int, target_h: int) -> np.ndarray:
    """Max-pooling 2D exacto preservando cualquier píxel blanco (frontera/isla)."""
    h0, w0 = arr.shape
    if w0 == target_w and h0 == target_h:
        return arr

    # Camino rápido cuando las dimensiones son múltiplos exactos (p. ej. 8192x4096 -> 2048x1024)
    if w0 % target_w == 0 and h0 % target_h == 0:
        fh = h0 // target_h
        fw = w0 // target_w
        return arr.reshape(target_h, fh, target_w, fw).max(axis=(1, 3))

    # Camino general para proporciones arbitrarias
    out = np.zeros((target_h, target_w), dtype=arr.dtype)
    bx = w0 / target_w
    by = h0 / target_h
    for yi in range(target_h):
        y0 = int(yi * by)
        y1 = max(y0 + 1, min(h0, int(np.ceil((yi + 1) * by))))
        row_max = arr[y0:y1, :].max(axis=0)
        for xi in range(target_w):
            x0 = int(xi * bx)
            x1 = max(x0 + 1, min(w0, int(np.ceil((xi + 1) * bx))))
            out[yi, xi] = row_max[x0:x1].max()
    return out


def optimize_jpg(path: Path) -> tuple[int, int, str]:
    before = path.stat().st_size
    if before <= JPG_THRESHOLD_BYTES:
        return before, before, 'skipped'

    with Image.open(path) as img:
        orig_size = img.size
        rgb = img.convert('RGB')
        w, h = rgb.size
        if w > JPG_MAX_WIDTH:
            new_w = JPG_MAX_WIDTH
            new_h = max(1, round(h * (JPG_MAX_WIDTH / w)))
            rgb = rgb.resize((new_w, new_h), Image.Resampling.LANCZOS)
        else:
            new_w, new_h = w, h

        tmp = path.with_suffix('.tmp.jpg')
        rgb.save(tmp, format='JPEG', quality=JPG_QUALITY, optimize=True, progressive=True)

    after = tmp.stat().st_size
    if after < before:
        tmp.replace(path)
        note = f'{orig_size[0]}x{orig_size[1]} -> {new_w}x{new_h}'
        return before, after, note
    else:
        tmp.unlink(missing_ok=True)
        return before, before, 'kept (already smaller)'


def optimize_mask(path: Path) -> tuple[int, int, str]:
    before = path.stat().st_size
    if before <= MASK_THRESHOLD_BYTES:
        return before, before, 'skipped'

    with Image.open(path) as img:
        orig_size = img.size
        gray = img.convert('L')
        arr = np.array(gray, dtype=np.uint8)

    h0, w0 = arr.shape
    if w0 > MASK_MAX_WIDTH:
        new_w = MASK_MAX_WIDTH
        new_h = max(1, round(h0 * (MASK_MAX_WIDTH / w0)))
        pooled = max_pool_2d(arr, new_w, new_h)
    else:
        new_w, new_h = w0, h0
        pooled = arr

    binary = np.where(pooled > 127, 255, 0).astype(np.uint8)
    tmp = path.with_suffix('.tmp.png')
    Image.fromarray(binary, mode='L').save(tmp, format='PNG', optimize=True)

    after = tmp.stat().st_size
    tmp.replace(path)
    note = f'{orig_size[0]}x{orig_size[1]} -> {new_w}x{new_h} (max-pool binary L)'
    return before, after, note


def main() -> None:
    files = sorted(
        p for p in TEX_DIR.iterdir()
        if p.is_file() and (p.suffix.lower() == '.jpg' or p.name.lower().endswith('_mask.png'))
    )

    total_before = 0
    total_after = 0

    print(f'{"File":28s} {"Before":>10s} {"After":>10s} {"Delta":>8s}  Action')
    print('-' * 88)
    for p in files:
        if p.suffix.lower() == '.jpg':
            b, a, note = optimize_jpg(p)
        else:
            b, a, note = optimize_mask(p)
        total_before += b
        total_after += a
        if note != 'skipped':
            pct = (a - b) / b * 100.0 if b else 0.0
            print(f'{p.name:28s} {b/1024:8.1f} KB {a/1024:8.1f} KB {pct:+7.1f}%  {note}')
        else:
            print(f'{p.name:28s} {b/1024:8.1f} KB {a/1024:8.1f} KB     0.0%  skipped')

    print('-' * 88)
    saved_mb = (total_before - total_after) / (1024 * 1024)
    saved_pct = (1.0 - total_after / total_before) * 100.0 if total_before else 0.0
    print(
        f'TOTAL: {total_before / (1024 * 1024):.2f} MB -> '
        f'{total_after / (1024 * 1024):.2f} MB  '
        f'(saved {saved_mb:.2f} MB, -{saved_pct:.1f}%)'
    )


if __name__ == '__main__':
    main()

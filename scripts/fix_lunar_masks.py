"""Rebuilds clean, contiguous binary masks for Moon, Venus, Mercury, and Europa.

Why this exists:
  Max-pooling 8K noisy luma masks down to 2048x1024 wiped Mercury to ~2%
  speckles and eroded Moon/Venus maria/lowlands. For Europa, the Voyager
  south-polar missing-data strip (lat < -84°) turned into a fake polar sea.

Pipeline:
  - Moon, Venus, Mercury (2048x1024):
      Resize texture to 2048x1024 -> periodic-X Gaussian blur (radius=5 for
      Moon/Venus, radius=6 for Mercury) -> percentile threshold (Moon ~23%,
      Venus ~30%, Mercury ~25%) -> periodic morphological opening + closing
      and micro-speckle removal.
  - Europa (1024x512):
      Mask out Voyager south-polar missing-data strip (lat < -84° + dark
      southern void wedge + roll-off margin -> 255 boundary) and apply a
      subtle periodic median + tiny-speckle filter to preserve Europa's
      real dark lineae and chaos terrain cleanly (~25-35% search area).
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
TEX = ROOT / 'frontend' / 'public' / 'textures'

TARGET_SIZE = (2048, 1024)

# (planet_id, gaussian_sigma, target_black_frac, open_iter, close_iter, min_area)
BODY_SPECS = [
    ('moon',    5.0, 0.23, 2, 3, 180),
    ('venus',   5.0, 0.30, 2, 3, 180),
    ('mercury', 6.0, 0.25, 2, 3, 180),
]


def _blur_wrap_gray(arr: np.ndarray, sigma: float) -> np.ndarray:
    pad = int(np.ceil(sigma * 3.5)) + 2
    padded = np.pad(arr, ((0, 0), (pad, pad)), mode='wrap')
    return ndimage.gaussian_filter(padded, sigma=sigma, mode='nearest')[:, pad:-pad]


def _morph_clean_wrap(
    search_bool: np.ndarray,
    open_iter: int = 2,
    close_iter: int = 3,
    min_area: int = 180,
) -> np.ndarray:
    pad = 48
    p = np.pad(search_bool, ((0, 0), (pad, pad)), mode='wrap')
    struct = ndimage.generate_binary_structure(2, 2)
    if open_iter > 0:
        p = ndimage.binary_opening(p, structure=struct, iterations=open_iter)
    if close_iter > 0:
        p = ndimage.binary_closing(p, structure=struct, iterations=close_iter)
    if min_area > 0:
        lbl, n = ndimage.label(p)
        if n > 0:
            sz = ndimage.sum(p, lbl, range(1, n + 1))
            p = np.isin(lbl, np.where(sz >= min_area)[0] + 1)
        lbl2, n2 = ndimage.label(~p)
        if n2 > 0:
            sz2 = ndimage.sum(~p, lbl2, range(1, n2 + 1))
            p = p | np.isin(lbl2, np.where(sz2 < min_area)[0] + 1)
    return p[:, pad:-pad]


def build_rocky_mask(
    planet_id: str,
    sigma: float,
    target_frac: float,
    open_iter: int,
    close_iter: int,
    min_area: int,
) -> None:
    src_path = TEX / f'{planet_id}.jpg'
    dst_path = TEX / f'{planet_id}_mask.png'
    img = Image.open(src_path).convert('RGB').resize(TARGET_SIZE, Image.Resampling.LANCZOS)
    arr = np.array(img, dtype=np.float32)
    luma = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]

    luma_b = _blur_wrap_gray(luma, sigma=sigma)
    thr = float(np.quantile(luma_b, target_frac))
    search = _morph_clean_wrap(
        luma_b <= thr, open_iter=open_iter, close_iter=close_iter, min_area=min_area
    )
    mask = np.where(search, 0, 255).astype(np.uint8)
    Image.fromarray(mask, mode='L').save(dst_path, optimize=True)

    sm = float(np.abs(mask[:, 0].astype(np.float32) - mask[:, -1].astype(np.float32)).mean())
    print(
        f'  {planet_id:8s} {TARGET_SIZE[0]}x{TARGET_SIZE[1]} thr={thr:5.1f} '
        f'search={(mask == 0).mean() * 100:5.2f}% seam_m={sm:5.2f} -> {dst_path.name}'
    )


def repair_europa_mask() -> None:
    tex_path = TEX / 'europa.jpg'
    mask_path = TEX / 'europa_mask.png'
    tex = np.array(Image.open(tex_path).convert('RGB'), dtype=np.float32)
    th, tw, _ = tex.shape
    luma = 0.299 * tex[:, :, 0] + 0.587 * tex[:, :, 1] + 0.114 * tex[:, :, 2]

    # Build directly from europa.jpg (luma) OR existing mask?
    # Using existing mask preserves the calibrated dark-lineae threshold, while
    # stripping the Voyager south-polar black void (lat < -84° + dark roll-off)
    # and applying subtle periodic despeckling.
    orig = np.array(Image.open(mask_path).convert('L'))
    if orig.shape != (th, tw):
        orig = np.array(
            Image.fromarray(orig, mode='L').resize((tw, th), Image.Resampling.NEAREST)
        )

    yy = np.arange(th)[:, None]
    # All rows lat < -84° (y >= 174/180 * H) + any dark Voyager void pixels in y >= 455
    lat_cut = int(round(174.0 / 180.0 * th))
    voyager_void = (yy >= lat_cut) | ((yy >= int(0.88 * th)) & (luma < 48))
    vp = np.pad(voyager_void, ((0, 0), (16, 16)), mode='wrap')
    vp = ndimage.binary_dilation(vp, iterations=6)
    voyager_void = vp[:, 16:-16]

    search = (orig < 128) & (~voyager_void)

    # Subtle periodic 3x3 median despeckle + remove tiny <12px isolated noise specks
    pad = 16
    ep = np.pad(search.astype(np.uint8), ((0, 0), (pad, pad)), mode='wrap')
    ep = ndimage.median_filter(ep, size=3) > 0
    lbl, n = ndimage.label(ep)
    if n > 0:
        sz = ndimage.sum(ep, lbl, range(1, n + 1))
        ep = np.isin(lbl, np.where(sz >= 12)[0] + 1)
    search_clean = ep[:, pad:-pad] & (~voyager_void)

    mask = np.where(search_clean, 0, 255).astype(np.uint8)
    Image.fromarray(mask, mode='L').save(mask_path, optimize=True)

    sm = float(np.abs(mask[:, 0].astype(np.float32) - mask[:, -1].astype(np.float32)).mean())
    bot17 = float((mask[-17:] == 0).mean() * 100)
    print(
        f'  {"europa":8s} {tw}x{th} search={(mask == 0).mean() * 100:5.2f}% '
        f'bot17_black={bot17:4.2f}% seam_m={sm:5.2f} -> {mask_path.name}'
    )


def main() -> None:
    print('Rebuilding Moon, Venus, Mercury, and Europa masks:')
    for spec in BODY_SPECS:
        build_rocky_mask(*spec)
    repair_europa_mask()


if __name__ == '__main__':
    main()

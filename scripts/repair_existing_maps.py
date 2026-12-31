"""Repairs Earth Deep Time textures and masks in frontend/public/textures/:
  - triassic_pangea.jpg / triassic_pangea_mask.png
  - devonian.jpg        / devonian_mask.png
  - cambrian.jpg        / cambrian_mask.png
  - pleistocene.jpg     / pleistocene_mask.png

Fixes:
  1) On triassic_pangea, devonian, cambrian: removes the white rounded outer
     corners and thick black Mollweide oval border frame via a two-stage
     perimeter flood-fill (preserving interior features such as Devonian
     south-polar snow/ice), fills the removed frame seamlessly from
     median-filtered interior ocean/land pixels (preventing vertical white
     graticule streaks), blends a 12px periodic seam across +-180 deg, and
     regenerates clean 2048x1024 binary mode='L' masks with zero fake polar
     corners and zero tiny graticule speckles.
  2) On pleistocene: trims the 10px smeared border columns on left/right,
     resizes cleanly to 2048x1024, applies a 14px cosine periodic blend
     across +-180 deg (bringing seam_t from ~50 down to <1), and regenerates
     pleistocene_mask.png cleanly.
"""
from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
TEX = ROOT / 'frontend' / 'public' / 'textures'

TARGET_SIZE = (2048, 1024)


def _periodic_seam_blend(arr: np.ndarray, width: int) -> np.ndarray:
    """Cosine cross-fade across x=0 / x=W-1 for seamless spherical wrapping."""
    out = arr.copy()
    w = out.shape[1]
    for k in range(width):
        t = 0.5 * (1.0 - np.cos(np.pi * (k + 0.5) / width))
        w_self = 0.5 + 0.5 * t
        left = out[:, k].copy()
        right = out[:, w - 1 - k].copy()
        out[:, k] = left * w_self + right * (1.0 - w_self)
        out[:, w - 1 - k] = right * w_self + left * (1.0 - w_self)
    return out


def _build_earth_ocean_mask(rgb_u8: np.ndarray, min_land_area: int = 18) -> np.ndarray:
    """Blue-dominant ocean -> 0 (BLACK), land/ice -> 255 (WHITE), periodic despeckle."""
    r = rgb_u8[:, :, 0].astype(np.int16)
    g = rgb_u8[:, :, 1].astype(np.int16)
    b = rgb_u8[:, :, 2].astype(np.int16)
    ocean = (b > r + 12) & (b > g - 8) & (r < 180)

    # Remove tiny isolated graticule/noise white specks inside ocean (periodic X wrap)
    pad = 24
    land_p = np.pad(~ocean, ((0, 0), (pad, pad)), mode='wrap')
    lbl, n = ndimage.label(land_p)
    if n > 0:
        sz = ndimage.sum(land_p, lbl, range(1, n + 1))
        tiny = np.isin(lbl, np.where(sz < min_land_area)[0] + 1)
        land_p = land_p & (~tiny)
    land = land_p[:, pad:-pad]
    return np.where(land, 255, 0).astype(np.uint8)


def _detect_mollweide_frame(im: np.ndarray) -> np.ndarray:
    """Two-stage perimeter peel capturing white corners + black oval border only."""
    h, w, _ = im.shape
    chroma = im.max(axis=2) - im.min(axis=2)
    luma = 0.299 * im[:, :, 0] + 0.587 * im[:, :, 1] + 0.114 * im[:, :, 2]
    ys, xs = np.mgrid[0:h, 0:w]

    near_edge = (ys < 45) | (ys >= h - 45) | (xs < 45) | (xs >= w - 45)
    near_corner = (
        ((ys < 220) & (xs < 220))
        | ((ys < 220) & (xs >= w - 220))
        | ((ys >= h - 220) & (xs < 220))
        | ((ys >= h - 220) & (xs >= w - 220))
    )
    zone = near_edge | near_corner
    border_seed = (ys == 0) | (ys == h - 1) | (xs == 0) | (xs == w - 1)

    # Stage 1: outer white corners & trimmed grey rim outside the black border
    outer_cand = zone & (chroma < 32) & (luma > 55)
    outer_rim = (ys < 8) | (ys >= h - 8) | (xs < 8) | (xs >= w - 8)
    s1_mask = outer_cand | (outer_rim & (chroma < 45)) | border_seed
    stage1 = ndimage.binary_propagation(border_seed, mask=s1_mask)

    # Stage 2: black oval border stroke touching stage1 (stops before interior snow/ocean/land)
    dark_cand = zone & (luma < 95) & (chroma < 45)
    s2_seed = ndimage.binary_dilation(stage1, iterations=3) | border_seed
    stage2 = ndimage.binary_propagation(s2_seed & dark_cand, mask=dark_cand)

    frame = stage1 | stage2
    if not frame.any():
        return frame
    frame = ndimage.binary_closing(frame, iterations=4)
    frame = ndimage.binary_dilation(frame, iterations=8)
    return frame


def repair_mollweide_world(world_id: str) -> None:
    tex_path = TEX / f'{world_id}.jpg'
    mask_path = TEX / f'{world_id}_mask.png'
    img = Image.open(tex_path).convert('RGB')
    if img.size != TARGET_SIZE:
        img = img.resize(TARGET_SIZE, Image.Resampling.LANCZOS)
    im = np.array(img, dtype=np.float32)

    frame = _detect_mollweide_frame(im)
    if frame.any():
        # 19x19 median filter erases thin white dotted meridian lines near the
        # poles so they don't streak outward into the repaired border strip,
        # while keeping continents, shelves, and Devonian snow intact.
        im_med = cv2.medianBlur(im.astype(np.uint8), 19).astype(np.float32)
        sample_void = ndimage.binary_dilation(frame, iterations=2)
        _, inds = ndimage.distance_transform_edt(sample_void, return_indices=True)

        fill_rgb = im_med[inds[0], inds[1]]
        fill_smooth = cv2.GaussianBlur(fill_rgb, (9, 9), 2.5)
        dist_in = ndimage.distance_transform_edt(frame)
        alpha = np.clip(dist_in / 3.0, 0.0, 1.0)[:, :, None]
        repaired = np.where(frame[:, :, None], im * (1.0 - alpha) + fill_smooth * alpha, im)
    else:
        repaired = im

    repaired = _periodic_seam_blend(repaired, width=12)
    rep_u8 = np.clip(repaired, 0, 255).astype(np.uint8)
    Image.fromarray(rep_u8).save(tex_path, quality=88, optimize=True, progressive=True)

    mask = _build_earth_ocean_mask(rep_u8, min_land_area=18)
    Image.fromarray(mask, mode='L').save(mask_path, optimize=True)

    st = float(np.abs(rep_u8[:, 0].astype(np.float32) - rep_u8[:, -1].astype(np.float32)).mean())
    sm = float(np.abs(mask[:, 0].astype(np.float32) - mask[:, -1].astype(np.float32)).mean())
    print(
        f'  {world_id:16s} frame={frame.mean() * 100:5.2f}% '
        f'search={(mask == 0).mean() * 100:5.2f}% seam_t={st:5.2f} seam_m={sm:5.2f}'
    )


def repair_pleistocene() -> None:
    tex_path = TEX / 'pleistocene.jpg'
    mask_path = TEX / 'pleistocene_mask.png'
    img = Image.open(tex_path).convert('RGB')
    if img.size != TARGET_SIZE:
        img = img.resize(TARGET_SIZE, Image.Resampling.LANCZOS)
    arr = np.array(img, dtype=np.float32)
    h, w, _ = arr.shape

    # Trim the smeared edge columns left by trim=6 on Mollweide reprojection
    trim_lr = 10
    cropped = arr[:, trim_lr:w - trim_lr, :]
    resized = np.array(
        Image.fromarray(cropped.astype(np.uint8)).resize((w, h), Image.Resampling.LANCZOS),
        dtype=np.float32,
    )
    blended = _periodic_seam_blend(resized, width=14)
    out_u8 = np.clip(blended, 0, 255).astype(np.uint8)
    Image.fromarray(out_u8).save(tex_path, quality=88, optimize=True, progressive=True)

    mask = _build_earth_ocean_mask(out_u8, min_land_area=12)
    Image.fromarray(mask, mode='L').save(mask_path, optimize=True)

    st = float(np.abs(out_u8[:, 0].astype(np.float32) - out_u8[:, -1].astype(np.float32)).mean())
    sm = float(np.abs(mask[:, 0].astype(np.float32) - mask[:, -1].astype(np.float32)).mean())
    print(
        f'  {"pleistocene":16s} trimmed={trim_lr}px '
        f'search={(mask == 0).mean() * 100:5.2f}% seam_t={st:5.2f} seam_m={sm:5.2f}'
    )


def main() -> None:
    print('Repairing Earth Deep Time textures & masks:')
    for world_id in ('triassic_pangea', 'devonian', 'cambrian'):
        repair_mollweide_world(world_id)
    repair_pleistocene()


if __name__ == '__main__':
    main()

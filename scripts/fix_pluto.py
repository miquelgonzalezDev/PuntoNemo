"""Patch the New Horizons Pluto mosaic with seamless quintic procedural texture
for the un-imaged south polar region, and build a physically accurate binary
mask for Sputnik Planitia ("the heart") and bright smooth nitrogen-ice plains.

Fixes:
  1) Detects ALL per-pixel pitch-black/near-black no-data pixels in the
     southern hemisphere (including the irregular jagged V-wedge border and
     narrow horizontal slit) PLUS any flat/synthetic bottom strip, without
     touching dark reddish Cthulhu Macula or any real encounter-hemisphere
     pixels.
  2) Fills the entire un-imaged southern void with smooth quintic-interpolated
     multi-octave longitudinally-wrapping noise matching Pluto's natural
     tan/rose-grey median surface tonality, with seamless periodic EDT
     color-continuation & outward feathering (zero dark halo, zero hard seam).
  3) Saves pluto.jpg capped at 2048x1024 progressive JPEG (Q=86).
  4) Segments bright, smooth nitrogen-ice plains (high brightness & low local
     contrast: Sputnik Planitia heart + bright icy basins/frost, ~23-25%
     search region, zero speckles, 0% in the un-imaged southern void) into
     pluto_mask.png (2048x1024, mode='L', strictly {0, 255}).
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
TEX  = ROOT / 'frontend' / 'public' / 'textures'
SRC  = TEX / 'pluto.jpg'
MASK = TEX / 'pluto_mask.png'

TARGET_SIZE = (2048, 1024)
SEED = 4242


def _quintic_noise_2d(
    h: int, w: int, cells_y: int, cells_x: int, rng: np.random.Generator
) -> np.ndarray:
    """C2-continuous quintic-interpolated 2D value noise wrapping in X."""
    lat = rng.uniform(0.0, 1.0, (cells_y + 1, cells_x + 1)).astype(np.float32)
    lat[:, -1] = lat[:, 0]  # periodic longitude wrap

    ys = np.linspace(0, cells_y, h, endpoint=False, dtype=np.float32)
    xs = np.linspace(0, cells_x, w, endpoint=False, dtype=np.float32)
    yi = np.floor(ys).astype(np.int32)
    xi = np.floor(xs).astype(np.int32)
    yf = ys - yi
    xf = xs - xi

    # Quintic smoothstep: 6t^5 - 15t^4 + 10t^3
    yf = yf * yf * yf * (yf * (yf * 6.0 - 15.0) + 10.0)
    xf = xf * xf * xf * (xf * (xf * 6.0 - 15.0) + 10.0)

    v00 = lat[yi[:, None], xi[None, :]]
    v10 = lat[(yi + 1)[:, None], xi[None, :]]
    v01 = lat[yi[:, None], (xi + 1)[None, :]]
    v11 = lat[(yi + 1)[:, None], (xi + 1)[None, :]]

    top = v00 * (1.0 - xf[None, :]) + v01 * xf[None, :]
    bot = v10 * (1.0 - xf[None, :]) + v11 * xf[None, :]
    return top * (1.0 - yf[:, None]) + bot * yf[:, None]


def _blur_wrap_gray(arr: np.ndarray, sigma: float) -> np.ndarray:
    pad = int(np.ceil(sigma * 3.5)) + 2
    padded = np.pad(arr, ((0, 0), (pad, pad)), mode='wrap')
    return ndimage.gaussian_filter(padded, sigma=sigma, mode='nearest')[:, pad:-pad]


def _blur_wrap_rgb(arr: np.ndarray, sigma: float) -> np.ndarray:
    pad = int(np.ceil(sigma * 3.5)) + 2
    padded = np.pad(arr, ((0, 0), (pad, pad), (0, 0)), mode='wrap')
    out = np.empty_like(padded)
    for c in range(3):
        out[:, :, c] = ndimage.gaussian_filter(padded[:, :, c], sigma=sigma, mode='nearest')
    return out[:, pad:-pad]


def _detect_southern_void(arr: np.ndarray) -> np.ndarray:
    """Detect all southern un-imaged black void pixels + any flat synthetic strip."""
    h, w, _ = arr.shape
    luma = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    max_c = arr.max(axis=2)
    yy = np.arange(h)[:, None]

    # 1) Pitch-black / near-black void in southern hemisphere (y > 55%)
    #    Exclude reddish Cthulhu Macula above y=67% (R >> B, R > 22)
    raw_black = (yy > int(0.55 * h)) & ((max_c < 26) | (luma < 18))
    is_cthulhu = (yy < int(0.67 * h)) & (arr[:, :, 0] > arr[:, :, 2] + 12) & (arr[:, :, 0] > 22)
    raw_black = raw_black & (~is_cthulhu)

    lbl, n = ndimage.label(raw_black)
    if n > 0:
        sizes = ndimage.sum(raw_black, lbl, range(1, n + 1))
        black_void = np.isin(lbl, np.where(sizes >= 20)[0] + 1)
    else:
        black_void = np.zeros((h, w), dtype=bool)

    # 2) Any flat / previously synthetic bottom strip below y=75%
    row_dx = np.abs(np.diff(luma, axis=1)).mean(axis=1)
    synth_rows = (np.arange(h) >= int(0.75 * h)) & (row_dx < 1.35)
    synth_mask = np.zeros((h, w), dtype=bool)
    if synth_rows.any():
        first_synth = int(np.where(synth_rows)[0][0])
        synth_mask[max(0, first_synth - 6):, :] = True

    void_mask = black_void | synth_mask
    if not void_mask.any():
        # Fallback: at minimum exclude un-imaged far-south polar cap below lat -52°
        void_mask[int(0.79 * h):, :] = True

    # Periodic closing + dilation (8 px) to eliminate dark JPEG boundary ringing
    pad_x = 32
    vp = np.pad(void_mask, ((0, 0), (pad_x, pad_x)), mode='wrap')
    vp = ndimage.binary_closing(vp, iterations=4)
    vp = ndimage.binary_dilation(vp, iterations=8)
    return vp[:, pad_x:-pad_x]


def _generate_procedural_surface(arr: np.ndarray, void_mask: np.ndarray) -> np.ndarray:
    """Build smooth quintic multi-octave surface matching Pluto's tan/rose-grey palette."""
    h, w, _ = arr.shape
    luma = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    yy = np.arange(h)[:, None]

    # Sample Pluto's natural mid-tone surface palette from real encounter hemisphere
    real_mask = (~void_mask) & (yy >= int(0.08 * h)) & (yy <= int(0.68 * h))
    real_rgb = arr[real_mask]
    real_l = luma[real_mask]
    qlo, qhi = np.quantile(real_l, [0.15, 0.85])
    mid_rgb = real_rgb[(real_l >= qlo) & (real_l <= qhi)]
    med_rgb = np.median(mid_rgb, axis=0)
    std_rgb = mid_rgb.std(axis=0)
    print(f'  palette median RGB: {med_rgb.round(1).tolist()}  std: {std_rgb.round(1).tolist()}')

    rng = np.random.default_rng(SEED)
    octaves = [(3, 0.34), (6, 0.25), (12, 0.17), (24, 0.11), (48, 0.07), (96, 0.04), (192, 0.02)]
    noise = np.zeros((h, w), dtype=np.float32)
    for cx, wt in octaves:
        noise += wt * _quintic_noise_2d(h, w, max(1, cx // 2), cx, rng)
    noise = (noise - noise.mean()) / (noise.std() + 1e-6)

    noise_c = np.zeros((h, w), dtype=np.float32)
    for cx, wt in [(4, 0.55), (10, 0.30), (24, 0.15)]:
        noise_c += wt * _quintic_noise_2d(h, w, max(1, cx // 2), cx, rng)
    noise_c = (noise_c - noise_c.mean()) / (noise_c.std() + 1e-6)

    synth = np.empty_like(arr)
    for c in range(3):
        synth[:, :, c] = med_rgb[c] + noise * (std_rgb[c] * 0.72)
    synth[:, :, 0] += noise_c * 7.0
    synth[:, :, 1] += noise_c * 2.5
    synth[:, :, 2] -= noise_c * 4.5
    synth += rng.normal(0.0, 2.0, synth.shape).astype(np.float32)

    # Smooth polar convergence at far south pole (prevents spherical pinching)
    south_fade = np.clip((yy - 0.88 * h) / (0.12 * h), 0.0, 1.0)
    south_fade = south_fade * south_fade * (3.0 - 2.0 * south_fade)
    pole_rgb = (med_rgb * 0.93)[None, None, :]
    synth = synth * (1.0 - 0.60 * south_fade[:, :, None]) + pole_rgb * (0.60 * south_fade[:, :, None])

    # Seamless boundary color continuation + outward feathering (ZERO black bleed)
    pad_e = 64
    vm_pad = np.pad(void_mask, ((0, 0), (pad_e, pad_e)), mode='wrap')
    dist_in_pad, inds_pad = ndimage.distance_transform_edt(vm_pad, return_indices=True)
    dist_out_pad = ndimage.distance_transform_edt(~vm_pad)
    dist_in = dist_in_pad[:, pad_e:-pad_e]
    dist_out = dist_out_pad[:, pad_e:-pad_e]

    arr_pad = np.pad(arr, ((0, 0), (pad_e, pad_e), (0, 0)), mode='wrap')
    nearest_rgb = arr_pad[inds_pad[0], inds_pad[1]][:, pad_e:-pad_e]
    edge_color = _blur_wrap_rgb(nearest_rgb, sigma=10.0)

    t_color = np.clip(dist_in / 50.0, 0.0, 1.0)
    t_color = t_color * t_color * (3.0 - 2.0 * t_color)
    fill = edge_color * (1.0 - t_color[:, :, None]) + synth * t_color[:, :, None]
    detail_amp = np.clip((dist_in + 4.0) / 18.0, 0.0, 1.0)[:, :, None]
    fill = fill + (synth - med_rgb[None, None, :]) * (1.0 - t_color[:, :, None]) * 0.55 * detail_amp

    # Inside void_mask: 100% fill; outside void_mask: 10px smooth cross-fade into real surface
    alpha = np.where(void_mask, 1.0, np.clip(1.0 - dist_out / 10.0, 0.0, 1.0))
    alpha = alpha * alpha * (3.0 - 2.0 * alpha)
    out = arr * (1.0 - alpha[:, :, None]) + fill * alpha[:, :, None]
    return np.clip(out, 0, 255).astype(np.uint8)


def _build_icy_plains_mask(patched_u8: np.ndarray, void_mask: np.ndarray) -> np.ndarray:
    """Segment Sputnik Planitia ('the heart') & bright smooth icy basins as BLACK (0)."""
    h, w, _ = patched_u8.shape
    f = patched_u8.astype(np.float32)
    luma = 0.299 * f[:, :, 0] + 0.587 * f[:, :, 1] + 0.114 * f[:, :, 2]

    l_smooth = _blur_wrap_gray(luma, sigma=5.0)
    l_sq = _blur_wrap_gray(luma * luma, sigma=7.0)
    l_m7 = _blur_wrap_gray(luma, sigma=7.0)
    local_std = np.sqrt(np.maximum(0.0, l_sq - l_m7 * l_m7))

    # Bright AND smooth nitrogen-ice basins score highest
    score = l_smooth - 0.85 * local_std

    # Strictly exclude un-imaged southern void (+10 px buffer) so no fake sea forms there
    pad_e = 64
    vp = np.pad(void_mask, ((0, 0), (pad_e, pad_e)), mode='wrap')
    void_excl = ndimage.binary_dilation(vp, iterations=10)[:, pad_e:-pad_e]

    valid_scores = score[~void_excl]
    target_global = 0.24
    frac_valid = min(0.45, target_global / float((~void_excl).mean()))
    thr = float(np.quantile(valid_scores, 1.0 - frac_valid))
    search = (score >= thr) & (~void_excl)

    # Morphological cleanup + connected-component speckle removal on horizontally wrapped array
    pad_m = 64
    sp = np.pad(search, ((0, 0), (pad_m, pad_m)), mode='wrap')
    struct = ndimage.generate_binary_structure(2, 2)
    sp = ndimage.binary_opening(sp, structure=struct, iterations=4)
    sp = ndimage.binary_closing(sp, structure=struct, iterations=5)

    lbl_s, ns = ndimage.label(sp)
    if ns > 0:
        sz = ndimage.sum(sp, lbl_s, range(1, ns + 1))
        sp = np.isin(lbl_s, np.where(sz >= 250)[0] + 1)
    lbl_h, nh = ndimage.label(~sp)
    if nh > 0:
        szh = ndimage.sum(~sp, lbl_h, range(1, nh + 1))
        sp = sp | np.isin(lbl_h, np.where(szh < 250)[0] + 1)

    search = sp[:, pad_m:-pad_m] & (~void_excl)
    mask = np.where(search, 0, 255).astype(np.uint8)
    return mask


def main() -> None:
    if not SRC.exists():
        raise SystemExit(f'Pluto texture not found: {SRC}')

    img = Image.open(SRC).convert('RGB')
    print(f'Pluto input: {img.size[0]}x{img.size[1]}')
    if img.size != TARGET_SIZE:
        img = img.resize(TARGET_SIZE, Image.Resampling.LANCZOS)
    arr = np.array(img, dtype=np.float32)

    void_mask = _detect_southern_void(arr)
    print(f'  detected southern void: {void_mask.mean() * 100:.2f}% of map')

    patched_u8 = _generate_procedural_surface(arr, void_mask)
    Image.fromarray(patched_u8).save(SRC, quality=86, optimize=True, progressive=True)
    print(f'  saved {SRC.relative_to(ROOT)} ({TARGET_SIZE[0]}x{TARGET_SIZE[1]}, {SRC.stat().st_size / 1024:.0f} KB)')

    mask = _build_icy_plains_mask(patched_u8, void_mask)
    Image.fromarray(mask, mode='L').save(MASK, optimize=True)

    h, w = mask.shape
    hx, hy = int(0.495 * w), int(0.40 * h)
    cx, cy = int(0.35 * w), int(0.55 * h)
    print(
        f'  saved {MASK.relative_to(ROOT)} ({w}x{h}) '
        f'search={(mask == 0).mean() * 100:.2f}% '
        f'SputnikHeart={mask[hy, hx]} Cthulhu={mask[cy, cx]} '
        f'void_search={(mask[void_mask] == 0).mean() * 100:.2f}%'
    )


if __name__ == '__main__':
    main()

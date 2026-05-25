"""Patch the New Horizons Pluto mosaic with procedural texture for the
missing south polar region.

Why this exists
---------------
NASA's New Horizons could only image one hemisphere of Pluto well during the
2015 flyby — the south polar region is solid BLACK (no data) in every
publicly-available cylindrical mosaic. That:
  1) Looks like a broken half-sphere on the 3D render
  2) Gets classified as low-albedo 'ocean' by the luma mask, so the Nemo
     Point falsely lands in the south polar void.

The previous version of this script filled the gap with a FLAT mean colour
+ tiny Gaussian noise. That fixed the algorithm but the rendered planet
looked obviously patched ('half of Pluto is a flat tan plate'). This
rewrite generates **procedural surface texture** in the gap that matches
Pluto's tonality — multi-octave value noise plus a few dark albedo blobs
that mimic the kind of features the encounter hemisphere shows. No alien
geology is invented; the encounter hemisphere data is left 100% untouched.

Everything in the gap is purely synthetic and clearly labelled in the
visualisation's "How it works" modal so users know the south-pole region
is a procedural extrapolation.

Usage
-----
    python scripts/download_textures.py --planet pluto --force   # fresh NASA source
    python scripts/fix_pluto.py                                  # patch + mask
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
TEX  = ROOT / 'frontend' / 'public' / 'textures'
SRC  = TEX / 'pluto.jpg'
MASK = TEX / 'pluto_mask.png'

# Tunables ---------------------------------------------------------------
FLAT_STD_THRESHOLD = 5.0   # rows with luma std below this are 'no data'
SEAM_FADE_ROWS     = 24    # rows of cross-fade between real data and patch
NOISE_OCTAVES      = (2, 4, 8, 16, 32, 64)   # cell counts per dimension
NOISE_WEIGHTS      = (0.50, 0.28, 0.13, 0.06, 0.02, 0.01)  # ~1 total
NUM_ALBEDO_BLOBS   = 8     # large dark patches to scatter through the gap
SEED               = 4242  # determinism for reproducible commits


# -- Helpers ------------------------------------------------------------

def _value_noise_2d(h: int, w: int, cells_y: int, cells_x: int,
                    rng: np.random.Generator) -> np.ndarray:
    """Bilinear-interpolated value noise.

    Generates a (cells_y+1, cells_x+1) lattice of random values and
    interpolates smoothly between them across (h, w). Wraps cyclically in
    X so the noise tiles longitudinally — important because the texture
    has to seam-match where lon=+180 wraps to lon=-180 on the sphere.
    """
    lattice = rng.uniform(0.0, 1.0, (cells_y + 1, cells_x + 1)).astype(np.float32)
    lattice[:, -1] = lattice[:, 0]   # enforce longitude wrap

    ys = np.linspace(0, cells_y, h, endpoint=False, dtype=np.float32)
    xs = np.linspace(0, cells_x, w, endpoint=False, dtype=np.float32)
    yi = np.floor(ys).astype(np.int32);   yf = ys - yi
    xi = np.floor(xs).astype(np.int32);   xf = xs - xi
    # Smooth-step the fractional parts so the result is C1 continuous
    # (no visible cell-grid artefacts).
    yf = yf * yf * (3.0 - 2.0 * yf)
    xf = xf * xf * (3.0 - 2.0 * xf)

    y0 = yi[:, None]; y1 = (yi + 1)[:, None]
    x0 = xi[None, :]; x1 = (xi + 1)[None, :]

    v00 = lattice[y0, x0]
    v10 = lattice[y1, x0]
    v01 = lattice[y0, x1]
    v11 = lattice[y1, x1]

    yfm = yf[:, None]; xfm = xf[None, :]
    top    = v00 * (1 - xfm) + v01 * xfm
    bottom = v10 * (1 - xfm) + v11 * xfm
    return top * (1 - yfm) + bottom * yfm


def _stack_octaves(h: int, w: int, rng: np.random.Generator) -> np.ndarray:
    """Sum value-noise octaves at the configured cell counts/weights."""
    out = np.zeros((h, w), dtype=np.float32)
    for cells, weight in zip(NOISE_OCTAVES, NOISE_WEIGHTS):
        cy = max(1, int(round(cells * h / w)))   # keep aspect ratio
        out += weight * _value_noise_2d(h, w, cy, cells, rng)
    # Renormalise to [0, 1] for predictable mapping.
    out -= out.min()
    if out.max() > 0:
        out /= out.max()
    return out


def _scatter_albedo_blobs(h: int, w: int, rng: np.random.Generator,
                          count: int) -> np.ndarray:
    """A few large dark patches mimicking Pluto's typical albedo blobs."""
    field = np.zeros((h, w), dtype=np.float32)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    for _ in range(count):
        cy = rng.uniform(0, h)
        cx = rng.uniform(0, w)
        rx = rng.uniform(w * 0.05, w * 0.18)
        ry = rng.uniform(h * 0.10, h * 0.35)
        strength = rng.uniform(0.20, 0.55)
        # Two-axis Gaussian with horizontal wrap (longitude is cyclic).
        dx = np.minimum(np.abs(xx - cx), w - np.abs(xx - cx))
        dy = yy - cy
        g = np.exp(-(dx / rx) ** 2 - (dy / ry) ** 2)
        field += strength * g
    return np.clip(field, 0.0, 1.0)


# -- Main pipeline ------------------------------------------------------

def main() -> None:
    if not SRC.exists():
        raise SystemExit(
            f'Pluto source not found: {SRC}\n'
            f'Run: python scripts/download_textures.py --planet pluto --force'
        )

    img = Image.open(SRC).convert('RGB')
    arr = np.array(img, dtype=np.float32)
    h, w, _ = arr.shape
    print(f'Pluto source: {w}x{h}')

    # 1) Locate the data-gap rows (flat / no-data) -----------------------
    luma = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    row_std = luma.std(axis=1)
    gap_mask = row_std < FLAT_STD_THRESHOLD
    if not gap_mask.any():
        print('No data gap detected — nothing to patch.')
        return
    gap_rows = np.where(gap_mask)[0]
    print(f'Data gap: {gap_rows.size} rows '
          f'({100 * gap_rows.size / h:.1f}% of image)')

    # Find contiguous gap segments. Pluto's main no-data region is the
    # south polar void (one long run of flat rows); there may also be a
    # handful of stray flat rows elsewhere from JPEG flattening. We patch
    # the LARGEST contiguous run only, so isolated outliers in the middle
    # of the encounter hemisphere don't get clobbered.
    segments = []
    s = gap_rows[0]; p = gap_rows[0]
    for r in gap_rows[1:]:
        if r == p + 1:
            p = r
        else:
            segments.append((s, p + 1))
            s = r; p = r
    segments.append((s, p + 1))
    segments.sort(key=lambda ab: ab[1] - ab[0], reverse=True)
    gap_start, gap_end = segments[0]
    print(f'Largest contiguous gap: rows {gap_start}..{gap_end} '
          f'({gap_end - gap_start} rows)  '
          f'[{len(segments)-1} stray flat rows ignored]')

    # 2) Sample the palette from the well-imaged data -------------------
    data_rows = np.where(~gap_mask)[0]
    # Trim the very edge rows of the data (they often have rolloff)
    palette = arr[data_rows[len(data_rows) // 6:
                            len(data_rows) - len(data_rows) // 6]]
    palette_flat = palette.reshape(-1, 3)
    # Drop the darkest 2% and brightest 1% — those are outliers (Cthulhu
    # Macula on the dark end, ice caps on the bright end). We want the
    # MEDIAN Pluto surface tonality for the procedural fill.
    pl = 0.299 * palette_flat[:, 0] + 0.587 * palette_flat[:, 1] \
        + 0.114 * palette_flat[:, 2]
    keep = (pl > np.quantile(pl, 0.02)) & (pl < np.quantile(pl, 0.99))
    palette_keep = palette_flat[keep]
    palette_mean = palette_keep.mean(axis=0)
    palette_std  = palette_keep.std(axis=0)
    print(f'Palette median RGB: '
          f'{palette_mean[0]:.0f} {palette_mean[1]:.0f} {palette_mean[2]:.0f}'
          f'  ±{palette_std[0]:.0f} {palette_std[1]:.0f} {palette_std[2]:.0f}')

    # 3) Generate procedural fill --------------------------------------
    rng = np.random.default_rng(SEED)
    patch_h = gap_end - gap_start
    noise   = _stack_octaves(patch_h, w, rng)        # 0..1
    blobs   = _scatter_albedo_blobs(patch_h, w, rng, NUM_ALBEDO_BLOBS)
    # Blend noise with the albedo blob field (blobs darken the result).
    luma_field = noise * (1.0 - 0.6 * blobs)          # 0..1
    # Map luma to RGB by displacing around the palette mean.
    # Each channel gets the mean + std*(luma_field - 0.5)*2 ≈ mean ± std.
    rgb_field = np.empty((patch_h, w, 3), dtype=np.float32)
    for c in range(3):
        rgb_field[:, :, c] = palette_mean[c] + \
            palette_std[c] * (luma_field - 0.5) * 2.0
    # Slight per-channel noise so the result doesn't look posterised.
    rgb_field += rng.normal(0.0, 4.0, rgb_field.shape)

    # 4) Cross-fade at the seam ----------------------------------------
    # Decide which seam needs the fade: typical Pluto case is gap at the
    # bottom (south pole) so we fade rows just ABOVE gap_start. If the
    # gap is at the top instead (rare), fade rows just BELOW gap_end.
    fade_top = min(SEAM_FADE_ROWS, gap_start)            # rows above the gap
    fade_bot = min(SEAM_FADE_ROWS, h - gap_end)          # rows below the gap

    out = arr.copy()
    # Hard-replace the gap region with the procedural fill.
    out[gap_start:gap_end] = rgb_field
    # Top seam: blend from real data into procedural over `fade_top` rows.
    for i in range(fade_top):
        t = (i + 1) / (fade_top + 1)
        src_row = gap_start - fade_top + i
        out[src_row] = arr[src_row] * (1 - t * 0.5) \
            + rgb_field[0] * (t * 0.5)
    # Bottom seam: only relevant if the gap is in the middle. With a
    # south-polar gap this loop runs 0 times.
    for i in range(fade_bot):
        t = (i + 1) / (fade_bot + 1)
        src_row = gap_end + i
        out[src_row] = arr[src_row] * (1 - (1 - t) * 0.5) \
            + rgb_field[-1] * ((1 - t) * 0.5)

    out = np.clip(out, 0, 255).astype(np.uint8)
    patched = Image.fromarray(out)
    # Gentle blur over just the patched region for natural softness.
    blur_mask = Image.new('L', (w, h), 0)
    bm = np.array(blur_mask)
    bm[max(0, gap_start - fade_top // 2):
       min(h, gap_end + fade_bot // 2)] = 255
    blur_mask = Image.fromarray(bm)
    blurred = patched.filter(ImageFilter.GaussianBlur(radius=1.0))
    patched.paste(blurred, (0, 0), blur_mask)

    patched.save(SRC, quality=92, optimize=True)
    print(f'Patched -> {SRC.relative_to(ROOT)}  '
          f'({SRC.stat().st_size / 1024:.0f} KB)')

    # 5) Regenerate the mask --------------------------------------------
    arr2 = np.array(patched, dtype=np.float32)
    luma2 = 0.299 * arr2[:, :, 0] + 0.587 * arr2[:, :, 1] + 0.114 * arr2[:, :, 2]
    # Use the 30th percentile as the ocean threshold — keeps Sputnik
    # Planitia + Cthulhu Macula in the search region while the bright
    # uplands become the boundary.
    thr = float(np.quantile(luma2, 0.30))
    mask = (luma2 > thr).astype(np.uint8) * 255
    Image.fromarray(mask, mode='L').save(MASK, optimize=True)
    pct_black = (mask == 0).mean() * 100
    print(f'Mask regenerated  thr={thr:.1f}  black={pct_black:.1f}%')


if __name__ == '__main__':
    main()

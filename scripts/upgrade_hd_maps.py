"""Ultra-high-quality planetary texture & mask upgrade pipeline for PuntoNemo.

Upgrades 7 Solar System worlds to real crisp NASA/NOAA/Juno/New Horizons/Cassini/
Voyager 2 global mosaics (2048x1024 progressive JPEG Q=88 + exact 2:1 binary
mode='L' {0, 255} PNG masks) AND upgrades 3 Past Earth maps (triassic_pangea,
devonian, cambrian) to completely gridless, Blue-Marble satellite-style oceans
while preserving 100% of their exact continental coastlines, topography, and
shallow continental shelves.

Worlds upgraded:
  1. pluto           - 8K NOAA SOS New Horizons (pluto_rgb_cyl_8k.png)
  2. europa          - 4K NOAA SOS Juno + Galileo true-color (europa_rgb_cyl_juno.png)
  3. neptune         - Bjorn Jonsson 27-image Voyager 2 mosaic (neptune.jpg)
  4. titan           - 4K NOAA SOS Cassini ISS global surface mosaic (titan_rgb_cyl_www.jpg)
                       with authentic Cassini golden-amber color grading & aligned lakes
  5. triton          - 4K NOAA SOS Voyager 2 mosaic (triton_rgb_cyl_www.jpg)
  6. ganymede        - 4K NOAA SOS natural-color mosaic (ganymede_4k.jpg)
  7. io              - 4K NOAA SOS Juno + Galileo mosaic (io_rgb_cyl.jpg)
  8. triassic_pangea - Gridless Blue-Marble satellite ocean + land gridline cleanup
  9. devonian        - Gridless Blue-Marble satellite ocean + land gridline cleanup
 10. cambrian        - Gridless Blue-Marble satellite ocean + land gridline cleanup
"""
from __future__ import annotations

import argparse
import tempfile
import urllib.request
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

Image.MAX_IMAGE_PIXELS = None

ROOT = Path(__file__).resolve().parent.parent
TEX_DIR = ROOT / 'frontend' / 'public' / 'textures'
UA = 'FindingNemoBot/2.0 (https://github.com/miquelgonzalezDev/PuntoNemo)'

TEX_SIZE = (2048, 1024)
MASK_1K = (1024, 512)
MASK_2K = (2048, 1024)
JPEG_Q = 88

SOURCES = {
    'pluto_raw.png': 'https://stevealbers.net/albers/sos/pluto/pluto_rgb_cyl_8k.png',
    'europa_raw.png': 'https://stevealbers.net/albers/sos/jupiter/europa/europa_rgb_cyl_juno.png',
    'neptune_raw.jpg': 'https://bjj.mmedia.is/data/neptune/neptune.jpg',
    'titan_raw.jpg': 'https://stevealbers.net/albers/sos/saturn/titan/titan_rgb_cyl_www.jpg',
    'triton_raw.jpg': 'https://stevealbers.net/albers/sos/neptune/triton/triton_rgb_cyl_www.jpg',
    'ganymede_raw.jpg': 'https://stevealbers.net/albers/sos/jupiter/ganymede/ganymede_4k.jpg',
    'io_raw.jpg': 'https://stevealbers.net/albers/sos/jupiter/io/io_rgb_cyl.jpg',
}


# ---------------------------------------------------------------------------
# Generic helpers (periodic-X seamless operations)
# ---------------------------------------------------------------------------

def download_source(filename: str, cache_dir: Path) -> Path:
    cache_dir.mkdir(parents=True, exist_ok=True)
    dest = cache_dir / filename
    if dest.exists() and dest.stat().st_size > 10_000:
        return dest
    url = SOURCES[filename]
    print(f'  Downloading {filename} from {url} ...', flush=True)
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=180) as resp:
        dest.write_bytes(resp.read())
    return dest


def periodic_seam_blend(arr: np.ndarray, width: int = 8) -> np.ndarray:
    """Cosine cross-fade across x=0 / x=W-1 for seamless spherical wrapping."""
    if width <= 0:
        return arr.copy()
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


def blur_wrap_gray(arr: np.ndarray, sigma: float) -> np.ndarray:
    pad = int(np.ceil(sigma * 3.5)) + 2
    padded = np.pad(arr.astype(np.float32), ((0, 0), (pad, pad)), mode='wrap')
    blurred = ndimage.gaussian_filter(padded, sigma=sigma, mode='nearest')
    return blurred[:, pad:-pad]


def disk_struct(radius: int) -> np.ndarray:
    y, x = np.ogrid[-radius:radius + 1, -radius:radius + 1]
    return (x * x + y * y) <= (radius * radius)


def periodic_morph(mask: np.ndarray, op: str, radius: int, pad: int = 32) -> np.ndarray:
    struct = disk_struct(radius)
    p = np.pad(mask.astype(bool), ((0, 0), (pad, pad)), mode='wrap')
    if op == 'open':
        r = ndimage.binary_opening(p, structure=struct)
    elif op == 'close':
        r = ndimage.binary_closing(p, structure=struct)
    elif op == 'dilate':
        r = ndimage.binary_dilation(p, structure=struct)
    elif op == 'erode':
        r = ndimage.binary_erosion(p, structure=struct)
    else:
        raise ValueError(op)
    return r[:, pad:-pad]


def periodic_despeckle(search_bool: np.ndarray, min_search: int = 40, min_bound: int = 40) -> np.ndarray:
    """Remove tiny isolated islands of both search (True) and boundary (False) with periodic X wrap."""
    pad = 48
    s = np.pad(search_bool.astype(bool), ((0, 0), (pad, pad)), mode='wrap')
    if min_search > 0:
        lbl, n = ndimage.label(s)
        if n > 0:
            sz = ndimage.sum(s, lbl, range(1, n + 1))
            s = s & (~np.isin(lbl, np.where(sz < min_search)[0] + 1))
    if min_bound > 0:
        inv = ~s
        lbl, n = ndimage.label(inv)
        if n > 0:
            sz = ndimage.sum(inv, lbl, range(1, n + 1))
            s = s | np.isin(lbl, np.where(sz < min_bound)[0] + 1)
    return s[:, pad:-pad]


def periodic_edt(mask_true_for_background: np.ndarray, pad: int = 512) -> np.ndarray:
    """Exact periodic-X Euclidean distance transform from False pixels."""
    p = np.pad(mask_true_for_background.astype(bool), ((0, 0), (pad, pad)), mode='wrap')
    d = ndimage.distance_transform_edt(p)
    return d[:, pad:-pad].astype(np.float32)


def quintic_noise_2d(h: int, w: int, cy: int, cx: int, rng: np.random.Generator) -> np.ndarray:
    """C2-continuous quintic-interpolated 2D value noise wrapping seamlessly in X."""
    grid = rng.uniform(0.0, 1.0, (cy + 1, cx + 1)).astype(np.float32)
    grid[:, -1] = grid[:, 0]
    ys = np.linspace(0, cy, h, endpoint=False, dtype=np.float32)
    xs = np.linspace(0, cx, w, endpoint=False, dtype=np.float32)
    yi = np.floor(ys).astype(np.int32)
    xi = np.floor(xs).astype(np.int32)
    yf = ys - yi
    xf = xs - xi
    yf = yf * yf * yf * (yf * (yf * 6.0 - 15.0) + 10.0)
    xf = xf * xf * xf * (xf * (xf * 6.0 - 15.0) + 10.0)
    v00 = grid[yi[:, None], xi[None, :]]
    v10 = grid[(yi + 1)[:, None], xi[None, :]]
    v01 = grid[yi[:, None], (xi + 1)[None, :]]
    v11 = grid[(yi + 1)[:, None], (xi + 1)[None, :]]
    top = v00 * (1.0 - xf[None, :]) + v01 * xf[None, :]
    bot = v10 * (1.0 - xf[None, :]) + v11 * xf[None, :]
    return top * (1.0 - yf[:, None]) + bot * yf[:, None]


def rgb_luma(arr: np.ndarray) -> np.ndarray:
    return 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]


def save_tex_and_mask(world_id: str, rgb_u8: np.ndarray, mask_u8: np.ndarray) -> dict:
    tex_path = TEX_DIR / f'{world_id}.jpg'
    mask_path = TEX_DIR / f'{world_id}_mask.png'
    assert set(np.unique(mask_u8).tolist()).issubset({0, 255}), f'{world_id} mask not binary!'

    Image.fromarray(rgb_u8, mode='RGB').save(
        tex_path, format='JPEG', quality=JPEG_Q, optimize=True, progressive=True
    )
    Image.fromarray(mask_u8, mode='L').save(mask_path, format='PNG', optimize=True)

    st = float(np.abs(rgb_u8[:, 0].astype(np.float32) - rgb_u8[:, -1].astype(np.float32)).mean())
    sm = float(np.abs(mask_u8[:, 0].astype(np.float32) - mask_u8[:, -1].astype(np.float32)).mean())
    kb = tex_path.stat().st_size / 1024.0
    search_pct = float((mask_u8 == 0).mean() * 100.0)
    return {
        'id': world_id,
        'tex_size': f'{rgb_u8.shape[1]}x{rgb_u8.shape[0]}',
        'jpg_kb': kb,
        'mask_size': f'{mask_u8.shape[1]}x{mask_u8.shape[0]}',
        'search_pct': search_pct,
        'seam_t': st,
        'seam_m': sm,
    }


def boost_sat_contrast(arr: np.ndarray, sat: float = 1.0, contrast: float = 1.0, gamma: float = 1.0) -> np.ndarray:
    """Gentle, natural color polish preserving highlights & blacks."""
    x = np.clip(arr.astype(np.float32) / 255.0, 0.0, 1.0)
    if gamma != 1.0:
        x = np.power(x, gamma)
    if contrast != 1.0:
        mean = x.mean()
        x = np.clip((x - mean) * contrast + mean, 0.0, 1.0)
    if sat != 1.0:
        luma = (0.299 * x[:, :, 0] + 0.587 * x[:, :, 1] + 0.114 * x[:, :, 2])[:, :, None]
        x = np.clip(luma + (x - luma) * sat, 0.0, 1.0)
    return np.clip(x * 255.0, 0, 255).astype(np.float32)


# ---------------------------------------------------------------------------
# 1. PLUTO (8K NOAA SOS New Horizons)
# ---------------------------------------------------------------------------

def upgrade_pluto(cache_dir: Path) -> dict:
    raw = Image.open(download_source('pluto_raw.png', cache_dir)).convert('RGB')
    im2k = raw.resize(TEX_SIZE, Image.Resampling.LANCZOS)
    arr = np.array(im2k, dtype=np.float32)

    # Check if any pure-black un-imaged strip exists
    pure_black_pct = float((arr.max(axis=2) < 8).mean() * 100.0)
    print(f'  [pluto] raw 8K -> 2048x1024 pure-black={pure_black_pct:.3f}% (100% pure NOAA SOS)')

    # Keep 100% pure NOAA SOS colors; gentle 4px seam blend for <1.0 wrap
    arr = periodic_seam_blend(arr, width=4)
    rgb_u8 = np.clip(arr, 0, 255).astype(np.uint8)

    # Build 2048x1024 mask pixel-for-pixel from this crisp map:
    # Detect un-imaged blurry southern fill so it NEVER enters the search region!
    h, w, _ = arr.shape
    luma = rgb_luma(arr)
    redness = arr[:, :, 0] - arr[:, :, 2]

    # Measure local high-frequency detail to separate real New Horizons terrain
    # from the smooth blurred southern un-imaged fill
    luma_hp = np.abs(luma - blur_wrap_gray(luma, sigma=3.5))
    detail = blur_wrap_gray(luma_hp, sigma=18.0)

    yy = np.arange(h)[:, None]
    # Un-imaged southern fill starts around y ~ 580..670 where texture detail
    # drops smoothly while brightness climbs toward the blurred white south pole.
    unimaged_south = (yy >= 655) | ((yy >= 550) & (detail < 2.9))
    # Fill any tiny holes inside the un-imaged southern zone & add clean buffer
    unimaged_south = periodic_morph(unimaged_south, 'close', radius=14)
    unimaged_south = periodic_morph(unimaged_south, 'dilate', radius=10)

    # Smooth score favoring bright, low-redness nitrogen-ice plains (Sputnik Planitia + bright icy basins)
    luma_s = blur_wrap_gray(luma, sigma=3.0)
    red_s = blur_wrap_gray(redness, sigma=3.0)
    # Local roughness penalty so smooth nitrogen-ice plains beat rough cratered uplands
    rough_s = blur_wrap_gray(np.abs(luma - blur_wrap_gray(luma, sigma=2.0)), sigma=8.0)

    score = luma_s - 1.15 * np.maximum(red_s, 0.0) - 1.0 * rough_s
    valid = ~unimaged_south

    # Choose threshold to get ~23% of total globe (bright nitrogen ice: Sputnik Planitia heart + icy basins)
    # Target ~23.0% of total pixels -> quantile within valid pixels
    target_frac_total = 0.232
    valid_frac = float(valid.mean())
    q = max(0.05, min(0.95, 1.0 - (target_frac_total / max(valid_frac, 1e-4))))
    thresh = float(np.quantile(score[valid], q))

    search = valid & (score >= thresh) & (luma_s > 132.0) & (red_s < 28.0)
    # Explicitly guarantee Sputnik Planitia heart core is clean & hole-free
    search = periodic_morph(search, 'close', radius=5)
    search = periodic_morph(search, 'open', radius=3)
    search = periodic_despeckle(search, min_search=250, min_bound=220)
    # Re-lock un-imaged south strictly to boundary
    search = search & (~unimaged_south)

    mask_u8 = np.where(search, 0, 255).astype(np.uint8)

    # Verify Sputnik Planitia heart center (y=340..440, x=960..1080) is solid 0 and Cthulhu Macula is solid 255
    heart_zero_pct = float((mask_u8[340:440, 960:1080] == 0).mean() * 100.0)
    cthulhu_255_pct = float((mask_u8[480:560, 360:640] == 255).mean() * 100.0)
    south_255_pct = float((mask_u8[740:, :] == 255).mean() * 100.0)
    print(
        f'  [pluto] QA heart(0)={heart_zero_pct:.1f}% '
        f'cthulhu(255)={cthulhu_255_pct:.1f}% south_unimaged(255)={south_255_pct:.1f}%'
    )
    assert heart_zero_pct > 95.0, f'Pluto heart center not solid 0 ({heart_zero_pct:.1f}%)'
    assert cthulhu_255_pct > 98.0, f'Cthulhu Macula not solid 255 ({cthulhu_255_pct:.1f}%)'

    return save_tex_and_mask('pluto', rgb_u8, mask_u8)


# ---------------------------------------------------------------------------
# 2. EUROPA (4K NOAA SOS Juno + Galileo true-color)
# ---------------------------------------------------------------------------

def upgrade_europa(cache_dir: Path) -> dict:
    raw = Image.open(download_source('europa_raw.png', cache_dir)).convert('RGB')
    im2k = raw.resize(TEX_SIZE, Image.Resampling.LANCZOS)
    arr = np.array(im2k, dtype=np.float32)

    # Gentle natural contrast & saturation lift so reddish-brown lineae pop crisply
    arr = boost_sat_contrast(arr, sat=1.15, contrast=1.08, gamma=1.0)
    arr = periodic_seam_blend(arr, width=10)
    rgb_u8 = np.clip(arr, 0, 255).astype(np.uint8)

    # Build 1024x512 binary mask pixel-for-pixel from the true-color map
    im1k = Image.fromarray(rgb_u8).resize(MASK_1K, Image.Resampling.LANCZOS)
    a = np.array(im1k, dtype=np.float32)
    luma = rgb_luma(a)
    red_excess = a[:, :, 0] - a[:, :, 2]

    luma_s = blur_wrap_gray(luma, sigma=2.2)
    red_s = blur_wrap_gray(red_excess, sigma=2.2)

    # Normalize each feature so dark + reddish-brown chaos & lineae score highest
    dark_z = -(luma_s - luma_s.mean()) / (luma_s.std() + 1e-5)
    red_z = (red_s - red_s.mean()) / (red_s.std() + 1e-5)
    score = 0.62 * dark_z + 0.52 * red_z

    # Suppress any polar seam/edge darkening in top/bottom 6px rows
    h1, w1 = score.shape
    polar_guard = np.zeros((h1, w1), dtype=bool)
    polar_guard[:6, :] = True
    polar_guard[-6:, :] = True

    thresh = float(np.quantile(score[~polar_guard], 1.0 - 0.295))
    search = (score >= thresh) & (~polar_guard)
    search = periodic_morph(search, 'close', radius=2)
    search = periodic_morph(search, 'open', radius=2)
    search = periodic_despeckle(search, min_search=45, min_bound=45)
    mask_u8 = np.where(search, 0, 255).astype(np.uint8)
    return save_tex_and_mask('europa', rgb_u8, mask_u8)


# ---------------------------------------------------------------------------
# 3. NEPTUNE (Bjorn Jonsson 27-image Voyager 2 mosaic)
# ---------------------------------------------------------------------------

def upgrade_neptune(cache_dir: Path) -> dict:
    raw = Image.open(download_source('neptune_raw.jpg', cache_dir)).convert('RGB')
    im2k = raw.resize(TEX_SIZE, Image.Resampling.LANCZOS)
    arr = np.array(im2k, dtype=np.float32)

    # Gentle Voyager-2 azure richness lift (preserves authentic Great Dark Spot,
    # Scooter, and bright methane cirrus while keeping deep ocean-blue elegance)
    arr = boost_sat_contrast(arr, sat=1.22, contrast=1.15, gamma=1.16)
    arr = periodic_seam_blend(arr, width=8)
    rgb_u8 = np.clip(arr, 0, 255).astype(np.uint8)

    # Build 1024x512 mask: darker deep-blue cyclonic belts & Great Dark Spot = BLACK 0 (~37-39%)
    # Bright methane cloud bands & bright cirrus streaks = WHITE 255
    im1k = Image.fromarray(rgb_u8).resize(MASK_1K, Image.Resampling.LANCZOS)
    a = np.array(im1k, dtype=np.float32)
    luma = rgb_luma(a)
    blue_depth = a[:, :, 2] - a[:, :, 0]  # deep azure belts have stronger B-R than white cirrus

    luma_s = blur_wrap_gray(luma, sigma=2.5)
    bd_s = blur_wrap_gray(blue_depth, sigma=2.5)

    dark_z = -(luma_s - luma_s.mean()) / (luma_s.std() + 1e-5)
    blue_z = (bd_s - bd_s.mean()) / (bd_s.std() + 1e-5)
    score = 0.85 * dark_z + 0.20 * blue_z

    thresh = float(np.quantile(score, 1.0 - 0.38))
    search = score >= thresh
    search = periodic_morph(search, 'close', radius=3)
    search = periodic_morph(search, 'open', radius=2)
    search = periodic_despeckle(search, min_search=60, min_bound=60)
    mask_u8 = np.where(search, 0, 255).astype(np.uint8)
    return save_tex_and_mask('neptune', rgb_u8, mask_u8)


# ---------------------------------------------------------------------------
# 4. TITAN (4K NOAA SOS Cassini ISS global mosaic + golden-amber haze + lakes)
# ---------------------------------------------------------------------------

def upgrade_titan(cache_dir: Path) -> dict:
    raw = Image.open(download_source('titan_raw.jpg', cache_dir)).convert('RGB')
    im2k = raw.resize(TEX_SIZE, Image.Resampling.LANCZOS)
    arr = np.array(im2k, dtype=np.float32)
    gray = rgb_luma(arr)  # Cassini 938nm ISS surface albedo (monochrome)

    # Smooth gentle stretch of Cassini surface albedo (0..1)
    p2, p98 = np.percentile(gray, [2.0, 98.5])
    t = np.clip((gray - p2) / max(p98 - p2, 1.0), 0.0, 1.0)

    # Authentic Cassini VIMS/ISS colorized Titan surface+haze ramp:
    # dark equatorial dune seas (Shangri-La, Belet, Fensal) -> warm deep umber-brown
    # midtone plains -> golden-ochre amber
    # bright icy highlands (Xanadu, Adiri, Dilmun) -> luminous pale honey-gold
    stops = np.array([0.00, 0.22, 0.48, 0.76, 1.00], dtype=np.float32)
    lut_r = np.array([ 66, 128, 178, 214, 238], dtype=np.float32)
    lut_g = np.array([ 42,  84, 126, 166, 198], dtype=np.float32)
    lut_b = np.array([ 20,  38,  60,  86, 118], dtype=np.float32)

    col = np.empty_like(arr)
    col[:, :, 0] = np.interp(t, stops, lut_r)
    col[:, :, 1] = np.interp(t, stops, lut_g)
    col[:, :, 2] = np.interp(t, stops, lut_b)

    # Subtle Cassini atmospheric limb/latitude golden haze warmth (gentle ~12% blend
    # so surface continents stay ultra-crisp while feeling authentically hazy Titan)
    h, w, _ = col.shape
    lat = np.linspace(90.0, -90.0, h, dtype=np.float32)[:, None]
    # North polar hood slightly cooler/darker golden-olive as observed by Cassini
    polar_hood = np.clip((lat - 58.0) / 32.0, 0.0, 1.0)
    hood_tint = np.array([154.0, 118.0, 68.0], dtype=np.float32)
    col = col * (1.0 - 0.16 * polar_hood[:, :, None]) + hood_tint * (0.16 * polar_hood[:, :, None])

    # Seamless periodic wrap across +-180 deg BEFORE overlaying aligned lakes
    col = periodic_seam_blend(col, width=10)

    # Keep exact existing titan_mask.png (real Kraken, Ligeia, Punga, Ontario lakes)
    mask_path = TEX_DIR / 'titan_mask.png'
    mask_u8 = np.array(Image.open(mask_path).convert('L'))
    if mask_u8.shape != (TEX_SIZE[1], TEX_SIZE[0]):
        mask_u8 = np.array(
            Image.fromarray(mask_u8).resize(TEX_SIZE, Image.Resampling.NEAREST)
        )
    mask_u8 = np.where(mask_u8 < 128, 0, 255).astype(np.uint8)

    # Subtly overlay dark specular liquid methane-ethane seas aligned pixel-for-pixel
    # with titan_mask.png (soft shoreline feather + subtle inner-lake depth gradient)
    lakes = (mask_u8 == 0)
    dist_in = periodic_edt(lakes, pad=128)
    lake_alpha = np.clip(blur_wrap_gray(lakes.astype(np.float32), sigma=2.2) * 1.15, 0.0, 1.0)
    depth_t = np.clip(dist_in / 16.0, 0.0, 1.0)
    # Shoreline dark teal-slate -> deep hydrocarbon midnight slate-navy
    shore_rgb = np.array([48.0, 52.0, 56.0], dtype=np.float32)
    deep_rgb = np.array([18.0, 24.0, 34.0], dtype=np.float32)
    lake_rgb = shore_rgb * (1.0 - depth_t[:, :, None]) + deep_rgb * depth_t[:, :, None]

    col = col * (1.0 - 0.90 * lake_alpha[:, :, None]) + lake_rgb * (0.90 * lake_alpha[:, :, None])
    col = periodic_seam_blend(col, width=4)
    rgb_u8 = np.clip(col, 0, 255).astype(np.uint8)
    return save_tex_and_mask('titan', rgb_u8, mask_u8)


# ---------------------------------------------------------------------------
# 5. TRITON (4K NOAA SOS Voyager 2)
# ---------------------------------------------------------------------------

def upgrade_triton(cache_dir: Path) -> dict:
    raw = Image.open(download_source('triton_raw.jpg', cache_dir)).convert('RGB')
    im2k = raw.resize(TEX_SIZE, Image.Resampling.LANCZOS)
    arr = np.array(im2k, dtype=np.float32)

    # Subtle contrast & natural pinkish-cantaloupe / nitrogen-frost polish
    arr = boost_sat_contrast(arr, sat=1.18, contrast=1.06, gamma=1.0)
    arr = periodic_seam_blend(arr, width=8)
    rgb_u8 = np.clip(arr, 0, 255).astype(np.uint8)

    # Build 1024x512 mask: smooth darker cryovolcanic plains in IMAGED region = BLACK 0 (~29-31%)
    # Un-imaged flat northern cap + bright south polar nitrogen cap + bright cantaloupe ridges = WHITE 255
    im1k = Image.fromarray(rgb_u8).resize(MASK_1K, Image.Resampling.LANCZOS)
    a = np.array(im1k, dtype=np.float32)
    luma = rgb_luma(a)
    h1, w1 = luma.shape
    yy = np.arange(h1)[:, None]

    # Detect completely flat un-imaged northern void (local gradient near zero in northern hemisphere)
    gx = np.abs(np.diff(luma, axis=1, prepend=luma[:, -1:]))
    gy = np.abs(np.diff(luma, axis=0, prepend=luma[:1, :]))
    grad_s = blur_wrap_gray(gx + gy, sigma=5.0)
    unimaged_north = (yy < int(0.42 * h1)) & (grad_s < 1.35)
    # Include the extreme flat top cap & pad 4px border
    unimaged_north = unimaged_north | (yy < int(0.24 * h1))
    unimaged_north = periodic_morph(unimaged_north, 'close', radius=8)
    unimaged_north = periodic_morph(unimaged_north, 'dilate', radius=5)

    # Also lock the bright south polar nitrogen frost cap (below ~lat -48 where luma is very high)
    luma_s = blur_wrap_gray(luma, sigma=2.5)
    rough_s = blur_wrap_gray(np.abs(luma - blur_wrap_gray(luma, sigma=2.0)), sigma=6.0)

    valid = ~unimaged_north
    # Score favors darker, smoother cryovolcanic plains (darker than bright nitrogen frost & bright cantaloupe)
    score = -luma_s - 2.2 * rough_s
    target_total = 0.305
    valid_frac = float(valid.mean())
    q = max(0.05, min(0.95, 1.0 - (target_total / max(valid_frac, 1e-4))))
    thresh = float(np.quantile(score[valid], q))

    search = valid & (score >= thresh) & (luma_s < 185.0)
    search = periodic_morph(search, 'close', radius=3)
    search = periodic_morph(search, 'open', radius=2)
    search = periodic_despeckle(search, min_search=60, min_bound=60)
    search = search & (~unimaged_north)

    mask_u8 = np.where(search, 0, 255).astype(np.uint8)
    return save_tex_and_mask('triton', rgb_u8, mask_u8)


# ---------------------------------------------------------------------------
# 6. GANYMEDE (4K NOAA SOS natural-color)
# ---------------------------------------------------------------------------

def upgrade_ganymede(cache_dir: Path) -> dict:
    raw = Image.open(download_source('ganymede_raw.jpg', cache_dir)).convert('RGB')
    im2k = raw.resize(TEX_SIZE, Image.Resampling.LANCZOS)
    arr = np.array(im2k, dtype=np.float32)

    arr = periodic_seam_blend(arr, width=8)
    rgb_u8 = np.clip(arr, 0, 255).astype(np.uint8)

    # 1024x512 mask: bright grooved icy sulci = BLACK 0 (~50%), dark Galileo/Marius Regio = WHITE 255
    im1k = Image.fromarray(rgb_u8).resize(MASK_1K, Image.Resampling.LANCZOS)
    a = np.array(im1k, dtype=np.float32)
    luma_s = blur_wrap_gray(rgb_luma(a), sigma=2.8)
    thresh = float(np.quantile(luma_s, 0.495))
    search = luma_s >= thresh
    search = periodic_morph(search, 'close', radius=3)
    search = periodic_morph(search, 'open', radius=2)
    search = periodic_despeckle(search, min_search=70, min_bound=70)
    mask_u8 = np.where(search, 0, 255).astype(np.uint8)
    return save_tex_and_mask('ganymede', rgb_u8, mask_u8)


# ---------------------------------------------------------------------------
# 7. IO (4K NOAA SOS Juno + Galileo)
# ---------------------------------------------------------------------------

def upgrade_io(cache_dir: Path) -> dict:
    raw = Image.open(download_source('io_raw.jpg', cache_dir)).convert('RGB')
    im2k = raw.resize(TEX_SIZE, Image.Resampling.LANCZOS)
    arr = np.array(im2k, dtype=np.float32)

    arr = periodic_seam_blend(arr, width=8)
    rgb_u8 = np.clip(arr, 0, 255).astype(np.uint8)

    # 1024x512 mask: bright sulfur-yellow plains = BLACK 0 (~60-62%),
    # dark volcanic paterae & red pyroclastic rings (Pele, Loki) = WHITE 255
    im1k = Image.fromarray(rgb_u8).resize(MASK_1K, Image.Resampling.LANCZOS)
    a = np.array(im1k, dtype=np.float32)
    luma_s = blur_wrap_gray(rgb_luma(a), sigma=2.0)
    # Red pyroclastic rings (like Pele) have very high (R - G)
    red_ring_s = blur_wrap_gray(a[:, :, 0] - a[:, :, 1], sigma=2.2)

    score = luma_s - 1.35 * np.maximum(red_ring_s - 14.0, 0.0)
    thresh = float(np.quantile(score, 1.0 - 0.61))
    search = score >= thresh
    search = periodic_morph(search, 'close', radius=2)
    search = periodic_morph(search, 'open', radius=2)
    search = periodic_despeckle(search, min_search=55, min_bound=55)
    mask_u8 = np.where(search, 0, 255).astype(np.uint8)
    return save_tex_and_mask('io', rgb_u8, mask_u8)


# ---------------------------------------------------------------------------
# 8-10. PAST EARTH (triassic_pangea, devonian, cambrian)
#       Gridless Blue-Marble Satellite Oceans + Land Gridline Cleanup
# ---------------------------------------------------------------------------

def _ocean_bathymetry_noise(h: int, w: int, seed: int) -> np.ndarray:
    """Multi-octave seamless spherical-friendly bathymetric ridge & basin relief in [-1, +1]."""
    rng = np.random.default_rng(seed)
    n1 = quintic_noise_2d(h, w, 6, 12, rng)     # broad abyssal basins
    n2 = quintic_noise_2d(h, w, 14, 28, rng)    # mid-ocean ridges
    n3 = quintic_noise_2d(h, w, 32, 64, rng)    # fracture zones / seamount chains
    n4 = quintic_noise_2d(h, w, 72, 144, rng)   # fine satellite bathymetric texture

    # Ridged component (1 - |2n - 1|) mimics mid-ocean ridge crests subtly
    ridge = 1.0 - np.abs(2.0 * n2 - 1.0)
    ridge = ridge * ridge

    comb = 0.42 * (n1 - 0.5) + 0.26 * (ridge - 0.35) + 0.20 * (n3 - 0.5) + 0.12 * (n4 - 0.5)
    # Taper high-frequency noise gently toward poles so polar caps stay smooth & pinch-free
    lat_rad = np.linspace(np.pi / 2, -np.pi / 2, h, dtype=np.float32)[:, None]
    polar_fade = np.clip(np.cos(lat_rad) * 1.45, 0.20, 1.0)
    comb = comb * polar_fade
    # Normalize roughly to [-1, +1]
    comb = comb / (np.std(comb) * 2.4 + 1e-5)
    return np.clip(comb, -1.0, 1.0).astype(np.float32)


def upgrade_past_earth(world_id: str, seed: int, src_dir: Path | None = None) -> dict:
    base_dir = src_dir if src_dir is not None else TEX_DIR
    tex_src = base_dir / f'{world_id}.jpg'
    mask_src = base_dir / f'{world_id}_mask.png'

    img = Image.open(tex_src).convert('RGB')
    if img.size != TEX_SIZE:
        img = img.resize(TEX_SIZE, Image.Resampling.LANCZOS)
    im = np.array(img, dtype=np.float32)
    h, w, _ = im.shape

    m_img = Image.open(mask_src).convert('L')
    if m_img.size != TEX_SIZE:
        m_img = m_img.resize(TEX_SIZE, Image.Resampling.NEAREST)
    mask_u8 = np.where(np.array(m_img) < 128, 0, 255).astype(np.uint8)
    land = (mask_u8 == 255)
    luma = rgb_luma(im)

    # Remove stray pure-black-ink modern-reference outline arcs floating in shallow seas
    # (mean_luma < 28 & p90 < 42; preserves 100% of real continents & tiny volcanic islands)
    pad_cc = 48
    land_p = np.pad(land, ((0, 0), (pad_cc, pad_cc)), mode='wrap')
    luma_p = np.pad(luma, ((0, 0), (pad_cc, pad_cc)), mode='wrap')
    lbl, n_cc = ndimage.label(land_p)
    removed_ink = 0
    for cid in range(1, n_cc + 1):
        comp = (lbl == cid)
        sz = int(comp.sum())
        if sz < 1500:
            vals = luma_p[comp]
            if float(vals.mean()) < 28.0 and float(np.percentile(vals, 90)) < 42.0:
                land_p[comp] = False
                removed_ink += sz
    land = land_p[:, pad_cc:-pad_cc]
    mask_u8 = np.where(land, 255, 0).astype(np.uint8)
    ocean = ~land

    # 1) Periodic-X Euclidean distance from nearest coastline
    dist_coast = periodic_edt(ocean, pad=512)

    # 2) Detect genuine shallow continental shelf turquoise regions from source texture
    #    (brighter turquoise near coasts, excluding 1-3px thin pale gridlines via opening,
    #     and closing over thin black modern-reference coast lines inside shelves!)
    shelf_raw = ocean & (dist_coast < 64.0) & (luma > 100.0) & (im[:, :, 1] > 110.0)
    shelf_clean = periodic_morph(shelf_raw, 'open', radius=3)
    shelf_clean = periodic_morph(shelf_clean, 'close', radius=4)
    # Remove any isolated tiny non-shelf blobs far from shore
    shelf_clean = periodic_despeckle(shelf_clean, min_search=120, min_bound=0)
    shelf_soft = blur_wrap_gray(shelf_clean.astype(np.float32), sigma=6.0)
    # Gently taper shelf_soft beyond 72px so no stray patch leaks into deep Panthalassa
    shelf_soft *= np.clip(1.0 - np.maximum(dist_coast - 48.0, 0.0) / 36.0, 0.0, 1.0)

    # 3) Synthesize gridless Blue Marble satellite ocean matching earth.jpg & cretaceous.jpg
    #    Luminous coastal turquoise [36, 118, 152] -> slope cerulean [20, 62, 112] -> deep navy [11, 29, 68]
    c_shallow = np.array([36.0, 118.0, 152.0], dtype=np.float32)
    c_mid_shelf = np.array([28.0, 92.0, 136.0], dtype=np.float32)
    c_slope = np.array([20.0, 62.0, 112.0], dtype=np.float32)
    c_abyss = np.array([11.0, 29.0, 68.0], dtype=np.float32)

    # Coastal hugging ramp + continental slope ramp
    t_coast = np.exp(-dist_coast / 8.5)            # luminous narrow coastal band
    t_slope = np.exp(-dist_coast / 34.0)           # continental slope falloff
    t_deep = np.clip(1.0 - np.exp(-dist_coast / 110.0), 0.0, 1.0)  # abyssal basin deepening

    # Base deep-to-slope ocean
    ocean_rgb = (
        c_abyss * (1.0 - t_slope[:, :, None])
        + c_slope * t_slope[:, :, None]
    )
    # Subtle extra abyssal richness very far from any continent (Panthalassa heart)
    abyss_extra = np.array([-2.0, -4.0, -6.0], dtype=np.float32)
    ocean_rgb = ocean_rgb + abyss_extra * (t_deep[:, :, None] * 0.65)

    # Blend genuine epicontinental shallow shelves (smooth turquoise)
    shelf_glow = np.clip(shelf_soft * 0.88 + t_coast * 0.55, 0.0, 1.0)
    # Within detected shallow shelves, gently brighten closest to shore
    shelf_col = c_mid_shelf * (1.0 - t_coast[:, :, None] * 0.65) + c_shallow * (t_coast[:, :, None] * 0.65)
    # Extra luminous coastal turquoise kiss right along shelf coastlines
    coastal_rim = np.exp(-dist_coast / 4.5) * np.clip(shelf_soft + 0.45, 0.0, 1.0)
    ocean_rgb = ocean_rgb * (1.0 - shelf_glow[:, :, None]) + shelf_col * shelf_glow[:, :, None]
    ocean_rgb = ocean_rgb * (1.0 - 0.35 * coastal_rim[:, :, None]) + np.array([46.0, 134.0, 164.0], dtype=np.float32) * (0.35 * coastal_rim[:, :, None])

    # Organic multi-octave oceanic ridge / bathymetric texture (+-6 RGB, stronger in deep sea)
    bathy = _ocean_bathymetry_noise(h, w, seed=seed)
    bathy_amp = (1.0 - 0.45 * shelf_glow)
    # Slightly more modulation in B & G than R, like real satellite ocean bathymetry
    ocean_rgb[:, :, 0] += bathy * bathy_amp * 4.0
    ocean_rgb[:, :, 1] += bathy * bathy_amp * 6.5
    ocean_rgb[:, :, 2] += bathy * bathy_amp * 8.0
    ocean_rgb = np.clip(ocean_rgb, 4.0, 235.0)

    # 4) Clean stray thin pale-blue AND pale-white dotted gridlines crossing continents (land == True)
    #    a) Thin bluish strokes (b > r + 15) on land
    #    b) Thin 1-2px bright neutral/white dotted graticule pixels (high local spike over 7x7 median,
    #       low chroma; leaves large Devonian snow/ice caps 100% untouched!)
    land_clean = im.copy()
    blue_on_land = land & (im[:, :, 2] > im[:, :, 0] + 15.0)
    thin_blue = blue_on_land & (~periodic_morph(blue_on_land, 'erode', radius=2))
    thin_blue_dil = periodic_morph(thin_blue, 'dilate', radius=1) & land & (im[:, :, 2] > im[:, :, 0] + 8.0)

    luma_u8 = np.clip(luma, 0, 255).astype(np.uint8)
    luma_med7 = cv2.medianBlur(luma_u8, 7).astype(np.float32)
    chroma = im.max(axis=2) - im.min(axis=2)
    white_dot = land & ((luma - luma_med7) > 20.0) & (chroma < 42.0) & (luma > 105.0)
    # Exclude thick bright snow edges (only thin <=2px bright dots/lines)
    white_dot = white_dot & (~periodic_morph(white_dot, 'erode', radius=2))

    grid_land = thin_blue | thin_blue_dil | white_dot

    if grid_land.any():
        # Build a land-only reference image where ocean & grid pixels are replaced by nearest clean land pixel
        clean_land_valid = land & (~grid_land)
        if clean_land_valid.any():
            pad = 64
            valid_p = np.pad(clean_land_valid, ((0, 0), (pad, pad)), mode='wrap')
            im_p = np.pad(im, ((0, 0), (pad, pad), (0, 0)), mode='wrap')
            _, inds = ndimage.distance_transform_edt(~valid_p, return_indices=True)
            filled_land = im_p[inds[0], inds[1]][:, pad:-pad]
            # 5x5 median on land-filled image gives smooth natural land texture without ocean bleed
            med_land = cv2.medianBlur(np.clip(filled_land, 0, 255).astype(np.uint8), 5).astype(np.float32)
            land_clean = np.where(grid_land[:, :, None], med_land, land_clean)

    # 5) Soft 3px coastline feathering so land meets sea naturally with zero halo!
    #    Transition smoothly over dist_coast in [0, 3px] using nearest-land color at the shoreline edge
    #    and anti-aliased Gaussian boundary alpha.
    land_alpha = blur_wrap_gray(land.astype(np.float32), sigma=1.15)
    # Keep deep interior of land 100% crisp and ocean beyond 3px 100% synthesized gridless ocean
    dist_in_land = periodic_edt(land, pad=256)
    feather = np.where(
        dist_in_land >= 2.5,
        1.0,
        np.where(dist_coast >= 3.0, 0.0, land_alpha),
    )

    # Extrapolate clean land RGB 4px outward across the shoreline so the 3px feather NEVER
    # pulls old baked-in cyan/gridline ocean pixels into the transition!
    pad = 64
    land_p = np.pad(land, ((0, 0), (pad, pad)), mode='wrap')
    lc_p = np.pad(land_clean, ((0, 0), (pad, pad), (0, 0)), mode='wrap')
    _, inds = ndimage.distance_transform_edt(~land_p, return_indices=True)
    land_extrap = lc_p[inds[0], inds[1]][:, pad:-pad]

    out = land_extrap * feather[:, :, None] + ocean_rgb * (1.0 - feather[:, :, None])
    out = periodic_seam_blend(out, width=8)
    rgb_u8 = np.clip(out, 0, 255).astype(np.uint8)

    print(
        f'  [{world_id}] shelf={shelf_clean.mean()*100:.1f}% '
        f'inpainted_land_grid_px={int(grid_land.sum())}'
    )
    return save_tex_and_mask(world_id, rgb_u8, mask_u8)


# ---------------------------------------------------------------------------
# Audit Contact Sheet Renderer (texture | mask | cyan-overlay)
# ---------------------------------------------------------------------------

def render_audit_sheet(worlds: list[str], stats_map: dict[str, dict], out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tw, th = 640, 320
    pad_x, pad_y, hdr_h = 12, 12, 26
    sheet_w = pad_x + 3 * (tw + pad_x)
    sheet_h = pad_y + len(worlds) * (th + hdr_h + pad_y)
    sheet = Image.new('RGB', (sheet_w, sheet_h), (14, 16, 22))
    draw = ImageDraw.Draw(sheet)

    for idx, wid in enumerate(worlds):
        y0 = pad_y + idx * (th + hdr_h + pad_y)
        tex = Image.open(TEX_DIR / f'{wid}.jpg').convert('RGB').resize((tw, th), Image.Resampling.LANCZOS)
        msk = Image.open(TEX_DIR / f'{wid}_mask.png').convert('L').resize((tw, th), Image.Resampling.NEAREST)

        ta = np.array(tex, dtype=np.float32)
        ma = np.array(msk)
        search = (ma == 0)
        ov = ta.copy()
        ov[search] = ov[search] * 0.52 + np.array([0.0, 230.0, 255.0], dtype=np.float32) * 0.48
        ov_im = Image.fromarray(np.clip(ov, 0, 255).astype(np.uint8))

        st = stats_map[wid]
        title = (
            f"{wid.upper():16s} | tex={st['tex_size']} ({st['jpg_kb']:.1f} KB) | "
            f"mask={st['mask_size']} | search={st['search_pct']:.2f}% | "
            f"seam_t={st['seam_t']:.2f} | seam_m={st['seam_m']:.2f}"
        )
        draw.text((pad_x, y0 + 5), title, fill=(235, 240, 248))
        draw.text((pad_x + tw + pad_x, y0 + 5), 'BINARY MASK (black=0 search, white=255 boundary)', fill=(175, 195, 215))
        draw.text((pad_x + 2 * (tw + pad_x), y0 + 5), 'CYAN OVERLAY (cyan = search region)', fill=(100, 235, 250))

        sheet.paste(tex, (pad_x, y0 + hdr_h))
        sheet.paste(msk.convert('RGB'), (pad_x + tw + pad_x, y0 + hdr_h))
        sheet.paste(ov_im, (pad_x + 2 * (tw + pad_x), y0 + hdr_h))

    sheet.save(out_path, format='PNG', optimize=True)
    print(f'\nSaved audit contact sheet -> {out_path} ({out_path.stat().st_size / 1024:.1f} KB)')


def main() -> None:
    parser = argparse.ArgumentParser(description='Upgrade planetary HD textures & masks.')
    parser.add_argument(
        '--cache-dir',
        type=Path,
        default=Path(tempfile.gettempdir()) / 'puntonemo_hd_sources',
        help='Directory to cache downloaded NASA/NOAA/Voyager raw maps.',
    )
    parser.add_argument(
        '--past-earth-src-dir',
        type=Path,
        default=None,
        help='Optional source directory with original Past Earth maps (prevents re-processing already modified files).',
    )
    parser.add_argument(
        '--audit-out',
        type=Path,
        default=None,
        help='Optional path to save high-res audit contact sheet PNG.',
    )
    args = parser.parse_args()

    print('=== Upgrading 7 Spacecraft Planetary Maps ===')
    results: list[dict] = []
    results.append(upgrade_pluto(args.cache_dir))
    results.append(upgrade_europa(args.cache_dir))
    results.append(upgrade_neptune(args.cache_dir))
    results.append(upgrade_titan(args.cache_dir))
    results.append(upgrade_triton(args.cache_dir))
    results.append(upgrade_ganymede(args.cache_dir))
    results.append(upgrade_io(args.cache_dir))

    print('\n=== Upgrading 3 Past Earth Maps (Gridless Blue-Marble Satellite Oceans) ===')
    results.append(upgrade_past_earth('triassic_pangea', seed=2501, src_dir=args.past_earth_src_dir))
    results.append(upgrade_past_earth('devonian', seed=3701, src_dir=args.past_earth_src_dir))
    results.append(upgrade_past_earth('cambrian', seed=5101, src_dir=args.past_earth_src_dir))

    print('\n=== Summary Table ===')
    print(f"{'World':16s} {'tex_size':10s} {'JPG KB':8s} {'mask_size':10s} {'search%':8s} {'seam_t':7s} {'seam_m':7s}")
    print('-' * 72)
    stats_map: dict[str, dict] = {}
    for r in results:
        stats_map[r['id']] = r
        print(
            f"{r['id']:16s} {r['tex_size']:10s} {r['jpg_kb']:8.1f} {r['mask_size']:10s} "
            f"{r['search_pct']:7.2f}% {r['seam_t']:7.2f} {r['seam_m']:7.2f}"
        )

    if args.audit_out is not None:
        render_audit_sheet([r['id'] for r in results], stats_map, args.audit_out)


if __name__ == '__main__':
    main()

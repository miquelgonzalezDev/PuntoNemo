#!/usr/bin/env python3
"""Fetch real public-domain NASA/USGS/SolarSystemScope planetary mosaics and
generate clean binary search masks for 10 Solar System worlds.

Worlds handled (ownership list):
  - Gas / Ice Giants: jupiter, saturn, uranus, neptune
  - Icy / Rocky Moons & Dwarf Planet: callisto, ceres, ganymede, io, triton, enceladus

Outputs in frontend/public/textures/:
  - <id>.jpg      : 2048x1024 RGB progressive JPEG (quality=86, optimize=True)
  - <id>_mask.png : 1024x512 grayscale 'L' strictly binary {0, 255} (optimize=True)
                    where 0 (BLACK) = search region and 255 (WHITE) = boundary.

Usage:
  python scripts/fetch_nasa_maps.py
  python scripts/fetch_nasa_maps.py --planet triton --force
  python scripts/fetch_nasa_maps.py --cache-dir path/to/raw_cache
"""
from __future__ import annotations

import argparse
import io
import math
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import numpy as np
import requests
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
TEX_DIR = ROOT / 'frontend' / 'public' / 'textures'

TEX_W, TEX_H = 2048, 1024
MASK_W, MASK_H = 1024, 512

USER_AGENT = 'FindingNemoBot/2.0 (https://github.com/miquelgonzalezDev/PuntoNemo)'
WIKI_PAUSE_SEC = 1.5


@dataclass(frozen=True)
class WorldSpec:
    world_id: str
    urls: tuple[str, ...]
    description: str


CATALOG: list[WorldSpec] = [
    WorldSpec(
        'jupiter',
        ('https://www.solarsystemscope.com/textures/download/2k_jupiter.jpg',),
        'SolarSystemScope 2k Jupiter (Cassini/Hubble composite)',
    ),
    WorldSpec(
        'saturn',
        ('https://www.solarsystemscope.com/textures/download/2k_saturn.jpg',),
        'SolarSystemScope 2k Saturn (Cassini composite)',
    ),
    WorldSpec(
        'uranus',
        ('https://www.solarsystemscope.com/textures/download/2k_uranus.jpg',),
        'SolarSystemScope 2k Uranus (Voyager 2 composite)',
    ),
    WorldSpec(
        'neptune',
        ('https://www.solarsystemscope.com/textures/download/2k_neptune.jpg',),
        'SolarSystemScope 2k Neptune (Voyager 2 composite)',
    ),
    WorldSpec(
        'callisto',
        (
            'https://commons.wikimedia.org/wiki/Special:FilePath/Callisto%20map%20by%20Askaniy.png?width=2048',
            'https://commons.wikimedia.org/wiki/Special:FilePath/Callisto%20map%20NASA%20JPL%20Voyager.jpg?width=2048',
        ),
        'NASA/USGS Galileo+Voyager Callisto global mosaic',
    ),
    WorldSpec(
        'ceres',
        (
            # Real NASA Dawn HAMO clear+color global cylindrical mosaic centered on 0° longitude
            # (unlabeled, gridless; polar filter chroma & tiny south-pole shadow rim cleaned below).
            'https://commons.wikimedia.org/wiki/Special:FilePath/'
            'PIA20354-Ceres-DwarfPlanet-MercatorMap-HAMO-20160322-0DegreeLongitude.jpg?width=2048',
            'https://www.solarsystemscope.com/textures/download/2k_ceres_fictional.jpg',
        ),
        'NASA Dawn HAMO Ceres global mosaic (0° lon centered)',
    ),
    WorldSpec(
        'ganymede',
        (
            'https://commons.wikimedia.org/wiki/Special:FilePath/Ganymede%20map%20by%20Askaniy.png?width=2048',
            'https://commons.wikimedia.org/wiki/Special:FilePath/Ganymede%20map%20NASA%20JPL%20Voyager.jpg?width=2048',
        ),
        'NASA/USGS Galileo+Voyager Ganymede global mosaic',
    ),
    WorldSpec(
        'io',
        (
            'https://commons.wikimedia.org/wiki/Special:FilePath/'
            'Io%20modest%20scale%20map%20Io%20SSI-only%20color%20SIMP0%20med.cub.jpg',
        ),
        'NASA/USGS Galileo SSI global color mosaic of Io',
    ),
    WorldSpec(
        'triton',
        (
            'https://commons.wikimedia.org/wiki/Special:FilePath/Triton%20map%20no%20grid.jpg?width=2048',
        ),
        'NASA Voyager 2 global mosaic of Triton (gridless)',
    ),
    WorldSpec(
        'enceladus',
        (
            'https://commons.wikimedia.org/wiki/Special:FilePath/'
            'Color%20map%20of%20Enceladus%20PIA18435%20%28modified%29.jpg?width=2048',
            'https://commons.wikimedia.org/wiki/Special:FilePath/Enceladus%20Color%20Map.jpg?width=2048',
        ),
        'NASA Cassini PIA18435 global color mosaic of Enceladus',
    ),
]


# ---------------------------------------------------------------------------
# Networking with polite rate-limiting, retry/backoff & image validation
# ---------------------------------------------------------------------------

class PoliteFetcher:
    def __init__(self, cache_dir: Path | None = None) -> None:
        self.session = requests.Session()
        self.session.headers.update({'User-Agent': USER_AGENT})
        self.last_wiki_ts = 0.0
        self.cache_dir = cache_dir

    def _wait_wiki(self) -> None:
        elapsed = time.monotonic() - self.last_wiki_ts
        if elapsed < WIKI_PAUSE_SEC:
            time.sleep(WIKI_PAUSE_SEC - elapsed)
        self.last_wiki_ts = time.monotonic()

    def fetch_image(self, world_id: str, urls: tuple[str, ...]) -> tuple[Image.Image, str]:
        if self.cache_dir is not None:
            cached = self.cache_dir / f'{world_id}_raw.png'
            if cached.exists():
                img = Image.open(cached).convert('RGB')
                return img, f'cache:{cached.name}'

        last_err = 'no URLs provided'
        for url in urls:
            is_wiki = 'wikimedia.org' in url
            for attempt in range(5):
                if is_wiki:
                    self._wait_wiki()
                try:
                    resp = self.session.get(url, timeout=60, allow_redirects=True)
                    if resp.status_code == 429:
                        wait_s = float(resp.headers.get('Retry-After', 4.0 * (2 ** attempt)))
                        wait_s = min(wait_s, 60.0)
                        print(f'    [429] rate-limited on {url}; sleeping {wait_s:.1f}s...')
                        time.sleep(wait_s)
                        continue
                    if resp.status_code != 200:
                        last_err = f'HTTP {resp.status_code} ({url})'
                        break
                    ctype = resp.headers.get('Content-Type', '').lower()
                    data = resp.content
                    if 'text/html' in ctype or data[:15].lstrip().startswith(b'<'):
                        last_err = f'HTML response instead of image ({url})'
                        break
                    img = Image.open(io.BytesIO(data))
                    img.load()
                    rgb = img.convert('RGB')
                    w, h = rgb.size
                    ar = w / max(1, h)
                    if w < 512 or h < 256 or not (1.85 <= ar <= 2.15):
                        last_err = f'Unexpected dimensions {w}x{h} (ar={ar:.3f}) for {url}'
                        break
                    if self.cache_dir is not None:
                        self.cache_dir.mkdir(parents=True, exist_ok=True)
                        rgb.save(self.cache_dir / f'{world_id}_raw.png', format='PNG')
                    return rgb, url
                except Exception as exc:
                    last_err = f'{type(exc).__name__}: {exc} ({url})'
                    time.sleep(2.0 * (attempt + 1))

        raise RuntimeError(f'Failed to download valid 2:1 image for {world_id}: {last_err}')


# ---------------------------------------------------------------------------
# Periodic (longitude-wrapping) image & mask utilities
# ---------------------------------------------------------------------------

def luma_rgb(arr: np.ndarray) -> np.ndarray:
    """Rec.601 luminance from float/uint8 RGB array (H, W, 3)."""
    return 0.299 * arr[..., 0] + 0.587 * arr[..., 1] + 0.114 * arr[..., 2]


def gaussian_wrap_x(arr: np.ndarray, sigma: float | tuple[float, float]) -> np.ndarray:
    """Gaussian filter that wraps periodically across longitude (±180°) and clamps at poles."""
    if arr.ndim == 2:
        return ndimage.gaussian_filter(arr.astype(np.float32), sigma=sigma, mode=('nearest', 'wrap'))
    out = np.empty_like(arr, dtype=np.float32)
    for c in range(arr.shape[2]):
        out[..., c] = ndimage.gaussian_filter(
            arr[..., c].astype(np.float32), sigma=sigma, mode=('nearest', 'wrap')
        )
    return out


def feather_longitude_seam(arr: np.ndarray, half_width: int = 20) -> np.ndarray:
    """Blend left and right edges smoothly across ±180° to eliminate visible 3D seam lines.

    Uses a symmetric raised-cosine cross-fade across a narrow strip around x=0 / x=W-1,
    keeping the interior 97%+ of the map completely untouched.
    """
    out = arr.astype(np.float32).copy()
    h, w = out.shape[:2]
    k = min(half_width, w // 16)
    if k < 2:
        return out

    # Compute the seam difference across x=0 vs x=W-1 and distribute half to each side
    # smoothly decaying to 0 at distance k from the seam.
    # For each offset i in [0, k-1], blend pixel i with pixel W-1-i? Better: additive
    # harmonic/linear ramp of the seam jump preserves local crisp detail while closing the seam!
    edge_left = out[:, 0]
    edge_right = out[:, -1]
    mid = 0.5 * (edge_left + edge_right)
    delta_left = mid - edge_left    # added at x=0, decays to 0 at x=k
    delta_right = mid - edge_right  # added at x=W-1, decays to 0 at x=W-1-k

    t = np.linspace(0.0, 1.0, k, dtype=np.float32)
    w_decay = 0.5 * (1.0 + np.cos(np.pi * t))  # 1 at edge, 0 at k-1

    if out.ndim == 3:
        out[:, :k, :] += delta_left[:, None, :] * w_decay[None, :, None]
        out[:, w - k:, :] += delta_right[:, None, :] * w_decay[None, ::-1, None]
    else:
        out[:, :k] += delta_left[:, None] * w_decay[None, :]
        out[:, w - k:] += delta_right[:, None] * w_decay[None, ::-1]

    return np.clip(out, 0.0, 255.0)


def periodic_value_noise(h: int, w: int, cy: int, cx: int, rng: np.random.Generator) -> np.ndarray:
    """Bilinear value noise that wraps seamlessly in X (longitude)."""
    grid = rng.random((cy, cx), dtype=np.float32)
    ys = np.linspace(0.0, cy, h, endpoint=False, dtype=np.float32)
    xs = np.linspace(0.0, cx, w, endpoint=False, dtype=np.float32)
    y0 = np.floor(ys).astype(np.int32) % cy
    x0 = np.floor(xs).astype(np.int32) % cx
    y1 = np.minimum(y0 + 1, cy - 1)
    x1 = (x0 + 1) % cx
    ty = (ys - np.floor(ys))[:, None]
    tx = (xs - np.floor(xs))[None, :]
    a = grid[np.ix_(y0, x0)]
    b = grid[np.ix_(y0, x1)]
    c = grid[np.ix_(y1, x0)]
    d = grid[np.ix_(y1, x1)]
    return (a * (1.0 - tx) + b * tx) * (1.0 - ty) + (c * (1.0 - tx) + d * tx) * ty


def periodic_fbm(h: int, w: int, octaves: list[tuple[int, int, float]], seed: int) -> np.ndarray:
    """Multi-octave periodic-X fractional Brownian motion normalized to [-1, 1]."""
    rng = np.random.default_rng(seed)
    acc = np.zeros((h, w), dtype=np.float32)
    wsum = 0.0
    for cy, cx, weight in octaves:
        acc += weight * periodic_value_noise(h, w, cy, cx, rng)
        wsum += weight
    acc /= max(1e-6, wsum)
    acc = (acc - acc.mean()) / max(1e-6, acc.std())
    return np.clip(acc, -3.0, 3.0) / 3.0


def periodic_morph_clean(search_bool: np.ndarray, radius: int = 2) -> np.ndarray:
    """Remove tiny isolated speckles/pinholes from a binary search mask with X-wrapping."""
    if radius <= 0:
        return search_bool
    pad = radius * 2 + 2
    padded = np.pad(search_bool, ((0, 0), (pad, pad)), mode='wrap')
    yy, xx = np.ogrid[-radius:radius + 1, -radius:radius + 1]
    struct = (xx * xx + yy * yy) <= (radius * radius)
    cleaned = ndimage.binary_closing(padded, structure=struct)
    cleaned = ndimage.binary_opening(cleaned, structure=struct)
    return cleaned[:, pad:-pad]


def fill_void_nearest(arr: np.ndarray, void_mask: np.ndarray) -> np.ndarray:
    """Extrapolate nearest valid RGB pixels into a boolean void mask (with X-wrapping)."""
    pad = min(128, arr.shape[1] // 8)
    arr_p = np.pad(arr, ((0, 0), (pad, pad), (0, 0)), mode='wrap')
    void_p = np.pad(void_mask, ((0, 0), (pad, pad)), mode='wrap')
    _, indices = ndimage.distance_transform_edt(void_p, return_indices=True)
    filled_p = arr_p[indices[0], indices[1]]
    return filled_p[:, pad:-pad, :]


# ---------------------------------------------------------------------------
# World-specific texture cleaning & mask generation
# ---------------------------------------------------------------------------

def clean_ceres_texture(img: Image.Image, url: str) -> Image.Image:
    """Clean Dawn HAMO polar filter chroma artifacts and tiny south-pole shadow rim."""
    if 'fictional' in url.lower():
        return img.resize((TEX_W, TEX_H), Image.Resampling.LANCZOS)

    arr = np.array(img.resize((TEX_W, TEX_H), Image.Resampling.LANCZOS), dtype=np.float32)
    h, w, _ = arr.shape

    # 1. Detect south-pole black shadow rim (connected to bottom edge) & top-edge black pixels
    dark = arr.max(axis=-1) < 18.0
    labeled, _ = ndimage.label(dark)
    edge_labels = set(np.unique(labeled[-3:, :])) | set(np.unique(labeled[:3, :]))
    edge_labels.discard(0)
    void = np.isin(labeled, list(edge_labels))
    if void.any():
        void = ndimage.binary_dilation(void, iterations=8)
        # Sample natural Ceres regolith mean & std from valid high-latitude terrain
        valid_south = (~void) & (np.arange(h)[:, None] > int(h * 0.72)) & (np.arange(h)[:, None] < int(h * 0.90))
        reg_mean = float(luma_rgb(arr[valid_south]).mean()) if valid_south.any() else 84.0
        reg_rgb = np.array([reg_mean * 1.006, reg_mean * 1.001, reg_mean * 0.990], dtype=np.float32)

        filled = fill_void_nearest(arr, void)
        filled_smooth = gaussian_wrap_x(filled, sigma=(10.0, 28.0))
        dist = ndimage.distance_transform_edt(void)
        # Relax quickly away from boundary toward uniform regolith mean so zero vertical streaks appear
        relax = np.clip(dist / 18.0, 0.0, 1.0)[..., None]
        base_polar = filled_smooth * (1.0 - relax) + reg_rgb[None, None, :] * relax

        # Add isotropic Ceres cratered-regolith grain inside the filled polar cap
        grain = periodic_fbm(h, w, [(24, 48, 1.0), (56, 112, 0.7), (128, 256, 0.45)], seed=101)
        filled_textured = np.clip(base_polar + grain[..., None] * 18.0, 24.0, 215.0)
        blend = np.clip(dist / 10.0, 0.0, 1.0)
        blend = (blend * blend * (3.0 - 2.0 * blend))[..., None]
        arr = arr * (1.0 - blend) + filled_textured * blend

    # 2. Neutralize artificial Dawn single-filter polar chroma tint:
    #    - North polar green fringe (lat > +64°)
    #    - South polar yellow fringe (lat < -44°)
    #    Mid-latitudes (including Occator white faculae and Haulani blue tint) remain untouched.
    lat = np.linspace(90.0, -90.0, h, endpoint=False, dtype=np.float32)[:, None]
    north_w = np.clip((lat - 64.0) / 10.0, 0.0, 1.0)
    south_w = np.clip((-lat - 44.0) / 12.0, 0.0, 1.0)
    polar_w = np.maximum(north_w, south_w)

    # Natural Ceres mid-latitude neutral warm-grey ratio
    luma = luma_rgb(arr)
    neutral = np.stack([luma * 1.006, luma * 1.001, luma * 0.990], axis=-1)
    # Also suppress any isolated green/yellow filter seam pixels near the polar transition
    chroma_yellow = np.clip(((arr[..., 0] + arr[..., 1]) * 0.5 - arr[..., 2] - 12.0) / 18.0, 0.0, 1.0)
    chroma_green = np.clip((arr[..., 1] - np.maximum(arr[..., 0], arr[..., 2]) - 6.0) / 12.0, 0.0, 1.0)
    desat_w = np.maximum(polar_w, np.where(np.abs(lat) > 38.0, np.maximum(chroma_yellow, chroma_green), 0.0))
    arr = arr * (1.0 - desat_w[..., None]) + neutral * desat_w[..., None]

    # 3. Gentle horizontal seam feather across ±180°
    arr = feather_longitude_seam(arr, half_width=24)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode='RGB')


def clean_io_texture(img: Image.Image) -> Image.Image:
    """Fill tiny black polar slivers on the Galileo SSI Io mosaic before clean Lanczos upscale."""
    arr = np.array(img, dtype=np.float32)
    h, w, _ = arr.shape

    dark = arr.max(axis=-1) < 20.0
    labeled, _ = ndimage.label(dark)
    polar_labels = set(np.unique(labeled[:6, :])) | set(np.unique(labeled[-6:, :]))
    polar_labels.discard(0)
    void = np.isin(labeled, list(polar_labels))
    if void.any():
        void = ndimage.binary_dilation(void, iterations=5)
        filled = fill_void_nearest(arr, void)
        filled_smooth = gaussian_wrap_x(filled, sigma=(6.0, 14.0))
        grain = periodic_fbm(h, w, [(24, 48, 1.0), (64, 128, 0.5)], seed=202)
        filled_tex = np.clip(filled_smooth + grain[..., None] * 7.0, 0.0, 255.0)
        dist_in = ndimage.distance_transform_edt(void)
        dist_out = ndimage.distance_transform_edt(~void)
        alpha = np.clip((dist_in - dist_out + 4.0) / 10.0, 0.0, 1.0)
        alpha = (alpha * alpha * (3.0 - 2.0 * alpha))[..., None]
        arr = arr * (1.0 - alpha) + filled_tex * alpha

    arr = feather_longitude_seam(arr, half_width=12)
    cleaned = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode='RGB')
    return cleaned.resize((TEX_W, TEX_H), Image.Resampling.LANCZOS)


def clean_triton_texture(img: Image.Image) -> tuple[Image.Image, np.ndarray]:
    """Seamlessly fill Triton's un-imaged Voyager 2 northern hemisphere void with
    cantaloupe-toned procedural terrain matching Triton's northern palette.

    Returns (cleaned_2048_image, void_mask_at_1024x512) so the mask generator NEVER
    marks any un-imaged northern void pixel as search region.
    """
    arr = np.array(img.resize((TEX_W, TEX_H), Image.Resampling.LANCZOS), dtype=np.float32)
    h, w, _ = arr.shape

    # Detect solid black un-imaged northern hemisphere connected to y=0
    dark = arr.max(axis=-1) < 28.0
    labeled, _ = ndimage.label(dark)
    top_labels = set(np.unique(labeled[:4, :]))
    top_labels.discard(0)
    raw_void = np.isin(labeled, list(top_labels))

    # Dilate generously to swallow the dark jagged anti-aliased fringe of Voyager's footprint
    void = ndimage.binary_dilation(raw_void, iterations=18)

    # Sample Triton's real northern cantaloupe terrain band (20..120 px south of void edge)
    dist_outside = ndimage.distance_transform_edt(~void)
    margin_band = (~void) & (dist_outside >= 18.0) & (dist_outside <= 120.0)
    if margin_band.sum() > 500:
        palette_mean = arr[margin_band].mean(axis=0)
        palette_std = arr[margin_band].std(axis=0)
    else:
        palette_mean = np.array([150.0, 146.0, 128.0], dtype=np.float32)
        palette_std = np.array([22.0, 20.0, 18.0], dtype=np.float32)

    # Extrapolate real boundary colors northward (sampled slightly inward from the clean margin),
    # then smoothly relax toward Triton's northern cantaloupe mean palette so there are zero streaks!
    nearest_rgb = fill_void_nearest(arr, void)
    nearest_smooth = gaussian_wrap_x(nearest_rgb, sigma=(22.0, 42.0))

    dist_inside = ndimage.distance_transform_edt(void)
    relax = np.clip(dist_inside / 130.0, 0.0, 1.0)[..., None]
    # Subtle latitude dimming toward the winter north pole
    lat = np.linspace(90.0, -90.0, h, endpoint=False, dtype=np.float32)[:, None]
    polar_shade = 1.0 - 0.08 * np.clip((lat - 45.0) / 45.0, 0.0, 1.0)
    base_fill = (nearest_smooth * (1.0 - relax) + palette_mean[None, None, :] * relax) * polar_shade[..., None]

    # Cantaloupe-style periodic multi-octave fBm + dimple ridges matching real Triton grain
    broad = periodic_fbm(h, w, [(8, 16, 1.0), (16, 32, 0.65), (32, 64, 0.45)], seed=303)
    dimple = periodic_fbm(h, w, [(64, 128, 1.0), (128, 256, 0.65), (256, 512, 0.35)], seed=304)
    # Ridge-like cantaloupe relief: 1 - |dimple|
    cantaloupe = 0.65 * broad + 0.35 * (0.5 - np.abs(dimple)) * 2.0
    # Slight warm/olive/taupe color variation matching Triton's cantaloupe terrain
    color_var = periodic_fbm(h, w, [(10, 20, 1.0), (24, 48, 0.5)], seed=305)
    amp = np.clip(palette_std * 0.65, 10.0, 24.0)
    synth = base_fill.copy()
    synth[..., 0] += cantaloupe * amp[0] + color_var * 7.0
    synth[..., 1] += cantaloupe * amp[1] + color_var * 4.0
    synth[..., 2] += cantaloupe * amp[2] - color_var * 5.0
    synth = np.clip(synth, 25.0, 235.0)

    # Smooth wide feather strictly outside the dilated void edge (so zero dark fringe bleeds through)
    # Inside void (dist_inside > 0): 100% synth; 0..42 px outside void: smoothstep from 1 -> 0
    alpha = np.where(void, 1.0, np.clip(1.0 - dist_outside / 42.0, 0.0, 1.0))
    alpha = alpha * alpha * (3.0 - 2.0 * alpha)
    combined = arr * (1.0 - alpha[..., None]) + synth * alpha[..., None]

    # Feather the ±180° longitude seam (Voyager 2 mosaic strip boundary)
    combined = feather_longitude_seam(combined, half_width=32)

    cleaned_img = Image.fromarray(np.clip(combined, 0, 255).astype(np.uint8), mode='RGB')

    # Downsample expanded void mask to 1024x512 (expanded slightly so edge feather never becomes ocean)
    void_safe = ndimage.binary_dilation(void, iterations=12)
    void_mask_small = np.array(
        Image.fromarray((void_safe.astype(np.uint8) * 255), mode='L').resize(
            (MASK_W, MASK_H), Image.Resampling.NEAREST
        )
    ) > 127
    return cleaned_img, void_mask_small


def clean_enceladus_texture(img: Image.Image) -> Image.Image:
    """Fix 1px dark left border & feather ±180° seam on the Cassini PIA18435 mosaic."""
    arr = np.array(img, dtype=np.float32)
    # Replace 1px dark left/right artifact border if present
    if arr[:, 0].mean() < arr[:, 1].mean() - 15.0:
        arr[:, 0] = arr[:, 1]
    if arr[:, -1].mean() < arr[:, -2].mean() - 15.0:
        arr[:, -1] = arr[:, -2]

    resized = np.array(
        Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode='RGB').resize(
            (TEX_W, TEX_H), Image.Resampling.LANCZOS
        ),
        dtype=np.float32,
    )
    feathered = feather_longitude_seam(resized, half_width=24)
    return Image.fromarray(np.clip(feathered, 0, 255).astype(np.uint8), mode='RGB')


def generate_mask_for_world(
    world_id: str,
    tex_img: Image.Image,
    triton_void: np.ndarray | None = None,
) -> Image.Image:
    """Generate a clean, contiguous 1024x512 binary mask ('L', {0, 255}) where
    0 (BLACK) = search region and 255 (WHITE) = boundary.
    """
    small_rgb = np.array(tex_img.resize((MASK_W, MASK_H), Image.Resampling.LANCZOS), dtype=np.float32)
    luma = luma_rgb(small_rgb)
    h, w = luma.shape

    if world_id in ('jupiter', 'saturn', 'uranus', 'neptune'):
        # Darker cyclonic belts (luma < 38th percentile after smooth Gaussian blur) = BLACK search (~35-42%)
        sigma = 6.0 if world_id == 'uranus' else 4.0
        smooth = gaussian_wrap_x(luma, sigma=sigma)
        thr = float(np.percentile(smooth, 38.0))
        search = smooth < thr
        search = periodic_morph_clean(search, radius=2)

    elif world_id == 'ganymede':
        # Bright grooved icy sulci (luma > 48th percentile after Gaussian blur radius=4) = BLACK search (~48-56%)
        # Dark ancient Galileo/Marius Regio = WHITE boundary
        smooth = gaussian_wrap_x(luma, sigma=4.0)
        thr = float(np.percentile(smooth, 48.0))
        search = smooth > thr
        search = periodic_morph_clean(search, radius=2)

    elif world_id == 'callisto':
        # Dark ancient cratered plains (luma < 35th percentile after Gaussian blur) = BLACK search (~32-38%)
        # Bright icy impact basins/rays = WHITE boundary
        smooth = gaussian_wrap_x(luma, sigma=5.0)
        thr = float(np.percentile(smooth, 35.0))
        search = smooth < thr
        search = periodic_morph_clean(search, radius=2)

    elif world_id == 'ceres':
        # Darker smooth crater plains (luma < 32nd percentile after smooth Gaussian blur) = BLACK search (~30-35%)
        # Bright highlands & Occator faculae = WHITE boundary.
        # Partially detrend Dawn's polar low-sun illumination falloff so equatorial dark smooth plains
        # (Kerwan, Urvara, Yalode) are captured alongside polar basins instead of only polar shadows.
        smooth = gaussian_wrap_x(luma, sigma=7.5)
        row_mean = ndimage.gaussian_filter1d(smooth.mean(axis=1), sigma=18.0, mode='nearest')[:, None]
        detrended = smooth - 0.80 * (row_mean - float(smooth.mean()))
        thr = float(np.percentile(detrended, 32.5))
        search = detrended < thr
        search = periodic_morph_clean(search, radius=3)

    elif world_id == 'io':
        # Bright yellow/ochre sulfur plains = BLACK search (~55-65%)
        # Dark volcanic paterae, calderas & dark reddish pyroclastic constructs (e.g. Pele) = WHITE boundary
        sm_rgb = gaussian_wrap_x(small_rgb, sigma=3.5)
        sm_luma = luma_rgb(sm_rgb)
        # Penalize strong reddish pyroclastic deposits (high R-G & R-B, like Pele's dark red plume ring)
        red_pyro = np.maximum(0.0, (sm_rgb[..., 0] - sm_rgb[..., 1]) - 22.0)
        sulfur_plain_index = sm_luma - 1.15 * red_pyro
        thr = float(np.percentile(sulfur_plain_index, 39.0))
        search = sulfur_plain_index >= thr
        search = periodic_morph_clean(search, radius=2)

    elif world_id == 'triton':
        # Smooth cryovolcanic darker icy plains = BLACK search (~25-35% of globe)
        # Bright south polar frost cap, rough cantaloupe terrain, AND un-imaged northern void = WHITE boundary!
        valid = ~(triton_void if triton_void is not None else np.zeros((h, w), dtype=bool))
        # Smooth luma within valid region using normalized convolution so filled northern void never bleeds
        valid_f = valid.astype(np.float32)
        num = gaussian_wrap_x(luma * valid_f, sigma=5.0)
        den = gaussian_wrap_x(valid_f, sigma=5.0)
        smooth_valid = np.where(den > 1e-4, num / np.maximum(den, 1e-4), 255.0)

        # Target ~30% of the WHOLE globe inside the real imaged Voyager 2 footprint
        valid_frac = float(valid.mean())
        target_global_frac = 0.30
        pct_in_valid = min(65.0, max(35.0, (target_global_frac / max(0.25, valid_frac)) * 100.0))
        thr = float(np.percentile(smooth_valid[valid], pct_in_valid))
        search = valid & (smooth_valid < thr)
        search = periodic_morph_clean(search, radius=2)
        # Hard-enforce: NEVER allow any un-imaged northern void pixel to be search region
        search = search & valid

    elif world_id == 'enceladus':
        # Real Cassini south-polar blue-tinted tiger stripes (Damascus, Baghdad, Cairo, Alexandria sulci)
        # in lat < -55°: combine real blue/cyan excess (B-R and G-R) smoothed lightly so fissures
        # align pixel-for-pixel with the real Cassini mosaic and survive 480px max-pooling (~7-9% global).
        lat = np.linspace(90.0, -90.0, h, endpoint=False, dtype=np.float32)[:, None] - 90.0 / h
        south_cap = lat < -55.0

        b_minus_r = small_rgb[..., 2] - small_rgb[..., 0]
        g_minus_r = small_rgb[..., 1] - small_rgb[..., 0]
        cyan_excess = 0.55 * b_minus_r + 0.45 * g_minus_r
        cyan_smooth = gaussian_wrap_x(cyan_excess, sigma=2.2)

        # Select the strongest blue-teal south-polar sulci (~40% of the lat<-55° cap => ~7.8% global)
        cap_vals = cyan_smooth[south_cap[:, 0], :]
        thr = max(6.5, float(np.percentile(cap_vals, 58.0)))
        search = south_cap & (cyan_smooth >= thr)
        # Dilate slightly (1px) then clean so thin tiger-stripe ribbons survive worker max-pooling
        search = periodic_morph_clean(search, radius=1)
        search = search & south_cap

    else:
        raise ValueError(f'Unsupported world_id: {world_id}')

    mask_arr = np.where(search, 0, 255).astype(np.uint8)
    return Image.fromarray(mask_arr, mode='L')


# ---------------------------------------------------------------------------
# Verification metrics
# ---------------------------------------------------------------------------

def measure_pair(tex_path: Path, mask_path: Path) -> dict[str, object]:
    tex = Image.open(tex_path).convert('RGB')
    msk = Image.open(mask_path)
    tex_arr = np.array(tex, dtype=np.float32)
    msk_arr = np.array(msk)
    uniq = set(np.unique(msk_arr).tolist())

    seam_t = float(np.abs(tex_arr[:, 0] - tex_arr[:, -1]).mean())
    seam_m = float((msk_arr[:, 0] != msk_arr[:, -1]).mean() * 100.0)
    search_pct = float((msk_arr == 0).mean() * 100.0)

    return {
        'tex_size': f'{tex.size[0]}x{tex.size[1]}',
        'tex_kb': tex_path.stat().st_size / 1024.0,
        'mask_size': f'{msk.size[0]}x{msk.size[1]}',
        'mask_mode': msk.mode,
        'mask_kb': mask_path.stat().st_size / 1024.0,
        'binary_ok': uniq <= {0, 255} and len(uniq) == 2 and msk.mode == 'L',
        'search_pct': search_pct,
        'seam_t': seam_t,
        'seam_m': seam_m,
    }


def process_world(spec: WorldSpec, fetcher: PoliteFetcher, force: bool = False) -> dict[str, object]:
    tex_path = TEX_DIR / f'{spec.world_id}.jpg'
    mask_path = TEX_DIR / f'{spec.world_id}_mask.png'

    if not force and tex_path.exists() and mask_path.exists():
        print(f'  [skip ] {spec.world_id} (already exists; pass --force to rebuild)')
        return measure_pair(tex_path, mask_path)

    print(f'  [fetch] {spec.world_id}: {spec.description}')
    raw_img, used_url = fetcher.fetch_image(spec.world_id, spec.urls)
    print(f'          source={used_url} ({raw_img.size[0]}x{raw_img.size[1]})')

    triton_void: np.ndarray | None = None
    if spec.world_id == 'ceres':
        tex_img = clean_ceres_texture(raw_img, used_url)
    elif spec.world_id == 'io':
        tex_img = clean_io_texture(raw_img)
    elif spec.world_id == 'triton':
        tex_img, triton_void = clean_triton_texture(raw_img)
    elif spec.world_id == 'enceladus':
        tex_img = clean_enceladus_texture(raw_img)
    else:
        tex_img = raw_img.resize((TEX_W, TEX_H), Image.Resampling.LANCZOS)

    mask_img = generate_mask_for_world(spec.world_id, tex_img, triton_void=triton_void)

    TEX_DIR.mkdir(parents=True, exist_ok=True)
    tex_img.save(tex_path, format='JPEG', quality=86, optimize=True, progressive=True)
    mask_img.save(mask_path, format='PNG', optimize=True)

    stats = measure_pair(tex_path, mask_path)
    print(
        f'          saved {tex_path.name} ({stats["tex_size"]}, {stats["tex_kb"]:.0f} KB, seam_t={stats["seam_t"]:.2f}) + '
        f'{mask_path.name} ({stats["mask_size"]}, {stats["mask_kb"]:.1f} KB, '
        f'search={stats["search_pct"]:.1f}%, seam_m={stats["seam_m"]:.2f}%, binary={stats["binary_ok"]})'
    )
    return stats


def main() -> None:
    parser = argparse.ArgumentParser(description='Fetch real planetary mosaics and build masks for 10 worlds.')
    parser.add_argument('--planet', default=None, help='Process only a single world ID')
    parser.add_argument('--force', action='store_true', help='Overwrite existing textures and masks')
    parser.add_argument('--cache-dir', type=Path, default=None, help='Optional cache dir for raw downloads')
    args = parser.parse_args()

    targets = CATALOG
    if args.planet:
        targets = [s for s in CATALOG if s.world_id == args.planet]
        if not targets:
            valid_ids = ', '.join(s.world_id for s in CATALOG)
            sys.exit(f'Unknown planet "{args.planet}". Valid IDs: {valid_ids}')

    fetcher = PoliteFetcher(cache_dir=args.cache_dir)

    print(f'Destination: {TEX_DIR}\n')
    rows: list[tuple[str, dict[str, object]]] = []
    for spec in targets:
        stats = process_world(spec, fetcher, force=args.force)
        rows.append((spec.world_id, stats))

    print('\n=== Verification Summary ===')
    print(
        f'{"World":10s} {"Texture":10s} {"JPG KB":>7s} {"Mask":9s} {"PNG KB":>7s} '
        f'{"Search%":>8s} {"seam_t":>7s} {"seam_m%":>8s} {"Bin":>5s}'
    )
    print('-' * 80)
    all_ok = True
    for wid, st in rows:
        ok = (
            st['tex_size'] == f'{TEX_W}x{TEX_H}'
            and st['mask_size'] == f'{MASK_W}x{MASK_H}'
            and bool(st['binary_ok'])
        )
        all_ok = all_ok and ok
        print(
            f'{wid:10s} {st["tex_size"]:10s} {st["tex_kb"]:7.1f} {st["mask_size"]:9s} '
            f'{st["mask_kb"]:7.1f} {st["search_pct"]:7.1f}% {st["seam_t"]:7.2f} '
            f'{st["seam_m"]:7.2f}% {"OK" if ok else "FAIL":>5s}'
        )

    if not all_ok:
        sys.exit(1)


if __name__ == '__main__':
    main()

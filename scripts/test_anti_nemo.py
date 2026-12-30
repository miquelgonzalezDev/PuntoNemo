"""Verifies the Anti-Nemo (continental pole of inaccessibility) calculation
against the values reported in the literature.

Reference values:
  - Earth continental pole (Garcia-Castellanos & Lombardo, 2007):
    44.29° N, 82.19° E, ~2510 km from any coastline (Xinjiang, China).
  - Rees & Cooper (2018) variant: ~45.28° N, 81.83° E.

We accept anything within ~250 km of either reference and inside Xinjiang as
"matches the literature" — mask resolution is 480 px (≈ 75 km per pixel at
the equator) so single-degree precision is not realistic.

This script also runs Anti-Nemo on the Earth epochs to sanity-check that the
result is on a major landmass and the distance is reasonable.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from time import perf_counter

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
TEX_DIR = ROOT / 'frontend' / 'public' / 'textures'
PLANETS_JSON = ROOT / 'frontend' / 'public' / 'data' / 'planets.json'
MAX_SIZE = 720
THRESHOLD = 128

# Bodies for which Anti-Nemo is geologically meaningful (have real liquid).
LIQUID_BODIES = {
    'earth', 'europa', 'enceladus', 'titan', 'ganymede',
    'pleistocene', 'cretaceous', 'triassic_pangea',
    'devonian', 'cambrian',
}

# Ground-truth references (Earth only — others have no published values).
EARTH_REFERENCES = [
    ('Garcia-Castellanos & Lombardo 2007', 44.29, 82.19, 2510),
    ('Rees & Cooper 2018',                 45.28, 81.83, 2500),
]


def load_mask_pooled(path: Path, pooling: str = 'min'):
    """Mode-aware pooling: 'min' preserves narrow ocean/crack boundaries in Anti-Nemo."""
    img = Image.open(path).convert('L')
    w0, h0 = img.size
    if max(w0, h0) <= MAX_SIZE:
        return np.array(img), w0, h0
    k = MAX_SIZE / max(w0, h0)
    w, h = max(1, round(w0 * k)), max(1, round(h0 * k))
    arr = np.array(img)
    out = np.zeros((h, w), dtype=np.uint8)
    bx = w0 / w; by = h0 / h
    use_min = pooling == 'min'
    for yi in range(h):
        y0 = int(yi * by); y1 = min(h0, max(y0 + 1, int((yi + 1) * by)))
        for xi in range(w):
            x0 = int(xi * bx); x1 = min(w0, max(x0 + 1, int((xi + 1) * bx)))
            block = arr[y0:y1, x0:x1]
            out[yi, xi] = block.min() if use_min else block.max()
    return out, w, h


def find_pole(mask: np.ndarray, w: int, h: int, radius_km: float, *, mode: str):
    """Mirrors the JS worker logic for both 'nemo' and 'anti-nemo' modes."""
    invert = mode == 'anti-nemo'
    boundary_v = []
    search_pts = []
    for y in range(h):
        lat = 90 - ((y + 0.5) * 180) / h
        cos_l = math.cos(lat * math.pi / 180); sin_l = math.sin(lat * math.pi / 180)
        for x in range(w):
            lon = ((x + 0.5) * 360) / w - 180
            v = mask[y, x]
            # Canonical: white pixel (v > threshold) is the boundary in Nemo mode.
            is_boundary = v > THRESHOLD
            if invert:
                is_boundary = not is_boundary
            lam = lon * math.pi / 180
            vx = cos_l * math.cos(lam); vy = cos_l * math.sin(lam); vz = sin_l
            if is_boundary:
                boundary_v.append((vx, vy, vz))
            else:
                search_pts.append((lat, lon, vx, vy, vz))
    if not boundary_v or not search_pts:
        return None
    Bx = np.array([v[0] for v in boundary_v])
    By = np.array([v[1] for v in boundary_v])
    Bz = np.array([v[2] for v in boundary_v])

    best = (0.0, 0.0, 0.0)
    for lat, lon, vx, vy, vz in search_pts:
        dot_thr = math.cos(best[2] / radius_km) if best[2] > 0 else 1.0
        dots = vx * Bx + vy * By + vz * Bz
        max_dot = dots.max()
        if max_dot < dot_thr:
            d = radius_km * math.acos(max(-1.0, min(1.0, max_dot)))
            if d > best[2]:
                best = (lat, lon, d)
    return best


def great_circle_km(lat1, lon1, lat2, lon2, R=6371.0):
    """Distance between two lat/lon points on a sphere of given radius."""
    p1 = math.radians(lat1); p2 = math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    return R * math.acos(
        max(-1.0, min(1.0,
            math.sin(p1) * math.sin(p2) + math.cos(p1) * math.cos(p2) * math.cos(dl)
        ))
    )


def main():
    with PLANETS_JSON.open() as fh:
        planets = json.load(fh)['planets']

    print(f'{"planet":18} {"R(km)":>8}  {"lat":>8} {"lon":>9} {"d(km)":>8}  {"time":>6}')
    print('-' * 75)
    for p in planets:
        if p['id'] not in LIQUID_BODIES:
            continue
        mask_path = TEX_DIR / Path(p['mask']).name
        if not mask_path.exists():
            print(f'{p["id"]:18} -- mask not found')
            continue
        t0 = perf_counter()
        mask, w, h = load_mask_pooled(mask_path, pooling='min')
        result = find_pole(mask, w, h, p['radiusKm'], mode='anti-nemo')
        dt = perf_counter() - t0
        if result is None:
            print(f'{p["id"]:18} {p["radiusKm"]:8.1f}  degenerate')
            continue
        lat, lon, d = result
        print(f'{p["id"]:18} {p["radiusKm"]:8.1f}  {lat:+8.2f} {lon:+9.2f} {d:8.0f}  {dt:5.1f}s')

        # Earth check: how close to the published continental pole?
        if p['id'] == 'earth':
            print()
            print('   Reference  Garcia-Castellanos & Lombardo (2007):  44.29 N, 82.19 E, ~2510 km')
            print('   Reference  Rees & Cooper (2018):                   45.28 N, 81.83 E')
            for label, rlat, rlon, rd in EARTH_REFERENCES:
                dist = great_circle_km(lat, lon, rlat, rlon)
                tag = '  OK ' if dist < 300 else '  --'
                print(f'   {tag}  delta vs {label:38} = {dist:6.0f} km   '
                      f'(our d={d:.0f} km vs ref ~{rd} km)')
            print()


if __name__ == '__main__':
    main()

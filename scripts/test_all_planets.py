"""Runs the worker algorithm locally against EVERY planet's mask to verify
the max-pooling fix carries over from Earth.

For each planet:
  - Loads its mask PNG
  - Max-pool downsamples to ~480
  - Runs the same coarse-then-refine algorithm
  - Reports lat/lon/distance + sanity check

A reasonable result is: not on a 'land' pixel, distance > 0 but < pi*R.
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
PLANETS_JSON = ROOT / 'backend' / 'app' / 'data' / 'planets.json'
MAX_SIZE = 480
THRESHOLD = 128


def load_mask_maxpool(path: Path):
    img = Image.open(path).convert('L')
    w0, h0 = img.size
    k = MAX_SIZE / max(w0, h0)
    w, h = max(1, int(w0 * k)), max(1, int(h0 * k))
    if w == w0 and h == h0:
        return np.array(img), w, h
    arr = np.array(img)
    out = np.zeros((h, w), dtype=np.uint8)
    bx = w0 / w; by = h0 / h
    for yi in range(h):
        y0 = int(yi * by); y1 = max(y0 + 1, int((yi + 1) * by))
        for xi in range(w):
            x0 = int(xi * bx); x1 = max(x0 + 1, int((xi + 1) * bx))
            out[yi, xi] = arr[y0:y1, x0:x1].max()
    return out, w, h


def find_nemo(mask: np.ndarray, w: int, h: int, radius_km: float):
    land_v = []
    ocean = []
    for y in range(h):
        lat = 90 - ((y + 0.5) * 180) / h
        cos_l = math.cos(lat * math.pi / 180); sin_l = math.sin(lat * math.pi / 180)
        for x in range(w):
            lon = ((x + 0.5) * 360) / w - 180
            v = mask[y, x]
            is_land = v > THRESHOLD
            lam = lon * math.pi / 180
            vx = cos_l * math.cos(lam); vy = cos_l * math.sin(lam); vz = sin_l
            if is_land:
                land_v.append((vx, vy, vz))
            else:
                ocean.append((lat, lon, vx, vy, vz))
    if not land_v or not ocean:
        return None
    Lx = np.array([v[0] for v in land_v])
    Ly = np.array([v[1] for v in land_v])
    Lz = np.array([v[2] for v in land_v])

    best = (0.0, 0.0, 0.0)
    for lat, lon, vx, vy, vz in ocean:
        dot_thr = math.cos(best[2] / radius_km) if best[2] > 0 else 1.0
        # vectorized dot
        dots = vx * Lx + vy * Ly + vz * Lz
        max_dot = dots.max()
        if max_dot < dot_thr:
            d = radius_km * math.acos(max(-1.0, min(1.0, max_dot)))
            if d > best[2]:
                best = (lat, lon, d)
    return best


def main() -> None:
    with PLANETS_JSON.open() as fh:
        planets = json.load(fh)['planets']

    print(f'{"planet":12} {"R(km)":>8}  {"land%":>6}  {"lat":>8} {"lon":>9} {"d(km)":>8}  {"time":>6}')
    print('-' * 78)
    for p in planets:
        mask_path = TEX_DIR / Path(p['mask']).name
        if not mask_path.exists():
            print(f'{p["id"]:12} -- mask {mask_path.name} no existe')
            continue
        t0 = perf_counter()
        mask, w, h = load_mask_maxpool(mask_path)
        land_pct = (mask > THRESHOLD).mean() * 100
        result = find_nemo(mask, w, h, p['radiusKm'])
        dt = perf_counter() - t0
        if result is None:
            print(f'{p["id"]:12} {p["radiusKm"]:8.1f}  {land_pct:5.1f}%  -- degenerate (all land or all ocean)')
        else:
            lat, lon, d = result
            print(f'{p["id"]:12} {p["radiusKm"]:8.1f}  {land_pct:5.1f}%  {lat:+8.2f} {lon:+9.2f} {d:8.0f}  {dt:5.1f}s')


if __name__ == '__main__':
    main()

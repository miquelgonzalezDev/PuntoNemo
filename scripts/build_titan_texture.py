"""Generates a clean procedural texture for Titan that matches the mask.

We can't find a public cylindrical Titan map without overlaid labels (lat/lon
grids, place names), so we synthesise one:

  - Base color: orange/tan (atmospheric haze)
  - Latitudinal gradient: cooler/darker toward poles
  - Multi-octave value noise: surface variation (dunes, plains)
  - Lake painting: the same 12 lakes used in build_titan_mask.py are drawn
    in dark blue/black so visual matches the algorithm's expected obstacles.

Outputs frontend/public/textures/titan.jpg (overwrites whatever was there).
"""
from __future__ import annotations

import math
import random
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
DEST = ROOT / 'frontend' / 'public' / 'textures' / 'titan.jpg'
WIDTH, HEIGHT = 2048, 1024
TITAN_RADIUS_KM = 2574.7

# Misma lista que build_titan_mask.py
LAKES = [
    ('Kraken Mare',  68.0,  -50.0, 400_000),
    ('Ligeia Mare',  79.0, -112.0, 126_000),
    ('Punga Mare',   85.0,  -21.0,  61_000),
    ('Bolsena Lacus', 75.8, -10.3,   3_400),
    ('Mackay Lacus',  78.3, -97.5,   3_700),
    ('Sotonera Lacus', 77.0, -23.0,  1_400),
    ('Cardiel Lacus', 70.0, -208.5,  2_000),
    ('Hammar Lacus',  49.0, -129.0,  2_300),
    ('Junin Lacus',   66.9, -126.7,  1_350),
    ('Albano Lacus',  65.9, -127.0,    800),
    ('Towada Lacus',  72.0, -82.0,   3_200),
    ('Ontario Lacus',-72.0, -180.0, 16_000),
]


def km2_to_deg_radius(area_km2: float) -> float:
    r_rad = math.sqrt(area_km2 / math.pi) / TITAN_RADIUS_KM
    return math.degrees(r_rad)


def value_noise(w: int, h: int, scale: int, seed: int) -> Image.Image:
    """Cheap value noise: random coarse grid + blur + upsample."""
    rng = random.Random(seed)
    gw, gh = max(2, w // scale), max(2, h // scale)
    img = Image.new('L', (gw, gh))
    px = img.load()
    for y in range(gh):
        for x in range(gw):
            px[x, y] = rng.randint(0, 255)
    img = img.resize((w, h), Image.BICUBIC)
    return img.filter(ImageFilter.GaussianBlur(radius=scale * 0.8))


def main() -> None:
    # 1) Latitudinal gradient: warmer at equator, cooler at poles
    base = Image.new('RGB', (WIDTH, HEIGHT))
    bpx = base.load()
    for y in range(HEIGHT):
        lat_norm = abs((y - HEIGHT / 2) / (HEIGHT / 2))   # 0 ecuador, 1 polo
        # Titán: tonos ámbar/dorado, ligeramente más oscuros y rojizos en
        # los polos (donde hay nubes y bruma más espesa).
        r = int(220 - 60 * lat_norm)
        g = int(170 - 70 * lat_norm)
        b = int(105 - 50 * lat_norm)
        for x in range(WIDTH):
            bpx[x, y] = (r, g, b)

    # 2) Multi-octave noise para variar la superficie
    noise = Image.new('L', (WIDTH, HEIGHT), 128)
    for i, (scale, weight) in enumerate([(96, 0.5), (32, 0.3), (12, 0.2)]):
        n = value_noise(WIDTH, HEIGHT, scale, seed=42 + i)
        noise = Image.blend(noise, n, weight)

    # 3) Aplicar ruido como modulación de luminosidad
    npx = noise.load()
    for y in range(HEIGHT):
        for x in range(WIDTH):
            r, g, b = bpx[x, y]
            k = (npx[x, y] - 128) / 255.0   # -0.5..+0.5
            r = max(0, min(255, int(r * (1 + 0.25 * k))))
            g = max(0, min(255, int(g * (1 + 0.25 * k))))
            b = max(0, min(255, int(b * (1 + 0.25 * k))))
            bpx[x, y] = (r, g, b)

    # 4) Lagos (mismas posiciones que la máscara)
    draw = ImageDraw.Draw(base)
    for name, lat, lon, area in LAKES:
        r_deg = km2_to_deg_radius(area)
        cos_lat = max(0.15, math.cos(math.radians(lat)))
        ry = r_deg * HEIGHT / 180.0
        rx = (r_deg / cos_lat) * WIDTH / 360.0
        cx = (lon + 180.0) * WIDTH / 360.0
        cy = (90.0 - lat) * HEIGHT / 180.0
        # Color: azul oscuro casi negro (metano líquido)
        for shift in (-WIDTH, 0, WIDTH):
            draw.ellipse((cx + shift - rx, cy - ry, cx + shift + rx, cy + ry),
                         fill=(18, 22, 40))

    base = base.filter(ImageFilter.GaussianBlur(radius=0.6))
    DEST.parent.mkdir(parents=True, exist_ok=True)
    base.save(DEST, quality=90, optimize=True)
    print(f'  -> {DEST.relative_to(ROOT)}  ({DEST.stat().st_size/1024:.0f} KB)')


if __name__ == '__main__':
    main()

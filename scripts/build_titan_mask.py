"""Genera frontend/public/textures/titan_mask.png sintética.

Los lagos de Titán están concentrados en el polo norte (mares de Kraken,
Ligeia, Punga + decenas de lagos pequeños) y un único lago grande al sur
(Ontario Lacus). Dibujo cada uno como un círculo en la proyección
equirectangular con su radio aproximado en grados.

Convención (mismo que Tierra): BLANCO = tierra, NEGRO = lago.
"""
from __future__ import annotations

import math
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
DEST = ROOT / 'frontend' / 'public' / 'textures' / 'titan_mask.png'
WIDTH, HEIGHT = 2048, 1024
TITAN_RADIUS_KM = 2574.7


def km2_to_deg_radius(area_km2: float) -> float:
    """Radio en grados (en superficie esférica) para un círculo de `area`."""
    # Área en esfera unidad = 2π(1-cos(θ)) ≈ π θ² para θ pequeño
    # Igualando π R² ≈ area → R(rad) = sqrt(area / π) / TITAN_R
    r_rad = math.sqrt(area_km2 / math.pi) / TITAN_RADIUS_KM
    return math.degrees(r_rad)


# Lagos y mares principales de Titán (lat°, lon°, área km²)
LAKES = [
    # Polo norte - mares grandes
    ('Kraken Mare',  68.0, -50.0, 400_000),
    ('Ligeia Mare',  79.0, -112.0, 126_000),
    ('Punga Mare',   85.0, -21.0,  61_000),
    # Polo norte - lacus medianos
    ('Bolsena Lacus',    75.8, -10.3,  3_400),
    ('Mackay Lacus',     78.3, -97.5,  3_700),
    ('Sotonera Lacus',   77.0, -23.0,  1_400),
    ('Cardiel Lacus',    70.0, -208.5, 2_000),
    ('Hammar Lacus',     49.0, -129.0, 2_300),
    ('Junin Lacus',      66.9, -126.7, 1_350),
    ('Albano Lacus',     65.9, -127.0, 800),
    ('Towada Lacus',     72.0, -82.0,  3_200),
    # Lago pequeño en hemisferio sur
    ('Ontario Lacus',   -72.0, -180.0, 16_000),
]


def draw_lake(draw: ImageDraw.ImageDraw, lat: float, lon: float, area_km2: float) -> None:
    r_deg = km2_to_deg_radius(area_km2)
    # Lo dibujamos como un círculo lat/lon (elipse en proyección equirectangular).
    # Eje y = r_deg (en grados de lat). Eje x = r_deg / cos(lat) (corrección).
    cos_lat = max(0.15, math.cos(math.radians(lat)))
    ry_px = r_deg * HEIGHT / 180.0
    rx_px = (r_deg / cos_lat) * WIDTH / 360.0
    cx = (lon + 180.0) * WIDTH / 360.0
    cy = (90.0 - lat) * HEIGHT / 180.0
    bbox = (cx - rx_px, cy - ry_px, cx + rx_px, cy + ry_px)
    draw.ellipse(bbox, fill=0)
    # Spillover horizontal (longitud)
    if cx - rx_px < 0:
        b2 = (cx + WIDTH - rx_px, cy - ry_px, cx + WIDTH + rx_px, cy + ry_px)
        draw.ellipse(b2, fill=0)
    if cx + rx_px > WIDTH:
        b2 = (cx - WIDTH - rx_px, cy - ry_px, cx - WIDTH + rx_px, cy + ry_px)
        draw.ellipse(b2, fill=0)


def main() -> None:
    mask = Image.new('L', (WIDTH, HEIGHT), 255)   # todo tierra por defecto
    draw = ImageDraw.Draw(mask)
    for name, lat, lon, area in LAKES:
        draw_lake(draw, lat, lon, area)
        print(f'  {name:18s} lat={lat:+6.2f} lon={lon:+7.2f}  área={area:>7} km²')

    # Histograma
    h = mask.histogram()
    print(f'  Pixeles negros (lago): {h[0]:,}  ({h[0]/(WIDTH*HEIGHT):.2%})')
    print(f'  Pixeles blancos (tierra): {h[255]:,}  ({h[255]/(WIDTH*HEIGHT):.2%})')

    mask.save(DEST, optimize=True)
    print(f'  -> {DEST.relative_to(ROOT)}')


if __name__ == '__main__':
    main()

"""Genera enceladus.jpg + enceladus_mask.png sintéticos.

Encélado (luna de Saturno) tiene un océano global subsuperficial que
escapa en géiseres a través de las cuatro "tiger stripes" del polo sur
(Damascus, Baghdad, Cairo y Alexandria Sulci). Igual que en Europa
tratamos las lineae como el equivalente del océano, aquí la región de
búsqueda son las propias fisuras activas.

El mapa es SINTÉTICO (como el de Titán): la geometría de las stripes es
real —cuatro fracturas subparalelas de ~130 km separadas ~35 km,
centradas cerca del polo sur y orientadas ~45° respecto a los
meridianos— pero la textura es procedural, no un mosaico de Cassini.

Convención (misma que el resto del proyecto):
  BLANCO = frontera (hielo)  ·  NEGRO = región de búsqueda (fisuras)

Salidas:
  frontend/public/textures/enceladus.jpg       (2048×1024, textura visual)
  frontend/public/textures/enceladus_mask.png  (1024×512, máscara B/N)
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
TEX_DEST  = ROOT / 'frontend' / 'public' / 'textures' / 'enceladus.jpg'
MASK_DEST = ROOT / 'frontend' / 'public' / 'textures' / 'enceladus_mask.png'

TEX_W, TEX_H   = 2048, 1024
MASK_W, MASK_H = 1024, 512

RNG = np.random.default_rng(2517)   # determinista

# ---------------------------------------------------------------------------
# Tiger stripes en coordenadas estereográficas polares (grados desde el polo
# sur). Cuatro segmentos subparalelos a 45°, separados ~8° (~35 km),
# de ~30° de largo (~130 km). Ligeramente descentrados del polo, como las
# reales (el sistema está desplazado hacia ~launcher lon 210°E).
# ---------------------------------------------------------------------------
STRIPE_ANGLE_DEG = 45.0          # orientación del sistema
STRIPE_OFFSETS   = [-12.0, -4.0, 4.0, 12.0]   # separación perpendicular (°)
STRIPE_HALF_LEN  = 15.0          # media longitud (°)
STRIPE_CENTER_X  = 2.0           # descentrado del sistema respecto al polo (°)
STRIPE_CENTER_Y  = -3.0

# Anchuras (en grados sobre la esfera). La máscara es más ancha que la
# textura a propósito: el max-pooling del canal R al reducir a 480 px
# ENCOGE los rasgos negros, así que dibujamos la fisura con margen para
# que sobreviva al downsampling.
TEX_STRIPE_SIGMA  = 0.55
MASK_STRIPE_WIDTH = 1.6


def stripe_distance_field(lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    """Distancia (en grados) de cada píxel a la stripe más cercana.

    Proyección estereográfica simple alrededor del polo sur: rho = 90+lat
    (colatitud sur), theta = lon. Solo tiene sentido cerca del polo, que
    es donde viven las stripes.
    """
    rho = 90.0 + lat                       # 0 en el polo sur
    theta = np.radians(lon)
    x = rho * np.cos(theta) - STRIPE_CENTER_X
    y = rho * np.sin(theta) - STRIPE_CENTER_Y

    # Rotamos el sistema para que las stripes queden paralelas al eje X
    a = math.radians(STRIPE_ANGLE_DEG)
    xr =  x * math.cos(a) + y * math.sin(a)
    yr = -x * math.sin(a) + y * math.cos(a)

    dist = np.full(lat.shape, 1e9, dtype=np.float64)
    for off in STRIPE_OFFSETS:
        # Segmento: |xr| <= HALF_LEN sobre la línea yr = off
        dx = np.maximum(0.0, np.abs(xr) - STRIPE_HALF_LEN)
        dy = yr - off
        dist = np.minimum(dist, np.hypot(dx, dy))
    return dist


def value_noise(w: int, h: int, cells: int, rng) -> np.ndarray:
    """Ruido de valor bilineal que envuelve en X (costura en ±180°)."""
    grid = rng.random((cells, cells))
    ys = np.linspace(0, cells, h, endpoint=False)
    xs = np.linspace(0, cells, w, endpoint=False)
    y0 = np.floor(ys).astype(int) % cells
    x0 = np.floor(xs).astype(int) % cells
    ty = (ys - np.floor(ys))[:, None]
    tx = (xs - np.floor(xs))[None, :]
    y1 = (y0 + 1) % cells
    x1 = (x0 + 1) % cells
    a = grid[np.ix_(y0, x0)]
    b = grid[np.ix_(y0, x1)]
    c = grid[np.ix_(y1, x0)]
    d = grid[np.ix_(y1, x1)]
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty


def multi_octave(w: int, h: int, grids: list[int], rng) -> np.ndarray:
    out = np.zeros((h, w))
    total = 0.0
    for i, g in enumerate(grids):
        weight = 1.0 / (i + 1)
        out += value_noise(w, h, g, rng) * weight
        total += weight
    out /= total
    lo, hi = out.min(), out.max()
    return (out - lo) / max(1e-9, hi - lo)


def build_texture() -> None:
    w, h = TEX_W, TEX_H
    lat = np.linspace(90, -90, h, endpoint=False)[:, None] - 90 / h
    lon = np.linspace(-180, 180, w, endpoint=False)[None, :] + 180 / w
    lat2 = np.broadcast_to(lat, (h, w))
    lon2 = np.broadcast_to(lon, (h, w))

    # --- Base: hielo brillante con moteado suave ---
    mottle = multi_octave(w, h, [12, 24, 48, 96], RNG)
    fine   = multi_octave(w, h, [128, 256], RNG)

    base = 232 + 14 * (mottle - 0.5) * 2 + 6 * (fine - 0.5) * 2
    r = base * 0.97
    g = base * 0.995
    b = np.minimum(255, base * 1.03)

    # --- Cráteres suaves en el hemisferio norte (terreno antiguo) ---
    n_craters = 260
    clat = RNG.uniform(-15, 88, n_craters)
    clon = RNG.uniform(-180, 180, n_craters)
    crad = RNG.uniform(0.8, 4.0, n_craters)
    for i in range(n_craters):
        dlat = lat2 - clat[i]
        dlon = (lon2 - clon[i] + 180) % 360 - 180
        dlon = dlon * np.cos(np.radians(clat[i]))
        dd = np.hypot(dlat, dlon) / crad[i]
        rim   = np.exp(-((dd - 1.0) ** 2) / 0.02) * 4      # borde claro
        bowl  = np.exp(-(dd ** 2) / 0.5) * 7               # fondo oscuro
        r -= bowl - rim
        g -= bowl - rim
        b -= (bowl - rim) * 0.9

    # --- Provincia polar sur: hielo joven, más azul-verdoso y liso ---
    south = np.clip((-lat2 - 50) / 12, 0, 1)               # 0 → 1 hacia el polo
    r -= south * 18
    g -= south * 6
    b += south * 2

    # --- Banda de dorsales "piel de dragón" alrededor de ~55°S ---
    ridge_zone = np.exp(-((lat2 + 55) ** 2) / 18)
    ridge_noise = multi_octave(w, h, [96, 192], RNG)
    ridges = ridge_zone * (ridge_noise - 0.5) * 34
    r -= np.abs(ridges); g -= np.abs(ridges) * 0.9; b -= np.abs(ridges) * 0.7

    # --- Tiger stripes (visual): fisuras azul-teal oscuro ---
    dist = stripe_distance_field(lat2, lon2)
    stripe = np.exp(-(dist ** 2) / (2 * TEX_STRIPE_SIGMA ** 2))
    stripe *= (lat2 < -50)                                  # solo cerca del polo
    r -= stripe * 120
    g -= stripe * 70
    b -= stripe * 45

    # --- Fracturas finas globales (grietas de marea) ---
    crack = multi_octave(w, h, [64, 160], RNG)
    crackline = np.exp(-((crack - 0.5) ** 2) / 0.0008) * 10
    r -= crackline; g -= crackline * 0.95; b -= crackline * 0.85

    img = np.stack([
        np.clip(r, 0, 255),
        np.clip(g, 0, 255),
        np.clip(b, 0, 255),
    ], axis=-1).astype(np.uint8)

    Image.fromarray(img).save(TEX_DEST, quality=87)
    print(f'✔ textura  → {TEX_DEST.relative_to(ROOT)}  ({TEX_W}×{TEX_H})')


def build_mask() -> None:
    w, h = MASK_W, MASK_H
    lat = np.linspace(90, -90, h, endpoint=False)[:, None] - 90 / h
    lon = np.linspace(-180, 180, w, endpoint=False)[None, :] + 180 / w
    lat2 = np.broadcast_to(lat, (h, w))
    lon2 = np.broadcast_to(lon, (h, w))

    dist = stripe_distance_field(lat2, lon2)
    search = (dist < MASK_STRIPE_WIDTH) & (lat2 < -50)

    mask = np.where(search, 0, 255).astype(np.uint8)
    Image.fromarray(mask, mode='L').save(MASK_DEST)
    pct = 100 * (mask < 128).mean()
    print(f'✔ máscara  → {MASK_DEST.relative_to(ROOT)}  ({MASK_W}×{MASK_H}, '
          f'{pct:.1f}% búsqueda)')


if __name__ == '__main__':
    build_texture()
    build_mask()

"""Genera texturas y máscaras sintéticas para Ganymede, Io y Triton.

Convención (idéntica al resto del proyecto):
  BLANCO (255) = frontera / tierra / relieve prohibido
  NEGRO  (0)   = región de búsqueda ("océano" equivalente)

Salidas:
  frontend/public/textures/ganymede.jpg       (2048×1024, JPEG progresivo)
  frontend/public/textures/ganymede_mask.png  (1024×512, PNG grayscale 0/255)
  frontend/public/textures/io.jpg             (2048×1024, JPEG progresivo)
  frontend/public/textures/io_mask.png        (1024×512, PNG grayscale 0/255)
  frontend/public/textures/triton.jpg         (2048×1024, JPEG progresivo)
  frontend/public/textures/triton_mask.png    (1024×512, PNG grayscale 0/255)

Usa ruido multi-octava con interpolación quíntica (smoothstep 6t^5-15t^4+10t^3)
tanto en 3D sobre la esfera unitaria como en 2D periódico en longitud para
garantizar cero costuras en ±180° y polos limpios.
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
TEX_DIR = ROOT / 'frontend' / 'public' / 'textures'

TEX_W, TEX_H = 2048, 1024
MASK_W, MASK_H = 1024, 512


# ---------------------------------------------------------------------------
# Utilidades matemáticas y de ruido determinista sin costuras
# ---------------------------------------------------------------------------

def quintic(t: np.ndarray) -> np.ndarray:
    """Smoothstep quíntico de Perlin: 6t^5 - 15t^4 + 10t^3."""
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)


def sphere_grid(w: int, h: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Devuelve (lat_deg, lon_deg, x, y, z) en float32 sobre una grilla equirectangular."""
    lat = (90.0 - (np.arange(h, dtype=np.float32) + 0.5) * (180.0 / h))[:, None]
    lon = (-180.0 + (np.arange(w, dtype=np.float32) + 0.5) * (360.0 / w))[None, :]
    lat_r = np.radians(lat)
    lon_r = np.radians(lon)
    cos_lat = np.cos(lat_r)
    x = cos_lat * np.cos(lon_r)
    y = cos_lat * np.sin(lon_r)
    z = np.broadcast_to(np.sin(lat_r), (h, w)).copy()
    lat2 = np.broadcast_to(lat, (h, w))
    lon2 = np.broadcast_to(lon, (h, w))
    return lat2, lon2, x, y, z


def value_noise_2d_periodic(w: int, h: int, cells_x: int, cells_y: int, rng: np.random.Generator) -> np.ndarray:
    """Ruido 2D quíntico que envuelve exactamente en longitud (eje X) sin costura en ±180°."""
    grid = rng.random((cells_y + 1, cells_x), dtype=np.float32)
    xs = (np.arange(w, dtype=np.float32) + 0.5) * (cells_x / w)
    ys = (np.arange(h, dtype=np.float32) + 0.5) * (cells_y / h)
    x0 = np.floor(xs).astype(np.int32) % cells_x
    x1 = (x0 + 1) % cells_x
    y0 = np.clip(np.floor(ys).astype(np.int32), 0, cells_y - 1)
    y1 = y0 + 1

    tx = quintic(xs - np.floor(xs))[None, :]
    ty = quintic(ys - np.floor(ys))[:, None]

    a = grid[np.ix_(y0, x0)]
    b = grid[np.ix_(y0, x1)]
    c = grid[np.ix_(y1, x0)]
    d = grid[np.ix_(y1, x1)]
    return ((a * (1.0 - tx) + b * tx) * (1.0 - ty) + (c * (1.0 - tx) + d * tx) * ty).astype(np.float32)


def fbm_2d(w: int, h: int, octaves: list[tuple[int, int, float]], rng: np.random.Generator) -> np.ndarray:
    out = np.zeros((h, w), dtype=np.float32)
    wt = 0.0
    for cx, cy, amp in octaves:
        out += value_noise_2d_periodic(w, h, cx, cy, rng) * amp
        wt += amp
    out /= max(wt, 1e-6)
    lo, hi = float(out.min()), float(out.max())
    return (out - lo) / max(1e-6, hi - lo)


def value_noise_3d_sphere(
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    freq: float,
    rng: np.random.Generator,
    period: int = 32,
) -> np.ndarray:
    """Ruido de valor 3D quíntico periódico evaluado sobre la esfera unitaria.

    Garantiza continuidad C^2 perfecta en ±180° y en ambos polos.
    """
    table = rng.random((period, period, period), dtype=np.float32)
    # Desplazamiento aleatorio para que cada octava muestree distinta región
    ox, oy, oz = rng.uniform(0.0, period, 3).astype(np.float32)
    px = x * freq + ox
    py = y * freq + oy
    pz = z * freq + oz

    ix = np.floor(px).astype(np.int32)
    iy = np.floor(py).astype(np.int32)
    iz = np.floor(pz).astype(np.int32)

    fx = quintic(px - ix)
    fy = quintic(py - iy)
    fz = quintic(pz - iz)

    ix0 = ix % period
    iy0 = iy % period
    iz0 = iz % period
    ix1 = (ix0 + 1) % period
    iy1 = (iy0 + 1) % period
    iz1 = (iz0 + 1) % period

    c000 = table[ix0, iy0, iz0]
    c100 = table[ix1, iy0, iz0]
    c010 = table[ix0, iy1, iz0]
    c110 = table[ix1, iy1, iz0]
    c001 = table[ix0, iy0, iz1]
    c101 = table[ix1, iy0, iz1]
    c011 = table[ix0, iy1, iz1]
    c111 = table[ix1, iy1, iz1]

    c00 = c000 * (1.0 - fx) + c100 * fx
    c10 = c010 * (1.0 - fx) + c110 * fx
    c01 = c001 * (1.0 - fx) + c101 * fx
    c11 = c011 * (1.0 - fx) + c111 * fx

    c0 = c00 * (1.0 - fy) + c10 * fy
    c1 = c01 * (1.0 - fy) + c11 * fy
    return (c0 * (1.0 - fz) + c1 * fz).astype(np.float32)


def fbm_sphere(
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    octaves: list[tuple[float, float]],
    rng: np.random.Generator,
) -> np.ndarray:
    out = np.zeros_like(x, dtype=np.float32)
    wt = 0.0
    for freq, amp in octaves:
        period = max(24, min(64, int(freq * 2) + 8))
        out += value_noise_3d_sphere(x, y, z, freq, rng, period=period) * amp
        wt += amp
    out /= max(wt, 1e-6)
    lo, hi = float(out.min()), float(out.max())
    return (out - lo) / max(1e-6, hi - lo)


def ang_dist_deg(
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    lat_deg: float,
    lon_deg: float,
) -> np.ndarray:
    """Distancia angular exacta (en grados) desde cada punto de la esfera a (lat_deg, lon_deg)."""
    lr = math.radians(lat_deg)
    mr = math.radians(lon_deg)
    tx = math.cos(lr) * math.cos(mr)
    ty = math.cos(lr) * math.sin(mr)
    tz = math.sin(lr)
    dot = np.clip(x * tx + y * ty + z * tz, -1.0, 1.0)
    return np.degrees(np.arccos(dot)).astype(np.float32)


def elliptical_patch_field(
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    lat_deg: float,
    lon_deg: float,
    rx_deg: float,
    ry_deg: float,
    angle_deg: float,
) -> np.ndarray:
    """Distancia normalizada elíptica sobre la esfera (0 en el centro, 1 en el borde)."""
    lr = math.radians(lat_deg)
    mr = math.radians(lon_deg)
    # Base ortonormal en el punto (n = normal, e = este, no = norte)
    nx, ny, nz = math.cos(lr) * math.cos(mr), math.cos(lr) * math.sin(mr), math.sin(lr)
    ex, ey, ez = -math.sin(mr), math.cos(mr), 0.0
    ox, oy, oz = -math.sin(lr) * math.cos(mr), -math.sin(lr) * math.sin(mr), math.cos(lr)

    dot_n = np.clip(x * nx + y * ny + z * nz, -1.0, 1.0)
    theta = np.degrees(np.arccos(dot_n))
    # Proyección tangencial
    pe = x * ex + y * ey + z * ez
    po = x * ox + y * oy + z * oz
    pnorm = np.maximum(np.hypot(pe, po), 1e-6)
    ux = theta * (pe / pnorm)
    uy = theta * (po / pnorm)

    a = math.radians(angle_deg)
    ca, sa = math.cos(a), math.sin(a)
    rx = ux * ca + uy * sa
    ry = -ux * sa + uy * ca
    return np.hypot(rx / rx_deg, ry / ry_deg).astype(np.float32)


def save_texture_and_mask(name: str, rgb: np.ndarray, is_boundary: np.ndarray) -> dict:
    """Guarda textura 2048×1024 (JPEG progresivo) y máscara 1024×512 (PNG L estrictamente 0/255)."""
    tex_path = TEX_DIR / f'{name}.jpg'
    mask_path = TEX_DIR / f'{name}_mask.png'

    img = Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8), mode='RGB')
    img.save(tex_path, format='JPEG', quality=88, optimize=True, progressive=True)

    # Máscara: si se generó a resolución de textura, reducimos con max-pooling 2×2
    if is_boundary.shape == (TEX_H, TEX_W):
        pooled = is_boundary.reshape(MASK_H, 2, MASK_W, 2).max(axis=(1, 3))
    else:
        pooled = is_boundary
    mask_arr = np.where(pooled, 255, 0).astype(np.uint8)
    Image.fromarray(mask_arr, mode='L').save(mask_path, format='PNG', optimize=True)

    search_pct = float((mask_arr == 0).mean() * 100.0)
    boundary_pct = 100.0 - search_pct
    tex_kb = tex_path.stat().st_size / 1024.0
    mask_kb = mask_path.stat().st_size / 1024.0
    print(
        f'  {name:10s} | tex: {TEX_W}x{TEX_H} ({tex_kb:6.1f} KB) '
        f'| mask: {MASK_W}x{MASK_H} ({mask_kb:5.1f} KB) '
        f'| search: {search_pct:5.1f}%  boundary: {boundary_pct:5.1f}%'
    )
    return {
        'name': name,
        'tex_kb': tex_kb,
        'mask_kb': mask_kb,
        'search_pct': search_pct,
        'boundary_pct': boundary_pct,
    }


# ---------------------------------------------------------------------------
# 1. GANYMEDE — Dark ancient cratered regios (boundary) + bright grooved sulci (search)
# ---------------------------------------------------------------------------

def build_ganymede() -> dict:
    rng = np.random.default_rng(7001)
    lat, lon, x, y, z = sphere_grid(TEX_W, TEX_H)

    # Ruido esférico multi-octava para formar un mosaico tectónico orgánico
    n_macro = fbm_sphere(x, y, z, [(1.6, 1.0), (3.2, 0.58), (6.5, 0.32), (13.0, 0.16)], rng)
    n_mid = fbm_sphere(x, y, z, [(4.5, 1.0), (9.5, 0.55), (20.0, 0.28), (42.0, 0.14)], rng)
    n_fine = fbm_2d(TEX_W, TEX_H, [(64, 32, 1.0), (128, 64, 0.55), (256, 128, 0.32)], rng)
    n_warp = fbm_sphere(x, y, z, [(2.4, 1.0), (5.2, 0.5), (11.0, 0.25)], rng)

    # Coordenadas ligeramente deformadas para bordes geológicos irregulares y poligonales
    xw = x + (n_warp - 0.5) * 0.28
    yw = y + (n_macro - 0.5) * 0.28
    zw = z + (n_mid - 0.5) * 0.24
    wnorm = np.sqrt(xw * xw + yw * yw + zw * zw)
    xw /= wnorm
    yw /= wnorm
    zw /= wnorm

    # Grandes regios oscuras antiguas (Galileo, Marius, Perrine, Nicholson, Barnard)
    # combinadas con un campo continental FBM fracturado por bandas de sulci
    dark_regios = [
        (36.0, -132.0, 48.0, 34.0, -18.0, 0.95),  # Galileo Regio
        (4.0, 172.0, 44.0, 32.0, 22.0, 0.92),     # Marius Regio
        (32.0, -28.0, 34.0, 25.0, 14.0, 0.88),    # Perrine Regio
        (-28.0, -8.0, 34.0, 25.0, -16.0, 0.88),   # Nicholson Regio
        (-10.0, 24.0, 30.0, 22.0, 26.0, 0.86),    # Barnard Regio
        (46.0, 62.0, 30.0, 22.0, -22.0, 0.82),    # Northern dark block
        (-40.0, 112.0, 32.0, 24.0, 16.0, 0.84),   # Southern dark block
        (-34.0, -104.0, 30.0, 22.0, -28.0, 0.82), # Southwestern dark block
    ]

    regio_bias = np.zeros((TEX_H, TEX_W), dtype=np.float32)
    for rlat, rlon, rx, ry, ang, wt in dark_regios:
        d = elliptical_patch_field(xw, yw, zw, rlat, rlon, rx, ry, ang)
        regio_bias = np.maximum(regio_bias, np.clip(1.18 - d, 0.0, 1.0) * wt)

    # Corredores tectónicos brillantes (sulci) que parten las regios antiguas en bloques
    # Uruk Sulcus (entre Galileo y Marius), Tiamat, Phocis, Nippur, Mysia
    sulci_rifts = [
        (18.0, -160.0, 56.0, 7.5, -36.0, 0.82),   # Uruk Sulcus
        (16.0, -78.0, 52.0, 8.0, 32.0, 0.72),     # Nippur / Phocis corridor
        (-18.0, 66.0, 54.0, 8.5, -24.0, 0.74),    # Mysia / Tiamat Sulcus
        (4.0, -16.0, 48.0, 7.0, 42.0, 0.70),      # Arbela / Sippar rift
        (-48.0, -150.0, 58.0, 8.5, 16.0, 0.68),   # Southern grooved belt
    ]
    rift_cut = np.zeros((TEX_H, TEX_W), dtype=np.float32)
    for slat, slon, rx, ry, ang, wt in sulci_rifts:
        ds = elliptical_patch_field(xw, yw, zw, slat, slon, rx, ry, ang)
        rift_cut = np.maximum(rift_cut, np.clip(1.05 - ds, 0.0, 1.0) * wt)

    # Campo final de terreno oscuro antiguo (~44% frontera -> ~56% búsqueda)
    dark_field = regio_bias * 0.52 + n_macro * 0.48 + (n_mid - 0.5) * 0.24 - rift_cut * 0.52
    dark_thr = float(np.quantile(dark_field, 0.56))
    is_dark = dark_field > dark_thr

    dark_blend = quintic(np.clip((dark_field - (dark_thr - 0.045)) / 0.09, 0.0, 1.0))

    # --- Surcos tectónicos locales en los sulci brillantes (bandas trenzadas, sin moiré global) ---
    # Tres dominios tectónicos con direcciones distintas y envolvente irregular
    dom_a = quintic(np.clip((n_warp - 0.35) / 0.35, 0.0, 1.0))
    dom_b = quintic(np.clip((n_macro - 0.35) / 0.35, 0.0, 1.0))
    s1 = np.sin((xw * 22.0 + yw * 14.0 - zw * 18.0 + n_mid * 2.4) * math.pi)
    s2 = np.sin((-xw * 16.0 + yw * 26.0 + zw * 12.0 + n_warp * 2.8) * math.pi)
    s3 = np.sin((xw * 12.0 - yw * 18.0 + zw * 28.0 + n_macro * 2.2) * math.pi)
    grooves_raw = (s1 * dom_a + s2 * (1.0 - dom_a)) * dom_b + s3 * (1.0 - dom_b)
    # Envolvente de intensidad para que los surcos aparezcan en paquetes/haces tectónicos
    groove_env = quintic(np.clip((n_mid - 0.25) / 0.55, 0.0, 1.0)) * (1.0 - dark_blend * 0.85)
    sulci_grooves = grooves_raw * groove_env

    # --- Paleta realista de Ganímedes (mosaico Voyager/Galileo) ---
    # Sulci brillantes: hielo beige-gris pálido / marfil frío con textura fina nítida
    bright_r = 198.0 + (n_macro - 0.5) * 26.0 + sulci_grooves * 17.0 + (n_fine - 0.5) * 22.0
    bright_g = 191.0 + (n_macro - 0.5) * 24.0 + sulci_grooves * 16.0 + (n_fine - 0.5) * 21.0
    bright_b = 178.0 + (n_macro - 0.5) * 22.0 + sulci_grooves * 14.0 + (n_fine - 0.5) * 19.0

    # Regios oscuras antiguas: marrón-gris polvoriento moteado con micro-relieve craterizado
    dark_r = 114.0 + (n_mid - 0.5) * 32.0 + (n_fine - 0.5) * 26.0
    dark_g = 102.0 + (n_mid - 0.5) * 28.0 + (n_fine - 0.5) * 24.0
    dark_b = 89.0 + (n_mid - 0.5) * 24.0 + (n_fine - 0.5) * 21.0

    r = bright_r * (1.0 - dark_blend) + dark_r * dark_blend
    g = bright_g * (1.0 - dark_blend) + dark_g * dark_blend
    b = bright_b * (1.0 - dark_blend) + dark_b * dark_blend

    # Surcos antiguos sutiles (furrows) arqueados dentro de Galileo Regio
    gal_d = ang_dist_deg(xw, yw, zw, 44.0, -148.0)
    furrows = np.sin(gal_d * 0.95) * np.exp(-((gal_d / 32.0) ** 2)) * dark_blend * 0.55
    r += furrows * 6.5
    g += furrows * 5.8
    b += furrows * 5.0

    # --- Cráteres de impacto y palimpsestos (sutiles y naturales) ---
    n_craters = 280
    clats = np.degrees(np.arcsin(rng.uniform(-0.96, 0.96, n_craters)))
    clons = rng.uniform(-180.0, 180.0, n_craters)
    crads = rng.uniform(0.6, 2.8, n_craters)
    for i in range(n_craters):
        d = ang_dist_deg(x, y, z, float(clats[i]), float(clons[i]))
        loc = d < crads[i] * 2.1
        if not np.any(loc):
            continue
        dd = d[loc] / crads[i]
        rim = np.exp(-((dd - 1.0) ** 2) / 0.045) * 10.0
        bowl = np.exp(-(dd ** 2) / 0.50) * 8.0
        # Palimpsestos suaves (manchas claras planas) en ~15% de los cráteres oscuros
        if i % 7 == 0:
            delta = np.exp(-(dd ** 2) / 0.85) * 14.0
        else:
            delta = rim - bowl
        r[loc] += delta
        g[loc] += delta * 0.98
        b[loc] += delta * 0.95

    # --- Cráteres jóvenes con rayos de hielo brillante (Osiris, Tros, Phrygis) ---
    ray_craters = [
        (-38.0, -166.0, 2.8, 13.0),  # Osiris
        (11.0, -27.0, 2.6, 12.0),    # Tros
        (24.0, 128.0, 2.2, 10.0),
        (-22.0, 74.0, 1.9, 9.0),
        (52.0, -104.0, 1.8, 8.5),
        (-48.0, 14.0, 1.9, 8.5),
    ]
    for rlat, rlon, crad, ray_len in ray_craters:
        d = ang_dist_deg(x, y, z, rlat, rlon)
        loc = d < ray_len
        if not np.any(loc):
            continue
        dlon = ((lon[loc] - rlon + 180.0) % 360.0 - 180.0) * math.cos(math.radians(rlat))
        dlat = lat[loc] - rlat
        az = np.arctan2(dlat, dlon)
        rays = (0.5 + 0.5 * np.cos(az * 7.0 + rlat)) ** 3 * (0.5 + 0.5 * np.sin(az * 11.0 + rlon))
        radial_decay = np.exp(-d[loc] / (ray_len * 0.40))
        core = np.exp(-((d[loc] / crad) ** 2))
        frost = np.clip(core * 52.0 + rays * radial_decay * 38.0, 0.0, 58.0)
        r[loc] += frost * 0.94
        g[loc] += frost * 0.98
        b[loc] += frost * 1.05

    # --- Tenue escarcha polar (bombardeo de plasma en latitudes > 50°) ---
    polar_frost = quintic(np.clip((np.abs(lat) - 50.0) / 32.0, 0.0, 1.0)) * (0.72 + 0.28 * n_mid)
    r = r * (1.0 - polar_frost * 0.22) + 210.0 * (polar_frost * 0.22)
    g = g * (1.0 - polar_frost * 0.24) + 220.0 * (polar_frost * 0.24)
    b = b * (1.0 - polar_frost * 0.28) + 232.0 * (polar_frost * 0.28)

    rgb = np.stack([r, g, b], axis=-1)
    return save_texture_and_mask('ganymede', rgb, is_dark)


# ---------------------------------------------------------------------------
# 2. IO — Vivid sulfur volcanic plains (search) + dark paterae/calderas & highlands (boundary)
# ---------------------------------------------------------------------------

def build_io() -> dict:
    rng = np.random.default_rng(7002)
    lat, lon, x, y, z = sphere_grid(TEX_W, TEX_H)

    n_lo = fbm_sphere(x, y, z, [(2.0, 1.0), (4.2, 0.55), (8.5, 0.32), (17.0, 0.18)], rng)
    n_hi = fbm_sphere(x, y, z, [(10.0, 1.0), (22.0, 0.58), (44.0, 0.32)], rng)
    n_so2 = fbm_sphere(x, y, z, [(3.2, 1.0), (7.0, 0.55), (15.0, 0.28)], rng)
    n_fine = fbm_2d(TEX_W, TEX_H, [(64, 32, 1.0), (128, 64, 0.60), (256, 128, 0.38)], rng)
    n_lava = fbm_sphere(x, y, z, [(3.5, 1.0), (7.5, 0.55), (16.0, 0.30), (32.0, 0.16)], rng)

    # --- Base: llanuras volcánicas de azufre amarillo / ocre / verdoso con grano nítido ---
    ochre_t = quintic(np.clip((n_lo - 0.26) / 0.46, 0.0, 1.0))
    r = 230.0 - ochre_t * 26.0 + (n_hi - 0.5) * 30.0 + (n_fine - 0.5) * 28.0
    g = 212.0 - ochre_t * 50.0 + (n_hi - 0.5) * 28.0 + (n_fine - 0.5) * 26.0
    b = 92.0 - ochre_t * 42.0 + (n_hi - 0.5) * 24.0 + (n_fine - 0.5) * 20.0

    # Parches brillantes de escarcha de dióxido de azufre (SO2) en llanuras ecuatoriales
    so2_frost = quintic(np.clip((n_so2 - 0.54) / 0.22, 0.0, 1.0)) * (np.cos(np.radians(lat)) ** 0.65)
    r = r * (1.0 - so2_frost * 0.58) + 246.0 * (so2_frost * 0.58)
    g = g * (1.0 - so2_frost * 0.58) + 240.0 * (so2_frost * 0.58)
    b = b * (1.0 - so2_frost * 0.58) + 194.0 * (so2_frost * 0.58)

    # Flujos de azufre amarillo-verdoso (oliva) en zonas alteradas
    green_tint = quintic(np.clip((n_hi - 0.58) / 0.22, 0.0, 1.0)) * (1.0 - so2_frost)
    r -= green_tint * 28.0
    g -= green_tint * 8.0
    b -= green_tint * 18.0

    # --- Polos rojizo-ocre oscurecidos con textura rocosa fina (polímeros S3/S4) ---
    polar = quintic(np.clip((np.abs(lat) - 46.0) / 28.0, 0.0, 1.0))
    polar_w = polar * (0.78 + 0.22 * n_lo)
    r = r * (1.0 - polar_w * 0.54) + (162.0 + (n_fine - 0.5) * 32.0) * (polar_w * 0.54)
    g = g * (1.0 - polar_w * 0.68) + (88.0 + (n_fine - 0.5) * 24.0) * (polar_w * 0.68)
    b = b * (1.0 - polar_w * 0.64) + (44.0 + (n_fine - 0.5) * 16.0) * (polar_w * 0.64)

    # --- Campo de frontera: provincias de lava oscura, macizos montañosos y paterae ---
    boundary_score = np.zeros((TEX_H, TEX_W), dtype=np.float32)

    # Escudos y mesetas volcánicas / bloques montañosos tectónicos (Boösaule, Haemus, Euboea, etc.)
    # Más extensos y con relieve escarpado para representar la topografía de frontera (~30% total)
    mountains = [
        (-3.5, 91.0, 22.0, 13.0, 25.0),     # Boösaule Montes
        (-68.0, -46.0, 28.0, 15.0, -15.0),  # Haemus Montes
        (-46.0, 25.0, 24.0, 14.0, 30.0),    # Euboea Montes
        (-4.0, -79.0, 22.0, 13.0, -28.0),   # Hi'iaka Montes
        (28.0, -10.0, 24.0, 14.0, 18.0),    # Mongibello Mons / Chalybes
        (46.0, 62.0, 22.0, 13.0, -22.0),    # Zal Montes
        (-28.0, -108.0, 23.0, 13.5, 12.0),  # Shamshu / Silpium Montes
        (56.0, -172.0, 24.0, 14.0, -8.0),   # Skythia Mons
        (18.0, 138.0, 22.0, 13.0, 20.0),    # Colchis / Media Regio highlands
        (-18.0, -24.0, 21.0, 12.5, -24.0),  # Tarsus Regio highlands
        (60.0, 10.0, 24.0, 13.0, 8.0),      # Northern volcanic highlands
        (-58.0, 138.0, 26.0, 14.0, -18.0),  # Southern volcanic massif
    ]
    for mlat, mlon, rx, ry, ang in mountains:
        dm = elliptical_patch_field(x, y, z, mlat, mlon, rx, ry, ang)
        dm_w = dm + (n_lava - 0.5) * 0.62 + (n_hi - 0.5) * 0.24
        mt = quintic(np.clip(1.08 - dm_w, 0.0, 1.0))
        ridge_tex = (n_fine - 0.5) * 58.0 + (n_hi - 0.5) * 36.0
        r = r * (1.0 - mt * 0.62) + (116.0 + ridge_tex * 0.85) * (mt * 0.62)
        g = g * (1.0 - mt * 0.68) + (82.0 + ridge_tex * 0.65) * (mt * 0.68)
        b = b * (1.0 - mt * 0.64) + (42.0 + ridge_tex * 0.45) * (mt * 0.64)
        boundary_score = np.maximum(boundary_score, np.clip(1.15 - dm_w, 0.0, 1.0))

    # Campos irregulares de flujos oscuros de lava silicatada (estilo Lei-Kung / Amirani / Pillan)
    lava_field = np.clip((n_lava - 0.63) / 0.19, 0.0, 1.0)
    lava_t = quintic(lava_field)
    r = r * (1.0 - lava_t * 0.52) + (82.0 + (n_fine - 0.5) * 32.0) * (lava_t * 0.52)
    g = g * (1.0 - lava_t * 0.58) + (62.0 + (n_fine - 0.5) * 26.0) * (lava_t * 0.58)
    b = b * (1.0 - lava_t * 0.56) + (36.0 + (n_fine - 0.5) * 18.0) * (lava_t * 0.56)
    boundary_score = np.maximum(boundary_score, lava_field * 0.92)

    # Volcanes y paterae icónicas de Ío (con anillos piroclásticos selectivos y realistas):
    # (lat, lon, caldera_rad_deg, dark_apron_deg, red_ring_deg, so2_ring_deg)
    major_volcanoes = [
        (13.0, 51.0, 5.2, 13.0, 0.0, 0.0),       # Loki Patera (enorme lago de lava oscuro)
        (-18.7, 105.0, 3.8, 10.0, 21.0, 0.0),    # Pele (el icónico gran anillo piroclástico rojo)
        (-1.5, -153.0, 3.4, 9.5, 0.0, 13.5),     # Prometheus (brillante halo blanco SO2)
        (62.0, -123.0, 4.4, 11.5, 14.5, 0.0),    # Tvashtar Paterae (pluma roja norte)
        (22.0, -114.0, 3.2, 9.5, 0.0, 12.0),     # Amirani
        (-12.3, 117.0, 3.6, 10.5, 0.0, 0.0),     # Pillan Patera (gran manto basáltico oscuro)
        (-27.0, 150.0, 3.0, 8.8, 0.0, 0.0),      # Marduk Fluctus
        (-20.2, -160.0, 2.8, 8.2, 9.5, 0.0),     # Culann Patera (pequeño halo rojizo)
        (-8.7, 35.0, 3.0, 8.8, 0.0, 10.5),       # Ra Patera
        (-39.5, 88.0, 3.1, 9.0, 0.0, 0.0),       # Babbar Patera
        (11.8, -157.0, 3.0, 8.4, 0.0, 0.0),      # Chaac Patera
        (-49.6, -56.0, 3.2, 9.2, 0.0, 12.0),     # Masubi Fluctus
        (16.2, -90.0, 3.2, 9.0, 0.0, 0.0),       # Gish Bar Patera
        (36.0, -45.0, 3.1, 9.0, 0.0, 0.0),       # Dazhbog Patera
        (-32.0, -18.0, 3.3, 9.5, 0.0, 0.0),      # Creidne Patera
        (42.0, 142.0, 3.0, 8.8, 0.0, 10.0),      # Thor
    ]

    for vlat, vlon, crad, apron, red_r, so2_r in major_volcanoes:
        d = ang_dist_deg(x, y, z, vlat, vlon)
        d_w = d + (n_hi - 0.5) * 4.2 + (n_lo - 0.5) * 2.8

        # Anillo piroclástico rojo-naranja (Pele, Tvashtar, Culann)
        if red_r > 0.0:
            ring_w = red_r * 0.26
            ring = np.exp(-(((d_w - red_r * 0.74) / ring_w) ** 2))
            ring_fill = np.clip(1.0 - d_w / (red_r * 0.96), 0.0, 1.0) * 0.30
            red_amt = np.clip(ring * 0.82 + ring_fill, 0.0, 0.88)
            r = r * (1.0 - red_amt) + (192.0 + (n_fine - 0.5) * 28.0) * red_amt
            g = g * (1.0 - red_amt) + (66.0 + (n_fine - 0.5) * 18.0) * red_amt
            b = b * (1.0 - red_amt) + (32.0 + (n_fine - 0.5) * 12.0) * red_amt

        # Halo brillante de escarcha de SO2 (Prometheus, Amirani, Ra, Masubi, Thor)
        if so2_r > 0.0:
            halo = np.exp(-(((d_w - so2_r * 0.64) / (so2_r * 0.28)) ** 2)) * 0.62
            r = r * (1.0 - halo) + 248.0 * halo
            g = g * (1.0 - halo) + 244.0 * halo
            b = b * (1.0 - halo) + 224.0 * halo

        # Manto oscuro irregular de flujos basálticos
        flow_t = quintic(np.clip(1.0 - d_w / apron, 0.0, 1.0))
        r = r * (1.0 - flow_t * 0.68) + (68.0 + (n_fine - 0.5) * 28.0) * (flow_t * 0.68)
        g = g * (1.0 - flow_t * 0.72) + (52.0 + (n_fine - 0.5) * 22.0) * (flow_t * 0.72)
        b = b * (1.0 - flow_t * 0.70) + (32.0 + (n_fine - 0.5) * 16.0) * (flow_t * 0.70)

        # Caldera / patera oscura nítida en el centro
        core_t = quintic(np.clip(1.0 - d_w / crad, 0.0, 1.0))
        r = r * (1.0 - core_t * 0.88) + 26.0 * (core_t * 0.88)
        g = g * (1.0 - core_t * 0.88) + 20.0 * (core_t * 0.88)
        b = b * (1.0 - core_t * 0.88) + 16.0 * (core_t * 0.88)

        boundary_score = np.maximum(boundary_score, np.clip(1.18 - d_w / (apron * 0.96), 0.0, 1.0))

    # --- ~70 paterae volcánicas menores por todo el globo ---
    n_small = 70
    slats = np.degrees(np.arcsin(rng.uniform(-0.92, 0.92, n_small)))
    slons = rng.uniform(-180.0, 180.0, n_small)
    srads = rng.uniform(1.3, 3.6, n_small)
    for i in range(n_small):
        d = ang_dist_deg(x, y, z, float(slats[i]), float(slons[i]))
        rad = float(srads[i])
        loc = d < rad * 3.2
        if not np.any(loc):
            continue
        dw = d[loc] + (n_hi[loc] - 0.5) * 1.8
        apron_t = quintic(np.clip(1.0 - dw / (rad * 2.2), 0.0, 1.0))
        core_t = quintic(np.clip(1.0 - dw / (rad * 0.85), 0.0, 1.0))
        r[loc] = r[loc] * (1.0 - apron_t * 0.54) + 80.0 * (apron_t * 0.54)
        g[loc] = g[loc] * (1.0 - apron_t * 0.58) + 58.0 * (apron_t * 0.58)
        b[loc] = b[loc] * (1.0 - apron_t * 0.56) + 34.0 * (apron_t * 0.56)

        r[loc] = r[loc] * (1.0 - core_t * 0.80) + 26.0 * (core_t * 0.80)
        g[loc] = g[loc] * (1.0 - core_t * 0.80) + 20.0 * (core_t * 0.80)
        b[loc] = b[loc] * (1.0 - core_t * 0.80) + 16.0 * (core_t * 0.80)

        b_add = np.clip(1.12 - dw / (rad * 1.95), 0.0, 1.0)
        boundary_score[loc] = np.maximum(boundary_score[loc], b_add)

    # Máscara final: paterae/calderas + flujos basálticos + macizos = blanco (~30-35%), llanuras azufre = negro (~65-70%)
    is_boundary = boundary_score > 0.34

    rgb = np.stack([r, g, b], axis=-1)
    return save_texture_and_mask('io', rgb, is_boundary)


# ---------------------------------------------------------------------------
# 3. TRITON — Smooth cryovolcanic icy-teal plains (search) + rose-cream south
#    polar nitrogen frost cap & cantaloupe ridges (boundary)
# ---------------------------------------------------------------------------

def build_triton() -> dict:
    rng = np.random.default_rng(7003)
    lat, lon, x, y, z = sphere_grid(TEX_W, TEX_H)

    n_lo = fbm_sphere(x, y, z, [(1.8, 1.0), (3.6, 0.55), (7.5, 0.30), (15.0, 0.15)], rng)
    n_hi = fbm_sphere(x, y, z, [(12.0, 1.0), (24.0, 0.55), (48.0, 0.28)], rng)
    n_fine = fbm_2d(TEX_W, TEX_H, [(48, 24, 1.0), (96, 48, 0.5), (192, 96, 0.25)], rng)

    # --- 1) Llanuras criovolcánicas lisas azul-verde hielo (región de búsqueda) ---
    # Paleta icy-teal / pizarra glacial suave
    plain_r = 136.0 + (n_lo - 0.5) * 26.0 + (n_hi - 0.5) * 14.0
    plain_g = 172.0 + (n_lo - 0.5) * 24.0 + (n_hi - 0.5) * 14.0
    plain_b = 180.0 + (n_lo - 0.5) * 22.0 + (n_hi - 0.5) * 14.0

    # Planitiae criovolcánicas amuralladas (Ruach Planitia, Tuonela Planitia, Ryugu)
    planitiae = [
        (28.0, 24.0, 16.0, 11.0, 15.0),
        (34.0, 14.0, 13.0, 9.0, -20.0),
        (18.0, 56.0, 15.0, 10.5, 25.0),
        (12.0, 118.0, 18.0, 12.0, -12.0),
        (42.0, -142.0, 17.0, 11.5, 18.0),
    ]
    for plat, plon, rx, ry, ang in planitiae:
        dp = elliptical_patch_field(x, y, z, plat, plon, rx, ry, ang) + (n_hi - 0.5) * 0.20
        wall = np.exp(-(((dp - 1.0) / 0.10) ** 2))
        floor = quintic(np.clip(1.0 - dp, 0.0, 1.0))
        plain_r += wall * 24.0 - floor * 10.0
        plain_g += wall * 26.0 - floor * 4.0
        plain_b += wall * 26.0 + floor * 2.0

    # Finas dorsales tectónicas dobles (sulci) cruzando las llanuras heladas
    ridge_web = np.exp(-(((n_hi - 0.5) / 0.032) ** 2))
    plain_r += ridge_web * 16.0
    plain_g += ridge_web * 18.0
    plain_b += ridge_web * 20.0

    # --- 2) Casquete polar sur de escarcha de nitrógeno rosa-crema (frontera) ---
    # Borde festoneado irregular alrededor de -10°S a -24°S
    cap_edge = (
        -12.0
        + 10.0 * np.sin(np.radians(lon * 2.0 + 35.0))
        + 6.5 * np.cos(np.radians(lon * 3.0 - 20.0))
        + (n_lo - 0.5) * 20.0
        + (n_hi - 0.5) * 7.0
    )
    in_south_cap = lat < cap_edge
    cap_blend = quintic(np.clip((cap_edge - lat) / 6.0, 0.0, 1.0))

    # Color rosa-crema / marfil rosado suave (nitrógeno + metano irradiado -> tolinas)
    cap_r = 224.0 + (n_lo - 0.5) * 18.0 + (n_fine - 0.5) * 12.0
    cap_g = 196.0 + (n_lo - 0.5) * 18.0 + (n_fine - 0.5) * 11.0
    cap_b = 186.0 + (n_lo - 0.5) * 16.0 + (n_fine - 0.5) * 10.0

    # Borde ligeramente azulado-escarchado en el límite norte del casquete (como vio Voyager 2)
    cap_rim = np.exp(-(((lat - cap_edge) / 3.8) ** 2)) * 18.0

    # Géiseres de nitrógeno con estelas oscuras arrastradas por el viento en el casquete sur
    n_geysers = 68
    glats = rng.uniform(-76.0, -24.0, n_geysers)
    glons = rng.uniform(-180.0, 180.0, n_geysers)
    glens = rng.uniform(4.5, 13.0, n_geysers)
    gdirs = rng.uniform(18.0, 52.0, n_geysers)  # viento predominante hacia el noreste
    for i in range(n_geysers):
        glat = float(glats[i])
        glon = float(glons[i])
        glen = float(glens[i])
        # Solo si el origen cae dentro del casquete
        dlon = ((lon - glon + 180.0) % 360.0 - 180.0) * math.cos(math.radians(glat))
        dlat = lat - glat
        # Coordenadas alineadas al viento
        ang = math.radians(float(gdirs[i]))
        along = dlon * math.cos(ang) + dlat * math.sin(ang)
        across = -dlon * math.sin(ang) + dlat * math.cos(ang)

        loc = (along > -1.0) & (along < glen * 1.3) & (np.abs(across) < glen * 0.45)
        if not np.any(loc):
            continue
        al = along[loc]
        ac = across[loc]
        # Forma de abanico que se ensancha a favor del viento
        width = 0.45 + 0.16 * np.maximum(al, 0.0)
        fan = np.exp(-((ac / width) ** 2)) * np.exp(-np.maximum(al, 0.0) / (glen * 0.55))
        fan *= np.clip((al + 0.6) / 0.9, 0.0, 1.0) * cap_blend[loc]
        darkness = np.clip(fan * 0.58, 0.0, 0.62)
        cap_r[loc] *= (1.0 - darkness * 0.62)
        cap_g[loc] *= (1.0 - darkness * 0.66)
        cap_b[loc] *= (1.0 - darkness * 0.62)

    # --- 3) Terreno "piel de melón" (cantaloupe terrain: Bubembe Regio y dorsales norte) ---
    cantaloupe_regions = [
        (16.0, -48.0, 44.0, 26.0, -14.0),   # Gran provincia Bubembe (cantaloupe)
        (42.0, -96.0, 38.0, 22.0, 18.0),    # Extensión noroeste
        (56.0, 18.0, 36.0, 20.0, -10.0),    # Meseta norte
        (24.0, -135.0, 30.0, 20.0, 22.0),   # Dorsales occidentales
        (52.0, 134.0, 34.0, 21.0, -24.0),   # Terreno rugoso noreste
        (74.0, 0.0, 180.0, 18.0, 0.0),      # Corona ártica escarchada / rugosa
    ]
    cant_score = np.zeros((TEX_H, TEX_W), dtype=np.float32)
    for clat, clon, rx, ry, ang in cantaloupe_regions:
        dc = elliptical_patch_field(x, y, z, clat, clon, rx, ry, ang)
        dc_w = dc + (n_lo - 0.5) * 0.45 + (n_hi - 0.5) * 0.16
        cant_score = np.maximum(cant_score, np.clip((1.04 - dc_w) * 1.9, 0.0, 1.0))

    # Textura celular con hoyuelos de piel de melón (interferencia trigonométrica + ruido quíntico)
    c_cell1 = np.abs(np.sin((x * 26.0 + y * 19.0 + n_lo * 4.5) * math.pi))
    c_cell2 = np.abs(np.sin((-x * 21.0 + z * 28.0 + n_hi * 3.8) * math.pi))
    c_cell3 = np.abs(np.sin((y * 24.0 - z * 22.0 + n_lo * 5.2) * math.pi))
    dimples = (c_cell1 * c_cell2 * c_cell3) ** 0.38
    # Crestas brillantes rodeando depresiones sombreadas
    cant_relief = (dimples - 0.48) * 52.0 + (n_fine - 0.5) * 18.0

    cant_r = 186.0 + (n_lo - 0.5) * 20.0 + cant_relief * 0.92
    cant_g = 172.0 + (n_lo - 0.5) * 18.0 + cant_relief * 0.88
    cant_b = 164.0 + (n_lo - 0.5) * 16.0 + cant_relief * 0.86

    is_cantaloupe = (cant_score > 0.48) & (~in_south_cap)
    cant_blend = quintic(np.clip((cant_score - 0.42) / 0.14, 0.0, 1.0)) * (1.0 - cap_blend)

    # Composición final: llanuras icy-teal + cantaloupe + casquete polar sur rosa-crema
    r = plain_r * (1.0 - cant_blend) + cant_r * cant_blend
    g = plain_g * (1.0 - cant_blend) + cant_g * cant_blend
    b = plain_b * (1.0 - cant_blend) + cant_b * cant_blend

    r = r * (1.0 - cap_blend) + cap_r * cap_blend - cap_rim * 0.3
    g = g * (1.0 - cap_blend) + cap_g * cap_blend + cap_rim * 0.4
    b = b * (1.0 - cap_blend) + cap_b * cap_blend + cap_rim * 0.8

    # Máscara: casquete polar sur + dorsales cantaloupe = frontera (blanco); llanuras icy-teal = búsqueda (negro)
    is_boundary = in_south_cap | is_cantaloupe

    rgb = np.stack([r, g, b], axis=-1)
    return save_texture_and_mask('triton', rgb, is_boundary)


def main() -> None:
    print('Generating synthetic textures & binary masks for Ganymede, Io, Triton...')
    stats = [
        build_ganymede(),
        build_io(),
        build_triton(),
    ]
    print('\nSummary:')
    for s in stats:
        print(
            f"  - {s['name']}: search={s['search_pct']:.1f}%, "
            f"tex={s['tex_kb']:.1f} KB, mask={s['mask_kb']:.1f} KB"
        )


if __name__ == '__main__':
    main()

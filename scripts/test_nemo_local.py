"""Validación local del algoritmo del worker JS.

Carga `earth_mask.png` (el mismo PNG que el navegador usa) y reproduce paso
a paso lo que hace `nemo.worker.js`:

  1. Downsample a 480 px (mismo límite que main.js).
  2. Extrae píxeles oceanic vs land → vectores unitarios 3D.
  3. Escanea cada oceanic, busca distancia mín. a la tierra más cercana,
     con early-exit cuando el partial no puede mejorar el best.
  4. Refinamiento sub-pixel en 4 niveles.

Compara el resultado con el Punto Nemo conocido (-48.876, -123.393, ~2688 km).
Si la respuesta cae lejos, el problema NO es el algoritmo: es la máscara
o cómo se está cargando en el navegador.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path
from time import perf_counter

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
MASK_PATH = ROOT / 'frontend' / 'public' / 'textures' / 'earth_mask.png'
RADIUS_KM = 6371.0
MAX_SIZE = 480           # mismo límite que main.js (loadMaskImageData)
THRESHOLD = 128          # > umbral = tierra (blanco)
OCEAN_IS_BLACK = True


def latlon_to_unit(lat: float, lon: float) -> tuple[float, float, float]:
    phi = lat * math.pi / 180
    lam = lon * math.pi / 180
    cp = math.cos(phi)
    return (cp * math.cos(lam), cp * math.sin(lam), math.sin(phi))


def main() -> None:
    if not MASK_PATH.exists():
        sys.exit(f'No existe {MASK_PATH}. Corre antes scripts/download_textures.py')

    img = Image.open(MASK_PATH).convert('L')
    w0, h0 = img.size
    if max(w0, h0) > MAX_SIZE:
        k = MAX_SIZE / max(w0, h0)
        w, h = int(w0 * k), int(h0 * k)
        # MAX-POOLING en vez de bilinear: si en el bloque src hay al menos
        # un pixel de tierra, el destino se marca como tierra. Conserva
        # islas pequeñas (Pitcairn, Ducie, etc.) que el bilinear borra.
        import numpy as np
        arr = np.array(img)                # h0 × w0
        bx = w0 / w
        by = h0 / h
        out = np.zeros((h, w), dtype=np.uint8)
        for yi in range(h):
            y0 = int(yi * by); y1 = min(h0, int((yi + 1) * by) or y0 + 1)
            for xi in range(w):
                x0 = int(xi * bx); x1 = min(w0, int((xi + 1) * bx) or x0 + 1)
                out[yi, xi] = arr[y0:y1, x0:x1].max() if x1 > x0 and y1 > y0 else arr[y0, x0]
        img = Image.fromarray(out, mode='L')
    else:
        w, h = w0, h0
    print(f'Mask: {w0}x{h0} -> {w}x{h}  (max-pool)')

    px = img.load()

    # 1. Extracción: separa land vs ocean en vectores 3D
    t0 = perf_counter()
    land_x, land_y, land_z = [], [], []
    ocean = []   # (lat, lon, vx, vy, vz)
    for y in range(h):
        lat = 90.0 - ((y + 0.5) * 180.0) / h
        cos_l = math.cos(lat * math.pi / 180)
        sin_l = math.sin(lat * math.pi / 180)
        for x in range(w):
            lon = ((x + 0.5) * 360.0) / w - 180.0
            v = px[x, y]
            is_land = (v > THRESHOLD) if OCEAN_IS_BLACK else (v < THRESHOLD)
            lam = lon * math.pi / 180
            vx = cos_l * math.cos(lam)
            vy = cos_l * math.sin(lam)
            vz = sin_l
            if is_land:
                land_x.append(vx); land_y.append(vy); land_z.append(vz)
            else:
                ocean.append((lat, lon, vx, vy, vz))

    n_land  = len(land_x)
    n_ocean = len(ocean)
    print(f'Land: {n_land:,}  Ocean: {n_ocean:,}  (ratio ocean = {n_ocean/(n_land+n_ocean):.2%})')
    print(f'Extract time: {perf_counter()-t0:.2f}s')

    # 2. Escaneo principal con early-exit
    t0 = perf_counter()
    best = {'lat': 0.0, 'lon': 0.0, 'd': 0.0}
    for i, (lat, lon, px_, py, pz) in enumerate(ocean):
        dot_threshold = math.cos(best['d'] / RADIUS_KM) if best['d'] > 0 else 1.0
        max_dot = -1.0
        for j in range(n_land):
            dot = px_ * land_x[j] + py * land_y[j] + pz * land_z[j]
            if dot > max_dot:
                max_dot = dot
                if max_dot >= dot_threshold:
                    break
        if max_dot < dot_threshold:
            d = RADIUS_KM * math.acos(max(-1.0, min(1.0, max_dot)))
            if d > best['d']:
                best = {'lat': lat, 'lon': lon, 'd': d}
                print(f'  new best #{i}: lat={lat:+8.3f}, lon={lon:+8.3f}, d={d:7.1f} km')
    scan_t = perf_counter() - t0
    print(f'Scan time: {scan_t:.2f}s')

    # 3. Refinamiento sub-pixel
    t0 = perf_counter()
    lat, lon, d = best['lat'], best['lon'], best['d']
    half = 2.0; step = half / 5
    for it in range(4):
        best_local = (lat, lon, d)
        dy = -half
        while dy <= half + 1e-9:
            c_lat = max(-89.99, min(89.99, lat + dy))
            cos_l = math.cos(c_lat * math.pi / 180)
            sin_l = math.sin(c_lat * math.pi / 180)
            dx = -half
            while dx <= half + 1e-9:
                c_lon = ((lon + dx + 180) % 360) - 180
                lam = c_lon * math.pi / 180
                vx = cos_l * math.cos(lam)
                vy = cos_l * math.sin(lam)
                vz = sin_l
                max_dot = -1.0
                for j in range(n_land):
                    dot = vx * land_x[j] + vy * land_y[j] + vz * land_z[j]
                    if dot > max_dot:
                        max_dot = dot
                dd = RADIUS_KM * math.acos(max(-1.0, min(1.0, max_dot)))
                if dd > best_local[2]:
                    best_local = (c_lat, c_lon, dd)
                dx += step
            dy += step
        lat, lon, d = best_local
        print(f'  refine[{it}] -> lat={lat:+8.4f}, lon={lon:+8.4f}, d={d:7.1f} km')
        half = step * 2
        step = step / 4
    print(f'Refine time: {perf_counter()-t0:.2f}s')

    # 4. Comparación con referencia
    print('\n=== RESULTADO ===')
    print(f'  Encontrado : lat={lat:+8.4f}, lon={lon:+8.4f}, d={d:7.1f} km')
    print(f'  Referencia : lat= -48.8760, lon=-123.3930, d= ~2688 km')
    # Distancia great-circle entre encontrado y referencia
    ref_lat, ref_lon = -48.876, -123.393
    dlat = (lat - ref_lat) * math.pi / 180
    dlon = (lon - ref_lon) * math.pi / 180
    a = (math.sin(dlat/2)**2
         + math.cos(lat*math.pi/180) * math.cos(ref_lat*math.pi/180) * math.sin(dlon/2)**2)
    err_km = 2 * RADIUS_KM * math.asin(min(1, math.sqrt(a)))
    print(f'  Error : {err_km:.0f} km')


if __name__ == '__main__':
    main()

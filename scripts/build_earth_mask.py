"""Genera frontend/public/textures/earth_mask.png a partir de los datos
vectoriales Natural Earth 10m (que YA están en OGPRJECT/data/).

La máscara por brillo de la foto satelital pierde islas pequeñas (Pitcairn,
Ducie, Easter) porque son sub-pixel. Rasterizando polígonos vectoriales
preservamos todo: el algoritmo encuentra el verdadero Punto Nemo a 2688 km
en lugar del falso 5350 km.

Convención: BLANCO (255) = tierra, NEGRO (0) = océano.
"""
from __future__ import annotations

import json
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC_FILES = [
    ROOT / 'OGPRJECT' / 'data' / 'ne_10m_land.json',
    ROOT / 'OGPRJECT' / 'data' / 'ne_10m_minor_islands.json',
]
DEST = ROOT / 'frontend' / 'public' / 'textures' / 'earth_mask.png'
WIDTH, HEIGHT = 2048, 1024


def parse_rings(coords):
    """Polygon `coordinates` → lista de anillos [[lon, lat], ...]."""
    if isinstance(coords, list):
        if not coords:
            return []
        first = coords[0]
        # Caso 1: lista plana de [lon, lat]
        if isinstance(first, list) and len(first) == 2 and isinstance(first[0], (int, float)):
            return [coords]
        # Caso 2: lista de rings (cada ring es lista de [lon, lat])
        if isinstance(first, list) and first and isinstance(first[0], list):
            return [r for r in coords if isinstance(r, list)]
    return []


def iter_rings(feature):
    """Yields rings (list of [lon, lat]) para Polygon o MultiPolygon."""
    g = feature.get('geometry')
    if not g:
        return
    t = g.get('type')
    c = g.get('coordinates')
    if t == 'Polygon':
        yield from parse_rings(c)
    elif t == 'MultiPolygon':
        for poly in c:
            yield from parse_rings(poly)


def project(lon: float, lat: float) -> tuple[float, float]:
    """Equirectangular: lat=90 → y=0, lat=-90 → y=H. lon=-180 → x=0."""
    x = (lon + 180.0) * WIDTH / 360.0
    y = (90.0 - lat) * HEIGHT / 180.0
    return x, y


def close_polar_ring(ring: list) -> list:
    """Si un polígono cruza el antimeridiano Y alcanza latitudes polares,
    inserta vértices de cierre en el polo para que PIL.polygon llene bien
    el interior (Antarctica).

    Detecta crossings entre vertices consecutivos cuya longitud salta >180°.
    """
    if not any(p[1] < -60 for p in ring) and not any(p[1] > 60 for p in ring):
        return ring
    out = []
    n = len(ring)
    for i in range(n):
        lon, lat = ring[i]
        out.append((lon, lat))
        nxt = ring[(i + 1) % n]
        if abs(nxt[0] - lon) > 180:
            # Detectamos lado polar: si la mayoría de vertices están al sur,
            # cerramos por el polo sur; si no, por el polo norte.
            south_count = sum(1 for p in ring if p[1] < 0)
            pole_lat = -90 if south_count > n / 2 else 90
            if lon > 0:
                out.append((180, lat))
                out.append((180, pole_lat))
                out.append((-180, pole_lat))
                out.append((-180, nxt[1]))
            else:
                out.append((-180, lat))
                out.append((-180, pole_lat))
                out.append((180, pole_lat))
                out.append((180, nxt[1]))
    return out


def main() -> None:
    mask = Image.new('L', (WIDTH, HEIGHT), 0)   # todo océano por defecto
    draw = ImageDraw.Draw(mask)

    total_polys = 0
    for src in SRC_FILES:
        if not src.exists():
            print(f'  [skip] {src} no existe')
            continue
        print(f'  Cargando {src.name} ...')
        with src.open() as fh:
            j = json.load(fh)
        for feat in j.get('features', []):
            for ring in iter_rings(feat):
                if len(ring) < 3:
                    continue
                # Cierra polos antes de proyectar (Antarctica & Co.)
                ring = close_polar_ring(ring)
                pts = [project(p[0], p[1]) for p in ring]

                xs = [p[0] for p in pts]
                spread = max(xs) - min(xs)
                if spread > WIDTH * 0.6:
                    # Polígono que cruza el antimeridiano: lo dibujamos
                    # también desplazado ±W para que el contenido del lado
                    # opuesto se rellene correctamente al recortar.
                    for shift in (-WIDTH, 0, +WIDTH):
                        draw.polygon([(p[0] + shift, p[1]) for p in pts], fill=255)
                else:
                    draw.polygon(pts, fill=255)
                total_polys += 1
    print(f'  Polígonos dibujados: {total_polys:,}')

    # Histograma rápido
    h = mask.histogram()
    print(f'  Pixeles blancos (tierra): {h[255]:,}  ({h[255]/(WIDTH*HEIGHT):.1%})')
    print(f'  Pixeles negros  (océano): {h[0]:,}  ({h[0]/(WIDTH*HEIGHT):.1%})')

    DEST.parent.mkdir(parents=True, exist_ok=True)
    mask.save(DEST, optimize=True)
    print(f'  -> {DEST.relative_to(ROOT)}')


if __name__ == '__main__':
    main()

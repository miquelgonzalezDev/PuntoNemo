"""Encuentra el ring específico de Antarctica y muestra sus primeros y
últimos vértices para saber si está bien cerrado."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'OGPRJECT' / 'data' / 'ne_10m_land.json'

j = json.load(SRC.open())

def iter_polys(geom):
    t = geom['type']; c = geom['coordinates']
    if t == 'Polygon':
        yield c
    elif t == 'MultiPolygon':
        for p in c: yield p

candidates = []
for fi, feat in enumerate(j['features']):
    for pi, poly in enumerate(iter_polys(feat['geometry'])):
        outer = poly[0]  # exterior ring
        lats = [p[1] for p in outer]
        if min(lats) < -75:   # toca polo sur
            candidates.append((fi, pi, len(outer), min(lats), max(lats), outer))

candidates.sort(key=lambda c: -c[2])
print(f'Polígonos con vértices south of -75:')
for fi, pi, n, lo, hi, _ in candidates[:5]:
    print(f'  feat#{fi} poly#{pi}  pts={n:6d}  lat=[{lo:+7.2f},{hi:+7.2f}]')

if candidates:
    fi, pi, n, _, _, outer = candidates[0]
    print(f'\nPrimeros 6 vertices de feat#{fi} poly#{pi}:')
    for p in outer[:6]: print(f'  {p}')
    print(f'Últimos 6 vertices:')
    for p in outer[-6:]: print(f'  {p}')

    # Histograma de lon para ver cómo está distribuida
    bins = [0]*8
    for p in outer:
        b = int((p[0]+180)/45)
        bins[min(7, b)] += 1
    print(f'Vertices por banda de longitud (45° cada banda):')
    for i, c in enumerate(bins):
        print(f'  [{-180+i*45:+4d}, {-180+(i+1)*45:+4d})  {c:6d}  {"#"*(c*30//max(bins))}')

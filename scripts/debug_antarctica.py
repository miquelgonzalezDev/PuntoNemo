"""Verifica por qué Antarctica no se rasteriza bien.

Cuenta vértices y muestra rango de lat/lon de cada polígono `feature[0]`
(que normalmente es Antarctica).
"""
import json
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'OGPRJECT' / 'data' / 'ne_10m_land.json'
MASK = ROOT / 'frontend' / 'public' / 'textures' / 'earth_mask.png'

j = json.load(SRC.open())
print('Features:', len(j['features']))
for i, feat in enumerate(j['features']):
    g = feat['geometry']
    t = g['type']
    c = g['coordinates']

    def all_pts(c):
        # Recursively flatten to (lon, lat) pairs
        if isinstance(c, list):
            if c and isinstance(c[0], (int, float)) and len(c) == 2:
                yield c
            else:
                for sub in c:
                    yield from all_pts(sub)

    pts = list(all_pts(c))
    if not pts: continue
    lons = [p[0] for p in pts]
    lats = [p[1] for p in pts]
    name = (feat.get('properties') or {}).get('NAME') or (feat.get('properties') or {}).get('name') or f'feat[{i}]'
    print(f'#{i:3d} {t:13s} pts={len(pts):>6}  lat=[{min(lats):+7.2f},{max(lats):+7.2f}]  lon=[{min(lons):+8.2f},{max(lons):+8.2f}]  {name}')
    if i > 4:
        break

# Verifica varios puntos Antarctica en la máscara actual
print('\nProbando varios puntos Antarctica en la máscara:')
img = Image.open(MASK).convert('L')
w, h = img.size
def at(lat, lon):
    x = max(0, min(w-1, int((lon+180)*w/360)))
    y = max(0, min(h-1, int((90-lat)*h/180)))
    return img.getpixel((x, y))

probes = [(-65, -123), (-70, -123), (-73, -123), (-75, -123), (-78, -123), (-80, 0), (-85, 50), (-89, 0)]
for la, lo in probes:
    v = at(la, lo)
    print(f'  ({la:+4d}, {lo:+5d}) -> {v:3d}  {"LAND" if v>128 else "OCEAN"}')

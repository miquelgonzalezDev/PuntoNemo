#!/usr/bin/env python3
"""Descarga texturas planetarias y genera sus máscaras mar/tierra B/N.

Las texturas vienen de solarsystemscope.com (CC-BY 4.0) y Wikimedia (NASA, dominio público).
Las máscaras se generan analizando la textura:
  - Tierra: detectamos píxeles azules -> océano (negro).
  - Resto: usamos brillo (luma) bajo umbral -> "océano" basáltico/oscuro.

Uso:
    python scripts/download_textures.py
    python scripts/download_textures.py --planet earth   # solo uno
    python scripts/download_textures.py --force          # re-descarga

Coloca todo en frontend/public/textures/.
"""
from __future__ import annotations

import argparse
import sys
from dataclasses import dataclass
from pathlib import Path
from urllib.request import Request, urlopen

try:
    from PIL import Image
except ImportError:
    sys.exit('Falta Pillow.   ->   pip install pillow')


ROOT = Path(__file__).resolve().parent.parent
DEST = ROOT / 'frontend' / 'public' / 'textures'


@dataclass
class Texture:
    planet_id: str
    url: str
    mask_method: str   # 'blue' | 'luma'
    threshold: int     # 0–255 (luma) o 0-100 (saturación para blue)


CATALOG: list[Texture] = [
    Texture('earth',
            'https://www.solarsystemscope.com/textures/download/8k_earth_daymap.jpg',
            'blue', 0),
    Texture('mars',
            'https://www.solarsystemscope.com/textures/download/8k_mars.jpg',
            'luma', 96),
    Texture('moon',
            'https://www.solarsystemscope.com/textures/download/8k_moon.jpg',
            'luma', 92),
    Texture('venus',
            'https://www.solarsystemscope.com/textures/download/8k_venus_surface.jpg',
            'luma', 130),
    Texture('mercury',
            'https://www.solarsystemscope.com/textures/download/8k_mercury.jpg',
            'luma', 95),
    Texture('pluto',
            # Cylindrical color mosaic by New Horizons (LORRI+MVIC)
            'https://commons.wikimedia.org/wiki/Special:FilePath/'
            'Pluto%20color%20mapmosaic.jpg?width=2048',
            'luma', 95),
    Texture('cretaceous',
            # Earth in the Aptian Age (120 Ma, mid-Cretaceous).
            # Equirectangular paleographic reconstruction, public-domain
            # scientific work uploaded to Wikimedia.
            'https://commons.wikimedia.org/wiki/Special:FilePath/'
            'Rectilinear%20Paleographic%20Map%20of%20Earth%2C%20120%20Ma%20%28Aptian%20Age%29.jpg?width=4096',
            'blue', 0),
    Texture('europa',
            # Voyager + Galileo SSI cylindrical mosaic of Europa.
            # Dark lineae (cracks where briny subsurface water seeps up)
            # become our 'ocean' / search region via luma threshold.
            'https://commons.wikimedia.org/wiki/Special:FilePath/'
            'Europa%20Voyager%20GalileoSSI%20global%20mosaic.jpg?width=2048',
            'luma', 140),
    Texture('titan',
            # Mapa global cilíndrico Cassini ISS junio 2015 (PIA19658).
            # La máscara real la genera scripts/build_titan_mask.py con
            # coordenadas conocidas de los mares; aquí la 'luma' se ignora
            # porque sobreescribimos titan_mask.png después.
            'https://commons.wikimedia.org/wiki/Special:FilePath/'
            'PIA19658-SaturnMoon-TitanGlobalMap-June2015.jpg?width=2048',
            'luma', 70),
]


UA = 'Mozilla/5.0 WhereIsNemo/0.1 (+https://github.com/Miquel44/PuntoNemo)'


def download(url: str, dest: Path, force: bool = False) -> bool:
    if dest.exists() and not force:
        print(f'  [skip ] {dest.name} ya existe')
        return False
    print(f'  [get  ] {url}')
    req = Request(url, headers={'User-Agent': UA})
    with urlopen(req, timeout=30) as r, open(dest, 'wb') as f:
        while chunk := r.read(8192):
            f.write(chunk)
    print(f'         -> {dest.relative_to(ROOT)} ({dest.stat().st_size/1024:.0f} KB)')
    return True


def generate_mask(texture_path: Path, mask_path: Path, method: str, threshold: int) -> None:
    """Genera máscara B/N desde la textura.

    Convención: BLANCO = tierra, NEGRO = océano (lo que espera el worker).
    """
    img = Image.open(texture_path).convert('RGB')
    w, h = img.size
    pixels = img.load()
    mask = Image.new('L', (w, h), 0)
    m = mask.load()

    if method == 'blue':
        # Detección de agua para Tierra: el azul dominante con el rojo bajo.
        # Heurística que funciona razonablemente en mapas de día estándar.
        for y in range(h):
            for x in range(w):
                r, g, b = pixels[x, y]
                # Agua si b > r * 1.15 AND b > g * 1.05 AND r < 110
                # (umbrales ajustados para los mapas de solarsystemscope)
                is_water = (b > r * 1.15 and b > g * 1.05 and r < 110)
                m[x, y] = 0 if is_water else 255
    else:
        # 'luma': brillo bajo umbral -> "océano" (sólo es ficción, no agua real).
        for y in range(h):
            for x in range(w):
                r, g, b = pixels[x, y]
                luma = int(0.299 * r + 0.587 * g + 0.114 * b)
                m[x, y] = 0 if luma < threshold else 255

    mask.save(mask_path, optimize=True)
    print(f'         -> {mask_path.relative_to(ROOT)}  ({method}, thr={threshold})')


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--planet', default=None, help='Solo descargar este planeta')
    parser.add_argument('--force', action='store_true', help='Re-descargar y regenerar')
    args = parser.parse_args()

    DEST.mkdir(parents=True, exist_ok=True)

    targets = CATALOG
    if args.planet:
        targets = [t for t in CATALOG if t.planet_id == args.planet]
        if not targets:
            sys.exit(f'Planeta desconocido: {args.planet}')

    print(f'-> Destino: {DEST}')
    for tex in targets:
        print(f'\n== {tex.planet_id} ==')
        texture_path = DEST / f'{tex.planet_id}.jpg'
        mask_path    = DEST / f'{tex.planet_id}_mask.png'

        downloaded = download(tex.url, texture_path, force=args.force)

        # Tierra y Titán usan máscaras especiales (vector / sintética).
        # No las regeneramos por brillo — sólo descargamos la textura.
        # Mars también: el mask lo genera build_mars_mask.py desde MOLA.
        if tex.planet_id in ('earth', 'titan', 'mars'):
            print(f'  [keep ] máscara de {tex.planet_id} se genera con '
                  f'scripts/build_{tex.planet_id}_mask.py')
        elif args.force or downloaded or not mask_path.exists():
            generate_mask(texture_path, mask_path, tex.mask_method, tex.threshold)
        else:
            print(f'  [skip ] {mask_path.name} ya existe')

    print('\nListo.')


if __name__ == '__main__':
    main()

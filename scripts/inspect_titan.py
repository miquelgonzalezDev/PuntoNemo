"""Inspecciona la máscara y textura de Titán: dónde están sus 'lagos' negros."""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
MASK = ROOT / 'frontend' / 'public' / 'textures' / 'titan_mask.png'
TEX  = ROOT / 'frontend' / 'public' / 'textures' / 'titan.jpg'

img = Image.open(MASK).convert('L')
w, h = img.size
hist = img.histogram()
print(f'Titan mask: {w}x{h}')
print(f'  pixeles negros (lago): {hist[0]:,}  ({hist[0]/(w*h):.1%})')
print(f'  pixeles blancos (tierra): {hist[255]:,}  ({hist[255]/(w*h):.1%})')

print('\nLagos conocidos de Titán (debería ser NEGRO/lago):')
def at(lat, lon):
    x = int((lon + 180) * w / 360)
    y = int((90 - lat) * h / 180)
    return img.getpixel((x, y))

lakes = [
    ('Kraken Mare',  68.0, -50.0),
    ('Ligeia Mare',  79.0, -112.0),
    ('Punga Mare',   85.0, -21.0),
    ('Ontario Lacus', -72.0, -180.0),   # único lago grande del polo sur
]
for name, la, lo in lakes:
    v = at(la, lo)
    print(f'  {name:14s} ({la:+6.1f}, {lo:+7.1f})  v={v:3d}  {"LAGO" if v < 128 else "TIERRA"}')

print('\nMuestras del polo norte (esperamos zona oscura):')
for la in (75, 80, 85, 89):
    row = [img.getpixel((int((lo+180)*w/360) % w, int((90-la)*h/180))) for lo in range(-180, 180, 30)]
    print(f'  lat={la:+3d}: {row}')

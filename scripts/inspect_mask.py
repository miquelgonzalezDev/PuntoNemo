"""Inspecciona la máscara Tierra: verifica si pixeles en coordenadas
conocidas (continentes, islas, océanos) están bien clasificados."""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
MASK = ROOT / 'frontend' / 'public' / 'textures' / 'earth_mask.png'
img = Image.open(MASK).convert('L')
w, h = img.size
print(f'Mask: {w}x{h}  mode=L')

def at(lat, lon):
    x = int((lon + 180) * w / 360)
    y = int((90 - lat) * h / 180)
    x = max(0, min(w - 1, x))
    y = max(0, min(h - 1, y))
    return img.getpixel((x, y)), (x, y)

probes = [
    ('Santiago (Chile coast)', -33.45, -70.7),
    ('Lima (Peru coast)',      -12.04, -77.03),
    ('Easter Island',          -27.12, -109.36),
    ('Pitcairn Island',        -25.07, -130.10),
    ('Ducie Island',           -24.68, -124.79),
    ('Tahiti',                 -17.65, -149.43),
    ('Hawaii',                 +21.30, -157.85),
    ('Antarctica (Marie Byrd)', -75.0, -123.0),
    ('Nemo Point real',        -48.876, -123.393),
    ('NemoMyResult',           -23.32, -127.72),
    ('Mid-Atlantic',           +30.0, -40.0),
    ('Sahara',                 +23.0, +13.0),
    ('Amazon',                 -3.0,  -60.0),
    ('Europe (Spain)',         +40.0, -3.0),
]
print(f'{"location":28} {"lat":>8} {"lon":>9}  px (x,y)   value   guess')
for name, lat, lon in probes:
    val, (x, y) = at(lat, lon)
    guess = 'LAND' if val > 128 else 'OCEAN'
    print(f'{name:28} {lat:8.2f} {lon:9.2f}  ({x:4d},{y:4d})  {val:3d}   {guess}')

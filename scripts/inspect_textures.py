"""Quick visual checks of mars.jpg and pluto.jpg."""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
TEX_DIR = ROOT / 'frontend' / 'public' / 'textures'

for name in ('mars.jpg', 'pluto.jpg'):
    p = TEX_DIR / name
    img = Image.open(p)
    print(f'\n{name}: {img.size}  mode={img.mode}  size={p.stat().st_size//1024} KB')
    # Sample center-row colors across columns
    w, h = img.size
    rgb = img.convert('RGB')
    print('  Center row mean RGB at x=0%, 25%, 50%, 75%, 100%:')
    for frac in (0.0, 0.25, 0.5, 0.75, 0.99):
        x = int(frac * (w - 1))
        r, g, b = rgb.getpixel((x, h // 2))
        print(f'    x={x:4d}: ({r:3d}, {g:3d}, {b:3d})')

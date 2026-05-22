"""Quick check on Cretaceous mask: ratio + a few sample probe points."""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
img = Image.open(ROOT / 'frontend' / 'public' / 'textures' / 'cretaceous_mask.png').convert('L')
tex = Image.open(ROOT / 'frontend' / 'public' / 'textures' / 'cretaceous.jpg').convert('RGB')
print('mask:', img.size, '  texture:', tex.size)
h = img.histogram()
print(f'  black (search): {h[0]:,}  ({h[0] / (img.size[0]*img.size[1]) * 100:.1f}%)')
print(f'  white (land):   {h[255]:,}  ({h[255] / (img.size[0]*img.size[1]) * 100:.1f}%)')

# Probe some pixels in expected ocean (mid-Pacific) and expected land
w, h = img.size

def at(lat, lon, label):
    x = int((lon + 180) * w / 360)
    y = int((90 - lat) * h / 180)
    v = img.getpixel((x, y))
    rgb = tex.resize(img.size).getpixel((x, y))
    print(f'  {label:30}  ({lat:+5.1f}, {lon:+6.1f})  rgb={rgb}  mask={v}  {"LAND" if v > 128 else "OCEAN"}')

at(0, -150, 'Pacific (should be ocean)')
at(0, -30, 'Atlantic (should be ocean)')
at(0, 80, 'Indian Ocean (should be ocean)')
at(30, -100, 'N America (should be land)')
at(0, 20, 'Africa-ish (should be land)')
at(-30, 130, 'Australia (should be land)')
at(70, 0, 'High Arctic')
at(-70, 0, 'Antarctica')

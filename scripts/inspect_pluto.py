"""Diagnose the Pluto texture: dimensions, coverage, sample row colours."""
from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
img = Image.open(ROOT / 'frontend' / 'public' / 'textures' / 'pluto.jpg').convert('RGB')
print('Size:', img.size, '  ratio:', img.size[0] / img.size[1])
arr = np.array(img, dtype=np.float32)
w, h = img.size

# Brightness distribution
luma = 0.299*arr[:,:,0] + 0.587*arr[:,:,1] + 0.114*arr[:,:,2]
print(f'Luma: min={luma.min():.0f}  mean={luma.mean():.0f}  max={luma.max():.0f}')

# Check per-column brightness to see if one hemisphere is dark
col_means = luma.mean(axis=0)
print('Column-wise luma means at x = 0%, 12.5%, 25%, 37.5%, 50%, 62.5%, 75%, 87.5%, 99%:')
for frac in [0.0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 0.99]:
    x = int(frac * (w - 1))
    print(f'  x={x:5d} ({frac*100:5.1f}%):  mean luma = {col_means[x]:5.1f}')

# Polar coverage check — first and last rows should be near-uniform (poles)
top_row = arr[0]; bot_row = arr[-1]
print(f'\nTop row (north pole area): mean RGB ({top_row[:,0].mean():.0f},{top_row[:,1].mean():.0f},{top_row[:,2].mean():.0f})  std luma = {luma[0].std():.1f}')
print(f'Bot row (south pole area): mean RGB ({bot_row[:,0].mean():.0f},{bot_row[:,1].mean():.0f},{bot_row[:,2].mean():.0f})  std luma = {luma[-1].std():.1f}')
print(f'(low std => uniform pole patch as expected; high std => longitudinal variation, suggesting a non-equirectangular projection)')

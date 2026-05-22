"""Patch the New Horizons Pluto mosaic.

New Horizons could only image one hemisphere of Pluto well — the south
polar region is solid BLACK (no data) in the available cylindrical
mosaic. That:
  1) Looks like a broken half-sphere on the 3D render
  2) Gets classified as low-albedo 'ocean' by the mask heuristic,
     so the Nemo Point falsely lands in the south polar void

Fix:
  - Detect the all-black region at the bottom
  - Fade-fill it with a neutral Pluto-coloured gray (matches the average
    of the existing terrain just above the void)
  - Regenerate the mask from the patched texture
"""
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
TEX  = ROOT / 'frontend' / 'public' / 'textures'
SRC  = TEX / 'pluto.jpg'

img = Image.open(SRC).convert('RGB')
arr = np.array(img, dtype=np.float32)
h, w, _ = arr.shape

# Detect rows that are essentially all-black (data gap)
row_mean_luma = (0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]).mean(axis=1)
DATA_THRESHOLD = 5.0
data_rows = np.where(row_mean_luma > DATA_THRESHOLD)[0]
last_data_row = data_rows.max() if data_rows.size else h - 1
print(f'Pluto image: {w}x{h}')
print(f'Last row with real data: {last_data_row} of {h - 1}'
      f' (south pole gap: {h - 1 - last_data_row} rows = '
      f'{(h - 1 - last_data_row) / h * 100:.1f}% of height)')

# Sample fill colour from the WELL-LIT mid-latitudes (rows 30-50% of the
# image), away from the fading southern edge. That gives a representative
# Pluto-surface colour for the missing polar cap.
mid_band = arr[int(h * 0.30):int(h * 0.55)]
# Only use pixels that aren't black themselves (in case of any noise)
mb_flat = mid_band.reshape(-1, 3)
mb_lum = 0.299 * mb_flat[:, 0] + 0.587 * mb_flat[:, 1] + 0.114 * mb_flat[:, 2]
fill_colour = mb_flat[mb_lum > 30].mean(axis=0)
print(f'Polar fill colour (gray-tan): RGB ({fill_colour[0]:.0f}, {fill_colour[1]:.0f}, {fill_colour[2]:.0f})')

# Add a tiny bit of brightness noise so the polar cap doesn't look like
# a perfect plate.
rng = np.random.default_rng(seed=42)
gap_start = last_data_row + 1
gap_h = h - gap_start
if gap_h > 0:
    noise = rng.normal(0, 6, (gap_h, w, 3))
    patch = np.clip(fill_colour + noise, 0, 255)
    # Fade the seam: blend over a 30-row band above the gap
    fade = min(30, last_data_row)
    for i in range(fade):
        t = i / fade
        row = last_data_row - fade + 1 + i
        # As we approach the gap, push the row colour toward the fill
        arr[row] = arr[row] * (1 - t * 0.7) + fill_colour * (t * 0.7)
    arr[gap_start:h] = patch

arr = np.clip(arr, 0, 255).astype(np.uint8)
patched = Image.fromarray(arr)
# Slight Gaussian blur on just the patched region so it blends in.
mask_blur = Image.new('L', (w, h), 0)
for y in range(last_data_row - 10, h):
    if y >= 0:
        for x in range(w):
            mask_blur.putpixel((x, y), 255)
# Apply blur to whole image then composite
blurred = patched.filter(ImageFilter.GaussianBlur(radius=1.2))
patched.paste(blurred, (0, 0), mask_blur)

patched.save(SRC, quality=92, optimize=True)
print(f'Patched -> {SRC.relative_to(ROOT)}  ({SRC.stat().st_size/1024:.0f} KB)')

# Re-generate the mask now that the fake polar fill is present (will be
# classified as 'land' because of the higher luma).
arr2 = np.array(patched, dtype=np.float32)
luma2 = 0.299 * arr2[:, :, 0] + 0.587 * arr2[:, :, 1] + 0.114 * arr2[:, :, 2]
thr = float(np.quantile(luma2, 0.30))   # 30% darkest as ocean (Sputnik Planitia)
mask = (luma2 > thr).astype(np.uint8) * 255
Image.fromarray(mask, mode='L').save(TEX / 'pluto_mask.png', optimize=True)
pct_black = (mask == 0).mean() * 100
print(f'Mask regenerated  thr={thr:.1f}  black={pct_black:.1f}%')

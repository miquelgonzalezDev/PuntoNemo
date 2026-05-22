"""Reproject a Mollweide-projection map (oval) to equirectangular (2:1).

Equirectangular is the only projection that wraps cleanly onto a sphere
in Three.js. Mollweide is an equal-area projection where the world is
shown as an ellipse.

Math:
  Given lat phi and lon lambda, Mollweide forward projection is:
      2*theta + sin(2*theta) = pi * sin(phi)
      x = (2*sqrt(2) / pi) * lambda * cos(theta)
      y = sqrt(2) * sin(theta)
  with x in [-2sqrt(2), 2sqrt(2)] and y in [-sqrt(2), sqrt(2)].

  Theta is found by Newton-Raphson iteration on:
      f(theta) = 2*theta + sin(2*theta) - pi*sin(phi)
      f'(theta) = 2 + 2*cos(2*theta)

For inverse mapping (equirect -> sample Mollweide) we iterate over each
output pixel, compute the Mollweide (x, y), normalise into source-image
pixel coords, and sample with bilinear interpolation.

This assumes the source PNG is exactly the bounding rectangle of the
ellipse (no padding). Wikimedia paleographic maps are typically packed
this way; if not, the result will be slightly off-aspect.
"""
from __future__ import annotations

import sys
from pathlib import Path

try:
    import numpy as np
    from PIL import Image
except ImportError:
    sys.exit('Need pillow + numpy:   pip install pillow numpy')


def mollweide_to_equirect(
    src_path: Path,
    dst_path: Path,
    out_w: int = 2048,
    out_h: int = 1024,
    iterations: int = 8,
) -> None:
    src = np.array(Image.open(src_path).convert('RGB'))
    in_h, in_w = src.shape[:2]

    # Output pixel grid -> lat/lon centres
    px = np.arange(out_w)
    py = np.arange(out_h)
    lon = -180.0 + (px + 0.5) * 360.0 / out_w
    lat = 90.0 - (py + 0.5) * 180.0 / out_h
    LON, LAT = np.meshgrid(lon, lat)         # (out_h, out_w)

    phi = np.radians(LAT)
    lam = np.radians(LON)

    # Newton-Raphson for theta (auxiliary Mollweide angle)
    sin_phi = np.sin(phi)
    theta = phi.copy()                       # good initial guess
    for _ in range(iterations):
        denom = 2.0 + 2.0 * np.cos(2.0 * theta)
        # Guard against division by zero at the poles
        denom = np.where(np.abs(denom) < 1e-9, 1e-9, denom)
        delta = (2.0 * theta + np.sin(2.0 * theta) - np.pi * sin_phi) / denom
        theta -= delta

    sqrt2 = np.sqrt(2.0)
    x = (2.0 * sqrt2 / np.pi) * lam * np.cos(theta)
    y = sqrt2 * np.sin(theta)

    # Normalise to source-image pixel coordinates
    # x in [-2sqrt(2), 2sqrt(2)]  ->  [0, in_w)
    # y in [sqrt(2), -sqrt(2)]    ->  [0, in_h)   (image-y is downward)
    mx = (x + 2.0 * sqrt2) / (4.0 * sqrt2) * in_w
    my = (sqrt2 - y)        / (2.0 * sqrt2) * in_h

    # Bilinear sampling
    mx = np.clip(mx, 0.0, in_w - 1.0001)
    my = np.clip(my, 0.0, in_h - 1.0001)
    x0 = mx.astype(np.int32)
    y0 = my.astype(np.int32)
    x1 = x0 + 1
    y1 = y0 + 1
    wx = (mx - x0).astype(np.float32)
    wy = (my - y0).astype(np.float32)
    wx = wx[..., None]
    wy = wy[..., None]

    src_f = src.astype(np.float32)
    a = src_f[y0, x0]
    b = src_f[y0, x1]
    c = src_f[y1, x0]
    d = src_f[y1, x1]
    out = (a * (1 - wx) * (1 - wy)
         + b * wx       * (1 - wy)
         + c * (1 - wx) * wy
         + d * wx       * wy)
    out = np.clip(out, 0, 255).astype(np.uint8)

    # --- Trim Mollweide ellipse outline artifacts ---
    # The source Mollweide has a thin white outline of the ellipse boundary.
    # That outline gets sampled at the equirectangular extremes (poles + the
    # left/right edges where lon=±180 maps to the ellipse perimeter), so it
    # shows up as bright bands at top/bottom/left/right. We replace those
    # edge pixels with the nearest interior pixel, eliminating the artifact
    # AND making the algorithm not see false 'land'.
    trim = 6
    for d in range(trim):
        out[d]              = out[trim]
        out[out_h - 1 - d]  = out[out_h - 1 - trim]
        out[:, d]           = out[:, trim]
        out[:, out_w - 1 - d] = out[:, out_w - 1 - trim]

    Image.fromarray(out).save(dst_path, quality=92, optimize=True)
    print(f'  {src_path.name}  ->  {dst_path.name}  ({in_w}x{in_h} mollweide -> {out_w}x{out_h} equirect, edges trimmed)')


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('src', type=Path)
    parser.add_argument('dst', type=Path)
    parser.add_argument('--w', type=int, default=2048)
    parser.add_argument('--h', type=int, default=1024)
    args = parser.parse_args()
    mollweide_to_equirect(args.src, args.dst, out_w=args.w, out_h=args.h)

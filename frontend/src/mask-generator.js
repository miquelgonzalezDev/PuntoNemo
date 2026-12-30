// Auto mask generator for user-uploaded textures.
//
// Derives a B/W mask from a colour texture in the browser:
//   - 'blue': water = blue-dominant pixels (Earth-style maps)
//   - 'luma': water = darkest 30% of pixels by luminance (via O(n) 256-bin histogram)
//
// Handles transparent PNG pixels cleanly (composites alpha over dark ocean / flags
// uniform zero-variance images instead of silently outputting all-black).

const BLUE_RATIO_TRIGGER = 0.08;
const LUMA_PERCENTILE    = 0.30;

export function generateMaskFromTexture(src, opts = {}) {
  const data = src.data;
  const width = src.width;
  const height = src.height;
  const n = width * height;
  const requested = opts.method || 'auto';

  let bluePixels = 0;
  let opaquePixels = 0;
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    const a = data[k + 3];
    if (a < 16) continue;
    opaquePixels++;
    const r = data[k];
    const g = data[k + 1];
    const b = data[k + 2];
    if (b > r * 1.15 && b > g * 1.05 && r < 110) bluePixels++;
  }
  const denom = Math.max(1, opaquePixels);
  const blueRatio = bluePixels / denom;
  const method = requested === 'auto'
    ? (blueRatio >= BLUE_RATIO_TRIGGER ? 'blue' : 'luma')
    : requested;

  const out = new Uint8ClampedArray(n * 4);
  let threshold = NaN;
  let warning = null;

  if (method === 'blue') {
    for (let i = 0; i < n; i++) {
      const k = i * 4;
      const a = data[k + 3];
      const r = data[k];
      const g = data[k + 1];
      const b = data[k + 2];
      // Transparent pixels count as search region (water/empty).
      const isWater = a < 16 || (b > r * 1.15 && b > g * 1.05 && r < 110);
      const v = isWater ? 0 : 255;
      out[k] = v; out[k + 1] = v; out[k + 2] = v; out[k + 3] = 255;
    }
  } else {
    // O(n) 256-bin luminance histogram (zero sort allocation, <2ms for 1M px).
    const lumas = new Uint8Array(n);
    const hist = new Uint32Array(256);
    let minL = 255;
    let maxL = 0;

    for (let i = 0; i < n; i++) {
      const k = i * 4;
      const a = data[k + 3] / 255;
      const l = Math.round(
        (0.299 * data[k] + 0.587 * data[k + 1] + 0.114 * data[k + 2]) * a,
      );
      lumas[i] = l;
      hist[l]++;
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }

    if (minL === maxL) {
      warning = 'Uploaded image has uniform brightness — auto-mask cannot separate land from ocean.';
      const v = maxL > 127 ? 255 : 0;
      for (let i = 0; i < n; i++) {
        const k = i * 4;
        out[k] = v; out[k + 1] = v; out[k + 2] = v; out[k + 3] = 255;
      }
      threshold = maxL;
    } else {
      threshold = histogramPercentile(hist, n, opts.lumaPercentile ?? LUMA_PERCENTILE);
      for (let i = 0; i < n; i++) {
        const v = lumas[i] > threshold ? 255 : 0;
        const k = i * 4;
        out[k] = v; out[k + 1] = v; out[k + 2] = v; out[k + 3] = 255;
      }
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const imageData = ctx.createImageData(width, height);
  imageData.data.set(out);
  ctx.putImageData(imageData, 0, 0);

  return {
    imageData,
    dataUrl: canvas.toDataURL('image/png'),
    method,
    blueRatio,
    threshold,
    warning,
  };
}

function histogramPercentile(hist, total, p) {
  const target = Math.max(1, Math.floor(p * total));
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target) return v;
  }
  return 255;
}

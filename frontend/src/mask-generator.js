// Auto mask generator for user-uploaded textures.
//
// When the user provides ONLY a visual texture (no separate B/W mask),
// we derive a mask from the texture in the browser. The mask resolution
// matches the texture resolution exactly — a 4K texture yields a 4K
// mask, a 512px texture yields a 512px mask. Detail quality depends on
// the source: a clean Earth-style daymap gives a crisp coastline; a
// sphere render or a noisy photo gives a noisy mask.
//
// Two detection methods, mirroring scripts/download_textures.py:
//
//   - 'blue': water = blue-dominant pixels (works on Earth-style maps
//     where oceans are clearly blue). Heuristic identical to the Python
//     pipeline so the catalogue planets and user uploads classify
//     consistently.
//
//   - 'luma': water = darkest 30 % of pixels by brightness. Works for
//     monochrome bodies (Mars-style, lunar maria, Pluto, anything where
//     "search region" is just "the dim parts").
//
// We auto-pick: if ≥ 8 % of pixels look blue-dominant, use 'blue';
// otherwise fall back to 'luma'. The chosen method is reported back so
// the UI can tell the user what the algorithm assumed.

const BLUE_RATIO_TRIGGER = 0.08;   // ≥ this fraction blue → 'blue' method
const LUMA_PERCENTILE    = 0.30;   // darkest 30 % → ocean / search region

/**
 * Generate a B/W mask ImageData from a colour texture ImageData.
 *
 * @param {ImageData|{data,width,height}} src   Source colour image.
 * @param {object} [opts]
 * @param {'auto'|'blue'|'luma'} [opts.method='auto']
 * @param {number} [opts.lumaPercentile]  Override the 30 % default.
 * @returns {{
 *   imageData: ImageData,
 *   dataUrl:   string,         // PNG data URL ready for Three.js
 *   method:    'blue'|'luma',
 *   blueRatio: number,
 *   threshold: number          // luma cut-off used (NaN for blue method)
 * }}
 */
export function generateMaskFromTexture(src, opts = {}) {
  const data   = src.data;
  const width  = src.width;
  const height = src.height;
  const n      = width * height;
  const requested = opts.method || 'auto';

  // 1) Count blue-dominant pixels to choose the method (when auto).
  let bluePixels = 0;
  for (let i = 0; i < n; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    if (b > r * 1.15 && b > g * 1.05 && r < 110) bluePixels++;
  }
  const blueRatio = bluePixels / n;
  const method = requested === 'auto'
    ? (blueRatio >= BLUE_RATIO_TRIGGER ? 'blue' : 'luma')
    : requested;

  // 2) Build the mask.
  const out = new Uint8ClampedArray(n * 4);
  let threshold = NaN;

  if (method === 'blue') {
    for (let i = 0; i < n; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      const isWater = (b > r * 1.15 && b > g * 1.05 && r < 110);
      const v = isWater ? 0 : 255;
      const k = i * 4;
      out[k] = v; out[k + 1] = v; out[k + 2] = v; out[k + 3] = 255;
    }
  } else {
    // Compute a single threshold via percentile so the result is
    // robust to overall image brightness (a dark Mars and a bright
    // Earth would otherwise need different absolute thresholds).
    const lumas = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      lumas[i] = 0.299 * data[i * 4]
               + 0.587 * data[i * 4 + 1]
               + 0.114 * data[i * 4 + 2];
    }
    threshold = percentile(lumas, opts.lumaPercentile ?? LUMA_PERCENTILE);
    for (let i = 0; i < n; i++) {
      const v = lumas[i] > threshold ? 255 : 0;
      const k = i * 4;
      out[k] = v; out[k + 1] = v; out[k + 2] = v; out[k + 3] = 255;
    }
  }

  // 3) Pack into ImageData + PNG data URL (PNG = lossless, mandatory for
  //    a 1-bit-ish mask — JPEG would introduce greyscale artefacts that
  //    break the threshold downstream).
  const canvas = document.createElement('canvas');
  canvas.width  = width;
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
  };
}

/** Approximate percentile via Float32Array sort. O(n log n) but n caps
 *  at MAX_OUT_DIM² = ~1 M pixels in our pipeline — fast enough. */
function percentile(arr, p) {
  const sorted = Array.from(arr).sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1,
                       Math.max(0, Math.floor(p * sorted.length)));
  return sorted[idx];
}

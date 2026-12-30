// Frontend data layer.
//
// - The planet catalogue is a STATIC file served by the same origin
//   (/data/planets.json). No backend needed for that.
// - The exoplanet search hits an edge function at /api/exoplanets/search
//   (Vercel Edge Function / Cloudflare Pages Function in prod, FastAPI in dev).

let _planetCache = null;

async function loadCatalogue() {
  if (_planetCache) return _planetCache;
  // Let browser / SW stale-while-revalidate manage freshness without force-cache blocking updates.
  const r = await fetch('/data/planets.json');
  if (!r.ok) throw new Error(`loadCatalogue: HTTP ${r.status}`);
  const data = await r.json();
  _planetCache = data.planets;
  return _planetCache;
}

export async function fetchPlanets() {
  return loadCatalogue();
}

export async function fetchPlanetById(id) {
  const planets = await loadCatalogue();
  const p = planets.find((x) => x.id === id);
  if (!p) throw new Error(`Planet "${id}" not found in catalogue`);
  return p;
}

export async function searchExoplanets(q) {
  const r = await fetch(
    `/api/exoplanets/search?q=${encodeURIComponent(q)}&limit=20`,
  );
  if (!r.ok) throw new Error(`searchExoplanets: HTTP ${r.status}`);
  return r.json();
}

/**
 * Loads a mask image and returns RGBA ImageData for the worker.
 *
 * Uses mode-aware boundary-preserving pooling when downsampling:
 *   - pooling = 'max' (Nemo mode: boundary is white/255) preserves small islands
 *     (Pitcairn, Ducie, Easter Island…) that bilinear blur would erase.
 *   - pooling = 'min' (Anti-Nemo mode: boundary is black/0) preserves narrow
 *     coastal inlets, bays, and thin icy cracks (Europa lineae, Enceladus stripes)
 *     that max-pooling would otherwise dilate over.
 *
 * With coastline-only extraction in the worker (~10-14x speedup), 720 px gives
 * ~55 km equatorial resolution while staying fast in the browser.
 *
 * @param {string} url
 * @param {number} [maxSize=720]
 * @param {'max'|'min'} [pooling='max']
 */
export async function loadMaskImageData(url, maxSize = 720, pooling = 'max') {
  const img = await loadImageElement(url);
  const srcW = img.naturalWidth;
  const srcH = img.naturalHeight;

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = srcW;
  srcCanvas.height = srcH;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  srcCtx.drawImage(img, 0, 0);
  const srcImg = srcCtx.getImageData(0, 0, srcW, srcH);
  const srcData = srcImg.data;

  if (Math.max(srcW, srcH) <= maxSize) {
    return srcImg;
  }

  const k = maxSize / Math.max(srcW, srcH);
  const dstW = Math.max(1, Math.round(srcW * k));
  const dstH = Math.max(1, Math.round(srcH * k));
  const dstData = new Uint8ClampedArray(dstW * dstH * 4);
  const fx = srcW / dstW;
  const fy = srcH / dstH;
  const useMin = pooling === 'min';

  for (let y = 0; y < dstH; y++) {
    const y0 = Math.floor(y * fy);
    const y1 = Math.min(srcH, Math.max(y0 + 1, Math.floor((y + 1) * fy)));
    for (let x = 0; x < dstW; x++) {
      const x0 = Math.floor(x * fx);
      const x1 = Math.min(srcW, Math.max(x0 + 1, Math.floor((x + 1) * fx)));
      let agg = useMin ? 255 : 0;
      for (let yy = y0; yy < y1; yy++) {
        const rowOff = yy * srcW;
        for (let xx = x0; xx < x1; xx++) {
          const r = srcData[(rowOff + xx) * 4];
          if (useMin) {
            if (r < agg) agg = r;
          } else {
            if (r > agg) agg = r;
          }
        }
      }
      const i = (y * dstW + x) * 4;
      dstData[i]     = agg;
      dstData[i + 1] = agg;
      dstData[i + 2] = agg;
      dstData[i + 3] = 255;
    }
  }
  return { data: dstData, width: dstW, height: dstH };
}

function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(new Error(`Could not load ${url}: ${e}`));
    img.src = url;
  });
}

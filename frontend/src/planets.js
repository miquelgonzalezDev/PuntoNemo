// Frontend data layer.
//
// - The planet catalogue is a STATIC file served by the same origin
//   (/data/planets.json). No backend needed for that.
// - The exoplanet search hits an edge function at /api/exoplanets/search
//   (Cloudflare Pages Function in prod, FastAPI in local dev). We can't
//   call NASA directly because their TAP service doesn't allow CORS.

let _planetCache = null;

async function loadCatalogue() {
  if (_planetCache) return _planetCache;
  const r = await fetch('/data/planets.json', { cache: 'force-cache' });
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
 * Carga una imagen y devuelve su ImageData (rgba) lista para enviar al worker.
 * Si hay que reducir tamaño, usamos MAX-POOLING en el canal rojo en vez de
 * bilinear. Esto preserva islas pequeñas (Pitcairn, Ducie…) que un blur
 * borraría — sin eso, el algoritmo del Nemo Point falla por miles de km.
 *
 * - url: ruta de la máscara o data URL
 * - maxSize: dimensión mayor objetivo (default 480)
 */
export async function loadMaskImageData(url, maxSize = 480) {
  const img = await loadImageElement(url);
  const srcW = img.naturalWidth;
  const srcH = img.naturalHeight;

  // 1) Dibuja en un canvas a tamaño nativo para leer pixels
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = srcW; srcCanvas.height = srcH;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  srcCtx.drawImage(img, 0, 0);
  const srcImg = srcCtx.getImageData(0, 0, srcW, srcH);
  const srcData = srcImg.data;

  if (Math.max(srcW, srcH) <= maxSize) {
    return srcImg;
  }

  // 2) Max-pooling del canal R hacia (dstW × dstH)
  const k = maxSize / Math.max(srcW, srcH);
  const dstW = Math.max(1, Math.round(srcW * k));
  const dstH = Math.max(1, Math.round(srcH * k));
  const dstData = new Uint8ClampedArray(dstW * dstH * 4);
  const fx = srcW / dstW;
  const fy = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const y0 = Math.floor(y * fy);
    const y1 = Math.min(srcH, Math.max(y0 + 1, Math.floor((y + 1) * fy)));
    for (let x = 0; x < dstW; x++) {
      const x0 = Math.floor(x * fx);
      const x1 = Math.min(srcW, Math.max(x0 + 1, Math.floor((x + 1) * fx)));
      let maxR = 0;
      for (let yy = y0; yy < y1; yy++) {
        const rowOff = yy * srcW;
        for (let xx = x0; xx < x1; xx++) {
          const r = srcData[(rowOff + xx) * 4];
          if (r > maxR) maxR = r;
        }
      }
      const i = (y * dstW + x) * 4;
      dstData[i]     = maxR;
      dstData[i + 1] = maxR;
      dstData[i + 2] = maxR;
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
    img.onerror = (e) => reject(new Error(`No se pudo cargar ${url}: ${e}`));
    img.src = url;
  });
}

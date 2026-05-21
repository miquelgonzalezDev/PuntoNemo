// API client + utilidades de carga de planetas.
// Las URLs /api/* las proxy-ea Vite a FastAPI en desarrollo.

const API = '/api';

export async function fetchPlanets() {
  const r = await fetch(`${API}/planets`);
  if (!r.ok) throw new Error(`fetchPlanets: HTTP ${r.status}`);
  const data = await r.json();
  return data.planets;
}

export async function fetchPlanetById(id) {
  const r = await fetch(`${API}/planets/${id}`);
  if (!r.ok) throw new Error(`fetchPlanetById(${id}): HTTP ${r.status}`);
  return r.json();
}

export async function searchExoplanets(q) {
  const r = await fetch(`${API}/exoplanets/search?q=${encodeURIComponent(q)}&limit=20`);
  if (!r.ok) throw new Error(`searchExoplanets: HTTP ${r.status}`);
  return r.json();
}

/**
 * Carga una imagen y devuelve su ImageData (rgba) lista para enviar al worker.
 * - url: ruta de la máscara o data URL
 * - maxSize: redimensiona si la dimensión mayor supera este valor (default 512)
 */
export async function loadMaskImageData(url, maxSize = 512) {
  const img = await loadImageElement(url);
  let w = img.naturalWidth;
  let h = img.naturalHeight;
  if (Math.max(w, h) > maxSize) {
    const k = maxSize / Math.max(w, h);
    w = Math.round(w * k);
    h = Math.round(h * k);
  }
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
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

// Web Worker: calcula el Punto Nemo a partir de una máscara mar/tierra.
//
// Convención de la máscara: pixeles blancos (brillo > umbral) = tierra,
// pixeles negros = océano. Recibe la máscara como ImageData (rgba) y un radio
// de planeta en km. Reporta:
//
//   { type: 'phase',    phase: 'extract'|'scan'|'refine' }
//   { type: 'progress', pct: 0..1, current: {lat,lon}, best: {lat,lon,d} }
//   { type: 'best',     pct, current, best }            // cuando mejora el best
//   { type: 'done',     best }
//
// El algoritmo:
//   1. Extrae centroides de píxeles de océano y de tierra → coordenadas
//      esféricas y vectores unitarios 3D.
//   2. Para cada candidato oceánico, busca la distancia mínima a tierra
//      (producto punto contra todos los puntos de tierra). Con early-exit
//      cuando la distancia actual no puede mejorar el best.
//   3. Refinamiento sub-pixel iterativo en torno al mejor candidato
//      (golden-section style).

self.onmessage = async (e) => {
  if (e.data && e.data.type === 'start') {
    try {
      runNemo(e.data);
    } catch (err) {
      self.postMessage({ type: 'error', message: err.message });
    }
  }
};

function runNemo({ maskData, width, height, radiusKm, threshold = 128, oceanIsBlack = true }) {
  // === 1. Extraer puntos ===
  self.postMessage({ type: 'phase', phase: 'extract' });

  // Centroide de cada pixel: lat=90 - (y+0.5)/H *180; lon=(x+0.5)/W*360 - 180
  const landX = [], landY = [], landZ = [];
  const oceanLat = [], oceanLon = [], oceanX = [], oceanY = [], oceanZ = [];

  for (let y = 0; y < height; y++) {
    const lat = 90 - ((y + 0.5) * 180) / height;
    const cosLat = Math.cos((lat * Math.PI) / 180);
    const sinLat = Math.sin((lat * Math.PI) / 180);
    for (let x = 0; x < width; x++) {
      const lon = ((x + 0.5) * 360) / width - 180;
      const idx = (y * width + x) * 4;
      const brightness = maskData[idx]; // canal R
      const isLand = oceanIsBlack ? brightness > threshold : brightness < threshold;
      const lamR = (lon * Math.PI) / 180;
      const vx = cosLat * Math.cos(lamR);
      const vy = cosLat * Math.sin(lamR);
      const vz = sinLat;
      if (isLand) {
        landX.push(vx); landY.push(vy); landZ.push(vz);
      } else {
        oceanLat.push(lat); oceanLon.push(lon);
        oceanX.push(vx);    oceanY.push(vy);   oceanZ.push(vz);
      }
    }
  }

  const nLand  = landX.length;
  const nOcean = oceanX.length;

  if (nLand === 0) {
    self.postMessage({
      type: 'done',
      best: { lat: 0, lon: 0, d: Math.PI * radiusKm, note: 'No hay tierra firme' },
    });
    return;
  }
  if (nOcean === 0) {
    self.postMessage({
      type: 'done',
      best: { lat: 0, lon: 0, d: 0, note: 'No hay océano' },
    });
    return;
  }

  // Pasamos a TypedArray para velocidad
  const LX = Float32Array.from(landX);
  const LY = Float32Array.from(landY);
  const LZ = Float32Array.from(landZ);

  // === 2. Búsqueda principal sobre todos los oceanos ===
  self.postMessage({ type: 'phase', phase: 'scan' });

  let best = { lat: 0, lon: 0, d: 0 };
  const REPORT_EVERY = Math.max(10, Math.floor(nOcean / 200)); // ~200 updates totales

  for (let i = 0; i < nOcean; i++) {
    const px = oceanX[i], py = oceanY[i], pz = oceanZ[i];
    const dotThreshold = best.d > 0 ? Math.cos(best.d / radiusKm) : 1.0;

    let maxDot = -1;
    for (let j = 0; j < nLand; j++) {
      const dot = px * LX[j] + py * LY[j] + pz * LZ[j];
      if (dot > maxDot) {
        maxDot = dot;
        // Early exit: no podemos mejorar el best
        if (maxDot >= dotThreshold) break;
      }
    }

    if (maxDot < dotThreshold) {
      const d = radiusKm * Math.acos(Math.max(-1, Math.min(1, maxDot)));
      if (d > best.d) {
        best = { lat: oceanLat[i], lon: oceanLon[i], d };
        self.postMessage({
          type: 'best',
          pct: i / nOcean,
          current: { lat: oceanLat[i], lon: oceanLon[i] },
          best,
        });
      }
    }

    if (i % REPORT_EVERY === 0) {
      self.postMessage({
        type: 'progress',
        pct: i / nOcean,
        current: { lat: oceanLat[i], lon: oceanLon[i] },
        best,
      });
    }
  }

  // === 3. Refinamiento sub-pixel ===
  self.postMessage({ type: 'phase', phase: 'refine' });
  best = refineSubPixel(best, LX, LY, LZ, radiusKm);

  self.postMessage({ type: 'done', best });
}

/**
 * Refinamiento sub-pixel alrededor del mejor candidato.
 * Hace 4 niveles de grid local 11x11, dividiendo el paso por 4 cada nivel.
 */
function refineSubPixel(seed, LX, LY, LZ, radiusKm) {
  let { lat, lon, d } = seed;
  let halfWindow = 2.0; // grados
  let step = halfWindow / 5;

  for (let it = 0; it < 4; it++) {
    let bestLocal = { lat, lon, d };
    for (let dy = -halfWindow; dy <= halfWindow + 1e-9; dy += step) {
      const cLat = clamp(lat + dy, -89.99, 89.99);
      const cosL = Math.cos((cLat * Math.PI) / 180);
      const sinL = Math.sin((cLat * Math.PI) / 180);
      for (let dx = -halfWindow; dx <= halfWindow + 1e-9; dx += step) {
        const cLon = wrap180(lon + dx);
        const lamR = (cLon * Math.PI) / 180;
        const vx = cosL * Math.cos(lamR);
        const vy = cosL * Math.sin(lamR);
        const vz = sinL;
        let maxDot = -1;
        for (let j = 0; j < LX.length; j++) {
          const dot = vx * LX[j] + vy * LY[j] + vz * LZ[j];
          if (dot > maxDot) maxDot = dot;
        }
        const dd = radiusKm * Math.acos(Math.max(-1, Math.min(1, maxDot)));
        if (dd > bestLocal.d) bestLocal = { lat: cLat, lon: cLon, d: dd };
      }
    }
    lat = bestLocal.lat; lon = bestLocal.lon; d = bestLocal.d;
    self.postMessage({
      type: 'best',
      pct: 0.95 + 0.01 * (it + 1),
      current: { lat, lon },
      best: { lat, lon, d },
    });
    halfWindow = step * 2;
    step = step / 4;
  }
  return { lat, lon, d };
}

function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
function wrap180(lon) { return ((lon + 180) % 360 + 360) % 360 - 180; }

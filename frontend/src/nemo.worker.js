// Web Worker: calcula el Punto Nemo a partir de una máscara mar/tierra,
// con ritmo deliberadamente "humano" para que la animación 3D pueda
// renderizar los anillos expansivos sin atropellarse.
//
// Convención (compatible con el resto del proyecto):
//   - Píxel BLANCO (brillo > umbral) = TIERRA (obstáculo / boundary)
//   - Píxel NEGRO  (brillo < umbral) = ÁREA DE BÚSQUEDA (océano / equivalente)
//
// El Punto Nemo es el centro del círculo más grande que cabe en la zona
// "search region" sin tocar ningún píxel "boundary" — sobre la superficie
// esférica.
//
// Modos:
//   - mode = 'nemo'      (default): search = ocean, boundary = land
//   - mode = 'anti-nemo' (invertido): search = land, boundary = ocean
//     → polo continental de inaccesibilidad (punto de tierra más alejado
//       de cualquier costa). Solo significativo en cuerpos con océano real.
//
// Mensajes salientes:
//   { type: 'phase',    phase: 'extract'|'scan'|'refine' }
//   { type: 'progress', pct, current: {lat,lon}, best: {lat,lon,d} }
//   { type: 'best',     pct, current, best }   ← cuando mejora el best
//   { type: 'done',     best }
//   { type: 'error',    message }

const BATCH_DELAY_MS = 60;   // pausa deliberada entre lotes (animación)
const BATCH_COUNT    = 60;   // ~60 lotes totales (≈ 4 s de cálculo visible)

self.onmessage = async (e) => {
  if (!e.data || e.data.type !== 'start') return;
  try {
    await runNemo(e.data);
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message });
  }
};

async function runNemo({
  maskData, width, height, radiusKm,
  threshold = 128, oceanIsBlack = true,
  mode = 'nemo',                 // 'nemo' | 'anti-nemo'
}) {
  // === Fase 1: extracción de puntos ===
  self.postMessage({ type: 'phase', phase: 'extract' });

  // Boundary points = puntos a los que medimos distancia (frontera).
  // Search points  = puntos desde los que partimos (candidatos a Nemo).
  //
  // En modo normal, la frontera es la tierra (blanca) y la búsqueda es el
  // océano (negro). En anti-nemo invertimos: la frontera es el océano y la
  // búsqueda es la tierra → polo continental de inaccesibilidad.
  const invert = mode === 'anti-nemo';

  const boundary = [];
  const searchPts = [];
  for (let y = 0; y < height; y++) {
    const lat   = 90 - ((y + 0.5) * 180) / height;
    const cosL  = Math.cos((lat * Math.PI) / 180);
    const sinL  = Math.sin((lat * Math.PI) / 180);
    for (let x = 0; x < width; x++) {
      const lon = ((x + 0.5) * 360) / width - 180;
      const idx = (y * width + x) * 4;
      const r = maskData[idx];
      // 1) Clasificación canónica: ¿es este píxel la "frontera" estándar?
      //    (blanco si oceanIsBlack, negro si no).
      let isBoundary = oceanIsBlack ? r > threshold : r < threshold;
      // 2) En anti-Nemo, intercambiamos roles — el píxel que antes era
      //    frontera ahora es búsqueda y viceversa.
      if (invert) isBoundary = !isBoundary;

      const lamR = (lon * Math.PI) / 180;
      const vx = cosL * Math.cos(lamR);
      const vy = cosL * Math.sin(lamR);
      const vz = sinL;
      if (isBoundary) {
        boundary.push(vx, vy, vz);
      } else {
        searchPts.push({ lat, lon, vx, vy, vz });
      }
    }
  }

  if (boundary.length === 0) {
    self.postMessage({
      type: 'done',
      best: { lat: 0, lon: 0, d: Math.PI * radiusKm, note: 'No boundary pixels' },
    });
    return;
  }
  if (searchPts.length === 0) {
    self.postMessage({
      type: 'done',
      best: { lat: 0, lon: 0, d: 0, note: 'No search region' },
    });
    return;
  }

  // Empaquetamos la frontera en typed arrays (cache-friendly + sin
  // overhead de objetos). Mismo nombre BX/BY/BZ para 'boundary'.
  const BX = new Float32Array(boundary.length / 3);
  const BY = new Float32Array(boundary.length / 3);
  const BZ = new Float32Array(boundary.length / 3);
  for (let i = 0; i < BX.length; i++) {
    BX[i] = boundary[i * 3];
    BY[i] = boundary[i * 3 + 1];
    BZ[i] = boundary[i * 3 + 2];
  }

  // Mezclamos los candidatos en orden aleatorio para que los anillos
  // aparezcan repartidos por toda la esfera, no en barrido horizontal.
  shuffle(searchPts);

  const nBoundary = BX.length;
  const nSearch   = searchPts.length;

  // === Fase 2: escaneo principal ===
  self.postMessage({ type: 'phase', phase: 'scan' });

  let best = { lat: 0, lon: 0, d: 0 };
  const batchSize = Math.max(20, Math.ceil(nSearch / BATCH_COUNT));

  for (let batchStart = 0; batchStart < nSearch; batchStart += batchSize) {
    const batchEnd = Math.min(batchStart + batchSize, nSearch);

    // Muestra de candidatos del lote para animación (4 por lote)
    const samples = [];

    for (let i = batchStart; i < batchEnd; i++) {
      const p = searchPts[i];
      const dotThreshold = best.d > 0 ? Math.cos(best.d / radiusKm) : 1.0;

      let maxDot = -1;
      for (let j = 0; j < nBoundary; j++) {
        const dot = p.vx * BX[j] + p.vy * BY[j] + p.vz * BZ[j];
        if (dot > maxDot) {
          maxDot = dot;
          if (maxDot >= dotThreshold) break;  // early exit
        }
      }

      if (maxDot < dotThreshold) {
        const d = radiusKm * Math.acos(Math.max(-1, Math.min(1, maxDot)));
        if (d > best.d) {
          best = { lat: p.lat, lon: p.lon, d };
          self.postMessage({
            type: 'best',
            pct: i / nSearch,
            current: { lat: p.lat, lon: p.lon },
            best,
          });
        }
      }

      // Tomamos hasta 4 muestras aleatorias por lote para animación
      if (samples.length < 4 && Math.random() < 4 / (batchEnd - batchStart)) {
        samples.push({ lat: p.lat, lon: p.lon });
      }
    }

    // Reporte de progreso + muestras de "current"
    self.postMessage({
      type: 'progress',
      pct: batchEnd / nSearch,
      current: samples[samples.length - 1] || { lat: searchPts[batchEnd - 1].lat, lon: searchPts[batchEnd - 1].lon },
      best,
      samples,
    });

    // RALENTIZACIÓN DELIBERADA: deja respirar al hilo principal
    await sleep(BATCH_DELAY_MS);
  }

  // === Fase 3: refinamiento sub-pixel ===
  self.postMessage({ type: 'phase', phase: 'refine' });
  best = await refineSubPixel(best, BX, BY, BZ, radiusKm);

  self.postMessage({ type: 'done', best });
}

async function refineSubPixel(seed, BX, BY, BZ, radiusKm) {
  let { lat, lon, d } = seed;
  let halfWindow = 2.0;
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
        for (let j = 0; j < BX.length; j++) {
          const dot = vx * BX[j] + vy * BY[j] + vz * BZ[j];
          if (dot > maxDot) maxDot = dot;
        }
        const dd = radiusKm * Math.acos(Math.max(-1, Math.min(1, maxDot)));
        if (dd > bestLocal.d) bestLocal = { lat: cLat, lon: cLon, d: dd };
      }
    }
    lat = bestLocal.lat; lon = bestLocal.lon; d = bestLocal.d;
    self.postMessage({
      type: 'best',
      pct: 0.95 + 0.012 * (it + 1),
      current: { lat, lon },
      best: { lat, lon, d },
    });
    halfWindow = step * 2;
    step = step / 4;
    await sleep(120);   // pausa entre niveles de refinamiento
  }
  return { lat, lon, d };
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
function wrap180(lon) { return ((lon + 180) % 360 + 360) % 360 - 180; }

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

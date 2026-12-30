// Web Worker: calcula el Punto Nemo a partir de una máscara mar/tierra,
// usando extracción de costa en `nemo-core.js` y ritmo configurable
// (animado por defecto ≈ 2 s, o modo `instant` a máxima velocidad).
//
// Convención (compatible con el resto del proyecto):
//   - Píxel BLANCO (brillo > umbral) = TIERRA (obstáculo / boundary)
//   - Píxel NEGRO  (brillo < umbral) = ÁREA DE BÚSQUEDA (océano / equivalente)
//
// Modos:
//   - mode = 'nemo'      (default): search = ocean, boundary = land
//   - mode = 'anti-nemo' (invertido): search = land, boundary = ocean
//     → polo continental de inaccesibilidad (punto de tierra más alejado
//       de cualquier costa). Solo significativo en cuerpos con océano real.
//
// Mensajes salientes:
//   { type: 'phase',     phase: 'extract'|'scan'|'refine'|'runnerups' }
//   { type: 'progress',  pct, current: {lat,lon}, best: {lat,lon,d}, samples }
//   { type: 'best',      pct, current, best }
//   { type: 'done',      best }        ← best incluye .tangents, .nearest, .elapsedMs, .stats
//   { type: 'runnerups', runnerUps }   ← cada runner-up incluye .tangents y .nearest
//   { type: 'error',     message }

import {
  RUNNERUP_COUNT,
  buildExclusionCones,
  extractMaskPoints,
  minBoundaryDistance,
  scanAll,
  refineLevel,
  refineSync,
  nearestTangentPoints,
  findNextPole,
  shuffle,
} from './nemo-core.js';

const BATCH_DELAY_MS = 38;   // pausa entre lotes en modo animado
const BATCH_COUNT    = 52;   // 52 lotes × 38 ms ≈ 2 s de animación fluida

self.onmessage = async (e) => {
  if (!e.data || e.data.type !== 'start') return;
  try {
    await runNemo(e.data);
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message });
  }
};

async function runNemo({
  maskData,
  width,
  height,
  radiusKm,
  threshold = 128,
  oceanIsBlack = true,
  mode = 'nemo',                 // 'nemo' | 'anti-nemo'
  instant = false,               // true → sin pausas de animación
}) {
  const t0 = performance.now();

  // === Fase 1: extracción de costa y puntos de búsqueda ===
  self.postMessage({ type: 'phase', phase: 'extract' });

  const { BX, BY, BZ, searchPts, stats } = extractMaskPoints({
    maskData,
    width,
    height,
    threshold,
    oceanIsBlack,
    mode,
    coastlineOnly: true,
  });

  if (stats.totalBoundaryPixels === 0 || BX.length === 0) {
    if (searchPts.length === 0) {
      self.postMessage({
        type: 'done',
        best: {
          lat: 0,
          lon: 0,
          d: 0,
          tangents: [],
          nearest: null,
          elapsedMs: roundMs(performance.now() - t0),
          stats,
          note: 'No search region',
        },
      });
      return;
    }
    self.postMessage({
      type: 'done',
      best: {
        lat: 0,
        lon: 0,
        d: Math.PI * radiusKm,
        tangents: [],
        nearest: null,
        elapsedMs: roundMs(performance.now() - t0),
        stats,
        note: 'No boundary pixels',
      },
    });
    return;
  }
  if (searchPts.length === 0) {
    self.postMessage({
      type: 'done',
      best: {
        lat: 0,
        lon: 0,
        d: 0,
        tangents: [],
        nearest: null,
        elapsedMs: roundMs(performance.now() - t0),
        stats,
        note: 'No search region',
      },
    });
    return;
  }

  // Mezclamos candidatos para dispersar los anillos en modo animado y
  // acelerar el early-exit en ambos modos.
  shuffle(searchPts);

  let best;

  if (instant) {
    // === Modo Instant: escaneo + refinamiento a máxima velocidad ===
    self.postMessage({ type: 'phase', phase: 'scan' });
    best = scanAll(searchPts, BX, BY, BZ, radiusKm);

    self.postMessage({ type: 'phase', phase: 'refine' });
    best = refineSync(best, BX, BY, BZ, radiusKm, 4);
  } else {
    // === Fase 2: escaneo principal animado ===
    self.postMessage({ type: 'phase', phase: 'scan' });

    best = { lat: 0, lon: 0, d: 0 };
    const nSearch = searchPts.length;
    const batchSize = Math.max(20, Math.ceil(nSearch / BATCH_COUNT));

    for (let batchStart = 0; batchStart < nSearch; batchStart += batchSize) {
      const batchEnd = Math.min(batchStart + batchSize, nSearch);
      const samples = [];

      for (let i = batchStart; i < batchEnd; i++) {
        const p = searchPts[i];
        const dotThreshold = best.d > 0 ? Math.cos(best.d / radiusKm) : 1.0;
        const d = minBoundaryDistance(p.vx, p.vy, p.vz, BX, BY, BZ, radiusKm, dotThreshold);

        if (d > best.d) {
          best = { lat: p.lat, lon: p.lon, d };
          self.postMessage({
            type: 'best',
            pct: i / nSearch,
            current: { lat: p.lat, lon: p.lon },
            best,
          });
        }

        // Hasta 4 muestras aleatorias por lote para animación
        if (samples.length < 4 && Math.random() < 4 / (batchEnd - batchStart)) {
          samples.push({ lat: p.lat, lon: p.lon });
        }
      }

      self.postMessage({
        type: 'progress',
        pct: batchEnd / nSearch,
        current:
          samples[samples.length - 1] ||
          { lat: searchPts[batchEnd - 1].lat, lon: searchPts[batchEnd - 1].lon },
        best,
        samples,
      });

      await sleep(BATCH_DELAY_MS);
    }

    // === Fase 3: refinamiento sub-pixel animado (4 niveles) ===
    self.postMessage({ type: 'phase', phase: 'refine' });
    best = await refineSubPixelAnimated(best, BX, BY, BZ, radiusKm);
  }

  // Puntos tangentes de costa que definen el círculo vacío máximo
  const tangents = nearestTangentPoints(best.lat, best.lon, BX, BY, BZ, radiusKm);
  best.tangents = tangents;
  best.nearest = tangents[0] || null;
  best.elapsedMs = roundMs(performance.now() - t0);
  best.stats = stats;

  // 'done' se emite ANTES de los runner-ups para mostrar el marcador principal sin demora
  self.postMessage({ type: 'done', best });

  // === Fase 4: polos secundarios (runner-ups) ===
  self.postMessage({ type: 'phase', phase: 'runnerups' });
  const runnerUps = [];
  const found = [best];
  for (let k = 0; k < RUNNERUP_COUNT; k++) {
    const seed = findNextPole(searchPts, found, BX, BY, BZ, radiusKm);
    if (!seed || seed.d <= 0) break;
    const cones = buildExclusionCones(found, radiusKm);
    const refined = refineSync(seed, BX, BY, BZ, radiusKm, 3, cones);
    const rTangents = nearestTangentPoints(refined.lat, refined.lon, BX, BY, BZ, radiusKm);
    refined.tangents = rTangents;
    refined.nearest = rTangents[0] || null;
    runnerUps.push(refined);
    found.push(refined);
    if (!instant) await sleep(30);
  }
  self.postMessage({ type: 'runnerups', runnerUps });
}

async function refineSubPixelAnimated(seed, BX, BY, BZ, radiusKm) {
  let cur = { lat: seed.lat, lon: seed.lon, d: seed.d };
  let halfWindow = 2.0;
  let step = halfWindow / 5;

  for (let it = 0; it < 4; it++) {
    cur = refineLevel(cur, halfWindow, step, BX, BY, BZ, radiusKm);
    self.postMessage({
      type: 'best',
      pct: 0.95 + 0.012 * (it + 1),
      current: { lat: cur.lat, lon: cur.lon },
      best: { lat: cur.lat, lon: cur.lon, d: cur.d },
    });
    halfWindow = step * 2;
    step = step / 4;
    await sleep(120);
  }
  return cur;
}

function roundMs(ms) {
  return Math.round(ms * 10) / 10;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

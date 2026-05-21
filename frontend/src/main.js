// Punto de entrada de la aplicación.
// Conecta: UI ↔ escena Three.js ↔ Web Worker del algoritmo Nemo.

import './style.css';
import { createScene } from './scene.js';
import { setupUI }     from './ui.js';
import {
  fetchPlanets, fetchPlanetById, searchExoplanets, loadMaskImageData,
} from './planets.js';

const canvas = document.getElementById('scene');
const sceneApi = createScene(canvas);
const ui = setupUI({
  onPlanetChange: (id) => loadPlanet(id),
  onCustomMask:   (file) => loadCustomFromFile(file),
  onCalculate:    () => startCalculation(),
  onExoSearch:    (q) => searchExoplanets(q),
  onExoPick:      (p) => loadExoplanet(p),
});

// === Estado mutable ===
let activePlanet  = null;
let activeMaskUrl = null;
let activeMaskCachedData = null;   // ImageData ya parseado
let worker = null;

// === Inicialización ===
init().catch((err) => {
  console.error(err);
  ui.setPlanetSubtitle('Error: ' + err.message);
});

async function init() {
  ui.setPlanetSubtitle('Cargando catálogo…');
  const planets = await fetchPlanets();
  ui.setPlanetCatalog(planets);
  // Por defecto cargamos la Tierra
  await loadPlanet(planets[0].id);
  ui.setProgress(0, 'idle');
}

// === Carga de planetas del catálogo ===
async function loadPlanet(planetId) {
  ui.setPlanetSubtitle('Cargando…');
  const p = await fetchPlanetById(planetId);
  await usePlanet(p);
}

async function usePlanet(p) {
  activePlanet         = p;
  activeMaskUrl        = p.mask;
  activeMaskCachedData = null;
  ui.setActivePlanet(p.id);
  ui.setPlanetSubtitle(`${p.displayName || p.name} · R = ${p.radiusKm} km`);
  ui.setLatLon(NaN, NaN);
  ui.setNemoRadius(null);
  ui.showResult(null);
  ui.setProgress(0, 'idle');
  await sceneApi.setPlanet(p);
}

// === Custom upload con FileReader (requisito explícito) ===
async function loadCustomFromFile(file) {
  if (!file) return;
  try {
    ui.setPlanetSubtitle('Procesando imagen…');
    const { dataUrl, imageData } = await readFileToImageData(file, 1024);
    const custom = {
      id: '__custom__',
      name: 'Exoplaneta personalizado',
      displayName: file.name.replace(/\.[a-z]+$/i, ''),
      radiusKm: 6371,                  // por defecto, terrestre
      texture: dataUrl,                // se usa la propia imagen como textura
      mask:    dataUrl,                // y como máscara (negro = búsqueda)
      rotationPeriodH: 24,
    };
    activeMaskCachedData = imageData;  // cacheamos para no re-parsear
    await usePlanet(custom);
    activeMaskCachedData = imageData;  // (usePlanet la habría reseteado)
  } catch (e) {
    ui.setPlanetSubtitle('Error procesando archivo: ' + e.message);
  }
}

/**
 * Lee un File con FileReader → Image → canvas oculto → ImageData.
 * Es el flujo "manual" que pide el requisito (en lugar de URL.createObjectURL).
 */
function readFileToImageData(file, maxSize = 1024) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
    reader.onload = (ev) => {
      const dataUrl = ev.target.result;
      const img = new Image();
      img.onerror = () => reject(new Error('No se pudo decodificar la imagen'));
      img.onload = () => {
        let w = img.naturalWidth, h = img.naturalHeight;
        if (Math.max(w, h) > maxSize) {
          const k = maxSize / Math.max(w, h);
          w = Math.round(w * k);
          h = Math.round(h * k);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        resolve({ dataUrl, imageData });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

async function loadExoplanet(planet) {
  // Visualmente reutilizamos la textura de la Tierra; el usuario puede
  // subir su propia máscara si tiene mapa real.
  const fallback = await fetchPlanetById('earth');
  const radius = planet.radiusKm
    || (planet.radiusEarth ? planet.radiusEarth * 6371 : 6371);
  await usePlanet({
    id: `exo:${planet.name}`,
    name: planet.name,
    displayName: `${planet.name} (exoplaneta)`,
    radiusKm: radius,
    texture: fallback.texture,
    mask:    fallback.mask,
    rotationPeriodH: 24,
  });
}

// === Cálculo del Punto Nemo ===
async function startCalculation() {
  if (!activePlanet) return;
  if (!activeMaskUrl) {
    ui.setPlanetSubtitle('Este planeta no tiene máscara configurada.');
    return;
  }

  ui.setCalculating(true);
  ui.showResult(null);
  ui.setProgress(0, 'extract');
  sceneApi.beginCalculation();

  // Carga + cache de la máscara si no la tenemos
  if (!activeMaskCachedData) {
    try {
      activeMaskCachedData = await loadMaskImageData(activeMaskUrl, 480);
    } catch (e) {
      ui.setCalculating(false);
      ui.setPlanetSubtitle('No se pudo cargar la máscara: ' + e.message);
      return;
    }
  }
  const { data, width, height } = activeMaskCachedData;

  // Spawn / reset worker (con type: 'module' para Vite)
  if (worker) worker.terminate();
  worker = new Worker(new URL('./nemo.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => handleWorkerMessage(e.data);
  worker.onerror   = (e) => {
    ui.setCalculating(false);
    ui.setPlanetSubtitle('Worker error: ' + (e.message || 'desconocido'));
  };

  // Copia transferible del buffer (zero-copy)
  const copy = new Uint8ClampedArray(data);
  worker.postMessage(
    {
      type: 'start',
      maskData: copy,
      width, height,
      radiusKm: activePlanet.radiusKm,
      threshold: 128,
      oceanIsBlack: true,
    },
    [copy.buffer],
  );
}

function handleWorkerMessage(msg) {
  switch (msg.type) {
    case 'phase':
      ui.setProgress(0, msg.phase);
      break;

    case 'progress':
      ui.setProgress(msg.pct, 'scan');
      if (msg.current) {
        ui.setLatLon(msg.current.lat, msg.current.lon);
      }
      // Anillos azules expansivos por cada muestra del lote
      if (msg.samples && msg.samples.length) {
        for (const s of msg.samples) sceneApi.updateCurrent(s);
      } else if (msg.current) {
        sceneApi.updateCurrent(msg.current);
      }
      if (msg.best && msg.best.d > 0) {
        ui.setNemoRadius(msg.best.d);
      }
      break;

    case 'best':
      ui.setNemoRadius(msg.best.d);
      ui.setLatLon(msg.best.lat, msg.best.lon);
      sceneApi.updateBest(msg.best);
      break;

    case 'done':
      ui.setProgress(1.0, 'done');
      ui.setCalculating(false);
      ui.showResult(msg.best);
      ui.setNemoRadius(msg.best.d);
      ui.setLatLon(msg.best.lat, msg.best.lon);
      sceneApi.revealFinal(msg.best, activePlanet.radiusKm);
      break;

    case 'error':
      ui.setCalculating(false);
      ui.setPlanetSubtitle('Error del worker: ' + msg.message);
      break;
  }
}

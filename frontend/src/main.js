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
let activePlanet  = null;          // {id, name, radiusKm, texture, mask, ...}
let activeMaskUrl = null;          // string o data URL
let activeMaskCachedData = null;   // ImageData ya extraído
let worker = null;

// === Inicialización ===
init().catch((err) => {
  console.error(err);
  ui.setSubtitle('Error: ' + err.message);
});

async function init() {
  ui.setSubtitle('Cargando catálogo…');
  const planets = await fetchPlanets();
  ui.setPlanetCatalog(planets);
  await loadPlanet(planets[0].id);
  ui.setProgress(0, 'idle');
}

// === Carga de planetas ===
async function loadPlanet(planetId) {
  ui.setSubtitle('Cargando…');
  const p = await fetchPlanetById(planetId);
  await usePlanet(p);
}

async function usePlanet(p) {
  activePlanet         = p;
  activeMaskUrl        = p.mask;
  activeMaskCachedData = null;
  ui.setActivePlanet(p.id);
  ui.setSubtitle(`${p.displayName || p.name} · R=${p.radiusKm} km`);
  ui.setLatLon(NaN, NaN);
  ui.setNemoRadius(null);
  ui.showResult(null);
  ui.setProgress(0, 'idle');
  await sceneApi.setPlanet(p);
}

async function loadCustomFromFile(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  const custom = {
    id: '__custom__',
    name: 'Planeta personalizado',
    displayName: file.name.replace(/\.[a-z]+$/i, ''),
    radiusKm: 6371,           // por defecto, terrestre
    texture: url,             // usamos la propia máscara como textura
    mask:    url,
    rotationPeriodH: 24,
  };
  await usePlanet(custom);
}

async function loadExoplanet(planet) {
  // Usamos la máscara de la Tierra como aproximación visual del planeta.
  // El usuario puede luego subir su propia máscara si quiere.
  const fallback = await fetchPlanetById('earth');
  const radius = planet.radiusKm || (planet.radiusEarth ? planet.radiusEarth * 6371 : 6371);
  await usePlanet({
    id: `exo:${planet.name}`,
    name: planet.name,
    displayName: `${planet.name} (exo)`,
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
    ui.setSubtitle('Este planeta no tiene máscara de tierra/agua.');
    return;
  }

  ui.setCalculating(true);
  ui.showResult(null);
  ui.setProgress(0, 'extract');
  sceneApi.beginCalculation();

  // Carga + cache de la máscara
  if (!activeMaskCachedData) {
    try {
      activeMaskCachedData = await loadMaskImageData(activeMaskUrl, 480);
    } catch (e) {
      ui.setCalculating(false);
      ui.setSubtitle('No se pudo cargar la máscara: ' + e.message);
      return;
    }
  }
  const { data, width, height } = activeMaskCachedData;

  // Spawn / reset worker
  if (worker) worker.terminate();
  worker = new Worker(new URL('./nemo.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => handleWorkerMessage(e.data);
  worker.onerror   = (e) => {
    ui.setCalculating(false);
    ui.setSubtitle('Worker error: ' + e.message);
  };

  // Copia del buffer para transferirla con zero-copy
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
        sceneApi.updateCurrent(msg.current);
      }
      if (msg.best) {
        sceneApi.updateBest(msg.best);
        ui.setNemoRadius(msg.best.d);
      }
      break;
    case 'best':
      ui.setNemoRadius(msg.best.d);
      ui.setLatLon(msg.best.lat, msg.best.lon);
      sceneApi.updateBest(msg.best);
      sceneApi.updateCurrent(msg.current || msg.best);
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
      ui.setSubtitle('Error del worker: ' + msg.message);
      break;
  }
}

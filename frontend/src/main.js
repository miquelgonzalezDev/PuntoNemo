// Entry point: wires UI ↔ Three.js scene ↔ Web Worker.

import './style.css';
import { createScene } from './scene.js';
import { setupUI }     from './ui.js';
import {
  fetchPlanets, fetchPlanetById, searchExoplanets, loadMaskImageData,
} from './planets.js';
import { generateExoplanetVisuals } from './exoplanet-procedural.js';

const canvas = document.getElementById('scene');
const sceneApi = createScene(canvas);
const ui = setupUI({
  onPlanetChange: (id) => loadPlanet(id),
  onCustomMask:   (file) => loadCustomFromFile(file),
  onCalculate:    () => startCalculation(),
  onExoSearch:    (q) => searchExoplanets(q),
  onExoPick:      (p) => loadExoplanet(p),
});

// === State ===
let activePlanet  = null;
let activeMaskUrl = null;
let activeMaskCachedData = null;
let worker = null;

// === Init ===
init().catch((err) => {
  console.error(err);
  ui.setPlanetSubtitle('Error: ' + err.message);
});

async function init() {
  ui.setPlanetSubtitle('Loading catalogue…');
  const planets = await fetchPlanets();
  ui.setPlanetCatalog(planets);
  await loadPlanet(planets[0].id);
  ui.setProgress(0, 'idle');
}

// === Catalogue planets ===
async function loadPlanet(planetId) {
  ui.setPlanetSubtitle('Loading…');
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

// === Custom planet upload (explicit FileReader flow) ===
async function loadCustomFromFile(file) {
  if (!file) return;
  try {
    ui.setPlanetSubtitle('Processing image…');
    const { dataUrl, imageData } = await readFileToImageData(file, 1024);
    const custom = {
      id: '__custom__',
      name: 'Custom planet',
      displayName: file.name.replace(/\.[a-z]+$/i, ''),
      radiusKm: 6371,                  // default to Earth-sized
      texture: dataUrl,                // visual = the uploaded image
      mask:    dataUrl,                // and also the mask
      rotationPeriodH: 24,
    };
    activeMaskCachedData = imageData;
    await usePlanet(custom);
    activeMaskCachedData = imageData;
  } catch (e) {
    ui.setPlanetSubtitle('Could not load image: ' + e.message);
  }
}

/**
 * FileReader → Image → hidden canvas → ImageData (the explicit pipeline
 * required for an arbitrary user upload).
 */
function readFileToImageData(file, maxSize = 1024) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('FileReader failed'));
    reader.onload = (ev) => {
      const dataUrl = ev.target.result;
      const img = new Image();
      img.onerror = () => reject(new Error('Image decode failed'));
      img.onload = () => {
        let w = img.naturalWidth, h = img.naturalHeight;
        if (Math.max(w, h) > maxSize) {
          const k = maxSize / Math.max(w, h);
          w = Math.round(w * k);
          h = Math.round(h * k);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        resolve({ dataUrl, imageData: ctx.getImageData(0, 0, w, h) });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

async function loadExoplanet(planet) {
  // No real surface maps exist for exoplanets — we synthesise one
  // (procedural, seeded by name) so each one gets a distinctive look
  // tied to its temperature and radius.
  const radius = planet.radiusKm
    || (planet.radiusEarth ? planet.radiusEarth * 6371 : 6371);
  const visuals = generateExoplanetVisuals(planet);
  await usePlanet({
    id: `exo:${planet.name}`,
    name: planet.name,
    displayName: planet.name,
    radiusKm: radius,
    texture: visuals.textureDataUrl,
    mask:    visuals.maskDataUrl,
    rotationPeriodH: 24,
  });
  const meta = [
    planet.radiusEarth ? `R = ${planet.radiusEarth.toFixed(2)} R⊕` : null,
    planet.eqTempK     ? `T = ${planet.eqTempK.toFixed(0)} K`      : null,
    planet.discoveryYear,
  ].filter(Boolean).join(' · ');
  ui.setPlanetSubtitle(
    `${planet.name}${meta ? ' · ' + meta : ''} · procedural (${visuals.type})`
  );
}

// === Nemo calculation ===
async function startCalculation() {
  if (!activePlanet) return;
  if (!activeMaskUrl) {
    ui.setPlanetSubtitle('No mask configured for this body.');
    return;
  }

  ui.setCalculating(true);
  ui.showResult(null);
  ui.setProgress(0, 'extract');
  sceneApi.beginCalculation();

  if (!activeMaskCachedData) {
    try {
      activeMaskCachedData = await loadMaskImageData(activeMaskUrl, 480);
    } catch (e) {
      ui.setCalculating(false);
      ui.setPlanetSubtitle('Could not load mask: ' + e.message);
      return;
    }
  }
  const { data, width, height } = activeMaskCachedData;

  if (worker) worker.terminate();
  worker = new Worker(new URL('./nemo.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => handleWorkerMessage(e.data);
  worker.onerror   = (e) => {
    ui.setCalculating(false);
    ui.setPlanetSubtitle('Worker error: ' + (e.message || 'unknown'));
  };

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
      ui.setPlanetSubtitle('Worker error: ' + msg.message);
      break;
  }
}

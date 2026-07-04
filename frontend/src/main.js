// Entry point: wires UI ↔ Three.js scene ↔ Web Worker.

// Self-hosted variable fonts (bundled by Vite — no request ever leaves the
// origin, which is what the privacy claim in the README promises).
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/fraunces/opsz-italic.css';
import '@fontsource-variable/jetbrains-mono/wght.css';

import './style.css';
import { createScene } from './scene.js';
import { setupUI }     from './ui.js';
import {
  fetchPlanets, fetchPlanetById, searchExoplanets, loadMaskImageData,
} from './planets.js';
import { generateExoplanetVisuals } from './exoplanet-procedural.js';
import { generateMaskFromTexture }   from './mask-generator.js';

const canvas = document.getElementById('scene');
const sceneApi = createScene(canvas);
const ui = setupUI({
  onPlanetChange: (id) => loadPlanet(id),
  onCustomMask:   (maskFile, texFile, params) =>
                    loadCustomFromFile(maskFile, texFile, params),
  onCalculate:    () => startCalculation(),
  onCancel:       () => cancelCalculation(),
  onExoSearch:    (q) => searchExoplanets(q),
  onExoPick:      (p) => loadExoplanet(p),
  // Slider drives the mask↔texture blend uniform directly. Three.js is
  // responsible for re-rendering on the next frame; we just push the value.
  onMaskMix:      (v) => sceneApi.setMaskMix(v),
  // Mode changes reset the "run" URL flag — a share link should only
  // auto-run the exact body+mode combination it was copied from.
  onModeChange:   () => { hasRunOnCurrent = false; updateUrl(); },
});

// === State ===
let activePlanet  = null;
let activeMaskUrl = null;
let activeMaskCachedData = null;
let worker = null;
let lastPhase = 'idle';          // last phase reported by the worker
let hasRunOnCurrent = false;     // true once a search ran on this body+mode

// === Init ===
init().catch((err) => {
  console.error(err);
  ui.setPlanetSubtitle('Error: ' + err.message);
});

async function init() {
  ui.setPlanetSubtitle('Loading catalogue…');
  const planets = await fetchPlanets();
  ui.setPlanetCatalog(planets);

  // --- Shareable URLs: ?body=<id>&mode=<nemo|anti-nemo>&run=1 ---
  const params = new URLSearchParams(location.search);
  const bodyParam = params.get('body') || '';
  const modeParam = params.get('mode') || '';
  const autoRun   = params.get('run') === '1';

  let loaded = false;
  if (bodyParam.startsWith('exo:')) {
    // Exoplanet share link: re-search NASA by name and pick the exact match.
    loaded = await tryLoadSharedExoplanet(bodyParam.slice(4));
  } else if (bodyParam && planets.some((p) => p.id === bodyParam)) {
    await loadPlanet(bodyParam);
    loaded = true;
  }
  if (!loaded) await loadPlanet(planets[0].id);

  if (modeParam === 'anti-nemo') ui.setMode('anti-nemo');
  ui.setProgress(0, 'idle');

  if (autoRun) startCalculation();

  registerServiceWorker();
}

/** Load an exoplanet referenced in a share link. Returns true on success. */
async function tryLoadSharedExoplanet(name) {
  if (!name) return false;
  try {
    const data = await searchExoplanets(name);
    const match = (data.results || []).find(
      (r) => String(r.name).toLowerCase() === name.toLowerCase(),
    ) || (data.results || [])[0];
    if (!match) return false;
    await loadExoplanet(match);
    return true;
  } catch {
    return false;   // offline / API down → fall back to the default body
  }
}

// --- URL state (replaceState — never pollutes the back button) ---
function updateUrl() {
  if (!activePlanet) return;
  const params = new URLSearchParams();
  // Custom planets can't be shared (the files live on the user's machine).
  if (activePlanet.id !== '__custom__') params.set('body', activePlanet.id);
  const mode = ui.getMode();
  if (mode !== 'nemo') params.set('mode', mode);
  if (hasRunOnCurrent && activePlanet.id !== '__custom__') params.set('run', '1');
  const qs = params.toString();
  history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
}

// --- PWA: offline support. The service worker caches the app shell and
//     visited textures so the whole app works without a network connection
//     (except the live exoplanet search). Production only — it would fight
//     Vite's dev-server module graph in dev. ---
function registerServiceWorker() {
  if (!import.meta.env.PROD) return;
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch((e) => {
    console.warn('[sw] registration failed', e);
  });
}

// === Catalogue planets ===
async function loadPlanet(planetId) {
  ui.setPlanetSubtitle('Loading…');
  const p = await fetchPlanetById(planetId);
  await usePlanet(p);
}

async function usePlanet(p) {
  // Kill any in-flight calculation FIRST. Without this, a worker started
  // on the previous planet keeps posting and its 'done' would be rendered
  // onto the new planet — wrong result, wrong circle radius.
  if (worker) {
    worker.terminate();
    worker = null;
  }
  ui.setCalculating(false);

  activePlanet         = p;
  activeMaskUrl        = p.mask;
  activeMaskCachedData = null;
  hasRunOnCurrent      = false;
  ui.setActivePlanet(p.id);
  ui.setPlanetSubtitle(`${p.displayName || p.name} · R = ${p.radiusKm} km`);
  ui.setPlanetDescription(p.description || '');
  ui.setLatLon(NaN, NaN);
  ui.setNemoRadius(null);
  ui.showResult(null);
  ui.setProgress(0, 'idle');
  // Anti-Nemo is only meaningful for bodies with real liquid. Catalogue
  // planets carry an explicit `hasLiquid` flag; custom and exoplanet
  // builds default to "available" since the user chooses what the mask
  // means. We let ui.js handle the implicit demotion to 'nemo' when
  // Anti-Nemo becomes unavailable.
  const liquid = p.hasLiquid !== false;     // undefined → true
  ui.setAntiNemoAvailable(liquid);
  // Reset the slider to the visual texture on planet change — switching
  // bodies with the mask half-revealed is jarring.
  ui.setMaskMix(0);
  updateUrl();
  await sceneApi.setPlanet(p);
}

// === Custom planet upload (explicit FileReader flow) ===
//
// Hardening notes:
//   - file size capped at MAX_BYTES (denial-of-service)
//   - MIME whitelist + extension whitelist
//   - source dimensions capped at MAX_SRC_DIM × MAX_SRC_DIM (decoder bombs)
//   - sanitised displayName (only the basename, no path / no HTML chars)
//   - canvas operations wrapped in try/catch
//   - radius / rotation clamped to physically sensible ranges
const MAX_BYTES   = 8 * 1024 * 1024;          // 8 MB
const MAX_SRC_DIM = 4096;                     // source image max edge
const MAX_PIXELS  = 16 * 1024 * 1024;         // also cap total area (16 MP)
const MAX_OUT_DIM = 1024;                     // output downsample target
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_EXTS  = /\.(jpe?g|png|webp)$/i;

// Sane physical bounds for a custom planet.
const RADIUS_MIN_KM    = 100;        // ~Pallas-sized
const RADIUS_MAX_KM    = 100_000;    // larger than any gas giant in our system
const RADIUS_DEFAULT   = 6371;       // Earth
const ROTATION_MIN_H   = 0.1;
const ROTATION_MAX_H   = 10_000;
const ROTATION_DEFAULT = 24;

/**
 * Loads a user-built custom planet.
 *
 * Either `maskFile` or `texFile` is required (or both). If only the
 * texture is provided, a B/W mask is auto-generated from it via the
 * mask-generator module — its resolution matches the texture's, and
 * the detection method (blue / luma) is reported back to the user.
 *
 * @param {File|null} maskFile  Optional B/W mask PNG (preferred for accuracy).
 * @param {File|null} texFile   Optional colour texture; used as visual,
 *                              and as the source of an auto mask when
 *                              maskFile is absent.
 * @param {object} params       { name, radiusKm, rotationPeriodH }
 */
async function loadCustomFromFile(maskFile, texFile = null, params = {}) {
  if (!maskFile && !texFile) return;
  try {
    if (maskFile) validateUploadOrThrow(maskFile);
    if (texFile)  validateUploadOrThrow(texFile);

    ui.setUploadWarning(null);
    ui.setPlanetSubtitle('Processing image…');

    let maskImageData;     // ImageData used by the worker
    let maskDataUrl;       // mask shown by the surface-view slider
    let textureDataUrl;    // diffuse map on the sphere
    let autoMaskInfo = null;     // { method, blueRatio, threshold } if auto-generated

    if (maskFile) {
      // Explicit user mask. If a separate texture is provided, it becomes
      // the visual; otherwise the mask doubles as the visual (legacy
      // behaviour preserved for back-compat).
      const mask = await readFileToImageData(maskFile);
      maskImageData = mask.imageData;
      maskDataUrl   = mask.dataUrl;
      if (texFile) {
        const tex = await readFileToImageData(texFile);
        textureDataUrl = tex.dataUrl;
      } else {
        textureDataUrl = mask.dataUrl;
      }
    } else {
      // Texture only → auto-generate the mask from the texture itself.
      const tex = await readFileToImageData(texFile);
      textureDataUrl = tex.dataUrl;
      const generated = generateMaskFromTexture(tex.imageData);
      maskImageData = generated.imageData;
      maskDataUrl   = generated.dataUrl;
      autoMaskInfo  = {
        method: generated.method,
        blueRatio: generated.blueRatio,
        threshold: generated.threshold,
      };
    }

    // Equirectangular maps are 2:1 — anything else is probably a sphere
    // render, a screenshot or a square texture, and the algorithm will
    // misread every pixel's (lat, lon). Warn, but don't block: the user
    // may know what they're doing (e.g. a slightly cropped map).
    warnIfNotEquirectangular(maskImageData);

    const sourceName = (maskFile || texFile).name;
    const displayName = sanitiseDisplayName(params.name || sourceName);
    const radiusKm    = clampNumber(
      params.radiusKm, RADIUS_DEFAULT, RADIUS_MIN_KM, RADIUS_MAX_KM,
    );
    const rotationPeriodH = clampNumber(
      params.rotationPeriodH, ROTATION_DEFAULT, ROTATION_MIN_H, ROTATION_MAX_H,
    );

    const custom = {
      id: '__custom__',
      name: 'Custom planet',
      displayName,
      radiusKm,
      rotationPeriodH,
      texture: textureDataUrl,
      mask:    maskDataUrl,
    };
    activeMaskCachedData = maskImageData;
    await usePlanet(custom);
    activeMaskCachedData = maskImageData;        // usePlanet would have reset it

    // Tell the user how the mask was derived. The slider lets them
    // sanity-check it immediately.
    if (autoMaskInfo) {
      const methodLabel = autoMaskInfo.method === 'blue'
        ? 'blue-water detection'
        : `luma threshold @ ${autoMaskInfo.threshold.toFixed(0)}`;
      ui.setPlanetSubtitle(
        `${displayName} · R = ${radiusKm} km · auto mask (${methodLabel})`
      );
    }
  } catch (e) {
    console.warn('[upload]', e);
    ui.setPlanetSubtitle('Could not load image: ' + e.message);
    ui.showResult(null);
  }
}

function clampNumber(value, fallback, lo, hi) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

/** Warn (non-blocking) when an upload doesn't look like a 2:1 equirect map. */
function warnIfNotEquirectangular({ width, height }) {
  const ratio = width / (2 * height);
  if (Math.abs(ratio - 1) > 0.05) {
    ui.setUploadWarning(
      `This image is ${width}×${height} (${(width / height).toFixed(2)}:1) — ` +
      `an equirectangular map should be 2:1. Sphere renders, screenshots ` +
      `or square textures will give wrong results.`
    );
  }
}

/** Validate the File object up-front. Throws on rejection. */
function validateUploadOrThrow(file) {
  if (!file || typeof file !== 'object') {
    throw new Error('No file selected');
  }
  if (typeof file.size === 'number' && file.size > MAX_BYTES) {
    throw new Error(
      `File too large (${(file.size / 1024 / 1024).toFixed(1)} MB). ` +
      `Maximum allowed: ${(MAX_BYTES / 1024 / 1024).toFixed(0)} MB.`
    );
  }
  if (typeof file.size === 'number' && file.size < 64) {
    throw new Error('File is suspiciously small or empty');
  }
  // MIME (some browsers report 'application/octet-stream' so we also
  // fall back to the extension)
  const ext = (file.name || '').match(ALLOWED_EXTS);
  if (!ALLOWED_MIMES.has(file.type) && !ext) {
    throw new Error('Unsupported format. Only PNG, JPEG or WebP are allowed.');
  }
}

/** Sanitise the file name we display in the UI. */
function sanitiseDisplayName(name) {
  if (typeof name !== 'string') return 'Custom planet';
  // Strip directory traversals (some browsers include fakepath etc.)
  const base = name.split(/[\\/]/).pop() || 'Custom planet';
  // Drop extension, collapse weird chars, limit length
  return base
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^\p{L}\p{N}\s_\-.]/gu, '_')
    .slice(0, 64) || 'Custom planet';
}

/**
 * FileReader → Image → hidden canvas → ImageData.
 *
 * Validates dimensions ANY time we have new information (after decode,
 * before drawing), and wraps the canvas ops in try/catch so a corrupt
 * file just rejects instead of crashing the SPA.
 */
function readFileToImageData(file, maxSize = MAX_OUT_DIM) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('FileReader failed'));
    reader.onabort = () => reject(new Error('File read aborted'));
    reader.onload = (ev) => {
      const dataUrl = ev.target?.result;
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
        reject(new Error('Not a valid image payload'));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('Image decode failed (corrupt file?)'));
      img.onload = () => {
        try {
          const sw = img.naturalWidth, sh = img.naturalHeight;
          if (sw < 1 || sh < 1) throw new Error('Image has zero dimension');
          if (sw > MAX_SRC_DIM || sh > MAX_SRC_DIM) {
            throw new Error(
              `Image too large (${sw}×${sh}). Max allowed: ${MAX_SRC_DIM}×${MAX_SRC_DIM}.`
            );
          }
          if (sw * sh > MAX_PIXELS) {
            throw new Error(
              `Image area too large (${(sw * sh / 1e6).toFixed(1)} MP). ` +
              `Max: ${(MAX_PIXELS / 1e6).toFixed(0)} MP.`
            );
          }
          let w = sw, h = sh;
          if (Math.max(w, h) > maxSize) {
            const k = maxSize / Math.max(w, h);
            w = Math.round(w * k);
            h = Math.round(h * k);
          }
          const canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) throw new Error('Canvas 2D context unavailable');
          ctx.drawImage(img, 0, 0, w, h);
          const imageData = ctx.getImageData(0, 0, w, h);
          resolve({ dataUrl, imageData });
        } catch (drawErr) {
          reject(drawErr instanceof Error ? drawErr : new Error(String(drawErr)));
        }
      };
      img.src = dataUrl;
    };
    try {
      reader.readAsDataURL(file);
    } catch (readErr) {
      reject(readErr instanceof Error ? readErr : new Error(String(readErr)));
    }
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

  lastPhase = 'extract';
  hasRunOnCurrent = true;
  updateUrl();

  ui.setCalculating(true);
  ui.announce('Search started.');
  ui.showResult(null);
  ui.setProgress(0, 'extract');
  // Auto-collapse the Mission Control panel so the planet takes the screen
  // during the search. The user can re-open it with the chevron in the
  // panel header. (On desktop the class has no visual effect.)
  ui.setPanelCollapsed(true);
  // Cosmetic: flash the mode's fish for a few seconds. Clownfish for
  // Nemo, blue tang for Anti-Nemo. Pure Easter egg.
  ui.flashFish(ui.getMode());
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
      // Read the mode at start-time so toggling it mid-run can't corrupt
      // the active calculation (the slider/toggle stay clickable but the
      // worker only sees what was sent at postMessage).
      mode: ui.getMode(),
    },
    [copy.buffer],
  );
}

/** Stop a running search: kill the worker, restore the idle UI. */
function cancelCalculation() {
  if (!worker) return;
  worker.terminate();
  worker = null;
  ui.setCalculating(false);
  ui.setProgress(0, 'stopped');
  ui.announce('Search stopped.');
  sceneApi.endCalculation();
}

/**
 * OpenStreetMap link for the result — only meaningful on modern Earth
 * (the paleogeographic epochs use continental positions that no longer
 * match today's coordinates, and other bodies obviously aren't mapped).
 */
function mapUrlFor(planet, best) {
  if (!planet || planet.id !== 'earth' || !best) return null;
  const lat = best.lat.toFixed(4);
  const lon = best.lon.toFixed(4);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=4/${lat}/${lon}`;
}

function handleWorkerMessage(msg) {
  switch (msg.type) {
    case 'phase':
      lastPhase = msg.phase;
      // 'refine' keeps the bar high instead of snapping back to zero
      // (the scan already reached 100%); 'runnerups' happens after 'done'
      // so the bar stays full.
      ui.setProgress(
        msg.phase === 'refine' ? 0.95 : msg.phase === 'runnerups' ? 1.0 : 0,
        msg.phase,
      );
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
      if (lastPhase === 'refine' && msg.pct) {
        ui.setProgress(Math.min(msg.pct, 0.99), 'refine');
      }
      ui.setNemoRadius(msg.best.d);
      ui.setLatLon(msg.best.lat, msg.best.lon);
      sceneApi.updateBest(msg.best);
      break;

    case 'done':
      ui.setProgress(1.0, 'done');
      ui.setCalculating(false);
      ui.showResult(msg.best, { mapUrl: mapUrlFor(activePlanet, msg.best) });
      ui.setNemoRadius(msg.best.d);
      ui.setLatLon(msg.best.lat, msg.best.lon);
      ui.announce(
        `Search complete. Result at ${msg.best.lat.toFixed(2)} degrees, ` +
        `${msg.best.lon.toFixed(2)} degrees, ` +
        `${msg.best.d.toFixed(0)} kilometres from the nearest boundary.`
      );
      sceneApi.revealFinal(msg.best, activePlanet.radiusKm);
      break;

    // Arrives a moment after 'done' — the worker keeps computing the
    // secondary poles in the background while the main marker is shown.
    case 'runnerups':
      ui.setProgress(1.0, 'done');
      if (msg.runnerUps && msg.runnerUps.length) {
        ui.showRunnerUps(msg.runnerUps);
        sceneApi.showRunnerUps(msg.runnerUps, activePlanet.radiusKm);
      }
      break;

    case 'error':
      ui.setCalculating(false);
      ui.setPlanetSubtitle('Worker error: ' + msg.message);
      break;
  }
}

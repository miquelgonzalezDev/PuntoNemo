// Entry point: wires UI ↔ Three.js scene ↔ Web Worker.

// Self-hosted variable fonts (bundled by Vite — no request ever leaves the
// origin, which is what the privacy claim in the README promises).
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/jetbrains-mono/wght.css';

import './style.css';
import { createScene } from './scene.js';
import {
  setupUI, worldLabel, poleTitle, formatKm, formatLat, formatLon,
} from './ui.js';
import {
  fetchPlanets, fetchPlanetById, searchExoplanets, loadMaskImageData,
} from './planets.js';
import { generateExoplanetVisuals } from './exoplanet-procedural.js';
import { generateMaskFromTexture }   from './mask-generator.js';

const MASK_WIDTH = 720;        // resolution the solver works at

const sceneApi = createScene(document.getElementById('scene'));
const ui = setupUI({
  onPlanetChange:    (id) => loadPlanet(id).catch(reportLoadError),
  onCustomMask:      (maskFile, texFile, params) =>
                       loadCustomFromFile(maskFile, texFile, params),
  onCalculate:       () => startCalculation(),
  onCancel:          () => cancelCalculation(),
  onExoSearch:       (q) => searchExoplanets(q),
  onExoPick:         (p) => loadExoplanet(p).catch(reportLoadError),
  // Slider drives the mask↔texture blend uniform directly. Three.js is
  // responsible for re-rendering on the next frame; we just push the value.
  onMaskMix:         (v) => sceneApi.setMaskMix(v),
  onModeChange:      () => handleModeChange(),
  onFocusPole:       (index) => focusPole(index),
  onGraticuleToggle: (on) => sceneApi.setGraticuleVisible(on),
  onExportSnapshot:  (index) => exportSnapshot(index),
});

// === State ===
let activePlanet  = null;
let activeMaskUrl = null;
// Pooled masks, one per mode: Nemo max-pools (keeps small islands), Anti-Nemo
// min-pools (keeps narrow inlets). Replaced as a whole on every world change,
// so a slow load can only ever write into the cache of its own world.
let activeMaskCache = emptyMaskCache();
let planetReady = Promise.resolve();   // settles once the world is in the scene
let loadSeq = 0;                 // newest world change; older ones give up
let runSeq  = 0;                 // newest search; same idea
let worker  = null;
let isSearching = false;
let lastPhase = 'idle';          // last phase reported by the worker
let hasRunOnCurrent = false;     // true once a search ran on this body+mode
let lastResult = null;
let lastRunnerUps = [];
let lastResultMode = 'nemo';

function emptyMaskCache() {
  return { nemo: null, 'anti-nemo': null };
}

// === Init ===
init().catch((err) => {
  reportLoadError(err);
  ui.setBodyMessage('No world loaded');
  ui.reveal();
});

async function init() {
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
  ui.reveal();

  if (modeParam === 'anti-nemo') {
    ui.setMode('anti-nemo');
    updateUrl();
  }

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

function reportLoadError(err) {
  console.error(err);
  ui.notify('That world didn’t load. Check your connection and try again.', { tone: 'error' });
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

// === Changing worlds ===
async function loadPlanet(planetId) {
  const seq = ++loadSeq;
  const p = await fetchPlanetById(planetId);
  await usePlanet(p, seq);
}

/**
 * Puts a world on screen. `seq` is the ticket taken when the change was
 * requested; if a newer one exists by the time any step finishes, this load
 * stops there. Returns true if the world actually made it to the screen.
 */
async function usePlanet(p, seq = ++loadSeq) {
  if (seq !== loadSeq) return false;
  // Kill any in-flight calculation FIRST. Without this, a worker started
  // on the previous planet keeps posting and its 'done' would be rendered
  // onto the new planet — wrong result, wrong circle radius.
  stopWork();

  const isEpochStep = activePlanet?.epochMa != null && p.epochMa != null;
  activePlanet    = p;
  activeMaskUrl   = p.mask;
  activeMaskCache = emptyMaskCache();
  hasRunOnCurrent = false;
  ui.notify(null);
  ui.setActivePlanet(p);
  ui.setBodyInfo(p);
  // Anti-Nemo is only meaningful for bodies with real liquid. Catalogue
  // planets carry an explicit `hasLiquid` flag; custom and exoplanet builds
  // default to "available" since the user chooses what the mask means.
  ui.setAntiNemoAvailable(p.hasLiquid !== false);
  updateUrl();

  // The scene choreographs the change itself: epochs sweep in place, other
  // worlds fly in. Epochs keep the mask blend so coastlines can be compared;
  // anywhere else, arriving with the mask half-revealed is jarring.
  planetReady = sceneApi.setPlanet(p);
  await planetReady;
  if (seq !== loadSeq) return false;
  ui.setMaskMix(isEpochStep ? ui.getMaskMix() : 0);
  return true;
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
 * mask-generator module, and the detection method (blue / luma) is
 * reported back to the user.
 *
 * @param {File|null} maskFile  Optional B/W mask (preferred for accuracy).
 * @param {File|null} texFile   Optional colour texture; used as visual,
 *                              and as the source of an auto mask when
 *                              maskFile is absent.
 * @param {object} params       { name, radiusKm, rotationPeriodH }
 */
async function loadCustomFromFile(maskFile, texFile = null, params = {}) {
  if (!maskFile && !texFile) return;
  const seq = ++loadSeq;
  ui.setUploadWarning(null);
  try {
    if (maskFile) validateUploadOrThrow(maskFile);
    if (texFile)  validateUploadOrThrow(texFile);

    const mask    = maskFile ? await readFileToImageData(maskFile) : null;
    const texture = texFile  ? await readFileToImageData(texFile)  : null;
    // Texture only → derive the mask from the texture itself.
    const generated = mask ? null : generateMaskFromTexture(texture.imageData);

    // Equirectangular maps are 2:1 — anything else is probably a sphere
    // render, a screenshot or a square texture, and the algorithm will
    // misread every pixel's (lat, lon). Warn, but don't block: the user
    // may know what they're doing (e.g. a slightly cropped map).
    const warnings = [
      equirectangularWarning(mask || texture),
      generated?.warning,
    ].filter(Boolean);

    const displayName = sanitiseDisplayName(params.name || (maskFile || texFile).name);
    const radiusKm = clampNumber(
      params.radiusKm, RADIUS_DEFAULT, RADIUS_MIN_KM, RADIUS_MAX_KM,
    );
    const rotationPeriodH = clampNumber(
      params.rotationPeriodH, ROTATION_DEFAULT, ROTATION_MIN_H, ROTATION_MAX_H,
    );
    const method = !generated ? null
      : generated.method === 'blue' ? 'blue water'
      : `darkest areas, below ${generated.threshold.toFixed(0)} of 255`;

    // The full mask goes to the shader. The solver's copy is left to
    // startCalculation(), which pools it exactly like a catalogue world's.
    const shown = await usePlanet({
      id: '__custom__',
      name: 'Custom planet',
      shortName: displayName,
      displayName,
      radiusKm,
      rotationPeriodH,
      texture: (texture || mask).dataUrl,
      mask:    (mask || generated).dataUrl,
      description: generated
        ? 'Your map. The mask was derived from its colours, so check it before trusting the result.'
        : 'Your map, searched with the mask you provided.',
      facts: [
        ['Day length', `${rotationPeriodH} h`],
        ['Mask', method ? `Auto: ${method}` : 'Uploaded'],
      ],
    }, seq);
    if (!shown) return;

    if (warnings.length) {
      ui.setUploadWarning(warnings.join(' '));     // drawer stays open to show it
      return;
    }
    ui.closeDrawer();
    if (generated) {
      ui.notify('Mask derived from your texture. Slide Map to Mask to check it.');
    }
  } catch (e) {
    console.warn('[upload]', e);
    if (seq === loadSeq) ui.setUploadWarning(e.message);
  }
}

function clampNumber(value, fallback, lo, hi) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

/** Warning text when an upload doesn't look like a 2:1 equirect map, or null. */
function equirectangularWarning({ width, height }) {
  if (Math.abs(width / (2 * height) - 1) <= 0.05) return null;
  return `This image is ${width} × ${height}, but a flat world map should be twice ` +
    `as wide as it is tall. The world was built anyway; expect wrong distances.`;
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
          // width/height are the original ones, for messages.
          resolve({ dataUrl, imageData, width: sw, height: sh });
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
  const seq = ++loadSeq;
  const radius = planet.radiusKm
    || (planet.radiusEarth ? planet.radiusEarth * 6371 : 6371);

  // Synthesis blocks the main thread for a moment: let the notice paint.
  ui.notify(`Synthesising terrain for ${planet.name}…`, { sticky: true });
  await new Promise((resolve) => setTimeout(resolve, 60));
  if (seq !== loadSeq) return;
  const visuals = generateExoplanetVisuals(planet);

  await usePlanet({
    id: `exo:${planet.name}`,
    name: planet.name,
    displayName: planet.name,
    radiusKm: radius,
    texture: visuals.textureDataUrl,
    mask:    visuals.maskDataUrl,
    atmosphere: visuals.atmosphere,
    rings:      visuals.rings,
    rotationPeriodH: 24,
    description:
      'A real planet with an invented surface. Its size and temperature set the style; the terrain, and so the pole, are fictional.',
    facts: [
      planet.eqTempK       ? ['Temperature', `${Number(planet.eqTempK).toFixed(0)} K`] : null,
      planet.discoveryYear ? ['Discovered', planet.discoveryYear]                      : null,
      ['Generated as', visuals.type.replace('-', ' ')],
    ].filter(Boolean),
  }, seq);
}

// === Nemo calculation ===

/** Kills the worker, drops the current result and returns the UI to idle. */
function stopWork() {
  runSeq++;
  worker?.terminate();
  worker = null;
  isSearching = false;
  lastResult = null;
  lastRunnerUps = [];
  ui.setCalculating(false);
  ui.setProgress(0, 'idle');
  ui.clearResult();
}

/** The result belongs to the mode it was computed in, so it goes too. */
function handleModeChange() {
  stopWork();
  hasRunOnCurrent = false;
  sceneApi.endCalculation();
  updateUrl();
}

async function startCalculation() {
  if (!activePlanet) return;
  if (!activeMaskUrl) {
    ui.notify('This world has no search map.', { tone: 'error' });
    return;
  }

  stopWork();
  // Read once: toggling a control mid-run can't corrupt this search.
  const run     = runSeq;
  const planet  = activePlanet;
  const mode    = ui.getMode();
  const instant = ui.isInstantMode();
  const cache   = activeMaskCache;

  isSearching = true;
  lastPhase = 'extract';
  hasRunOnCurrent = true;
  updateUrl();

  ui.notify(null);
  ui.setCalculating(true);
  ui.showScan();
  ui.setProgress(0, 'extract', planet.hasLiquid !== false);
  ui.announce('Search started.');
  // Small screens: fold the options away so the planet gets the space.
  ui.collapseDock();
  if (!instant) ui.maybeReleaseFish();

  try {
    // A search can be started while the world is still loading.
    await planetReady;
    cache[mode] ??= await loadMaskImageData(
      activeMaskUrl, MASK_WIDTH, mode === 'anti-nemo' ? 'min' : 'max',
    );
  } catch (e) {
    if (run === runSeq) failSearch(e);
    return;
  }
  if (run !== runSeq) return;
  sceneApi.beginCalculation(mode);

  const { data, width, height } = cache[mode];
  const search = new Worker(new URL('./nemo.worker.js', import.meta.url), { type: 'module' });
  worker = search;
  // Messages already queued when a worker is terminated can still arrive.
  search.onmessage = (e) => {
    if (search === worker) handleWorkerMessage(e.data, { planet, mode, maskWidth: width });
  };
  search.onerror = (e) => {
    if (search === worker) failSearch(new Error(e.message || 'worker error'));
  };

  const copy = new Uint8ClampedArray(data);
  search.postMessage(
    {
      type: 'start',
      maskData: copy,
      width, height,
      radiusKm: planet.radiusKm,
      threshold: 128,
      oceanIsBlack: true,
      mode,
      instant,
    },
    [copy.buffer],
  );
}

/** Stop a running search: kill the worker, restore the idle UI. */
function cancelCalculation() {
  if (!isSearching) return;
  stopWork();
  hasRunOnCurrent = false;
  updateUrl();
  ui.announce('Search stopped.');
  sceneApi.endCalculation();
}

function failSearch(err) {
  console.error('[search]', err);
  stopWork();
  sceneApi.endCalculation();
  ui.notify('The search failed. Try running it again.', { tone: 'error' });
}

/** The worker has nothing left to say; free its memory. */
function retireWorker() {
  worker?.terminate();
  worker = null;
}

/**
 * OpenStreetMap link for the result — only meaningful on modern Earth
 * (the paleogeographic epochs use continental positions that no longer
 * match today's coordinates, and other bodies obviously aren't mapped).
 */
function mapUrlFor(planet, pole) {
  if (!planet || planet.id !== 'earth' || !pole) return null;
  const lat = pole.lat.toFixed(4);
  const lon = pole.lon.toFixed(4);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=4/${lat}/${lon}`;
}

function handleWorkerMessage(msg, { planet, mode, maskWidth }) {
  const liquid = planet.hasLiquid !== false;
  switch (msg.type) {
    case 'phase':
      lastPhase = msg.phase;
      // Runner-ups are computed after 'done', behind the result card.
      if (msg.phase === 'runnerups') break;
      // 'refine' keeps the bar high instead of snapping back to zero
      // (the scan already reached 100%).
      ui.setProgress(msg.phase === 'refine' ? 0.95 : 0, msg.phase, liquid);
      break;

    case 'progress':
      ui.setProgress(msg.pct * 0.95, 'scan', liquid);
      if (msg.current) ui.setLatLon(msg.current.lat, msg.current.lon);
      if (msg.samples?.length) {
        for (const s of msg.samples) sceneApi.updateCurrent(s);
      } else if (msg.current) {
        sceneApi.updateCurrent(msg.current);
      }
      if (msg.best?.d > 0) ui.setNemoRadius(msg.best.d);
      break;

    case 'best':
      if (lastPhase === 'refine' && msg.pct) {
        ui.setProgress(Math.min(msg.pct, 0.99), 'refine', liquid);
      }
      ui.setNemoRadius(msg.best.d);
      ui.setLatLon(msg.best.lat, msg.best.lon);
      sceneApi.updateBest(msg.best);
      break;

    case 'done':
      isSearching = false;
      ui.setProgress(1, 'done', liquid);
      ui.setCalculating(false);
      if (msg.best.note) {
        // Degenerate map (all land or all water): there is no pole to show,
        // and the worker exits without sending runner-ups.
        stopWork();
        sceneApi.endCalculation();
        const text = msg.best.note === 'No boundary pixels'
          ? 'This map has no coastline, so every point is equally remote.'
          : 'This map has nothing to search in this mode.';
        ui.notify(text, { tone: 'error' });
        ui.announce(text);
        break;
      }
      lastResult = msg.best;
      lastResultMode = mode;
      ui.showResult(msg.best, { planet, mode, maskWidth, mapUrlFor });
      ui.announce(
        `Search complete. Result at ${msg.best.lat.toFixed(2)} degrees, ` +
        `${msg.best.lon.toFixed(2)} degrees, ` +
        `${msg.best.d.toFixed(0)} kilometres from the nearest boundary.`
      );
      sceneApi.revealFinal(msg.best, planet.radiusKm);
      break;

    // Arrives a moment after 'done' — the worker keeps computing the
    // secondary poles in the background while the main marker is shown.
    case 'runnerups':
      retireWorker();
      if (msg.runnerUps?.length) {
        lastRunnerUps = msg.runnerUps;
        ui.showRunnerUps(msg.runnerUps);
        sceneApi.showRunnerUps(msg.runnerUps, planet.radiusKm);
      }
      break;

    case 'error':
      failSearch(new Error(msg.message));
      break;
  }
}

// === Poles: 0 = primary, 1 and 2 = runner-ups ===
function poleAt(index) {
  return index === 0 ? lastResult : lastRunnerUps[index - 1];
}

function focusPole(index) {
  const pole = poleAt(index);
  if (!pole || !activePlanet) return;
  sceneApi.focusPole(pole, activePlanet.radiusKm, { isPrimary: index === 0 });
}

// === Snapshot export ===

/** Saves the current view as a PNG with a caption strip along the bottom. */
async function exportSnapshot(index) {
  const pole = poleAt(index);
  const planet = activePlanet;
  if (!pole || !planet) return;
  const mode = lastResultMode;
  try {
    const shot = new Image();
    shot.src = await sceneApi.captureSnapshot();
    await shot.decode();
    // Canvas text won't wait for a webfont the way the DOM does.
    await Promise.all([
      document.fonts.load('500 32px "Fraunces Variable"'),
      document.fonts.load('400 16px "JetBrains Mono Variable"'),
    ]);

    const blob = await composeSnapshot(shot, {
      world:    worldLabel(planet),
      title:    poleTitle(mode, index),
      position: `${formatLat(pole.lat)}  ${formatLon(pole.lon)}`,
      distance: `${formatKm(pole.d)} km to the nearest ${planet.hasLiquid === false ? 'boundary' : 'coast'}`,
      accent:   mode === 'anti-nemo' ? '#3ee6ff' : '#ff6347',
    });

    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `finding-nemo-${fileSlug(planet)}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  } catch (e) {
    console.error('[snapshot]', e);
    ui.notify('The image couldn’t be saved. Try again.', { tone: 'error' });
  }
}

function fileSlug(planet) {
  const source = planet.id === '__custom__' ? planet.displayName : planet.id;
  return source.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'world';
}

function composeSnapshot(shot, { world, title, position, distance, accent }) {
  const W = shot.naturalWidth, H = shot.naturalHeight;
  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.drawImage(shot, 0, 0);

  const narrow = W < H;                        // phones: stack the two columns
  const u = narrow ? W / 420 : Math.min(W / 1440, H / 810);   // layout unit
  const pad = (narrow ? 22 : 40) * u;
  const stripTop = H - (narrow ? 152 : 104) * u;

  // Fade into the strip so stars and limb don't fight the text.
  // Alpha follows a smoothstep: a straight ramp leaves a visible edge.
  const fadeTop = stripTop - 130 * u;
  const fade = ctx.createLinearGradient(0, fadeTop, 0, H);
  for (let t = 0; t <= 1; t += 0.1) {
    fade.addColorStop(t, `rgba(4, 6, 11, ${(0.95 * t * t * (3 - 2 * t)).toFixed(3)})`);
  }
  ctx.fillStyle = fade;
  ctx.fillRect(0, fadeTop, W, H - fadeTop);

  const text = (value, x, y, font, color, align = 'left') => {
    ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align;
    ctx.fillText(value, x, y);
  };
  const serif = (px) => `500 ${px * u}px "Fraunces Variable", Georgia, serif`;
  const mono  = (px) => `400 ${px * u}px "JetBrains Mono Variable", monospace`;
  const FG = '#e9f0fa', MUTE = 'rgba(220, 232, 248, 0.62)';

  // Hairline, with a short accent segment above the title.
  ctx.fillStyle = 'rgba(220, 232, 248, 0.2)';
  ctx.fillRect(pad, stripTop, W - pad * 2, Math.max(1, u));
  ctx.fillStyle = accent;
  ctx.fillRect(pad, stripTop - u * 0.5, 46 * u, 2 * u);

  text(world, pad, stripTop + 42 * u, serif(28), FG);
  text(title, pad, stripTop + 68 * u, serif(16), accent);
  if (narrow) {
    text(position, pad, stripTop + 96 * u, mono(13), FG);
    text(distance, pad, stripTop + 115 * u, mono(12), MUTE);
    text('findingnemo.vercel.app', pad, stripTop + 136 * u, mono(10.5), MUTE);
  } else {
    text(position, W - pad, stripTop + 36 * u, mono(17), FG, 'right');
    text(distance, W - pad, stripTop + 58 * u, mono(13), FG, 'right');
    text('findingnemo.vercel.app', W - pad, stripTop + 80 * u, mono(12), MUTE, 'right');
  }

  return new Promise((resolve, reject) => {
    out.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))), 'image/png');
  });
}

// === Keyboard shortcuts ===
const SHORTCUTS = {
  ' ': () => (isSearching ? cancelCalculation() : startCalculation()),
  m: () => ui.toggleMode(),
  g: () => ui.toggleGraticule(),
  v: () => ui.toggleSurface(),
  i: () => ui.toggleInstant(),
  f: () => ui.releaseFish(),
  1: () => ui.focusPole(0),
  2: () => ui.focusPole(1),
  3: () => ui.focusPole(2),
};

window.addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || ui.isModalOpen()) return;
  const target = e.target instanceof Element ? e.target : document.body;
  if (target.closest('input, select, textarea')) return;
  // Space already means "press" on a focused button or link.
  if (e.key === ' ' && target.closest('button, a')) return;
  const action = SHORTCUTS[e.key.toLowerCase()];
  if (!action) return;
  e.preventDefault();
  action();
});

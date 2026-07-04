// DOM bindings: panel, metrics, dropdown, exoplanet search, dismissible
// disclaimer. Pure DOM manipulation — all business logic lives in main.js.

const $ = (id) => document.getElementById(id);

// localStorage can THROW on access in some contexts (Safari private mode
// historically, Chrome with "block all cookies", sandboxed iframes). The
// disclaimer persistence is a nicety — never let it take the app down.
const storage = {
  get(k)    { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* best effort */ } },
  remove(k) { try { localStorage.removeItem(k); } catch { /* best effort */ } },
};

export function setupUI({
  onPlanetChange,
  onCalculate,
  onCancel,
  onCustomMask,
  onExoSearch,
  onExoPick,
  onMaskMix,
  onModeChange,
}) {
  const select        = $('planet-select');
  const calcBtn       = $('calc-btn');
  const cancelBtn     = $('cancel-btn');
  const customField   = $('custom-upload-field');
  const customInput   = $('custom-mask');
  const customTexture = $('custom-texture');
  const customName    = $('custom-name');
  const customRadius  = $('custom-radius');
  const customRotation= $('custom-rotation');
  const customLoadBtn = $('custom-load-btn');
  const exoField      = $('exo-search-field');
  const exoInput      = $('exo-search-input');
  const exoResultsEl  = $('exo-search-results');
  const disclaimer    = $('disclaimer');
  const dismissBtn    = $('disclaimer-close');
  const aboutOpen     = $('about-open');
  const aboutClose    = $('about-close');
  const aboutModal    = $('about-modal');
  const panel         = $('mission-panel');
  const panelToggle   = $('panel-toggle');
  const maskSlider    = $('mask-slider');
  const sliderLabelL  = document.querySelector('.slider-label-left');
  const sliderLabelR  = document.querySelector('.slider-label-right');
  const modeBtnNemo   = $('mode-btn-nemo');
  const modeBtnAnti   = $('mode-btn-anti');
  const modeHint      = $('mode-hint');
  const resultTitle   = $('result-title');

  // Static text shown for each mode, depending on availability. Kept here
  // so the strings are easy to audit and the DOM stays purely declarative.
  const MODE_HINTS = {
    nemo:     'Pole of inaccessibility on the ocean.',
    'anti-nemo': 'Continental pole of inaccessibility (land farthest from any coast).',
    'anti-nemo-disabled':
      'Disabled — this body has no real ocean, only an elevation/albedo proxy.',
  };

  // Local copy of state so the toggle and slider can react to planet
  // changes (e.g. Anti-Nemo becomes unavailable when switching to Mars).
  let currentMode    = 'nemo';
  let antiAvailable  = true;

  // -- Dismissible disclaimer (persisted in localStorage). Key is versioned
  //    so that bumping it shows the disclaimer again to old users.
  const DISMISS_KEY = 'nemo:disclaimer-v3:hidden';
  // Also clean up older keys to avoid littering localStorage forever
  for (const k of ['nemo:disclaimer:hidden', 'nemo:disclaimer-v2:hidden']) {
    storage.remove(k);
  }
  if (storage.get(DISMISS_KEY) === '1') {
    disclaimer?.classList.add('hidden');
  }
  dismissBtn?.addEventListener('click', () => {
    disclaimer?.classList.add('hidden');
    storage.set(DISMISS_KEY, '1');
  });

  // -- About modal (focus is trapped inside while open; restored on close) --
  let lastFocusedBeforeModal = null;
  const showAbout = () => {
    if (!aboutModal) return;
    lastFocusedBeforeModal = document.activeElement;
    aboutModal.hidden = false;
    aboutClose?.focus();
  };
  const hideAbout = () => {
    if (!aboutModal) return;
    aboutModal.hidden = true;
    // Return focus to wherever the user was (usually the opener button).
    if (lastFocusedBeforeModal?.focus) lastFocusedBeforeModal.focus();
    lastFocusedBeforeModal = null;
  };
  aboutOpen?.addEventListener('click', showAbout);
  aboutClose?.addEventListener('click', hideAbout);
  aboutModal?.addEventListener('click', (e) => {
    // Close when clicking the backdrop (not the inner card)
    if (e.target === aboutModal) hideAbout();
  });
  document.addEventListener('keydown', (e) => {
    if (!aboutModal || aboutModal.hidden) return;
    if (e.key === 'Escape') { hideAbout(); return; }
    // Focus trap: Tab cycles within the modal instead of escaping to the
    // page underneath (which is visually inert but still focusable).
    if (e.key === 'Tab') {
      const focusables = aboutModal.querySelectorAll(
        'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      if (!focusables.length) return;
      const first = focusables[0];
      const last  = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault(); last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault(); first.focus();
      }
    }
  });

  // -- Mission Control collapse toggle (mobile UX) --
  function setCollapsed(on) {
    if (!panel) return;
    panel.classList.toggle('collapsed', !!on);
    panelToggle?.setAttribute('aria-expanded', on ? 'false' : 'true');
  }
  panelToggle?.addEventListener('click', () => {
    setCollapsed(!panel?.classList.contains('collapsed'));
  });

  // -- Planet change --
  select.addEventListener('change', () => {
    const v = select.value;
    customField.hidden = v !== '__custom__';
    exoField.hidden    = v !== '__exoplanet__';
    if (v === '__custom__' || v === '__exoplanet__') return;
    onPlanetChange && onPlanetChange(v);
  });

  // -- Mask ↔ texture blend slider --
  //    Input event fires on every drag tick, so the uniform updates frame
  //    by frame. We additionally toggle a tiny active class on the labels
  //    so the user gets visual feedback of which end is closer.
  function applySlider(rawValue) {
    const n01 = Math.max(0, Math.min(1, Number(rawValue) / 100));
    sliderLabelL?.classList.toggle('active', n01 < 0.5);
    sliderLabelR?.classList.toggle('active', n01 > 0.5);
    onMaskMix && onMaskMix(n01);
  }
  maskSlider?.addEventListener('input', (e) => applySlider(e.target.value));
  applySlider(maskSlider?.value ?? 0);

  // -- Mode toggle (Nemo ↔ Anti-Nemo) --
  function applyMode(nextMode, { silent = false } = {}) {
    // Guard against picking Anti-Nemo when it's not allowed for this body.
    if (nextMode === 'anti-nemo' && !antiAvailable) nextMode = 'nemo';
    currentMode = nextMode;
    modeBtnNemo?.classList.toggle('active', nextMode === 'nemo');
    modeBtnAnti?.classList.toggle('active', nextMode === 'anti-nemo');
    modeBtnNemo?.setAttribute('aria-selected', nextMode === 'nemo' ? 'true' : 'false');
    modeBtnAnti?.setAttribute('aria-selected', nextMode === 'anti-nemo' ? 'true' : 'false');
    // Global mode class on <body>: lets every chrome (dropdown highlights,
    // fish popup) react to mode without each one wiring its own listener.
    document.body.classList.toggle('mode-nemo', nextMode === 'nemo');
    document.body.classList.toggle('mode-anti', nextMode === 'anti-nemo');
    if (modeHint) {
      modeHint.textContent =
        !antiAvailable && nextMode === 'nemo'
          ? MODE_HINTS['anti-nemo-disabled']
          : MODE_HINTS[nextMode] || '';
    }
    if (resultTitle) {
      resultTitle.textContent =
        nextMode === 'anti-nemo' ? 'Anti-Nemo point' : 'Nemo point';
    }
    if (!silent && onModeChange) onModeChange(nextMode);
  }
  modeBtnNemo?.addEventListener('click', () => applyMode('nemo'));
  modeBtnAnti?.addEventListener('click', () => {
    if (modeBtnAnti.disabled) return;
    applyMode('anti-nemo');
  });

  // -- Result actions: copy coordinates + open map --
  const resultCopyBtn = $('result-copy');
  const resultMapLink = $('result-map');
  let currentResult = null;
  let copyResetTimer = null;
  resultCopyBtn?.addEventListener('click', async () => {
    if (!currentResult) return;
    const txt =
      `${formatLat(currentResult.lat)}, ${formatLon(currentResult.lon)} ` +
      `(${currentResult.lat.toFixed(4)}, ${currentResult.lon.toFixed(4)})`;
    let ok = false;
    try {
      await navigator.clipboard.writeText(txt);
      ok = true;
    } catch { /* clipboard blocked (permissions / http) */ }
    resultCopyBtn.textContent = ok ? 'Copied ✓' : 'Copy failed';
    clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      resultCopyBtn.textContent = 'Copy coords';
    }, 1600);
  });

  // --- Custom planet builder ---
  // Enable the "Build planet" button when EITHER a mask OR a texture is
  // selected. main.js auto-generates a mask from the texture when no
  // explicit mask is given (resolution = texture resolution).
  function refreshCustomLoadState() {
    if (!customLoadBtn) return;
    const hasMask = !!customInput?.files?.length;
    const hasTex  = !!customTexture?.files?.length;
    customLoadBtn.disabled = !hasMask && !hasTex;
  }
  customInput?.addEventListener('change', refreshCustomLoadState);
  customTexture?.addEventListener('change', refreshCustomLoadState);
  // Clicking "Build planet" gathers every form value and the file(s)
  // and hands them off to main.js. Either file is acceptable.
  customLoadBtn?.addEventListener('click', () => {
    const maskFile = customInput.files?.[0] || null;
    const texFile  = customTexture?.files?.[0] || null;
    if (!maskFile && !texFile) return;
    if (!onCustomMask) return;
    const params = {
      name:          customName?.value.trim() || '',
      radiusKm:      parseFloat(customRadius?.value),
      rotationPeriodH: parseFloat(customRotation?.value),
    };
    onCustomMask(maskFile, texFile, params);
  });
  refreshCustomLoadState();

  calcBtn.addEventListener('click', () => {
    if (onCalculate) onCalculate();
  });
  cancelBtn?.addEventListener('click', () => {
    if (onCancel) onCancel();
  });

  // -- Exoplanet search with debounce --
  // `exoSeq` guards against out-of-order responses: a slow request that
  // resolves AFTER a newer one must not overwrite the newer results.
  let exoTimer = null;
  let exoSeq = 0;
  exoInput.addEventListener('input', () => {
    clearTimeout(exoTimer);
    const q = exoInput.value.trim();
    if (q.length < 2) { exoSeq++; clearChildren(exoResultsEl); return; }
    exoTimer = setTimeout(async () => {
      const seq = ++exoSeq;
      try {
        replaceWithStatusMessage(exoResultsEl, 'Searching…');
        const data = await onExoSearch(q);
        if (seq !== exoSeq) return;   // a newer search superseded this one
        renderExoResults(exoResultsEl, data.results, (p) => {
          onExoPick && onExoPick(p);
          // Close the results list and clear input after a successful pick
          clearChildren(exoResultsEl);
          exoInput.value = '';
        });
      } catch (e) {
        if (seq !== exoSeq) return;
        // XSS-safe: never interpolate e.message into innerHTML
        replaceWithStatusMessage(exoResultsEl, `Error: ${e.message}`);
      }
    }, 350);
  });

  return {
    setPlanetCatalog: (planets) => {
      clearChildren(select);
      // Sort: tier-1 bodies (real liquid → algorithm gives geologically
      // meaningful results) come first, followed by a separator, then
      // the proxy bodies (Mars/Moon/Venus/Mercury/Pluto where the
      // "ocean" is an elevation or albedo equivalence).
      const tier1 = planets.filter(p => p.hasLiquid);
      const tier2 = planets.filter(p => !p.hasLiquid);
      for (const p of tier1) {
        const o = document.createElement('option');
        o.value = p.id;
        o.textContent = p.displayName || p.name;
        o.className = 'option-real';
        select.appendChild(o);
      }
      if (tier1.length && tier2.length) {
        const sepTier = document.createElement('option');
        sepTier.disabled = true;
        sepTier.textContent = '── proxy boundaries ──';
        select.appendChild(sepTier);
      }
      for (const p of tier2) {
        const o = document.createElement('option');
        o.value = p.id;
        o.textContent = p.displayName || p.name;
        o.className = 'option-proxy';
        select.appendChild(o);
      }
      const sep = document.createElement('option');
      sep.disabled = true; sep.textContent = '──────';
      select.appendChild(sep);
      const opCustom = document.createElement('option');
      opCustom.value = '__custom__';
      opCustom.textContent = 'Custom planet (PNG mask)';
      select.appendChild(opCustom);
      const opExo = document.createElement('option');
      opExo.value = '__exoplanet__';
      opExo.textContent = 'Search exoplanet (NASA)';
      select.appendChild(opExo);
    },

    setActivePlanet: (planetId) => {
      if (planetId) select.value = planetId;
    },

    setPlanetSubtitle: (txt) => {
      const el = $('planet-subtitle');
      if (el) el.textContent = txt;
    },

    /** Optional descriptive paragraph shown under the planet subtitle. */
    setPlanetDescription: (txt) => {
      const el = $('planet-description');
      if (!el) return;
      if (txt && typeof txt === 'string' && txt.trim()) {
        el.textContent = txt;
        el.hidden = false;
      } else {
        el.textContent = '';
        el.hidden = true;
      }
    },

    setLatLon: (lat, lon) => {
      const latStr = formatLat(lat);
      const lonStr = formatLon(lon);
      $('current-lat').textContent = latStr;
      $('current-lon').textContent = lonStr;
      // Mirror to the mobile inline mini-metrics (XSS-safe: textContent)
      setMiniMetric('lat', latStr);
      setMiniMetric('lon', lonStr);
    },

    setProgress: (pct, phase) => {
      const p = Math.max(0, Math.min(1, pct));
      const pctStr = (p * 100).toFixed(1) + '%';
      $('progress-fill').style.width = pctStr;
      $('progress-pct').textContent = pctStr;
      $('progress-text').textContent = phaseLabel(phase, p);
      setMiniMetric('progress', pctStr);
    },

    setNemoRadius: (km) => {
      const txt = km == null ? '— km' : km.toFixed(0) + ' km';
      $('nemo-radius').textContent = txt;
      setMiniMetric('radius', txt);
    },

    setCalculating: (on) => {
      calcBtn.disabled = on;
      if (cancelBtn) cancelBtn.hidden = !on;
      const labelEl = calcBtn.querySelector('.btn-label');
      const numEl   = calcBtn.querySelector('.btn-num');
      if (labelEl) labelEl.textContent = on ? 'Computing…' : 'Run search';
      if (numEl)   numEl.textContent   = on ? '·' : '→';
    },

    /** Programmatic collapse (used by main.js when a search starts). */
    setPanelCollapsed: (on) => setCollapsed(on),

    /** Reset the mask slider to a given 0..1 value (default 0 = visual). */
    setMaskMix: (value01) => {
      const v = Math.max(0, Math.min(1, Number(value01) || 0));
      if (maskSlider) maskSlider.value = String(Math.round(v * 100));
      applySlider(maskSlider?.value ?? 0);
    },

    /** Toggle availability of Anti-Nemo (e.g. disable on Mars/Moon). */
    setAntiNemoAvailable: (available) => {
      antiAvailable = !!available;
      if (modeBtnAnti) {
        modeBtnAnti.disabled = !antiAvailable;
        modeBtnAnti.setAttribute('aria-disabled', String(!antiAvailable));
        modeBtnAnti.title = antiAvailable
          ? 'Find the land point farthest from any coastline'
          : 'Only available for bodies with real liquid (Earth, Europa, Titan, Earth epochs).';
      }
      // If Anti-Nemo was active and is now disabled, force back to Nemo
      // (and notify the host so the worker config follows along).
      if (!antiAvailable && currentMode === 'anti-nemo') {
        applyMode('nemo');
      } else {
        // Refresh hint text in case availability changed without mode change
        applyMode(currentMode, { silent: true });
      }
    },

    /** Programmatically set the mode (used after planet changes). */
    setMode: (mode) => applyMode(mode, { silent: true }),

    /** Current mode getter used at calculation time. */
    getMode: () => currentMode,

    /**
     * Briefly flash a stylized fish (clownfish for Nemo, blue tang for
     * Anti-Nemo) somewhere on the screen during a search.
     *
     * Behaviour:
     *   - Fires ~35 % of searches (Easter egg — not every search).
     *   - Picks a random variant for the species (2 variants each).
     *   - Random position anywhere in the viewport (padded so the fish
     *     never gets clipped).
     *   - Random entry direction (left or right); the SVG mirrors
     *     itself to face the direction of motion.
     *
     * The SVGs are generic illustrations of the real biological species
     * (Amphiprion ocellaris, Paracanthurus hepatus) — no copyright
     * concern, no character likeness.
     */
    flashFish: (mode) => {
      // 35 % chance. Tuned so the fish feels like a frequent treat
      // (~1 in 3 shows one) without flooding every single search.
      if (Math.random() > 0.35) return;

      const species = mode === 'anti-nemo' ? 'anti' : 'nemo';

      // Hide every fish first + clear their positional inline styles so
      // a previous one in mid-animation doesn't overlap.
      for (const el of document.querySelectorAll('.fish-popup')) {
        el.classList.remove('show');
        el.style.left = el.style.top = el.style.right = el.style.bottom = '';
      }

      const candidates = document.querySelectorAll(
        `.fish-popup[data-species="${species}"]`
      );
      if (!candidates.length) return;
      const chosen = candidates[(Math.random() * candidates.length) | 0];

      // ── Random position ─────────────────────────────────────────────
      // Pad away from the edges by `pad`, and account for the popup's
      // own dimensions so the fish never gets clipped by the viewport.
      const pad   = 32;
      const popW  = chosen.offsetWidth  || 132;
      const popH  = chosen.offsetHeight || 88;
      const maxX  = Math.max(pad, window.innerWidth  - popW - pad);
      const maxY  = Math.max(pad, window.innerHeight - popH - pad);
      const x = pad + Math.random() * (maxX - pad);
      const y = pad + Math.random() * (maxY - pad);
      chosen.style.left   = `${x}px`;
      chosen.style.top    = `${y}px`;
      chosen.style.right  = 'auto';
      chosen.style.bottom = 'auto';

      // ── Random entry/exit direction ─────────────────────────────────
      // 50/50 left↔right. The swim animation drifts in that direction,
      // and the SVG mirrors itself so the fish faces where it's going.
      const fromLeft = Math.random() < 0.5;
      chosen.style.setProperty('--fish-enter-x', `${fromLeft ? -60 : 60}px`);
      chosen.style.setProperty('--fish-exit-x',  `${fromLeft ?  40 : -40}px`);
      const svg = chosen.querySelector('svg');
      if (svg) svg.style.transform = fromLeft ? 'scaleX(-1)' : '';

      // Force a reflow so re-adding the class restarts the animation.
      chosen.offsetWidth;
      chosen.classList.add('show');
      setTimeout(() => chosen.classList.remove('show'), 4200);

      // Underwater bubble — synthesised on the fly via Web Audio so we
      // ship no audio files. Always follows a user click, so autoplay
      // policy doesn't block it.
      playBubbleSound();
    },

    showResult: (result, { mapUrl = null } = {}) => {
      const box = $('result-box');
      currentResult = result;
      // A new result (or a reset) always clears the previous runner-ups.
      const ruBox = $('runnerup-box');
      if (ruBox) { ruBox.hidden = true; clearChildren($('runnerup-list')); }
      if (!result) { box.hidden = true; return; }
      box.hidden = false;
      $('result-lat').textContent = formatLat(result.lat);
      $('result-lon').textContent = formatLon(result.lon);
      $('result-d').textContent   = result.d.toFixed(0) + ' km';
      if (resultMapLink) {
        resultMapLink.hidden = !mapUrl;
        if (mapUrl) resultMapLink.href = mapUrl;
      }
    },

    /** Secondary poles (arrive shortly after the main result). */
    showRunnerUps: (list) => {
      const ruBox  = $('runnerup-box');
      const ruList = $('runnerup-list');
      if (!ruBox || !ruList) return;
      clearChildren(ruList);
      if (!list || !list.length) { ruBox.hidden = true; return; }
      list.forEach((ru, i) => {
        const p = document.createElement('p');
        const rank = document.createElement('span');
        rank.textContent = `#${i + 2}`;
        const val = document.createElement('strong');
        val.textContent =
          `${formatLat(ru.lat)}, ${formatLon(ru.lon)} · ${ru.d.toFixed(0)} km`;
        p.appendChild(rank);
        p.appendChild(val);
        ruList.appendChild(p);
      });
      ruBox.hidden = false;
    },

    /** Non-blocking warning under the custom upload form. */
    setUploadWarning: (txt) => {
      const el = $('upload-warning');
      if (!el) return;
      if (txt) {
        el.textContent = '⚠ ' + txt;
        el.hidden = false;
      } else {
        el.textContent = '';
        el.hidden = true;
      }
    },

    /**
     * Screen-reader announcement (visually hidden aria-live region).
     * Only key transitions are announced — start / done / stopped — so
     * assistive tech isn't flooded by per-frame progress updates.
     */
    announce: (txt) => {
      const el = $('sr-status');
      if (!el) return;
      el.textContent = '';        // clear first so repeats re-announce
      el.textContent = String(txt);
    },
  };
}

// ----------------------------------------------------------------------
// Bubble sound (Web Audio — no audio files shipped, zero deps).
//
// A soft underwater "blub" synthesised from two short sine sweeps
// through a lowpass filter. Volume is intentionally low (~0.08 gain)
// so it doesn't startle the user; total duration ~0.5 s. The first
// AudioContext is created lazily on the user's first interaction
// (Run search click) to respect the browser autoplay policy.
// ----------------------------------------------------------------------
let _audioCtx = null;

function playBubbleSound() {
  try {
    if (!_audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      _audioCtx = new Ctx();
    }
    // Safari sometimes leaves the context suspended until user gesture.
    if (_audioCtx.state === 'suspended') _audioCtx.resume();

    const ctx = _audioCtx;
    const now = ctx.currentTime;

    // Shared lowpass to give the sound an "underwater muffled" quality.
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1100;
    filter.connect(ctx.destination);

    // Bubble #1: pitch sweep up then down — the "blub" core.
    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(380, now);
    osc1.frequency.exponentialRampToValueAtTime(820, now + 0.06);
    osc1.frequency.exponentialRampToValueAtTime(480, now + 0.30);
    const g1 = ctx.createGain();
    g1.gain.setValueAtTime(0, now);
    g1.gain.linearRampToValueAtTime(0.08, now + 0.02);
    g1.gain.exponentialRampToValueAtTime(0.0008, now + 0.45);
    osc1.connect(g1); g1.connect(filter);
    osc1.start(now); osc1.stop(now + 0.50);

    // Bubble #2: smaller secondary blip a beat later, for character.
    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(640, now + 0.16);
    osc2.frequency.exponentialRampToValueAtTime(320, now + 0.42);
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0, now + 0.16);
    g2.gain.linearRampToValueAtTime(0.04, now + 0.18);
    g2.gain.exponentialRampToValueAtTime(0.0008, now + 0.46);
    osc2.connect(g2); g2.connect(filter);
    osc2.start(now + 0.16); osc2.stop(now + 0.48);
  } catch (_e) {
    // Cosmetic only — silent failure is fine.
  }
}

function setMiniMetric(key, value) {
  // Only relevant on mobile but harmless on desktop (no elements match).
  for (const el of document.querySelectorAll(`[data-mini="${key}"]`)) {
    el.textContent = value;
  }
}

function renderExoResults(ul, results, onClick) {
  // Use createElement + textContent everywhere — exoplanet names come from
  // a third-party API (NASA TAP). They're unlikely to contain HTML but
  // we treat them as untrusted to defend against an upstream compromise
  // and to stay XSS-safe by construction.
  //
  // Each result is a real <button> (not a clickable <li>) so keyboard
  // users can Tab through the list and pick with Enter/Space.
  clearChildren(ul);
  if (!results || results.length === 0) {
    replaceWithStatusMessage(ul, 'No results');
    return;
  }
  for (const r of results) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'exo-item';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'exo-name';
    nameSpan.textContent = String(r.name ?? '—');

    const metaSpan = document.createElement('span');
    metaSpan.className = 'exo-meta';
    const meta = [
      r.radiusEarth ? `R⊕=${Number(r.radiusEarth).toFixed(2)}` : null,
      r.eqTempK     ? `T=${Number(r.eqTempK).toFixed(0)}K`     : null,
      r.discoveryYear ? String(r.discoveryYear) : null,
    ].filter(Boolean).join(' · ');
    metaSpan.textContent = meta;

    btn.appendChild(nameSpan);
    btn.appendChild(metaSpan);
    btn.addEventListener('click', () => onClick(r));
    li.appendChild(btn);
    ul.appendChild(li);
  }
}

/** Replaces a list's children with a single <li class="exo-meta"> message. */
function replaceWithStatusMessage(ul, text) {
  clearChildren(ul);
  const li = document.createElement('li');
  li.className = 'exo-meta';
  li.textContent = String(text);
  ul.appendChild(li);
}

function clearChildren(el) {
  while (el && el.firstChild) el.removeChild(el.firstChild);
}

function formatLat(lat) {
  if (lat == null || Number.isNaN(lat)) return '—';
  return `${Math.abs(lat).toFixed(3)}° ${lat >= 0 ? 'N' : 'S'}`;
}
function formatLon(lon) {
  if (lon == null || Number.isNaN(lon)) return '—';
  return `${Math.abs(lon).toFixed(3)}° ${lon >= 0 ? 'E' : 'W'}`;
}
function phaseLabel(phase, pct) {
  switch (phase) {
    case 'extract':   return 'Extracting boundary…';
    case 'scan':      return `Scanning (${(pct * 100).toFixed(1)}%)`;
    case 'refine':    return 'Sub-pixel refine…';
    case 'runnerups': return 'Scanning runner-up basins…';
    case 'done':      return 'Done.';
    case 'stopped':   return 'Stopped.';
    case 'idle':      return 'Ready.';
    default:          return phase || 'Working…';
  }
}

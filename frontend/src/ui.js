// DOM bindings: top bar, epoch strip, dock, drawer, telemetry card, modal and
// fish. Pure DOM manipulation — all business logic lives in main.js.
//
// Everything is built with textContent / createElement. Exoplanet names come
// from a third-party API and file names from the user, so nothing here ever
// touches innerHTML.

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';

const CUSTOM = '__custom__';
const EXOPLANET = '__exoplanet__';
const SOURCE_LABELS = {
  [CUSTOM]: 'Custom map…',
  [EXOPLANET]: 'NASA exoplanets…',
};

const FISH_PROBABILITY = 0.45;      // share of animated searches with a fish
const NOTICE_MS = 6000;

// Marginalia for the two famous poles of the modern Earth.
const EARTH_NOTES = {
  nemo:        'Closer to the ISS, about 400 km up, than to land.',
  'anti-nemo': 'In Xinjiang, China. Bring your own water.',
};

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const finePointer   = window.matchMedia('(pointer: fine)');

export function setupUI({
  onPlanetChange,
  onCalculate,
  onCancel,
  onCustomMask,
  onExoSearch,
  onExoPick,
  onMaskMix,
  onModeChange,
  onFocusPole,
  onGraticuleToggle,
  onExportSnapshot,
}) {
  // ====================================================================
  // How it works (modal; focus is trapped inside while open)
  // ====================================================================
  const aboutModal = $('about-modal');
  const aboutClose = $('about-close');
  let modalOpener = null;

  function setAboutOpen(open, opener = null) {
    aboutModal.inert = !open;
    aboutModal.classList.toggle('is-open', open);
    if (open) {
      setBodyCardOpen(false);
      aboutModal.querySelector('.modal-body').scrollTop = 0;
      modalOpener = opener;
      aboutClose.focus();
    } else {
      // Only keyboard users need focus handed back; after a mouse click it
      // would leave Space bound to the opener instead of the search.
      modalOpener?.focus();
      modalOpener = null;
    }
  }
  const isModalOpen = () => aboutModal.classList.contains('is-open');

  $('about-open').addEventListener('click', (e) => {
    setAboutOpen(true, e.detail === 0 ? e.currentTarget : null);
  });
  aboutClose.addEventListener('click', () => setAboutOpen(false));
  aboutModal.addEventListener('click', (e) => {
    if (e.target === aboutModal) setAboutOpen(false);
  });

  function trapFocus(e) {
    const focusables = aboutModal.querySelectorAll('button, a[href]');
    const first = focusables[0];
    const last  = focusables[focusables.length - 1];
    if (!aboutModal.contains(document.activeElement)) {
      e.preventDefault(); first.focus();
    } else if (e.shiftKey && document.activeElement === first) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault(); first.focus();
    }
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && isModalOpen()) { trapFocus(e); return; }
    if (e.key !== 'Escape') return;
    if (isModalOpen())            setAboutOpen(false);
    else if (isDrawerOpen())      closeDrawer();
    else                          setBodyCardOpen(false);
  });

  // A clicked button keeps focus, and Space would then press it again instead
  // of starting the search. Keyboard activation (detail 0) keeps its focus.
  document.addEventListener('click', (e) => {
    if (e.detail > 0 && document.activeElement?.tagName === 'BUTTON') {
      document.activeElement.blur();
    }
  });

  // ====================================================================
  // Active world: pill + info card
  // ====================================================================
  const bodyToggle = $('body-toggle');
  const bodyCard   = $('body-card');

  function setBodyCardOpen(open) {
    bodyToggle.setAttribute('aria-expanded', String(open));
    bodyCard.classList.toggle('is-open', open);
    bodyCard.inert = !open;
  }
  bodyToggle.addEventListener('click', () => {
    setBodyCardOpen(bodyToggle.getAttribute('aria-expanded') !== 'true');
  });
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest?.('.body-anchor')) setBodyCardOpen(false);
  });

  function setBodyInfo(planet) {
    const name = worldLabel(planet);
    swapText($('body-name'), name);
    swapText($('body-meta'), `R ${formatKm(planet.radiusKm)} km`);
    const text = planet.description || '';
    bodyToggle.title = text.split(/(?<=\.)\s/)[0];
    $('body-card-name').textContent = name;
    $('body-card-text').textContent = text;

    const facts = [
      ['Radius', `${formatKm(planet.radiusKm)} km`],
      ...(planet.facts || [
        ['Day length', formatHours(planet.rotationPeriodH)],
        ['Boundary', planet.hasLiquid === false ? 'Terrain proxy' : 'Coastline'],
      ]),
    ];
    const list = $('body-card-facts');
    clearChildren(list);
    for (const [label, value] of facts) {
      const row = document.createElement('div');
      row.append(textElement('dt', label), textElement('dd', value));
      list.append(row);
    }
  }

  // ====================================================================
  // World selector + epoch strip
  // ====================================================================
  const select = $('planet-select');
  const epochs = $('epochs');
  const epochRow = epochs.querySelector('.epochs-row');
  let activeOption = '';          // option matching the world on screen
  let selectUsedPointer = false;

  select.addEventListener('pointerdown', () => { selectUsedPointer = true; });
  select.addEventListener('keydown',     () => { selectUsedPointer = false; });
  select.addEventListener('change', () => {
    const value = select.value;
    // Hand the keyboard back to the shortcuts after a mouse pick.
    if (selectUsedPointer) select.blur();
    if (value === CUSTOM)         openDrawer('custom');
    else if (value === EXOPLANET) openDrawer('exo');
    else { closeDrawer(); onPlanetChange(value); }
  });

  function setPlanetCatalog(planets) {
    clearChildren(select);
    const past = planets.filter((p) => p.epochMa > 0).sort((a, b) => b.epochMa - a.epochMa);
    const group = (label, options) => {
      const el = document.createElement('optgroup');
      el.label = label;
      for (const [value, text] of options) {
        const option = textElement('option', text);
        option.value = value;
        el.append(option);
      }
      select.append(el);
    };
    const named = (p) => [p.id, p.name];
    const isGiant = (p) => p.category === 'gas-giant' || p.category === 'ice-giant';
    group('Ocean and subsurface worlds',
      planets.filter((p) => p.hasLiquid && !past.includes(p)).map(named));
    group('Earth through deep time',
      past.map((p) => [p.id, `${epochName(p)}, ${p.epochLabel}`]));
    group('Rocky and icy worlds (proxy)',
      planets.filter((p) => !p.hasLiquid && !isGiant(p)).map(named));
    group('Gas and ice giants (cloud bands)',
      planets.filter((p) => isGiant(p)).map(named));
    group('Bring your own', [
      [CUSTOM, SOURCE_LABELS[CUSTOM]],
      [EXOPLANET, SOURCE_LABELS[EXOPLANET]],
    ]);
    buildEpochStrip(planets);
  }

  function buildEpochStrip(planets) {
    const stops = planets
      .filter((p) => typeof p.epochMa === 'number')
      .sort((a, b) => b.epochMa - a.epochMa);
    epochs.style.setProperty('--count', stops.length);
    for (const p of stops) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.id = p.id;
      button.setAttribute('role', 'radio');
      const label = textElement('span', p.epochLabel);
      label.className = 'age';
      button.append(label);
      if (p.epochMa > 0) button.append(textElement('span', epochName(p)));
      button.setAttribute('aria-label', p.epochMa > 0 ? `${epochName(p)}, ${p.epochLabel}` : 'Today');
      button.addEventListener('click', () => {
        if (button.getAttribute('aria-checked') !== 'true') onPlanetChange(p.id);
      });
      epochRow.append(button);
    }
  }

  epochs.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const buttons = [...epochs.querySelectorAll('button')];
    const next = buttons[buttons.indexOf(document.activeElement) + step];
    if (next) { next.focus(); next.click(); }
  });

  function setActivePlanet(planet) {
    activeOption = planet.id.startsWith('exo:') ? EXOPLANET : planet.id;
    // A visiting world lends its name to its menu entry while it's on screen.
    for (const source of [CUSTOM, EXOPLANET]) {
      const option = select.querySelector(`option[value="${source}"]`);
      if (option) option.textContent = source === activeOption ? worldLabel(planet) : SOURCE_LABELS[source];
    }
    // The drawer may still be open on "Custom map…"; closing it re-syncs.
    if (!isDrawerOpen()) select.value = activeOption;

    const buttons = [...epochs.querySelectorAll('button')];
    const index = buttons.findIndex((b) => b.dataset.id === planet.id);
    epochs.inert = index < 0;
    document.body.classList.toggle('has-epochs', index >= 0);
    if (index < 0) return;
    epochs.style.setProperty('--index', index);
    buttons.forEach((b, i) => {
      b.setAttribute('aria-checked', String(i === index));
      b.tabIndex = i === index ? 0 : -1;
    });
  }

  // ====================================================================
  // Drawer: custom map / exoplanet search
  // ====================================================================
  const drawer     = $('drawer');
  const drawerOpen = $('drawer-open');
  const tabs = {
    custom: { tab: $('tab-custom'), pane: $('pane-custom') },
    exo:    { tab: $('tab-exo'),    pane: $('pane-exo') },
  };
  let drawerOpener = null;

  const isDrawerOpen = () => drawer.classList.contains('is-open');

  function showPane(name) {
    for (const [key, { tab, pane }] of Object.entries(tabs)) {
      const active = key === name;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      pane.hidden = !active;
    }
  }

  function openDrawer(name) {
    showPane(name);
    if (!isDrawerOpen()) drawerOpener = document.activeElement;
    drawer.inert = false;
    drawer.classList.add('is-open');
    drawerOpen.setAttribute('aria-expanded', 'true');
    // Don't pop up the on-screen keyboard before the user has read anything.
    if (name === 'exo' && finePointer.matches) exoInput.focus();
    else tabs[name].tab.focus();
  }

  function closeDrawer() {
    if (!isDrawerOpen()) return;
    const hadFocus = drawer.contains(document.activeElement);
    drawer.classList.remove('is-open');
    drawer.inert = true;
    drawerOpen.setAttribute('aria-expanded', 'false');
    if (activeOption) select.value = activeOption;
    if (hadFocus && drawerOpener !== document.body) drawerOpener?.focus();
    drawerOpener = null;
  }

  drawerOpen.addEventListener('click', () => {
    if (isDrawerOpen()) closeDrawer();
    else openDrawer(activeOption === EXOPLANET ? 'exo' : 'custom');
  });
  $('drawer-close').addEventListener('click', closeDrawer);
  tabs.custom.tab.addEventListener('click', () => showPane('custom'));
  tabs.exo.tab.addEventListener('click', () => showPane('exo'));
  drawer.querySelector('[role="tablist"]').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = tabs.custom.pane.hidden ? 'custom' : 'exo';
    showPane(next);
    tabs[next].tab.focus();
  });

  // --- Custom map -----------------------------------------------------
  // Either file is enough: main.js derives a mask from the texture when no
  // explicit mask is given.
  const customMask    = $('custom-mask');
  const customTexture = $('custom-texture');
  const customLoad    = $('custom-load-btn');

  const refreshCustomLoad = () => {
    for (const input of [customMask, customTexture]) {
      const file = input.files[0];
      input.parentElement.classList.toggle('has-file', !!file);
      input.parentElement.querySelector('span').textContent = file?.name || 'or drop it here';
    }
    customLoad.disabled = !customMask.files.length && !customTexture.files.length;
  };
  customMask.addEventListener('change', refreshCustomLoad);
  customTexture.addEventListener('change', refreshCustomLoad);
  customLoad.addEventListener('click', async () => {
    customLoad.disabled = true;
    customLoad.textContent = 'Building…';
    try {
      await onCustomMask(customMask.files[0] || null, customTexture.files[0] || null, {
        name:            $('custom-name').value.trim(),
        radiusKm:        parseFloat($('custom-radius').value),
        rotationPeriodH: parseFloat($('custom-rotation').value),
      });
    } finally {
      customLoad.textContent = 'Build world';
      refreshCustomLoad();
    }
  });
  refreshCustomLoad();

  // --- Exoplanet search, debounced ------------------------------------
  // `exoSeq` guards against out-of-order responses: a slow request that
  // resolves AFTER a newer one must not overwrite the newer results.
  const exoInput   = $('exo-search-input');
  const exoResults = $('exo-search-results');
  let exoTimer = null;
  let exoSeq = 0;

  exoInput.addEventListener('input', () => {
    clearTimeout(exoTimer);
    const seq = ++exoSeq;
    const query = exoInput.value.trim();
    if (query.length < 2) { clearChildren(exoResults); return; }
    exoTimer = setTimeout(async () => {
      showExoStatus('Searching…');
      try {
        const data = await onExoSearch(query);
        if (seq === exoSeq) renderExoResults(data.results);
      } catch (err) {
        console.warn('[exoplanets]', err);
        if (seq === exoSeq) showExoStatus('The archive didn’t answer. Try again in a moment.');
      }
    }, 350);
  });

  function showExoStatus(text) {
    clearChildren(exoResults);
    const li = textElement('li', text);
    li.className = 'exo-status';
    exoResults.append(li);
  }

  // Each result is a real <button> so keyboard users can Tab + Enter.
  function renderExoResults(results) {
    if (!results?.length) { showExoStatus('No planet by that name.'); return; }
    clearChildren(exoResults);
    results.forEach((planet, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      const meta = textElement('span', [
        planet.radiusEarth   ? `${Number(planet.radiusEarth).toFixed(2)} R⊕` : null,
        planet.eqTempK       ? `${Number(planet.eqTempK).toFixed(0)} K`       : null,
        planet.discoveryYear ? String(planet.discoveryYear)                   : null,
      ].filter(Boolean).join(' · '));
      meta.className = 'meta';
      button.append(textElement('span', planet.name ?? '—'), meta);
      button.addEventListener('click', () => { closeDrawer(); onExoPick(planet); });
      const li = document.createElement('li');
      li.style.animationDelay = `${Math.min(i, 8) * 30}ms`;
      li.append(button);
      exoResults.append(li);
    });
  }

  function setUploadWarning(text) {
    const el = $('upload-warning');
    el.textContent = text || '';
    el.hidden = !text;
    if (text) el.scrollIntoView({ block: 'nearest' });
  }

  // ====================================================================
  // Dock: mode, speed, blend, run
  // ====================================================================
  const dock      = $('dock');
  const calcBtn   = $('calc-btn');
  const cancelBtn = $('cancel-btn');

  calcBtn.addEventListener('click', () => onCalculate());
  cancelBtn.addEventListener('click', () => onCancel());

  function setCollapsed(on) {
    dock.classList.toggle('is-collapsed', on);
    $('dock-toggle').setAttribute('aria-expanded', String(!on));
  }
  $('dock-toggle').addEventListener('click', () => {
    setCollapsed(!dock.classList.contains('is-collapsed'));
  });

  /** Two-button segmented control; `index` 0 or 1. */
  function setSegment(first, second, index) {
    first.parentElement.dataset.index = String(index);
    first.setAttribute('aria-pressed', String(index === 0));
    second.setAttribute('aria-pressed', String(index === 1));
  }

  // --- Mode -----------------------------------------------------------
  const modeNemo = $('mode-btn-nemo');
  const modeAnti = $('mode-btn-anti');
  let mode = 'nemo';
  let antiAvailable = true;

  function applyMode(next, { silent = false } = {}) {
    if (next === 'anti-nemo' && !antiAvailable) next = 'nemo';
    if (next === mode) return;
    mode = next;
    setSegment(modeNemo, modeAnti, mode === 'nemo' ? 0 : 1);
    // The class on <body> drives the accent colour everywhere.
    document.body.classList.toggle('mode-nemo', mode === 'nemo');
    document.body.classList.toggle('mode-anti', mode === 'anti-nemo');
    if (!silent) onModeChange(mode);
  }

  function requestMode(next) {
    if (next === 'anti-nemo' && !antiAvailable) {
      notify('Anti-Nemo needs a world with real liquid, like Earth, Europa or Titan.');
      return;
    }
    applyMode(next);
  }
  modeNemo.addEventListener('click', () => requestMode('nemo'));
  modeAnti.addEventListener('click', () => requestMode('anti-nemo'));

  /** Anti-Nemo only makes sense where there is a real coast. */
  function setAntiNemoAvailable(available) {
    antiAvailable = !!available;
    // aria-disabled rather than disabled: the button stays focusable and can
    // explain itself when pressed.
    modeAnti.setAttribute('aria-disabled', String(!antiAvailable));
    modeAnti.title = antiAvailable
      ? 'Land point farthest from any coast (M)'
      : 'Only on worlds with real liquid: Earth, Europa, Enceladus, Titan, Ganymede';
    if (!antiAvailable) applyMode('nemo', { silent: true });
  }

  // --- Speed ----------------------------------------------------------
  let instant = false;
  function setInstant(on) {
    instant = on;
    setSegment($('speed-btn-scan'), $('speed-btn-instant'), on ? 1 : 0);
  }
  $('speed-btn-scan').addEventListener('click', () => setInstant(false));
  $('speed-btn-instant').addEventListener('click', () => setInstant(true));

  // --- Map ↔ mask blend -------------------------------------------------
  const slider = $('mask-slider');
  let blendFrame = 0;

  function applyBlend(percent) {
    const value = clamp(percent, 0, 100);
    slider.value = String(value);
    slider.style.setProperty('--fill', `${value}%`);
    $('blend-map').classList.toggle('is-near', value < 50);
    $('blend-mask').classList.toggle('is-near', value > 50);
    onMaskMix(value / 100);
  }
  function glideBlend(target) {
    cancelAnimationFrame(blendFrame);
    const from = Number(slider.value);
    blendFrame = tween(550, (k) => applyBlend(from + (target - from) * k), (id) => { blendFrame = id; });
  }
  slider.addEventListener('input', () => {
    cancelAnimationFrame(blendFrame);
    applyBlend(Number(slider.value));
  });
  slider.addEventListener('pointerup', () => slider.blur());
  $('blend-map').addEventListener('click', () => glideBlend(0));
  $('blend-mask').addEventListener('click', () => glideBlend(100));

  // --- Graticule ------------------------------------------------------
  const gridToggle = $('grid-toggle');
  function toggleGraticule() {
    const on = gridToggle.getAttribute('aria-pressed') !== 'true';
    gridToggle.setAttribute('aria-pressed', String(on));
    onGraticuleToggle(on);
  }
  gridToggle.addEventListener('click', toggleGraticule);

  // ====================================================================
  // Notices (short, one at a time, above the dock)
  // ====================================================================
  const notice = $('notice');
  let noticeTimer = null;

  function notify(text, { tone = 'info', sticky = false } = {}) {
    clearTimeout(noticeTimer);
    if (!text) { notice.classList.remove('is-open'); return; }
    notice.textContent = text;
    notice.dataset.tone = tone;
    notice.classList.add('is-open');
    if (!sticky) noticeTimer = setTimeout(() => notify(null), NOTICE_MS);
  }

  // ====================================================================
  // Telemetry card: idle → scan → lock
  // ====================================================================
  const hud     = $('hud');
  const hudLock = $('hud-lock');
  const hudKm   = $('hud-km');
  const polesEl = $('hud-poles');
  const copyBtn = $('result-copy');
  const saveBtn = $('result-save');
  const mapLink = $('result-map');

  let shownKm = 0;            // what the big number currently reads
  let kmFrame = 0;
  let result = null;          // { poles, planet, mode, mapUrlFor, maskWidth }
  let focusedPole = 0;

  function setHudState(state) {
    hud.dataset.state = state;
    hud.inert = state === 'idle';
    hudLock.inert = state !== 'lock';
  }

  function showKm(km) {
    cancelAnimationFrame(kmFrame);
    shownKm = km;
    hudKm.textContent = km > 0 ? formatKm(km) : '—';
  }
  function rollKm(target) {
    cancelAnimationFrame(kmFrame);
    const from = shownKm;
    kmFrame = tween(800, (k) => {
      shownKm = from + (target - from) * k;
      hudKm.textContent = formatKm(shownKm);
    }, (id) => { kmFrame = id; });
  }

  function setLatLon(lat, lon) {
    const known = !Number.isNaN(lat);
    $('hud-lat').textContent = known ? formatLat(lat) : 'No fix yet';
    $('hud-lon').textContent = known ? formatLon(lon) : '';
  }

  function setProgress(pct, phase, hasLiquid = true) {
    const p = clamp(pct, 0, 1);
    $('rail-fill').style.transform = `scaleX(${p})`;
    $('hud-title').textContent = phaseLabel(phase, mode, hasLiquid);
    $('hud-pct').textContent = phase === 'scan' ? `${Math.round(p * 100)}%` : '';
  }

  function setCalculating(on) {
    const hadFocus = [calcBtn, cancelBtn].includes(document.activeElement);
    calcBtn.hidden = on;
    cancelBtn.hidden = !on;
    if (hadFocus) (on ? cancelBtn : calcBtn).focus();
    dock.classList.toggle('is-running', on);
  }

  /** Clears the card and shows live telemetry. */
  function showScan() {
    result = null;
    showKm(0);
    setLatLon(NaN, NaN);
    $('hud-caption').textContent = 'best distance so far';
    setHudState('scan');
  }

  function clearResult() {
    result = null;
    setHudState('idle');
  }

  function showResult(best, context) {
    result = { ...context, poles: [best] };
    renderPoleTabs();
    renderPole(0);
    setHudState('lock');
  }

  /** Secondary poles (arrive shortly after the main result). */
  function showRunnerUps(list) {
    if (!result) return;
    result.poles.push(...list);
    renderPoleTabs();
  }

  function renderPoleTabs() {
    // Only add what's missing, so tabs already on screen don't re-animate.
    while (polesEl.children.length > result.poles.length) polesEl.lastChild.remove();
    result.poles.forEach((pole, i) => {
      let tab = polesEl.children[i];
      if (!tab) {
        tab = document.createElement('button');
        tab.type = 'button';
        const km = document.createElement('span');
        tab.append(textElement('span', `#${i + 1}`), km);
        tab.addEventListener('click', () => focusPole(i));
        polesEl.append(tab);
      }
      tab.lastChild.textContent = `${formatKm(pole.d)} km`;
      tab.title = `${i ? `${ORDINALS[i]} most` : 'Most'} remote point (${i + 1})`;
      tab.setAttribute('aria-pressed', String(i === focusedPole));
    });
  }

  function renderPole(index) {
    focusedPole = index;
    const { poles, planet, mode: resultMode, mapUrlFor, maskWidth } = result;
    const pole = poles[index];
    const liquid = planet.hasLiquid !== false;
    const shores = pole.tangents?.length || 0;

    $('hud-title').textContent = poleTitle(resultMode, index);
    $('hud-pct').textContent = '';
    $('hud-caption').textContent = liquid ? 'to the nearest coast' : 'to the nearest boundary';
    rollKm(pole.d);
    setLatLon(pole.lat, pole.lon);
    renderShores(pole);

    const note = index === 0 && planet.id === 'earth' ? EARTH_NOTES[resultMode] : '';
    $('hud-note').textContent = note;
    $('hud-note').hidden = !note;

    const solve = poles[0].elapsedMs;
    $('hud-telemetry').textContent = [
      solve ? formatDuration(solve) : null,
      maskWidth ? `${maskWidth}px` : null,
      shores ? `${shores} tangent ${liquid ? 'shore' : 'edge'}${shores === 1 ? '' : 's'}` : null,
    ].filter(Boolean).join(' · ');

    const url = mapUrlFor?.(planet, pole);
    mapLink.hidden = !url;
    if (url) mapLink.href = url;

    [...polesEl.children].forEach((tab, i) => {
      tab.setAttribute('aria-pressed', String(i === index));
    });
  }

  /** Ticks on the scope at the compass bearing of each touching shore. */
  function renderShores(pole) {
    const group = $('scope-shores');
    clearChildren(group);
    for (const shore of pole.tangents || []) {
      const g = document.createElementNS(SVG_NS, 'g');
      g.style.setProperty('--bearing', `${bearing(pole, shore).toFixed(1)}deg`);
      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('y2', '-44');
      const dot = document.createElementNS(SVG_NS, 'circle');
      dot.setAttribute('cy', '-44');
      dot.setAttribute('r', '2.6');
      g.append(line, dot);
      group.append(g);
    }
  }

  function focusPole(index) {
    if (!result?.poles[index]) return;
    renderPole(index);
    onFocusPole(index);
  }

  let copyTimer = null;
  copyBtn.addEventListener('click', async () => {
    const pole = result?.poles[focusedPole];
    if (!pole) return;
    let label = 'Copied';
    try {
      await navigator.clipboard.writeText(
        `${formatLat(pole.lat)}, ${formatLon(pole.lon)} ` +
        `(${pole.lat.toFixed(4)}, ${pole.lon.toFixed(4)})`,
      );
    } catch {
      label = 'Copy blocked';     // clipboard permission, or plain http
    }
    copyBtn.textContent = label;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1600);
  });

  saveBtn.addEventListener('click', async () => {
    if (!result) return;
    saveBtn.disabled = true;
    try {
      await onExportSnapshot(focusedPole);
    } finally {
      saveBtn.disabled = false;
    }
  });

  // ====================================================================
  // Fish
  // ====================================================================
  function releaseFish() {
    const species = mode === 'anti-nemo' ? 'anti' : 'nemo';
    // Never restart one mid-swim: pick among those still off screen.
    const resting = [...document.querySelectorAll(
      `.fish[data-species="${species}"]:not(.is-swimming)`)];
    if (!resting.length) return;
    const fish = resting[Math.floor(Math.random() * resting.length)];

    fish.dataset.heading = Math.random() < 0.5 ? 'left' : 'right';
    fish.style.setProperty('--fish-y', `${18 + Math.random() * 40}%`);
    fish.style.setProperty('--fish-x', `${15 + Math.random() * 55}%`);
    fish.style.setProperty('--fish-time', `${clamp(window.innerWidth / 150, 5, 11)}s`);
    fish.classList.add('is-swimming');
    fish.addEventListener('animationend', function done(e) {
      if (e.target !== fish) return;      // fins and bubbles bubble up too
      fish.removeEventListener('animationend', done);
      fish.classList.remove('is-swimming');
    });
    playBubbleSound();
  }
  $('fish-call').addEventListener('click', releaseFish);

  applyBlend(0);
  setAntiNemoAvailable(true);

  return {
    // World
    setPlanetCatalog,
    setActivePlanet,
    setBodyInfo,
    setBodyMessage: (text) => { swapText($('body-name'), text); swapText($('body-meta'), ''); },
    // Search
    setCalculating,
    setProgress,
    setLatLon,
    setNemoRadius: showKm,
    showScan,
    showResult,
    showRunnerUps,
    clearResult,
    focusPole,
    collapseDock: () => setCollapsed(true),
    // Controls
    getMode: () => mode,
    setMode: (next) => applyMode(next, { silent: true }),
    toggleMode: () => requestMode(mode === 'nemo' ? 'anti-nemo' : 'nemo'),
    setAntiNemoAvailable,
    isInstantMode: () => instant,
    toggleInstant: () => setInstant(!instant),
    setMaskMix: (value) => { cancelAnimationFrame(blendFrame); applyBlend(value * 100); },
    getMaskMix: () => Number(slider.value) / 100,
    toggleSurface: () => glideBlend(Number(slider.value) < 50 ? 100 : 0),
    toggleGraticule,
    // Panels and messages
    isModalOpen,
    closeDrawer,
    setUploadWarning,
    notify,
    /** Screen-reader announcement; only start / done / stopped. */
    announce: (text) => {
      const el = $('sr-status');
      el.textContent = '';        // clear first so repeats re-announce
      el.textContent = String(text);
    },
    /** First world is on screen: let the interface in. */
    reveal: () => document.body.classList.remove('is-booting'),
    // Fish
    releaseFish,
    maybeReleaseFish: () => { if (Math.random() < FISH_PROBABILITY) releaseFish(); },
  };
}

// ----------------------------------------------------------------------
// Names and formats (shared with the snapshot in main.js)
// ----------------------------------------------------------------------
const ORDINALS = ['First', 'Second', 'Third'];

/** "Earth — Pangea (250 Ma)" → "Pangea". */
function epochName(planet) {
  return /—\s*([^(]+?)\s*\(/.exec(planet.displayName)?.[1] || planet.name;
}

/** Short name for tight spots: "Titan", "Pangea Earth", "TRAPPIST-1 e". */
export function worldLabel(planet) {
  if (planet.epochMa > 0) return `${epochName(planet)} Earth`;
  return planet.shortName || planet.name;
}

export function poleTitle(mode, index) {
  if (index > 0) return `${ORDINALS[index]} pole`;
  return mode === 'anti-nemo' ? 'Anti-Nemo' : 'Point Nemo';
}

export function formatKm(km) {
  return Math.round(km).toLocaleString('en-US');
}
export function formatLat(lat) {
  if (lat == null || Number.isNaN(lat)) return '—';
  return `${Math.abs(lat).toFixed(3)}° ${lat >= 0 ? 'N' : 'S'}`;
}
export function formatLon(lon) {
  if (lon == null || Number.isNaN(lon)) return '—';
  return `${Math.abs(lon).toFixed(3)}° ${lon >= 0 ? 'E' : 'W'}`;
}
function formatDuration(ms) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
function formatHours(hours) {
  return hours < 72 ? `${hours} h` : `${(hours / 24).toFixed(1)} days`;
}

function phaseLabel(phase, mode, hasLiquid) {
  switch (phase) {
    case 'extract': return 'Tracing the coastline';
    case 'refine':  return 'Closing in';
    case 'scan':
      if (!hasLiquid) return 'Surveying terrain';
      return mode === 'anti-nemo' ? 'Surveying inland' : 'Sounding open water';
    default:        return 'Ready';
  }
}

/** Initial compass bearing from a to b, degrees clockwise from north. */
function bearing(a, b) {
  const rad = Math.PI / 180;
  const dLon = (b.lon - a.lon) * rad;
  const y = Math.sin(dLon) * Math.cos(b.lat * rad);
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad)
          - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos(dLon);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

// ----------------------------------------------------------------------
// Small DOM + motion helpers
// ----------------------------------------------------------------------
function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }

function clearChildren(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function textElement(tag, text) {
  const el = document.createElement(tag);
  el.textContent = String(text);
  return el;
}

/**
 * Eased 0→1 loop. `track` receives each new frame id so the caller can cancel
 * it. Jumps straight to the end under reduced motion.
 */
function tween(ms, step, track) {
  if (reducedMotion.matches) { step(1); return 0; }
  const start = performance.now();
  const frame = (now) => {
    const t = clamp((now - start) / ms, 0, 1);
    step(1 - Math.pow(1 - t, 4));
    if (t < 1) track(requestAnimationFrame(frame));
  };
  return requestAnimationFrame(frame);
}

/** Replaces text with a short fade-and-lift. */
function swapText(el, text) {
  if (el.textContent === text) return;
  el.textContent = text;
  if (reducedMotion.matches) return;
  el.animate(
    [{ opacity: 0, transform: 'translateY(7px)' }, { opacity: 1, transform: 'none' }],
    { duration: 600, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  );
}

// ----------------------------------------------------------------------
// Bubble sound (Web Audio — no audio files shipped, zero deps).
//
// A soft underwater "blub": two short sine sweeps through a lowpass filter,
// about half a second at low volume.
// ----------------------------------------------------------------------
let _audioCtx = null;

function playBubbleSound() {
  // Share links start a search with no user gesture; audio would be blocked.
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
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
  } catch {
    // Cosmetic only — silent failure is fine.
  }
}

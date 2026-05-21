// Bindings DOM: panel principal, métricas, dropdown, búsqueda exoplanetas,
// disclaimer dismissible. Solo manipula DOM — la lógica vive en main.js.

const $ = (id) => document.getElementById(id);

export function setupUI({
  onPlanetChange,
  onCalculate,
  onCustomMask,
  onExoSearch,
  onExoPick,
}) {
  const select        = $('planet-select');
  const calcBtn       = $('calc-btn');
  const customField   = $('custom-upload-field');
  const customInput   = $('custom-mask');
  const exoField      = $('exo-search-field');
  const exoInput      = $('exo-search-input');
  const exoResultsEl  = $('exo-search-results');
  const disclaimer    = $('disclaimer');
  const dismissBtn    = $('disclaimer-close');

  // -- Disclaimer dismissible (persistente en localStorage) --
  const DISMISS_KEY = 'nemo:disclaimer:hidden';
  if (localStorage.getItem(DISMISS_KEY) === '1') {
    disclaimer?.classList.add('hidden');
  }
  dismissBtn?.addEventListener('click', () => {
    disclaimer?.classList.add('hidden');
    localStorage.setItem(DISMISS_KEY, '1');
  });

  // -- Cambio de planeta --
  select.addEventListener('change', () => {
    const v = select.value;
    customField.hidden = v !== '__custom__';
    exoField.hidden    = v !== '__exoplanet__';
    if (v === '__custom__' || v === '__exoplanet__') return;
    onPlanetChange && onPlanetChange(v);
  });

  customInput.addEventListener('change', () => {
    const f = customInput.files?.[0];
    if (f && onCustomMask) onCustomMask(f);
  });

  calcBtn.addEventListener('click', () => {
    if (onCalculate) onCalculate();
  });

  // -- Búsqueda exoplanetas con debounce --
  let exoTimer = null;
  exoInput.addEventListener('input', () => {
    clearTimeout(exoTimer);
    const q = exoInput.value.trim();
    if (q.length < 2) { exoResultsEl.innerHTML = ''; return; }
    exoTimer = setTimeout(async () => {
      try {
        exoResultsEl.innerHTML = '<li class="exo-meta">Buscando…</li>';
        const data = await onExoSearch(q);
        renderExoResults(exoResultsEl, data.results, (p) => onExoPick && onExoPick(p));
      } catch (e) {
        exoResultsEl.innerHTML = `<li class="exo-meta">Error: ${e.message}</li>`;
      }
    }, 350);
  });

  return {
    setPlanetCatalog: (planets) => {
      select.innerHTML = '';
      for (const p of planets) {
        const o = document.createElement('option');
        o.value = p.id;
        o.textContent = `${p.displayName || p.name}`;
        select.appendChild(o);
      }
      const sep = document.createElement('option');
      sep.disabled = true; sep.textContent = '──────';
      select.appendChild(sep);
      const opCustom = document.createElement('option');
      opCustom.value = '__custom__';
      opCustom.textContent = 'Exoplaneta personalizado (PNG)';
      select.appendChild(opCustom);
      const opExo = document.createElement('option');
      opExo.value = '__exoplanet__';
      opExo.textContent = 'Buscar exoplaneta (NASA)';
      select.appendChild(opExo);
    },

    setActivePlanet: (planetId) => {
      if (planetId) select.value = planetId;
    },

    setPlanetSubtitle: (txt) => {
      const el = $('planet-subtitle');
      if (el) el.textContent = txt;
    },

    setLatLon: (lat, lon) => {
      $('current-lat').textContent = formatLat(lat);
      $('current-lon').textContent = formatLon(lon);
    },

    setProgress: (pct, phase) => {
      const p = Math.max(0, Math.min(1, pct));
      $('progress-fill').style.width = (p * 100).toFixed(1) + '%';
      $('progress-pct').textContent = (p * 100).toFixed(1) + '%';
      $('progress-text').textContent = phaseLabel(phase, p);
    },

    setNemoRadius: (km) => {
      $('nemo-radius').textContent = km == null ? '— km' : km.toFixed(0) + ' km';
    },

    setCalculating: (on) => {
      calcBtn.disabled = on;
      calcBtn.textContent = on ? 'Calculando…' : 'Iniciar Búsqueda';
    },

    showResult: (result) => {
      const box = $('result-box');
      if (!result) { box.hidden = true; return; }
      box.hidden = false;
      $('result-lat').textContent = formatLat(result.lat);
      $('result-lon').textContent = formatLon(result.lon);
      $('result-d').textContent   = result.d.toFixed(0) + ' km';
    },
  };
}

function renderExoResults(ul, results, onClick) {
  ul.innerHTML = '';
  if (!results || results.length === 0) {
    ul.innerHTML = '<li class="exo-meta">Sin resultados</li>';
    return;
  }
  for (const r of results) {
    const li = document.createElement('li');
    const meta = [
      r.radiusEarth ? `R⊕=${r.radiusEarth.toFixed(2)}` : null,
      r.eqTempK     ? `T=${r.eqTempK.toFixed(0)}K`      : null,
      r.discoveryYear,
    ].filter(Boolean).join(' · ');
    li.innerHTML = `
      <span class="exo-name">${r.name}</span>
      <span class="exo-meta">${meta}</span>`;
    li.addEventListener('click', () => onClick(r));
    ul.appendChild(li);
  }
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
    case 'extract': return 'Extrayendo costas…';
    case 'scan':    return `Escaneando (${(pct * 100).toFixed(1)}%)`;
    case 'refine':  return 'Refinando sub-pixel…';
    case 'done':    return 'Listo.';
    case 'idle':    return 'Listo para calcular.';
    default:        return phase || 'Procesando…';
  }
}

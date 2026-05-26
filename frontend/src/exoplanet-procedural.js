// Procedural texture + mask for exoplanets.
//
// We have no real surface maps for exoplanets, so we synthesise something
// distinctive per planet. The output is deterministic — the same planet
// always produces the same visuals — but every dimension we know about
// (name, radius, temperature, discovery year) feeds the seed, so two
// nearby Kepler candidates no longer collapse into visual twins.
//
// Single source of truth
// ----------------------
// Earlier versions generated the colour and the mask independently and
// they disagreed at the edges (a pixel could be "shore brown" visually
// but "ocean" in the mask). This version derives BOTH from a single
// elevation field with a per-planet `seaLevel` threshold:
//
//   elevation < seaLevel  →  water  (visual: water palette, mask: 0)
//   elevation ≥ seaLevel  →  land   (visual: land palette,  mask: 255)
//
// The mask and visual now agree pixel-for-pixel, which the new
// surface-view slider in the UI exposes directly.
//
// Per-planet variability
// ----------------------
//   - seed:           name + radius + eqTempK + discovery year (rich entropy)
//   - seaLevel:       0.20..0.65 → archipelago worlds vs nearly-dry worlds
//   - noiseScale:     0.5..2.0   → continents large vs many small islands
//   - hueShift:       ±35° HSL rotation → red/violet/green biomes
//   - atmosphericTint: random RGB filter blended ~18% on top of the surface
//   - polar caps:     stronger on cold worlds, none on hot ones
//
// Returns { textureDataUrl, maskDataUrl, type } as data URLs.
// Mask convention is project-wide: WHITE = boundary (land), BLACK = search.

const W = 2048;     // texture/mask width
const H = 1024;     // equirectangular: H = W/2


export function generateExoplanetVisuals(planet) {
  const name = planet.name || 'unknown';
  const T    = clampNum(planet.eqTempK,      250, 50,  3000);
  const Re   = clampNum(planet.radiusEarth,  1,   0.2, 30);
  const year = clampNum(planet.discoveryYear, 2010, 1900, 2100);

  // Rich seed: any change in any input → totally different planet.
  const rng = seededRng(`${name}|R${Re.toFixed(3)}|T${T.toFixed(0)}|Y${year}`);

  // --- Decide type (drives palette + special-cases) ----------------
  let type;
  if (Re > 6)        type = 'gas-giant';
  else if (Re > 2.5) type = 'ice-giant';
  else if (T < 200)  type = 'icy-rocky';
  else if (T < 350)  type = 'temperate-rocky';
  else if (T < 700)  type = 'hot-rocky';
  else               type = 'lava';

  // --- Per-planet variability params -------------------------------
  // Pre-roll all randoms FIRST so we can reason about the seed budget
  // and the noise generator gets a clean sub-seed afterwards.
  const seaLevel   = type === 'gas-giant' || type === 'ice-giant'
    ? 0.5
    : 0.20 + 0.45 * rng();                    // 0.20..0.65
  const noiseScale = 0.5 + 1.5 * rng();        // 0.5..2.0
  const hueShift   = (rng() - 0.5) * 70;       // ±35°
  // Atmospheric tint — biased toward warm/cold based on T so hot worlds
  // get hazy-red filters and cold worlds get blue-violet ones.
  const tintWarmth = clamp01((T - 200) / 800); // 0=cold, 1=hot
  const atmosR = lerp(120, 230, tintWarmth) + (rng() - 0.5) * 50;
  const atmosG = lerp(140, 150, tintWarmth) + (rng() - 0.5) * 60;
  const atmosB = lerp(220, 110, tintWarmth) + (rng() - 0.5) * 50;
  const atmosStrength = 0.10 + 0.18 * rng();   // 0.10..0.28
  // Continent jitter: shift noise field so two planets with the same
  // type+seaLevel still have continents in different places.
  const phaseX = Math.floor(rng() * W);
  const phaseY = Math.floor(rng() * H);

  // --- Generate elevation field (multi-octave wrap-around noise) ----
  // Octave grid sizes scaled per planet so feature scale varies.
  const baseGrids = type === 'gas-giant'
    ? [8, 16, 32]                                // smooth bands
    : type === 'ice-giant'
    ? [12, 24, 48]
    : [16, 32, 64, 128];                         // rocky / lava
  const grids = baseGrids.map(g =>
    Math.max(2, Math.round(g * noiseScale))
  );
  const elevation = valueNoise2D(W, H, rng, grids);

  // --- Palettes (one for water/depth, one for land/elevation) -------
  const waterPal = paletteForWater(type, rng);
  const landPal  = paletteForLand(type, rng);

  // --- Render ------------------------------------------------------
  const texCanvas = document.createElement('canvas');
  texCanvas.width = W; texCanvas.height = H;
  const tctx = texCanvas.getContext('2d');
  const tImg = tctx.createImageData(W, H);

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = W; maskCanvas.height = H;
  const mctx = maskCanvas.getContext('2d');
  const mImg = mctx.createImageData(W, H);

  for (let y = 0; y < H; y++) {
    const lat = 90 - (y / H) * 180;
    const latFactor = Math.cos((lat * Math.PI) / 180);
    for (let x = 0; x < W; x++) {
      // Sample the elevation with the per-planet phase shift so two
      // similar planets don't end up with identical coastlines.
      const sx = (x + phaseX) % W;
      const sy = (y + phaseY) % H;
      const e  = elevation[sy * W + sx];

      let r, g, b;
      let isLand;        // single classification — drives both outputs

      if (type === 'gas-giant' || type === 'ice-giant') {
        // No real land — synthesise horizontal bands with noise wobble.
        const bandFreq = type === 'gas-giant' ? 14 : 9;
        const band = Math.sin((y / H) * Math.PI * bandFreq);
        const v = clamp01(0.5 + 0.4 * band + 0.25 * (e - 0.5));
        [r, g, b] = mixPalette(landPal, v);
        // The mask still needs SOME structure for the algorithm to work.
        // Use the elevation field directly (no seaLevel concept on a gas
        // giant). This is purely a fiction for the visualisation.
        isLand = e > 0.55;
      } else if (type === 'lava') {
        // Lava world: "water" = molten rivers, "land" = cooled crust.
        // Both come from the same field with the per-planet seaLevel.
        if (e < seaLevel) {
          [r, g, b] = mixPalette(waterPal, e / seaLevel);
          isLand = false;
        } else {
          [r, g, b] = mixPalette(landPal, (e - seaLevel) / (1 - seaLevel));
          isLand = true;
        }
      } else {
        // Rocky / icy: classic water-or-land via single seaLevel.
        if (e < seaLevel) {
          // Water — palette mapped by depth (0 = deep, seaLevel = shore)
          [r, g, b] = mixPalette(waterPal, e / Math.max(1e-6, seaLevel));
          isLand = false;
        } else {
          // Land — palette mapped by elevation (seaLevel = coast, 1 = peak)
          [r, g, b] = mixPalette(landPal,
            (e - seaLevel) / Math.max(1e-6, 1 - seaLevel));
          isLand = true;
        }
        // Polar caps for cold worlds (replaces shore→white blending)
        if (type === 'icy-rocky' && Math.abs(lat) > 65) {
          const m = clamp01((Math.abs(lat) - 65) / 25);
          r = lerp(r, 245, m); g = lerp(g, 248, m); b = lerp(b, 252, m);
        }
      }

      // Apply per-planet hue shift (cheap rotate in approximate HSL).
      [r, g, b] = rotateHue(r, g, b, hueShift);

      // Atmospheric tint — same colour over the whole planet, blended
      // softly so it differentiates the world without flattening detail.
      r = lerp(r, atmosR, atmosStrength * latFactor);
      g = lerp(g, atmosG, atmosStrength * latFactor);
      b = lerp(b, atmosB, atmosStrength * latFactor);

      // Clamp + commit pixel
      const ti = (y * W + x) * 4;
      tImg.data[ti]     = clamp255(r);
      tImg.data[ti + 1] = clamp255(g);
      tImg.data[ti + 2] = clamp255(b);
      tImg.data[ti + 3] = 255;

      const mv = isLand ? 255 : 0;
      mImg.data[ti]     = mv;
      mImg.data[ti + 1] = mv;
      mImg.data[ti + 2] = mv;
      mImg.data[ti + 3] = 255;
    }
  }

  tctx.putImageData(tImg, 0, 0);
  mctx.putImageData(mImg, 0, 0);

  return {
    type,
    textureDataUrl: texCanvas.toDataURL('image/jpeg', 0.85),
    maskDataUrl:    maskCanvas.toDataURL('image/png'),
  };
}

// ----------------------------------------------------------------------
// Palettes — distinct water vs land stops, with per-planet jitter.
// `paletteForWater` returns colours for deep→shore, `paletteForLand`
// returns colours for coast→peak. Both palettes drift per planet so two
// "temperate-rocky" worlds don't share the same exact tones.
// ----------------------------------------------------------------------
function paletteForWater(type, rng) {
  const j = (m) => (rng() * 2 - 1) * m;
  switch (type) {
    case 'icy-rocky':
      return [
        { pos: 0.0, c: [25 + j(15),  45 + j(15),   75 + j(20)] },   // deep ice ocean
        { pos: 1.0, c: [120 + j(20), 165 + j(20), 200 + j(20)] },   // shore ice slush
      ];
    case 'temperate-rocky':
      return [
        { pos: 0.0, c: [15 + j(15),  40 + j(20),  80 + j(25)] },    // abyss
        { pos: 0.6, c: [40 + j(20),  85 + j(25), 135 + j(25)] },    // sea
        { pos: 1.0, c: [95 + j(25), 145 + j(25), 175 + j(25)] },    // shallows
      ];
    case 'hot-rocky':
      return [
        { pos: 0.0, c: [60 + j(20),  40 + j(15),  30 + j(15)] },    // briny lakes
        { pos: 1.0, c: [165 + j(25), 130 + j(25), 100 + j(25)] },
      ];
    case 'lava':
      return [
        { pos: 0.0, c: [200 + j(20), 60 + j(20), 20 + j(15)] },     // molten rivers
        { pos: 1.0, c: [255,         180 + j(30), 60 + j(30)] },
      ];
    default:
      return [
        { pos: 0.0, c: [50, 80, 120] },
        { pos: 1.0, c: [150, 170, 190] },
      ];
  }
}

function paletteForLand(type, rng) {
  const j = (m) => (rng() * 2 - 1) * m;
  switch (type) {
    case 'icy-rocky':
      return [
        { pos: 0.0, c: [140 + j(25), 155 + j(25), 175 + j(25)] },   // frosty plains
        { pos: 0.5, c: [200 + j(20), 210 + j(20), 220 + j(20)] },   // ice fields
        { pos: 1.0, c: [245,         248,         252] },           // snow peaks
      ];
    case 'temperate-rocky':
      return [
        { pos: 0.0, c: [115 + j(30),  95 + j(30),  75 + j(30)] },   // coast
        { pos: 0.4, c: [150 + j(35), 135 + j(35),  90 + j(30)] },   // plains
        { pos: 0.7, c: [180 + j(35), 160 + j(35), 110 + j(30)] },   // highlands
        { pos: 1.0, c: [215 + j(25), 200 + j(25), 175 + j(25)] },   // peaks
      ];
    case 'hot-rocky':
      return [
        { pos: 0.0, c: [120 + j(25),  60 + j(20),  35 + j(15)] },   // rust plains
        { pos: 0.5, c: [180 + j(25), 100 + j(25),  55 + j(20)] },
        { pos: 1.0, c: [230,         190 + j(25), 140 + j(30)] },
      ];
    case 'lava':
      return [
        { pos: 0.0, c: [60 + j(15),  20 + j(10), 15 + j(10)] },     // cooled crust
        { pos: 0.5, c: [120 + j(20), 60 + j(15), 35 + j(15)] },
        { pos: 1.0, c: [200 + j(30), 180 + j(30), 150 + j(30)] },   // ash peaks
      ];
    case 'ice-giant':
      return [
        { pos: 0.0, c: [40 + j(20),  70 + j(20), 130 + j(30)] },
        { pos: 0.5, c: [80 + j(30), 140 + j(30), 200 + j(30)] },
        { pos: 1.0, c: [200,        230,        245] },
      ];
    case 'gas-giant':
      return [
        { pos: 0.0, c: [110 + j(30),  75 + j(25),  50 + j(20)] },
        { pos: 0.35, c: [200 + j(30), 165 + j(30), 110 + j(30)] },
        { pos: 0.7, c: [230,          215 + j(25), 170 + j(30)] },
        { pos: 1.0, c: [250,          240,         215] },
      ];
    default:
      return [
        { pos: 0.0, c: [80, 80, 90] },
        { pos: 1.0, c: [200, 200, 210] },
      ];
  }
}

function mixPalette(stops, v) {
  v = clamp01(v);
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (v >= a.pos && v <= b.pos) {
      const t = (v - a.pos) / Math.max(1e-9, b.pos - a.pos);
      return [
        lerp(a.c[0], b.c[0], t),
        lerp(a.c[1], b.c[1], t),
        lerp(a.c[2], b.c[2], t),
      ];
    }
  }
  return stops[stops.length - 1].c.slice();
}

// ----------------------------------------------------------------------
// Hue rotation — approximate RGB→HSL→RGB without the cost of a real HSL
// conversion. We rotate the (r-g, g-b, b-r) chroma vector by `deg`,
// which is mathematically equivalent to a hue rotation in linear RGB.
// Good enough for tinting; not photometrically accurate (and we don't
// need it to be).
// ----------------------------------------------------------------------
function rotateHue(r, g, b, deg) {
  if (Math.abs(deg) < 0.5) return [r, g, b];
  const rad = (deg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  // YIQ-style luma-preserving hue rotation matrix
  const k = (1 - cosA) / 3;
  const s = sinA / Math.sqrt(3);
  const rr = (cosA + k) * r       + (k - s) * g     + (k + s) * b;
  const gg = (k + s) * r           + (cosA + k) * g + (k - s) * b;
  const bb = (k - s) * r           + (k + s) * g     + (cosA + k) * b;
  return [rr, gg, bb];
}

// ----------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------
function lerp(a, b, t) { return a + (b - a) * t; }
function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
function clamp255(x) { return x < 0 ? 0 : x > 255 ? 255 : x | 0; }
function clampNum(x, fallback, lo, hi) {
  if (x == null || Number.isNaN(x)) return fallback;
  return Math.max(lo, Math.min(hi, x));
}

function seededRng(seedStr) {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = (h >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return ((state >>> 0) / 4294967296);
  };
}

/**
 * Multi-octave wrap-around value noise.
 * Octave grid sizes (in cells across the width) are provided in
 * `gridSizes` — small numbers = coarse / large features, large numbers
 * = fine detail. Wraps in X so the texture seam-matches at lon ±180°.
 */
function valueNoise2D(w, h, rng, gridSizes) {
  const out = new Float32Array(w * h);
  let total = 0;
  for (let oct = 0; oct < gridSizes.length; oct++) {
    const cells = Math.max(2, gridSizes[oct]);
    const grid = new Float32Array(cells * cells);
    for (let i = 0; i < grid.length; i++) grid[i] = rng();
    const weight = 1 / (oct + 1);
    total += weight;
    for (let y = 0; y < h; y++) {
      const fy = (y / h) * cells;
      const y0 = Math.floor(fy) % cells;
      const y1 = (y0 + 1) % cells;
      const ty = fy - Math.floor(fy);
      for (let x = 0; x < w; x++) {
        const fx = (x / w) * cells;
        const x0 = Math.floor(fx) % cells;
        const x1 = (x0 + 1) % cells;
        const tx = fx - Math.floor(fx);
        const a = lerp(grid[y0 * cells + x0], grid[y0 * cells + x1], tx);
        const b = lerp(grid[y1 * cells + x0], grid[y1 * cells + x1], tx);
        out[y * w + x] += lerp(a, b, ty) * weight;
      }
    }
  }
  // Renormalise into [0, 1] for predictable thresholding downstream.
  let min = Infinity, max = -Infinity;
  for (const v of out) { if (v < min) min = v; if (v > max) max = v; }
  const range = Math.max(1e-9, max - min);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - min) / range;
  return out;
}

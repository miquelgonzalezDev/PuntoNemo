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
// surface-view slider in the UI exposes directly. Relief shading and
// clouds are painted on the visual only; the mask stays pure B/W.
//
// Noise
// -----
// The elevation is domain-warped fBM sampled in 3D on the unit sphere, so
// it is seamless at lon ±180° and doesn't pinch at the poles. It is then
// equalised by surface area, which makes `seaLevel` literally the fraction
// of the globe covered by water.
//
// Per-planet variability
// ----------------------
//   - seed:           name + radius + eqTempK + discovery year (rich entropy)
//   - seaLevel:       0.20..0.65 → nearly-dry worlds vs archipelago worlds
//   - noiseScale:     0.5..2.0   → continents large vs many small islands
//   - hueShift:       ±35° HSL rotation → red/violet/green biomes
//   - atmosphericTint: random RGB filter blended ~18% on top of the surface
//   - polar caps:     stronger on cold worlds, none on hot ones
//   - storms:         oval vortices on gas / ice giants
//   - rings:          ~65% of gas / ice giants
//
// Returns { type, textureDataUrl, maskDataUrl, atmosphere, rings }.
// Mask convention is project-wide: WHITE = boundary (land), BLACK = search.

const W = 2048;     // texture/mask width
const H = 1024;     // equirectangular: H = W/2

const LUT_SIZE = 1024;            // palette lookup resolution
const RING_PROBABILITY = 0.65;    // share of giants that get rings


export function generateExoplanetVisuals(planet) {
  const name = planet.name || 'unknown';
  const T    = clampNum(planet.eqTempK,      250, 50,  3000);
  const Re   = clampNum(planet.radiusEarth,  1,   0.2, 30);
  const year = clampNum(planet.discoveryYear, 2010, 1900, 2100);

  // Rich seed: any change in any input → totally different planet.
  const seed = `${name}|R${Re.toFixed(3)}|T${T.toFixed(0)}|Y${year}`;
  const rng = seededRng(seed);

  // --- Decide type (drives palette + special-cases) ----------------
  let type;
  if (Re > 6)        type = 'gas-giant';
  else if (Re > 2.5) type = 'ice-giant';
  else if (T < 200)  type = 'icy-rocky';
  else if (T < 350)  type = 'temperate-rocky';
  else if (T < 700)  type = 'hot-rocky';
  else               type = 'lava';
  const isGiant = type === 'gas-giant' || type === 'ice-giant';

  // --- Per-planet variability params -------------------------------
  // Pre-roll all randoms FIRST so we can reason about the seed budget
  // and the noise generator gets a clean sub-seed afterwards.
  const seaLevel   = isGiant
    ? 0.55                                     // fictional "surface", see below
    : 0.20 + 0.45 * rng();                     // 0.20..0.65
  const noiseScale = 0.5 + 1.5 * rng();        // 0.5..2.0
  const hueShift   = (rng() - 0.5) * 70;       // ±35°
  // Atmospheric tint — biased toward warm/cold based on T so hot worlds
  // get hazy-red filters and cold worlds get blue-violet ones.
  const tintWarmth = clamp01((T - 200) / 800); // 0=cold, 1=hot
  const atmosR = lerp(120, 230, tintWarmth) + (rng() - 0.5) * 50;
  const atmosG = lerp(140, 150, tintWarmth) + (rng() - 0.5) * 60;
  const atmosB = lerp(220, 110, tintWarmth) + (rng() - 0.5) * 50;
  const atmosStrength = 0.10 + 0.18 * rng();   // 0.10..0.28

  // --- Generate elevation field (domain-warped fBM on the sphere) ---
  // Base frequency scaled per planet so feature scale varies. Giants are
  // stretched along the longitude axis: wind-sheared streaks, not blobs.
  // Fine-grained worlds skip the last octave; it would be near sub-pixel.
  const detail = noiseScale > 1 ? 0 : 1;
  const elevation = sphereNoiseField(W, H, rng, isGiant
    ? { frequency: 1.3 * noiseScale, octaves: 4 + detail, warp: 0.8, stretch: 3.4 }
    : { frequency: 1.9 * noiseScale, octaves: 5 + detail, warp: 0.55, stretch: 1 });

  // --- Palettes (one for water/depth, one for land/elevation) -------
  // Baked into lookup tables with the per-planet hue shift applied.
  const waterLut = bakePalette(paletteForWater(type, rng), hueShift);
  const landLut  = bakePalette(paletteForLand(type, rng), hueShift);
  const capColor = rotateHue(245, 248, 252, hueShift);

  // --- Type-specific layers ----------------------------------------
  const bands  = isGiant ? makeBandProfile(type, rng) : null;
  const storms = isGiant ? rollStorms(type, bands, rng) : [];
  // Clouds are soft, so half resolution is plenty.
  const cw = W >> 1, ch = H >> 1;
  const clouds = type === 'temperate-rocky'
    ? sphereNoiseField(cw, ch, seededRng(`${seed}|clouds`),
        { frequency: 1.7, octaves: 5, warp: 1.5, stretch: 1.9 })
    : null;
  const cloudRow = clouds ? new Float32Array(W) : null;
  // Smaller features are steeper; compensate so relief reads the same.
  const relief = 0.032 / Math.max(0.8, noiseScale);

  // --- Render ------------------------------------------------------
  const texCanvas = document.createElement('canvas');
  texCanvas.width = W; texCanvas.height = H;
  const tctx = texCanvas.getContext('2d');
  const tImg = tctx.createImageData(W, H);

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = W; maskCanvas.height = H;
  const mctx = maskCanvas.getContext('2d');
  const mImg = mctx.createImageData(W, H);

  const tData = tImg.data;
  const mData = mImg.data;

  for (let y = 0; y < H; y++) {
    // Pixel centres, matching how the sphere's UVs sample the texture.
    const latRad = (0.5 - (y + 0.5) / H) * Math.PI;
    const absLat = Math.abs(latRad) * 180 / Math.PI;
    const latFactor = Math.cos(latRad);

    const row  = y * W;
    const rowN = Math.max(0, y - 1) * W;
    const rowS = Math.min(H - 1, y + 1) * W;
    // Finite differences → slope per radian. Longitude cells shrink toward
    // the poles; the floor stops the relief from exploding there.
    const slopeY = H / (2 * Math.PI);
    const slopeX = slopeY / Math.max(0.2, latFactor);

    // Polar caps for cold worlds (replaces shore→white blending)
    const capMix = type === 'icy-rocky' && absLat > 65
      ? clamp01((absLat - 65) / 25) : 0;
    const tint = atmosStrength * latFactor;
    if (clouds) resampleRow(clouds, cw, ch, (y + 0.5) / H, cloudRow);

    for (let x = 0; x < W; x++) {
      const e = elevation[row + x];
      // Single classification — drives both outputs. On giants there is no
      // real land, but the algorithm still needs SOME structure to work on,
      // so the mask is purely a fiction for the visualisation.
      const isLand = e >= seaLevel;

      let lut, v;
      if (isGiant) {
        // Horizontal bands, sheared by the noise and bent around storms.
        lut = landLut;
        v = giantTone(x, latRad, e, bands, storms);
      } else if (isLand) {
        // Land — palette mapped by elevation (seaLevel = coast, 1 = peak).
        // On lava worlds this is the cooled crust.
        lut = landLut;
        v = (e - seaLevel) / (1 - seaLevel);
      } else {
        // Water — palette mapped by depth (0 = deep, seaLevel = shore).
        // On lava worlds these are the molten rivers.
        lut = waterLut;
        v = e / seaLevel;
      }
      const li = ((clamp01(v) * (LUT_SIZE - 1) + 0.5) | 0) * 3;
      let r = lut[li], g = lut[li + 1], b = lut[li + 2];

      // Hillshade: light from the north-west, land only.
      if (isLand && !isGiant) {
        const east = elevation[row + (x + 1 === W ? 0 : x + 1)];
        const west = elevation[row + (x === 0 ? W - 1 : x - 1)];
        const slope = (east - west) * slopeX
                    + (elevation[rowS + x] - elevation[rowN + x]) * slopeY;
        const shade = 1 + Math.max(-0.22, Math.min(0.18, slope * relief));
        r *= shade; g *= shade; b *= shade;
      }

      if (capMix > 0) {
        r = lerp(r, capColor[0], capMix);
        g = lerp(g, capColor[1], capMix);
        b = lerp(b, capColor[2], capMix);
      }

      // Cloud wisps — capped well below opaque so coastlines stay readable.
      if (clouds) {
        const c = 0.5 * smoothstep(0.62, 1.0, cloudRow[x]);
        r = lerp(r, 244, c); g = lerp(g, 247, c); b = lerp(b, 250, c);
      }

      // Atmospheric tint — same colour over the whole planet, blended
      // softly so it differentiates the world without flattening detail.
      r = lerp(r, atmosR, tint);
      g = lerp(g, atmosG, tint);
      b = lerp(b, atmosB, tint);

      // Clamp + commit pixel
      const ti = (row + x) * 4;
      tData[ti]     = clamp255(r);
      tData[ti + 1] = clamp255(g);
      tData[ti + 2] = clamp255(b);
      tData[ti + 3] = 255;

      const mv = isLand ? 255 : 0;
      mData[ti]     = mv;
      mData[ti + 1] = mv;
      mData[ti + 2] = mv;
      mData[ti + 3] = 255;
    }
  }

  tctx.putImageData(tImg, 0, 0);
  mctx.putImageData(mImg, 0, 0);

  return {
    type,
    textureDataUrl: texCanvas.toDataURL('image/jpeg', 0.85),
    maskDataUrl:    maskCanvas.toDataURL('image/png'),
    atmosphere:     describeAtmosphere(type, T, [atmosR, atmosG, atmosB]),
    // Own sub-seed: tweaking the terrain never adds or removes rings.
    rings: isGiant ? rollRings(type, seededRng(`${seed}|rings`)) : null,
  };
}

// ----------------------------------------------------------------------
// Scene extras — consumed by scene.js, not painted on the texture.
// ----------------------------------------------------------------------

/** Limb glow matched to the planet's type, shifted by its temperature. */
function describeAtmosphere(type, T, tintRgb) {
  // [cold colour, hot colour, T at cold end, T at hot end, intensity]
  const [cold, hot, t0, t1, intensity] = {
    'icy-rocky':       [[150, 195, 255], [175, 215, 255],   50,  200, 0.30],
    'temperate-rocky': [[ 90, 160, 255], [140, 200, 255],  200,  350, 0.60],
    'hot-rocky':       [[255, 190, 130], [255, 140,  85],  350,  700, 0.42],
    'lava':            [[255, 120,  60], [255,  80,  40],  700, 2000, 0.60],
    'ice-giant':       [[105, 200, 255], [165, 170, 255],  100, 1000, 0.55],
    'gas-giant':       [[255, 215, 160], [255, 135, 100],  100, 1500, 0.50],
  }[type];
  const k = clamp01((T - t0) / (t1 - t0));
  // A touch of the surface tint keeps the halo and the globe in one family.
  const rgb = cold.map((c, i) => lerp(lerp(c, hot[i], k), tintRgb[i], 0.18));
  return { color: rgbToHex(rgb), intensity };
}

/** Ring system for a giant, or null. Radii are in planet radii. */
function rollRings(type, rng) {
  if (rng() >= RING_PROBABILITY) return null;
  const j = (m) => (rng() * 2 - 1) * m;
  const icy = type === 'ice-giant';
  const innerRadius = 1.24 + 0.20 * rng();
  // Ice giants: narrow, dark and faint. Gas giants: broad and bright.
  const outerRadius = innerRadius + (icy ? 0.35 + 0.30 * rng() : 0.60 + 0.35 * rng());
  const tilt = 8 + 20 * rng();
  return {
    innerRadius: round3(innerRadius),
    outerRadius: round3(outerRadius),
    colorA: rgbToHex(icy
      ? [190 + j(20), 215 + j(15), 232 + j(12)]
      : [232 + j(16), 212 + j(18), 172 + j(24)]),
    colorB: rgbToHex(icy
      ? [105 + j(20), 128 + j(20), 155 + j(20)]
      : [156 + j(24), 126 + j(22), 92 + j(20)]),
    tiltDeg: round3(rng() < 0.5 ? -tilt : tilt),
    opacity: round3(icy ? 0.35 + 0.20 * rng() : 0.60 + 0.25 * rng()),
  };
}

// ----------------------------------------------------------------------
// Giant-planet weather
// ----------------------------------------------------------------------

/** Per-planet jet-stream profile: tone in [-1, 1] as a function of latitude. */
function makeBandProfile(type, rng) {
  const freq = type === 'gas-giant' ? 14 : 9;
  const p1 = rng() * Math.PI * 2, p2 = rng() * Math.PI * 2, p3 = rng() * Math.PI * 2;
  return {
    contrast: type === 'gas-giant' ? 0.44 : 0.24,
    shear:    type === 'gas-giant' ? 0.13 : 0.09,   // radians of band wobble
    at: (lat) => 0.55 * Math.sin(lat * freq + p1)
               + 0.30 * Math.sin(lat * freq * 2.17 + p2)
               + 0.15 * Math.sin(lat * freq * 4.31 + p3),
  };
}

/** Oval vortices. `a` / `b` are the semi-axes (radians) in lon / lat. */
function rollStorms(type, bands, rng) {
  const count = type === 'gas-giant' ? 2 + Math.floor(rng() * 4)
                                     : Math.floor(rng() * 3);
  const storms = [];
  for (let i = 0; i < count; i++) {
    const a = (i === 0 ? 0.20 : 0.07) + 0.10 * rng();
    const lat = (rng() * 2 - 1) * 0.85;
    storms.push({
      lon:  (rng() * 2 - 1) * Math.PI,
      lat,
      a,
      b:    a * (0.45 + 0.15 * rng()),
      // Dark oval on a bright belt and vice versa, so it always reads.
      tone: bands.at(lat) > -0.25 ? 0.22 : 0.88,
      mix:  type === 'gas-giant' ? 0.85 : 0.50,
      spin: rng() < 0.5 ? -1 : 1,
    });
  }
  return storms;
}

/** Palette position for one giant-planet pixel. */
function giantTone(x, lat, e, bands, storms) {
  let bandLat = lat + bands.shear * (e - 0.5);
  let stormMix = 0, stormTone = 0;
  for (const s of storms) {
    const dy = (lat - s.lat) / s.b;
    if (dy > 2 || dy < -2) continue;
    let dLon = ((x + 0.5) / W) * Math.PI * 2 - Math.PI - s.lon;
    if (dLon > Math.PI) dLon -= Math.PI * 2;
    else if (dLon < -Math.PI) dLon += Math.PI * 2;
    const dx = dLon * Math.cos(s.lat) / s.a;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d >= 2) continue;
    // Pull the band lookup toward the storm's centre latitude: the jets
    // appear to flow around the oval instead of cutting through it.
    bandLat += (s.lat - lat) * (1 - smoothstep(0.7, 2, d));
    if (d < 1) {
      const swirl = Math.sin(Math.atan2(dy, dx) * 2 + s.spin * d * 9);
      const m = s.mix * (1 - smoothstep(0.6, 1, d));
      if (m > stormMix) { stormMix = m; stormTone = s.tone + 0.10 * swirl; }
    }
  }
  const tone = 0.5 + bands.contrast * bands.at(bandLat) + 0.30 * (e - 0.5);
  return lerp(clamp01(tone), stormTone, stormMix);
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

function smoothstep(lo, hi, x) {
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}
function round3(x) { return Math.round(x * 1000) / 1000; }
function rgbToHex(rgb) {
  return '#' + rgb.map(c => clamp255(c).toString(16).padStart(2, '0')).join('');
}

/** Palette stops → flat RGB lookup table with the hue shift baked in. */
function bakePalette(stops, hueShift) {
  const lut = new Float32Array(LUT_SIZE * 3);
  for (let i = 0; i < LUT_SIZE; i++) {
    const [r, g, b] = mixPalette(stops, i / (LUT_SIZE - 1));
    lut.set(rotateHue(r, g, b, hueShift), i * 3);
  }
  return lut;
}

// ----------------------------------------------------------------------
// Noise
// ----------------------------------------------------------------------

/**
 * Seeded 3D gradient noise, roughly in [-1, 1]. Quintic smoothstep
 * interpolation keeps the second derivative continuous, so the lattice
 * doesn't show up as creases once the field is hillshaded.
 */
function makeNoise3D(rng) {
  const perm = new Uint8Array(512);
  for (let i = 0; i < 256; i++) perm[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp;
  }
  perm.copyWithin(256, 0, 256);

  // Random unit gradients, uniformly distributed on the sphere.
  const gx = new Float64Array(256), gy = new Float64Array(256), gz = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const u = rng() * 2 - 1;
    const a = rng() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    gx[i] = s * Math.cos(a); gy[i] = u; gz[i] = s * Math.sin(a);
  }

  return (x, y, z) => {
    const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
    const X = fx & 255, Y = fy & 255, Z = fz & 255;
    x -= fx; y -= fy; z -= fz;
    const u = x * x * x * (x * (x * 6 - 15) + 10);
    const v = y * y * y * (y * (y * 6 - 15) + 10);
    const w = z * z * z * (z * (z * 6 - 15) + 10);
    // `& 255` keeps every lookup inside the doubled permutation table.
    const A = perm[X] + Y,     A0 = perm[A & 255] + Z, A1 = perm[(A + 1) & 255] + Z;
    const B = perm[X + 1] + Y, B0 = perm[B & 255] + Z, B1 = perm[(B + 1) & 255] + Z;

    let i = perm[A0];
    const n000 = gx[i] * x + gy[i] * y + gz[i] * z;
    i = perm[B0];
    const n100 = gx[i] * (x - 1) + gy[i] * y + gz[i] * z;
    i = perm[A1];
    const n010 = gx[i] * x + gy[i] * (y - 1) + gz[i] * z;
    i = perm[B1];
    const n110 = gx[i] * (x - 1) + gy[i] * (y - 1) + gz[i] * z;
    i = perm[A0 + 1];
    const n001 = gx[i] * x + gy[i] * y + gz[i] * (z - 1);
    i = perm[B0 + 1];
    const n101 = gx[i] * (x - 1) + gy[i] * y + gz[i] * (z - 1);
    i = perm[A1 + 1];
    const n011 = gx[i] * x + gy[i] * (y - 1) + gz[i] * (z - 1);
    i = perm[B1 + 1];
    const n111 = gx[i] * (x - 1) + gy[i] * (y - 1) + gz[i] * (z - 1);

    const z0 = lerp(lerp(n000, n100, u), lerp(n010, n110, u), v);
    const z1 = lerp(lerp(n001, n101, u), lerp(n011, n111, u), v);
    return 1.5 * lerp(z0, z1, w);
  };
}

/**
 * Fractal sum of `noise`. Each octave is rotated as well as scaled so the
 * lattices never line up — that alignment is what makes plain fBM look
 * grid-like.
 */
function fbm(noise, x, y, z, octaves) {
  let sum = 0, amp = 0.5;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise(x, y, z);
    amp *= 0.5;
    // Orthonormal rotation × lacunarity 2.02, plus an offset.
    const nx = 2.02 * ( 0.80 * y + 0.60 * z) + 17.3;
    const ny = 2.02 * (-0.80 * x + 0.36 * y - 0.48 * z) + 5.1;
    const nz = 2.02 * (-0.60 * x - 0.48 * y + 0.64 * z) + 9.7;
    x = nx; y = ny; z = nz;
  }
  return sum;
}

/**
 * Domain-warped fBM over an equirectangular w × h grid, in [0, 1].
 *
 * Sampled in 3D on the unit sphere, so longitude ±180° is the same point
 * in space: the seam closes by construction, for any frequency.
 *
 *   frequency — lattice cells per planet radius (small = big continents)
 *   warp      — how far (in cells) the domain is displaced by itself
 *   stretch   — >1 elongates features along the parallels
 */
function sphereNoiseField(w, h, rng, { frequency, octaves, warp, stretch }) {
  const noise = makeNoise3D(rng);

  // The warp only bends large shapes, so quarter resolution is enough and
  // saves most of the cost of the three extra fields.
  const ww = w >> 2, wh = h >> 2;
  const warpFields = [0, 1, 2].map(() => new Float32Array(ww * wh));
  eachSphereSample(ww, wh, frequency, stretch, (i, x, y, z) => {
    warpFields[0][i] = fbm(noise, x + 31.7, y + 11.9, z + 47.3, 3);
    warpFields[1][i] = fbm(noise, x + 83.1, y + 67.4, z + 23.8, 3);
    warpFields[2][i] = fbm(noise, x + 59.6, y + 97.2, z + 71.5, 3);
  });

  const out = new Float32Array(w * h);
  const rows = warpFields.map(() => new Float32Array(w));
  const [wx, wy, wz] = rows;
  // fbm() spans about ±0.5; ×2 makes `warp` read in lattice cells.
  const k = warp * 2;
  eachSphereSample(w, h, frequency, stretch, (i, x, y, z, col) => {
    out[i] = fbm(noise, x + k * wx[col], y + k * wy[col], z + k * wz[col], octaves);
  }, (row) => {
    for (let f = 0; f < 3; f++) {
      resampleRow(warpFields[f], ww, wh, (row + 0.5) / h, rows[f]);
    }
  });

  equaliseByArea(out, w, h);
  return out;
}

/** Visit every pixel centre of a w × h equirect grid as a 3D noise coord. */
function eachSphereSample(w, h, frequency, stretch, visit, beforeRow) {
  const cosLon = new Float64Array(w), sinLon = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    const lon = ((x + 0.5) / w) * Math.PI * 2;
    cosLon[x] = Math.cos(lon) * frequency;
    sinLon[x] = Math.sin(lon) * frequency;
  }
  for (let y = 0; y < h; y++) {
    beforeRow?.(y);
    const lat = (0.5 - (y + 0.5) / h) * Math.PI;
    const c = Math.cos(lat);
    const py = Math.sin(lat) * frequency * stretch;
    for (let x = 0; x < w; x++) {
      visit(y * w + x, c * cosLon[x], py, c * sinLon[x], x);
    }
  }
}

/**
 * Bilinear sample of one row (at v ∈ [0, 1]) of a low-res equirect field
 * into `out`. Wraps in longitude, clamps in latitude.
 */
function resampleRow(src, sw, sh, v, out) {
  const fy = Math.max(0, Math.min(sh - 1, v * sh - 0.5));
  const y0 = Math.floor(fy);
  const y1 = Math.min(sh - 1, y0 + 1);
  const ty = fy - y0;
  const step = sw / out.length;
  for (let x = 0; x < out.length; x++) {
    const fx = (x + 0.5) * step - 0.5 + sw;
    const xi = Math.floor(fx);
    const tx = fx - xi;
    const x0 = xi % sw;
    const x1 = (xi + 1) % sw;
    out[x] = lerp(
      lerp(src[y0 * sw + x0], src[y0 * sw + x1], tx),
      lerp(src[y1 * sw + x0], src[y1 * sw + x1], tx),
      ty,
    );
  }
}

/**
 * Histogram-equalise in place, weighting each row by its real area on the
 * sphere. Afterwards "fraction of the globe below v" is v itself, so
 * thresholds behave the same on every planet. Monotonic: shapes are kept.
 */
function equaliseByArea(field, w, h, bins = 4096) {
  let min = Infinity, max = -Infinity;
  for (const v of field) { if (v < min) min = v; if (v > max) max = v; }
  const scale = (bins - 1e-3) / Math.max(1e-9, max - min);

  const cdf = new Float64Array(bins + 1);
  for (let y = 0; y < h; y++) {
    const area = Math.cos((0.5 - (y + 0.5) / h) * Math.PI);
    for (let x = 0; x < w; x++) {
      cdf[((field[y * w + x] - min) * scale | 0) + 1] += area;
    }
  }
  for (let i = 1; i <= bins; i++) cdf[i] += cdf[i - 1];
  const total = cdf[bins];

  for (let i = 0; i < field.length; i++) {
    const t = (field[i] - min) * scale;
    const b = t | 0;
    field[i] = lerp(cdf[b], cdf[b + 1], t - b) / total;
  }
}

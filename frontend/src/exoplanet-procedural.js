// Procedural texture + mask for exoplanets.
//
// We have no real surface maps for exoplanets, so we synthesise something
// distinctive per planet, seeded by its name (deterministic — the same
// planet always produces the same visuals).
//
// Inputs we use to pick a "style":
//   - equilibrium temperature (eqTempK)  → base color
//   - radius in Earth radii (radiusEarth) → rocky vs gas-giant vs ice-giant
//
// Returns { textureDataUrl, maskDataUrl } both as JPEG/PNG data URLs.
// The texture goes to Three.js as the diffuse map; the mask goes to the
// Nemo worker. Mask convention is the same as the rest of the project:
// WHITE = boundary / "land", BLACK = search region.

const W = 2048;     // texture/mask width (bumped from 1024 for sharper detail)
const H = 1024;     // equirectangular: H = W/2


export function generateExoplanetVisuals(planet) {
  const name = planet.name || 'unknown';
  const T = clampNum(planet.eqTempK, 250, 50, 3000);
  const Re = clampNum(planet.radiusEarth, 1, 0.2, 30);

  const rng = seededRng(name);
  const noise = valueNoise2D(W, H, rng, [(W / 32) | 0, (W / 16) | 0, (W / 8) | 0]);

  // Decide planet type
  let type;
  if (Re > 6)       type = 'gas-giant';
  else if (Re > 2.5) type = 'ice-giant';
  else if (T < 200)  type = 'icy-rocky';
  else if (T < 350)  type = 'temperate-rocky';
  else if (T < 700)  type = 'hot-rocky';
  else               type = 'lava';

  // Base palette
  const palette = paletteFor(type, T, rng);

  // Render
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
    const latFactor = Math.cos((lat * Math.PI) / 180);   // 0 at poles, 1 at equator
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const n = noise[i];

      let r, g, b;
      let isLand;

      if (type === 'gas-giant' || type === 'ice-giant') {
        // Horizontal bands modulated by noise
        const band = Math.sin((y / H) * Math.PI * (type === 'gas-giant' ? 14 : 9));
        const v = clamp01(0.5 + 0.4 * band + 0.25 * (n - 0.5));
        [r, g, b] = mixPalette(palette, v);
        // No real "land" on gas giants — use noise to seed an arbitrary
        // search region so the algorithm still has something to do.
        isLand = n > 0.55;
      } else {
        // Rocky: noise = elevation. Latitude darkens slightly near poles
        // for cold worlds, brightens for hot (cooling at poles).
        let v = n;
        if (type === 'icy-rocky')        v = clamp01(v - 0.15 * (1 - latFactor));
        if (type === 'lava')             v = clamp01(v + 0.15 * latFactor);
        [r, g, b] = mixPalette(palette, v);
        // Polar caps for cold worlds
        if (type === 'icy-rocky' && Math.abs(lat) > 70) {
          const m = (Math.abs(lat) - 70) / 20;
          r = lerp(r, 240, m); g = lerp(g, 245, m); b = lerp(b, 250, m);
        }
        // Threshold for mask: noise above ~0.5 = land (boundary)
        isLand = n > 0.48;
      }

      const ti = i * 4;
      tImg.data[ti]     = r | 0;
      tImg.data[ti + 1] = g | 0;
      tImg.data[ti + 2] = b | 0;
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
// Palettes — sequence of {pos, rgb} stops blended along noise value
// ----------------------------------------------------------------------
function paletteFor(type, T, rng) {
  const jitter = (max) => (rng() * 2 - 1) * max;
  switch (type) {
    case 'icy-rocky':
      return [
        { pos: 0.0, c: [70, 105, 145] },   // ice plains
        { pos: 0.5, c: [180, 195, 215] },  // frosted highlands
        { pos: 1.0, c: [245, 250, 255] },  // snow peaks
      ];
    case 'temperate-rocky':
      return [
        { pos: 0.0, c: [60 + jitter(15),  90 + jitter(15),  130 + jitter(20)] },  // basin
        { pos: 0.4, c: [120 + jitter(20), 100 + jitter(20),  80 + jitter(20)] },  // shore
        { pos: 0.7, c: [160 + jitter(20), 140 + jitter(20), 100 + jitter(20)] },  // plains
        { pos: 1.0, c: [220 + jitter(15), 200 + jitter(15), 170 + jitter(15)] },  // peaks
      ];
    case 'hot-rocky':
      return [
        { pos: 0.0, c: [80, 30, 25] },
        { pos: 0.5, c: [180, 90, 50] },
        { pos: 1.0, c: [230, 200, 150] },
      ];
    case 'lava':
      return [
        { pos: 0.0, c: [40, 10, 5] },
        { pos: 0.55, c: [180, 50, 25] },
        { pos: 0.85, c: [255, 140, 40] },
        { pos: 1.0, c: [255, 235, 200] },
      ];
    case 'ice-giant':
      return [
        { pos: 0.0, c: [40, 70, 130] },
        { pos: 0.5, c: [80, 140, 200] },
        { pos: 1.0, c: [200, 230, 245] },
      ];
    case 'gas-giant':
      return [
        { pos: 0.0, c: [110, 75, 50] },
        { pos: 0.35, c: [200, 165, 110] },
        { pos: 0.7, c: [230, 215, 170] },
        { pos: 1.0, c: [250, 240, 215] },
      ];
    default:
      return [
        { pos: 0.0, c: [60, 60, 70] },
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
// Helpers
// ----------------------------------------------------------------------
function lerp(a, b, t) { return a + (b - a) * t; }
function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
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
 * Octave grid sizes (in pixels) are provided in `gridSizes` — small numbers
 * = coarse / large features, large numbers = fine detail.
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
  // normalise into [0, 1]
  let min = Infinity, max = -Infinity;
  for (const v of out) { if (v < min) min = v; if (v > max) max = v; }
  const range = Math.max(1e-9, max - min);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - min) / range;
  return out;
}

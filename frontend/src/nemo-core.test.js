import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RUNNERUP_COUNT,
  SUPPRESS_FACTOR,
  buildExclusionCones,
  clamp,
  wrap180,
  latLonToVec,
  vecToLatLon,
  extractMaskPoints,
  minBoundaryDistance,
  scanAll,
  refineSync,
  nearestBoundaryLatLon,
  nearestTangentPoints,
  findNextPole,
} from './nemo-core.js';

const EARTH_R = 6371;

/** Helper: creates a blank RGBA mask (all black = ocean, alpha = 255). */
function createMask(width, height, fill = 0) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = fill;
    data[i * 4 + 1] = fill;
    data[i * 4 + 2] = fill;
    data[i * 4 + 3] = 255;
  }
  return data;
}

/** Helper: paints an axis-aligned rectangle (wrapping horizontally) onto a mask. */
function fillRect(data, width, height, x0, y0, w, h, val = 255) {
  for (let dy = 0; dy < h; dy++) {
    const y = y0 + dy;
    if (y < 0 || y >= height) continue;
    for (let dx = 0; dx < w; dx++) {
      const x = ((x0 + dx) % width + width) % width;
      const idx = (y * width + x) * 4;
      data[idx] = val;
      data[idx + 1] = val;
      data[idx + 2] = val;
    }
  }
}

/** Helper: paints a spherical cap (all pixels within angular radius `radiusDeg` of center). */
function fillSphericalCap(data, width, height, centerLat, centerLon, radiusDeg, val = 255) {
  const c = latLonToVec(centerLat, centerLon);
  const cosR = Math.cos((radiusDeg * Math.PI) / 180);
  for (let y = 0; y < height; y++) {
    const lat = 90 - ((y + 0.5) * 180) / height;
    for (let x = 0; x < width; x++) {
      const lon = ((x + 0.5) * 360) / width - 180;
      const v = latLonToVec(lat, lon);
      if (c.vx * v.vx + c.vy * v.vy + c.vz * v.vz >= cosR) {
        const idx = (y * width + x) * 4;
        data[idx] = val;
        data[idx + 1] = val;
        data[idx + 2] = val;
      }
    }
  }
}

/** Helper: spherical distance in km between two (lat, lon) points. */
function sphericalDistKm(a, b, radiusKm = EARTH_R) {
  const va = latLonToVec(a.lat, a.lon);
  const vb = latLonToVec(b.lat, b.lon);
  const dot = clamp(va.vx * vb.vx + va.vy * vb.vy + va.vz * vb.vz, -1, 1);
  return radiusKm * Math.acos(dot);
}

/** Helper: bearing in degrees from `origin` to `target` in the local tangent plane. */
function bearingDeg(origin, target) {
  const p = latLonToVec(origin.lat, origin.lon);
  const b = latLonToVec(target.lat, target.lon);
  const horiz = Math.hypot(p.vx, p.vy);
  const ex = -p.vy / horiz, ey = p.vx / horiz, ez = 0;
  const nx = p.vy * ez - p.vz * ey;
  const ny = p.vz * ex - p.vx * ez;
  const nz = p.vx * ey - p.vy * ex;
  const e = b.vx * ex + b.vy * ey + b.vz * ez;
  const n = b.vx * nx + b.vy * ny + b.vz * nz;
  return (Math.atan2(e, n) * 180) / Math.PI;
}

test('Test 1: Coastline-only vs brute-force equivalence & speedup on multi-continent mask', () => {
  const width = 240;
  const height = 120;
  const maskData = createMask(width, height, 0);

  // Paint several thick continents so interior pixels greatly outnumber coastline pixels
  fillSphericalCap(maskData, width, height, 45, -100, 26, 255);  // North America-like
  fillSphericalCap(maskData, width, height, -20, -60, 22, 255);  // South America-like
  fillSphericalCap(maskData, width, height, 48, 80, 30, 255);    // Eurasia-like
  fillSphericalCap(maskData, width, height, 5, 22, 24, 255);     // Africa-like
  fillSphericalCap(maskData, width, height, -26, 134, 15, 255);  // Australia-like
  fillRect(maskData, width, height, 0, height - 12, width, 12, 255); // Antarctica-like cap

  const tCoast0 = performance.now();
  const coast = extractMaskPoints({ maskData, width, height, coastlineOnly: true });
  const coastBest = refineSync(
    scanAll(coast.searchPts, coast.BX, coast.BY, coast.BZ, EARTH_R),
    coast.BX, coast.BY, coast.BZ, EARTH_R, 4,
  );
  const coastMs = performance.now() - tCoast0;

  const tBrute0 = performance.now();
  const brute = extractMaskPoints({ maskData, width, height, coastlineOnly: false });
  const bruteBest = refineSync(
    scanAll(brute.searchPts, brute.BX, brute.BY, brute.BZ, EARTH_R),
    brute.BX, brute.BY, brute.BZ, EARTH_R, 4,
  );
  const bruteMs = performance.now() - tBrute0;

  console.log(
    `[benchmark] boundary=${coast.stats.totalBoundaryPixels} -> coastline=${coast.stats.coastlinePixels} ` +
    `(${coast.stats.reductionRatio.toFixed(2)}x reduction) | ` +
    `brute=${bruteMs.toFixed(1)}ms vs coast=${coastMs.toFixed(1)}ms ` +
    `(${(bruteMs / Math.max(coastMs, 0.01)).toFixed(2)}x speedup)`
  );

  assert.ok(
    coast.stats.reductionRatio >= 3,
    `Expected reductionRatio >= 3, got ${coast.stats.reductionRatio.toFixed(2)}`,
  );
  assert.ok(
    Math.abs(coastBest.d - bruteBest.d) <= 0.01,
    `Distance mismatch: coast=${coastBest.d} vs brute=${bruteBest.d}`,
  );
  assert.ok(
    Math.abs(coastBest.lat - bruteBest.lat) <= 1e-4,
    `Lat mismatch: coast=${coastBest.lat} vs brute=${bruteBest.lat}`,
  );
  assert.ok(
    Math.abs(wrap180(coastBest.lon - bruteBest.lon)) <= 1e-4,
    `Lon mismatch: coast=${coastBest.lon} vs brute=${bruteBest.lon}`,
  );
});

test('Test 2: Antimeridian wrap-around (±180° seam) handles straddling boundaries cleanly', () => {
  const width = 180;
  const height = 90;
  const maskData = createMask(width, height, 0);

  // Paint a single thick rectangular landmass straddling x=0 / x=width-1:
  // x in [165..179] U [0..14] (width=30 px), y in [25..64] (height=40 px).
  fillRect(maskData, width, height, width - 15, 25, 30, 40, 255);

  const coast = extractMaskPoints({ maskData, width, height, coastlineOnly: true });
  const brute = extractMaskPoints({ maskData, width, height, coastlineOnly: false });

  // A 30×40 rectangle has perimeter 2*(30 + 40) - 4 = 136 coastline pixels if
  // the ±180° seam wraps seamlessly (without wrap it would have 2*(40-2) = 76
  // extra false coastline pixels along x=0 and x=width-1!).
  assert.equal(
    coast.stats.coastlinePixels,
    136,
    `Expected 136 wrapped perimeter pixels, got ${coast.stats.coastlinePixels}`,
  );

  // Also verify pole & distance equivalence when an ocean basin itself straddles ±180°
  const basinMask = createMask(width, height, 255); // all land
  // Carve a circular ocean centered right on the antimeridian (lat=0, lon=180)
  fillSphericalCap(basinMask, width, height, 0, 180, 35, 0);

  const bCoast = extractMaskPoints({ maskData: basinMask, width, height, coastlineOnly: true });
  const bBrute = extractMaskPoints({ maskData: basinMask, width, height, coastlineOnly: false });

  const bestC = refineSync(
    scanAll(bCoast.searchPts, bCoast.BX, bCoast.BY, bCoast.BZ, EARTH_R),
    bCoast.BX, bCoast.BY, bCoast.BZ, EARTH_R, 4,
  );
  const bestB = refineSync(
    scanAll(bBrute.searchPts, bBrute.BX, bBrute.BY, bBrute.BZ, EARTH_R),
    bBrute.BX, bBrute.BY, bBrute.BZ, EARTH_R, 4,
  );

  assert.ok(Math.abs(bestC.d - bestB.d) <= 0.01, `Seam basin distance mismatch: ${bestC.d} vs ${bestB.d}`);
  assert.ok(Math.abs(bestC.lat) < 2, `Expected pole near equator, got lat=${bestC.lat}`);
  assert.ok(
    Math.abs(Math.abs(bestC.lon) - 180) < 2,
    `Expected pole on ±180° seam, got lon=${bestC.lon}`,
  );
});

test('Test 3: nearestTangentPoints finds 3 angularly separated tangent islands', () => {
  const width = 360;
  const height = 180;
  const maskData = createMask(width, height, 0);

  // Place 3 small islands equidistant (angular radius 30° ≈ 3336 km) from (0°, 0°)
  // at bearings 0°, 120°, 240°.
  // At origin P=(1,0,0), East=(0,1,0), North=(0,0,1), a point at angular distance α
  // and bearing β is: cos(α)·P + sin(α)·(sin(β)·East + cos(β)·North).
  const alpha = (30 * Math.PI) / 180;
  const islandBearings = [0, 120, 240];
  const islandCenters = islandBearings.map((deg) => {
    const beta = (deg * Math.PI) / 180;
    const vx = Math.cos(alpha);
    const vy = Math.sin(alpha) * Math.sin(beta);
    const vz = Math.sin(alpha) * Math.cos(beta);
    return vecToLatLon(vx, vy, vz);
  });

  for (const c of islandCenters) {
    fillSphericalCap(maskData, width, height, c.lat, c.lon, 2.0, 255);
  }

  const { BX, BY, BZ } = extractMaskPoints({ maskData, width, height, coastlineOnly: true });
  const tangents = nearestTangentPoints(0, 0, BX, BY, BZ, EARTH_R, {
    maxCount: 3,
    minBearingSepDeg: 35,
  });

  assert.equal(tangents.length, 3, `Expected 3 tangent islands, got ${tangents.length}`);

  // All 3 distances should be nearly identical (~28° = 3113 km to the inner edge of the 2° caps)
  const minD = Math.min(...tangents.map((t) => t.d));
  const maxD = Math.max(...tangents.map((t) => t.d));
  assert.ok(maxD - minD < 150, `Tangent distances not near-equidistant: min=${minD}, max=${maxD}`);

  // Pairwise bearing separations should all be >= 35° (in fact ~120°)
  const bearings = tangents.map((t) => bearingDeg({ lat: 0, lon: 0 }, t));
  for (let i = 0; i < bearings.length; i++) {
    for (let j = i + 1; j < bearings.length; j++) {
      let diff = Math.abs(bearings[i] - bearings[j]) % 360;
      if (diff > 180) diff = 360 - diff;
      assert.ok(diff >= 35, `Bearing separation too small: ${diff.toFixed(1)}°`);
      assert.ok(diff >= 100 && diff <= 140, `Expected ~120° separation, got ${diff.toFixed(1)}°`);
    }
  }

  // First tangent should match nearestBoundaryLatLon
  const nearest = nearestBoundaryLatLon(0, 0, BX, BY, BZ);
  assert.ok(Math.abs(tangents[0].lat - nearest.lat) < 1e-6);
  assert.ok(Math.abs(tangents[0].lon - nearest.lon) < 1e-6);
});

test('Test 4: Anti-Nemo mode flips search and boundary cleanly', () => {
  const width = 180;
  const height = 90;
  const maskData = createMask(width, height, 0);

  // Single large circular continent centered at (lat = 20°, lon = 40°) with radius 30°
  const continentCenter = { lat: 20, lon: 40 };
  fillSphericalCap(maskData, width, height, continentCenter.lat, continentCenter.lon, 30, 255);

  const nemo = extractMaskPoints({ maskData, width, height, mode: 'nemo', coastlineOnly: true });
  const anti = extractMaskPoints({ maskData, width, height, mode: 'anti-nemo', coastlineOnly: true });

  // Pixel partition must be an exact flip
  assert.equal(nemo.stats.totalBoundaryPixels, anti.stats.searchPixels);
  assert.equal(nemo.stats.searchPixels, anti.stats.totalBoundaryPixels);

  const nemoBest = refineSync(
    scanAll(nemo.searchPts, nemo.BX, nemo.BY, nemo.BZ, EARTH_R),
    nemo.BX, nemo.BY, nemo.BZ, EARTH_R, 4,
  );
  const antiBest = refineSync(
    scanAll(anti.searchPts, anti.BX, anti.BY, anti.BZ, EARTH_R),
    anti.BX, anti.BY, anti.BZ, EARTH_R, 4,
  );

  // Anti-Nemo pole should sit right near the center of the continent (within ~250 km)
  const errToCenter = sphericalDistKm(antiBest, continentCenter, EARTH_R);
  assert.ok(
    errToCenter < 250,
    `Anti-Nemo pole should be near continent center (20, 40), got (${antiBest.lat.toFixed(1)}, ${antiBest.lon.toFixed(1)}), err=${errToCenter.toFixed(0)} km`,
  );

  // Nemo pole should sit near the antipode (-20°, -140°) in the open ocean
  const antipode = { lat: -20, lon: -140 };
  const errToAntipode = sphericalDistKm(nemoBest, antipode, EARTH_R);
  assert.ok(
    errToAntipode < 350,
    `Nemo pole should be near antipode (-20, -140), got (${nemoBest.lat.toFixed(1)}, ${nemoBest.lon.toFixed(1)}), err=${errToAntipode.toFixed(0)} km`,
  );

  // Anti-Nemo radius (~30° ≈ 3336 km) must be much smaller than Nemo radius (~150° ≈ 16680 km)
  assert.ok(antiBest.d > 2800 && antiBest.d < 3600, `Unexpected Anti-Nemo distance: ${antiBest.d}`);
  assert.ok(nemoBest.d > 15500, `Unexpected Nemo distance: ${nemoBest.d}`);
});

test('Test 5: Runner-up non-maximum suppression finds distinct secondary ocean basins', () => {
  const width = 240;
  const height = 120;
  // Start with all land, then carve 3 well-separated circular ocean basins of different sizes
  const maskData = createMask(width, height, 255);

  const basins = [
    { name: 'Primary',   lat: -10, lon: -120, radiusDeg: 32 },
    { name: 'Secondary', lat:  20, lon:  -30, radiusDeg: 24 },
    { name: 'Tertiary',  lat: -15, lon:   80, radiusDeg: 18 },
  ];
  for (const b of basins) {
    fillSphericalCap(maskData, width, height, b.lat, b.lon, b.radiusDeg, 0);
  }

  const { BX, BY, BZ, searchPts } = extractMaskPoints({
    maskData, width, height, coastlineOnly: true,
  });

  const primary = refineSync(
    scanAll(searchPts, BX, BY, BZ, EARTH_R),
    BX, BY, BZ, EARTH_R, 4,
  );

  const found = [primary];
  for (let k = 0; k < RUNNERUP_COUNT; k++) {
    const seed = findNextPole(searchPts, found, BX, BY, BZ, EARTH_R);
    assert.ok(seed && seed.d > 0, `Expected runner-up #${k + 1} to be found`);
    const refined = refineSync(seed, BX, BY, BZ, EARTH_R, 3);
    found.push(refined);
  }

  assert.equal(found.length, 3);

  // Strictly descending distances matching the 3 basin sizes
  assert.ok(found[0].d > found[1].d && found[1].d > found[2].d,
    `Expected descending distances, got ${found.map((f) => f.d.toFixed(0)).join(', ')}`,
  );

  // Each found pole should match its corresponding basin center closely
  for (let i = 0; i < basins.length; i++) {
    const err = sphericalDistKm(found[i], basins[i], EARTH_R);
    assert.ok(
      err < 250,
      `Pole #${i + 1} missed ${basins[i].name} basin by ${err.toFixed(0)} km ` +
      `(found ${found[i].lat.toFixed(1)}, ${found[i].lon.toFixed(1)})`,
    );
  }

  // Every runner-up must lie outside the suppression cone of all preceding poles
  for (let i = 1; i < found.length; i++) {
    for (let prev = 0; prev < i; prev++) {
      const dist = sphericalDistKm(found[i], found[prev], EARTH_R);
      const minSuppressed = SUPPRESS_FACTOR * found[prev].d;
      assert.ok(
        dist >= minSuppressed * 0.95,
        `Pole #${i + 1} too close to Pole #${prev + 1}: ${dist.toFixed(0)} km < ${minSuppressed.toFixed(0)} km`,
      );
    }
  }
});

test('Sanity: helper utilities and minBoundaryDistance early exit', () => {
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-2, 0, 3), 0);
  assert.equal(wrap180(190), -170);
  assert.equal(wrap180(-190), 170);

  const v = latLonToVec(-48.8767, -123.3933);
  const back = vecToLatLon(v.vx, v.vy, v.vz);
  assert.ok(Math.abs(back.lat - (-48.8767)) < 1e-6);
  assert.ok(Math.abs(back.lon - (-123.3933)) < 1e-6);

  const BX = new Float32Array([1]);
  const BY = new Float32Array([0]);
  const BZ = new Float32Array([0]);
  const p = latLonToVec(0, 10);
  const exact = minBoundaryDistance(p.vx, p.vy, p.vz, BX, BY, BZ, EARTH_R);
  assert.ok(Math.abs(exact - EARTH_R * (10 * Math.PI / 180)) < 1e-3);
  // Early exit when threshold corresponds to 20° (larger than 10°)
  const pruned = minBoundaryDistance(p.vx, p.vy, p.vz, BX, BY, BZ, EARTH_R, Math.cos(20 * Math.PI / 180));
  assert.equal(pruned, 0);
});

test('Test 6: 3D tangent-plane refinement crosses geographic poles smoothly without longitude collapse', () => {
  const width = 180;
  const height = 90;
  const maskData = createMask(width, height, 255);
  // Circular ocean centered right across the South Pole at (-89.2°, 180°) with radius 15°
  const trueCenter = { lat: -89.2, lon: 180 };
  fillSphericalCap(maskData, width, height, trueCenter.lat, trueCenter.lon, 15, 0);

  const { BX, BY, BZ } = extractMaskPoints({ maskData, width, height, coastlineOnly: true });
  // Start seed on the OPPOSITE meridian at (-89.2°, 0°), ~1.6° across the pole from trueCenter!
  const seed = { lat: -89.2, lon: 0, d: 0 };
  const refined = refineSync(seed, BX, BY, BZ, EARTH_R, 4);

  const errKm = sphericalDistKm(refined, trueCenter, EARTH_R);
  // Proves refinement crossed the South Pole from lon=0° to lon=±180°
  assert.ok(
    Math.abs(Math.abs(refined.lon) - 180) < 15,
    `Expected refinement to cross South Pole to ±180°, got lon=${refined.lon.toFixed(2)}`,
  );
  // 180×90 grid has 2° (~222 km) pixel spacing
  assert.ok(
    errKm < 230,
    `Polar tangent refinement error too large: err=${errKm.toFixed(1)} km ` +
    `(got ${refined.lat.toFixed(2)}, ${refined.lon.toFixed(2)})`,
  );
});

test('Test 7: Runner-up refinement respects exclusion cones and cannot drift back into primary basin', () => {
  const width = 180;
  const height = 90;
  const maskData = createMask(width, height, 255);
  // Large ocean centered at (0, 0) radius 35°
  fillSphericalCap(maskData, width, height, 0, 0, 35, 0);

  const { BX, BY, BZ } = extractMaskPoints({ maskData, width, height, coastlineOnly: true });
  const primary = { lat: 0, lon: 0, d: EARTH_R * (20 * Math.PI / 180) }; // 20° radius → cone is 24°
  const cones = buildExclusionCones([primary], EARTH_R);

  // Seed sits right outside the 24° exclusion cone at (0, 25°)
  const seed = { lat: 0, lon: 25, d: 0 };
  const refined = refineSync(seed, BX, BY, BZ, EARTH_R, 3, cones);
  const distFromPrimary = sphericalDistKm(refined, primary, EARTH_R);
  const coneRadiusKm = SUPPRESS_FACTOR * primary.d;

  assert.ok(
    distFromPrimary >= coneRadiusKm - 1.0,
    `Refined runner-up drifted inside exclusion cone: ${distFromPrimary.toFixed(1)} km < ${coneRadiusKm.toFixed(1)} km`,
  );
});

// Pure ES module core for the spherical Pole of Inaccessibility (Nemo Point) solver.
// Zero DOM / Worker globals so both Web Workers and Node (`node:test`) can import it.

export const RUNNERUP_COUNT  = 2;    // nº of secondary poles after the primary
export const RUNNERUP_STRIDE = 2;    // candidate subsampling for runner-up scan
export const SUPPRESS_FACTOR = 1.2;  // suppression cone radius = 1.2 × found circle radius

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function clamp(x, a, b) {
  return Math.max(a, Math.min(b, x));
}

export function wrap180(lon) {
  return ((lon + 180) % 360 + 360) % 360 - 180;
}

export function latLonToVec(lat, lon) {
  const phiR = lat * DEG2RAD;
  const lamR = lon * DEG2RAD;
  const cosL = Math.cos(phiR);
  return {
    vx: cosL * Math.cos(lamR),
    vy: cosL * Math.sin(lamR),
    vz: Math.sin(phiR),
  };
}

export function vecToLatLon(vx, vy, vz) {
  return {
    lat: Math.asin(clamp(vz, -1, 1)) * RAD2DEG,
    lon: Math.atan2(vy, vx) * RAD2DEG,
  };
}

export function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Extracts boundary unit vectors (BX, BY, BZ) and search candidate points
 * from an RGBA equirectangular mask.
 *
 * When `coastlineOnly` is true (default), only boundary pixels that have at
 * least one non-boundary 8-neighbor are retained (wrapping horizontally across
 * the ±180° antimeridian). Interior boundary pixels can never be the nearest
 * boundary pixel to any search point, so discarding them produces an identical
 * pole while typically cutting boundary points by 5–15×.
 */
export function extractMaskPoints({
  maskData,
  width,
  height,
  threshold = 128,
  oceanIsBlack = true,
  mode = 'nemo',
  coastlineOnly = true,
}) {
  const invert = mode === 'anti-nemo';
  const totalPixels = width * height;
  const isBoundaryGrid = new Uint8Array(totalPixels);

  let totalBoundaryPixels = 0;
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const pIdx = rowOff + x;
      const r = maskData[pIdx * 4];
      let isBoundary = oceanIsBlack ? r > threshold : r < threshold;
      if (invert) isBoundary = !isBoundary;
      if (isBoundary) {
        isBoundaryGrid[pIdx] = 1;
        totalBoundaryPixels++;
      }
    }
  }

  // Precompute longitude trig tables once per column
  const lons = new Float64Array(width);
  const cosLons = new Float64Array(width);
  const sinLons = new Float64Array(width);
  for (let x = 0; x < width; x++) {
    const lon = ((x + 0.5) * 360) / width - 180;
    const lamR = lon * DEG2RAD;
    lons[x] = lon;
    cosLons[x] = Math.cos(lamR);
    sinLons[x] = Math.sin(lamR);
  }

  const boundary = [];
  const searchPts = [];

  for (let y = 0; y < height; y++) {
    const lat = 90 - ((y + 0.5) * 180) / height;
    const phiR = lat * DEG2RAD;
    const cosL = Math.cos(phiR);
    const sinL = Math.sin(phiR);
    const rowOff = y * width;

    const yMin = y > 0 ? y - 1 : 0;
    const yMax = y < height - 1 ? y + 1 : height - 1;

    for (let x = 0; x < width; x++) {
      const pIdx = rowOff + x;
      const vx = cosL * cosLons[x];
      const vy = cosL * sinLons[x];
      const vz = sinL;

      if (isBoundaryGrid[pIdx]) {
        if (coastlineOnly) {
          let hasNonBoundaryNeighbor = false;
          const xm1 = x === 0 ? width - 1 : x - 1;
          const xp1 = x === width - 1 ? 0 : x + 1;

          for (let ny = yMin; ny <= yMax && !hasNonBoundaryNeighbor; ny++) {
            const nRow = ny * width;
            if (
              !isBoundaryGrid[nRow + xm1] ||
              !isBoundaryGrid[nRow + x]   ||
              !isBoundaryGrid[nRow + xp1]
            ) {
              hasNonBoundaryNeighbor = true;
            }
          }
          if (!hasNonBoundaryNeighbor) continue;
        }
        boundary.push(vx, vy, vz);
      } else {
        searchPts.push({ lat, lon: lons[x], vx, vy, vz });
      }
    }
  }

  const coastlinePixels = boundary.length / 3;
  const BX = new Float32Array(coastlinePixels);
  const BY = new Float32Array(coastlinePixels);
  const BZ = new Float32Array(coastlinePixels);
  for (let i = 0; i < coastlinePixels; i++) {
    BX[i] = boundary[i * 3];
    BY[i] = boundary[i * 3 + 1];
    BZ[i] = boundary[i * 3 + 2];
  }

  const reductionRatio = coastlinePixels > 0 ? totalBoundaryPixels / coastlinePixels : 1;

  return {
    BX,
    BY,
    BZ,
    searchPts,
    stats: {
      totalBoundaryPixels,
      coastlinePixels,
      searchPixels: searchPts.length,
      reductionRatio,
    },
  };
}

/**
 * Great-circle distance (km) from unit vector (vx, vy, vz) to the nearest
 * boundary point in (BX, BY, BZ), with early exit when `dot >= dotThreshold`.
 *
 * When early exit triggers (meaning the true distance is <= radiusKm * acos(dotThreshold)),
 * returns 0 so callers maximizing distance can reject the candidate immediately.
 */
export function minBoundaryDistance(vx, vy, vz, BX, BY, BZ, radiusKm, dotThreshold = 1.0) {
  let maxDot = -1;
  for (let j = 0, n = BX.length; j < n; j++) {
    const dot = vx * BX[j] + vy * BY[j] + vz * BZ[j];
    if (dot > maxDot) {
      maxDot = dot;
      if (maxDot >= dotThreshold) return 0;
    }
  }
  return radiusKm * Math.acos(clamp(maxDot, -1, 1));
}

/**
 * Synchronous full scan across all `searchPts` (used by Instant mode & tests).
 */
export function scanAll(searchPts, BX, BY, BZ, radiusKm) {
  let best = { lat: 0, lon: 0, d: 0 };
  for (let i = 0, n = searchPts.length; i < n; i++) {
    const p = searchPts[i];
    const dotThreshold = best.d > 0 ? Math.cos(best.d / radiusKm) : 1.0;
    const d = minBoundaryDistance(p.vx, p.vy, p.vz, BX, BY, BZ, radiusKm, dotThreshold);
    if (d > best.d) {
      best = { lat: p.lat, lon: p.lon, d };
    }
  }
  return best;
}

/**
 * Build spherical exclusion cones around already-found poles.
 */
export function buildExclusionCones(found, radiusKm) {
  return found.map((f) => {
    const v = latLonToVec(f.lat, f.lon);
    const theta = Math.min(Math.PI, SUPPRESS_FACTOR * (f.d / radiusKm));
    return { vx: v.vx, vy: v.vy, vz: v.vz, cosT: Math.cos(theta) };
  });
}

/**
 * Single sub-pixel refinement level in the 3D local tangent plane around `center`.
 *
 * Stepping on an orthonormal basis (E, N) tangent to the sphere at `center`
 * eliminates cos(lat) longitude contraction near ±90° and allows refinement
 * to cross the geographic poles smoothly (e.g., Enceladus Anti-Nemo at +86.6°).
 * Optional `exclusionCones` keeps runner-up refinement outside prior basins.
 */
export function refineLevel(
  center,
  halfWindowDeg,
  stepDeg,
  BX,
  BY,
  BZ,
  radiusKm,
  exclusionCones = null,
) {
  let bestLocal = { lat: center.lat, lon: center.lon, d: center.d };
  const { vx: px, vy: py, vz: pz } = latLonToVec(center.lat, center.lon);

  // Orthonormal tangent basis (E, N) at P
  let ex, ey, ez, nx, ny, nz;
  const horiz = Math.hypot(px, py);
  if (horiz > 1e-6) {
    ex = -py / horiz;
    ey = px / horiz;
    ez = 0;
    nx = py * ez - pz * ey;
    ny = pz * ex - px * ez;
    nz = px * ey - py * ex;
  } else {
    ex = 1; ey = 0; ez = 0;
    nx = 0; ny = pz >= 0 ? -1 : 1; nz = 0;
  }

  const halfRad = halfWindowDeg * DEG2RAD;
  const stepRad = stepDeg * DEG2RAD;

  for (let dv = -halfRad; dv <= halfRad + 1e-12; dv += stepRad) {
    for (let du = -halfRad; du <= halfRad + 1e-12; du += stepRad) {
      const rx = px + du * ex + dv * nx;
      const ry = py + du * ey + dv * ny;
      const rz = pz + du * ez + dv * nz;
      const invLen = 1 / Math.hypot(rx, ry, rz);
      const vx = rx * invLen;
      const vy = ry * invLen;
      const vz = rz * invLen;

      if (exclusionCones) {
        let suppressed = false;
        for (let k = 0; k < exclusionCones.length; k++) {
          const c = exclusionCones[k];
          if (vx * c.vx + vy * c.vy + vz * c.vz > c.cosT) {
            suppressed = true;
            break;
          }
        }
        if (suppressed) continue;
      }

      const dotThreshold = bestLocal.d > 0 ? Math.cos(bestLocal.d / radiusKm) : 1.0;
      const dd = minBoundaryDistance(vx, vy, vz, BX, BY, BZ, radiusKm, dotThreshold);
      if (dd > bestLocal.d) {
        const pt = vecToLatLon(vx, vy, vz);
        bestLocal = { lat: pt.lat, lon: pt.lon, d: dd };
      }
    }
  }
  return bestLocal;
}

/**
 * Synchronous multi-level sub-pixel refinement around `seed`.
 */
export function refineSync(seed, BX, BY, BZ, radiusKm, levels = 4, exclusionCones = null) {
  let cur = { lat: seed.lat, lon: seed.lon, d: seed.d };
  let halfWindow = 2.0;
  let step = halfWindow / 5;
  for (let it = 0; it < levels; it++) {
    cur = refineLevel(cur, halfWindow, step, BX, BY, BZ, radiusKm, exclusionCones);
    halfWindow = step * 2;
    step = step / 4;
  }
  return cur;
}

/**
 * Nearest boundary point to (lat, lon).
 */
export function nearestBoundaryLatLon(lat, lon, BX, BY, BZ) {
  if (BX.length === 0) return null;
  const v = latLonToVec(lat, lon);
  let maxDot = -2;
  let idx = 0;
  for (let j = 0, n = BX.length; j < n; j++) {
    const dot = v.vx * BX[j] + v.vy * BY[j] + v.vz * BZ[j];
    if (dot > maxDot) {
      maxDot = dot;
      idx = j;
    }
  }
  return vecToLatLon(BX[idx], BY[idx], BZ[idx]);
}

/**
 * Finds up to `maxCount` distinct, near-equidistant coastline points defining
 * the largest empty circle centered at `(lat, lon)`.
 *
 * Collects all boundary points within angular tolerance
 * `tol = Math.max(0.025, thetaMin * 0.06)` of the exact minimum angular
 * distance, sorts closest-first, and greedily picks points whose bearings
 * in the local tangent plane at `(lat, lon)` are separated by at least
 * `minBearingSepDeg` degrees.
 */
export function nearestTangentPoints(
  lat,
  lon,
  BX,
  BY,
  BZ,
  radiusKm,
  { maxCount = 3, minBearingSepDeg = 35 } = {},
) {
  const n = BX.length;
  if (n === 0 || maxCount <= 0) return [];

  const { vx: px, vy: py, vz: pz } = latLonToVec(lat, lon);

  // Pass 1: exact minimum angular distance (maximum dot product)
  let maxDot = -2;
  for (let j = 0; j < n; j++) {
    const dot = px * BX[j] + py * BY[j] + pz * BZ[j];
    if (dot > maxDot) maxDot = dot;
  }

  const thetaMin = Math.acos(clamp(maxDot, -1, 1));
  const tol = Math.max(0.025, thetaMin * 0.06);
  const minDot = Math.cos(Math.min(Math.PI, thetaMin + tol));

  // Pass 2: collect all near-equidistant candidates
  const candidates = [];
  for (let j = 0; j < n; j++) {
    const dot = px * BX[j] + py * BY[j] + pz * BZ[j];
    if (dot >= minDot) {
      candidates.push({ j, dot });
    }
  }

  // Sort closest-first (highest dot product first)
  candidates.sort((a, b) => b.dot - a.dot);

  // Orthonormal tangent basis (East, North) at P
  let ex, ey, ez;
  let nx, ny, nz;
  const horiz = Math.hypot(px, py);
  if (horiz > 1e-6) {
    ex = -py / horiz;
    ey = px / horiz;
    ez = 0;
    // N = P × E
    nx = py * ez - pz * ey;
    ny = pz * ex - px * ez;
    nz = px * ey - py * ex;
  } else {
    // Near a geographic pole: pick any orthonormal basis in the xy-plane
    ex = 1; ey = 0; ez = 0;
    nx = 0; ny = pz >= 0 ? -1 : 1; nz = 0;
  }

  const selected = [];
  const selectedBearings = [];

  for (let i = 0; i < candidates.length && selected.length < maxCount; i++) {
    const { j, dot } = candidates[i];
    const bx = BX[j];
    const by = BY[j];
    const bz = BZ[j];

    const e = bx * ex + by * ey + bz * ez;
    const nn = bx * nx + by * ny + bz * nz;
    const bearing = Math.atan2(e, nn) * RAD2DEG;

    let distinct = true;
    for (let k = 0; k < selectedBearings.length; k++) {
      let diff = Math.abs(bearing - selectedBearings[k]) % 360;
      if (diff > 180) diff = 360 - diff;
      if (diff < minBearingSepDeg) {
        distinct = false;
        break;
      }
    }
    if (!distinct) continue;

    const pt = vecToLatLon(bx, by, bz);
    selected.push({
      lat: pt.lat,
      lon: pt.lon,
      d: radiusKm * Math.acos(clamp(dot, -1, 1)),
    });
    selectedBearings.push(bearing);
  }

  return selected;
}

/**
 * Finds the next Pole of Inaccessibility excluding cones of angular radius
 * `SUPPRESS_FACTOR × (f.d / radiusKm)` around all already-found poles.
 */
export function findNextPole(searchPts, found, BX, BY, BZ, radiusKm) {
  const cones = found.map((f) => {
    const v = latLonToVec(f.lat, f.lon);
    const theta = Math.min(Math.PI, SUPPRESS_FACTOR * (f.d / radiusKm));
    return { vx: v.vx, vy: v.vy, vz: v.vz, cosT: Math.cos(theta) };
  });

  let best = null;
  let bestD = 0;

  outer:
  for (let i = 0, n = searchPts.length; i < n; i += RUNNERUP_STRIDE) {
    const p = searchPts[i];
    for (let k = 0; k < cones.length; k++) {
      const c = cones[k];
      if (p.vx * c.vx + p.vy * c.vy + p.vz * c.vz > c.cosT) continue outer;
    }
    const dotThreshold = bestD > 0 ? Math.cos(bestD / radiusKm) : 1.0;
    const d = minBoundaryDistance(p.vx, p.vy, p.vz, BX, BY, BZ, radiusKm, dotThreshold);
    if (d > bestD) {
      bestD = d;
      best = { lat: p.lat, lon: p.lon, d };
    }
  }
  return best;
}

// Vercel Edge Function — /api/exoplanets/search?q=...
//
// Sibling of frontend/functions/api/exoplanets/search.js (the Cloudflare
// Pages Function). Same logic, same response shape, same hardening —
// only the entry signature differs because Vercel uses the Web-standard
// (request) => Response style.
//
// Cloudflare ignores this file (it lives outside its build output and
// outside its `functions/` folder). Vercel ignores the Cloudflare file
// (it lives in a folder Vercel doesn't recognise). Both platforms end
// up serving the same /api/exoplanets/search endpoint.

export const config = {
  runtime: 'edge',
};

const NASA_TAP = 'https://exoplanetarchive.ipac.caltech.edu/TAP/sync';
const COLS = (
  'pl_name, hostname, pl_rade, pl_bmasse, pl_eqt, ' +
  'st_teff, st_rad, sy_dist, discoverymethod, disc_year'
);
const TIMEOUT_MS = 20_000;

// Code points stripped from search queries (ASCII escapes — never raw control/bidi bytes):
//   C0/C1 controls, zero-width + LRM/RLM, bidi overrides, bidi isolates.
const DANGEROUS_CODE_POINTS =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
// NASA exoplanet & host names only use ASCII alphanumerics, spaces, and . + - /
// Strict allowlist also eliminates ADQL LIKE wildcards (% and _) and quotes.
const ALLOWED_QUERY_CHARS = /[^A-Za-z0-9 .+\-/]/g;

export default async function handler(request) {
  if (request.method !== 'GET') {
    return errorJson('Method not allowed', 405);
  }

  const url = new URL(request.url);

  // === Input validation & sanitisation ===
  let rawQ = (url.searchParams.get('q') || '').slice(0, 100);
  rawQ = rawQ.replace(DANGEROUS_CODE_POINTS, '').replace(ALLOWED_QUERY_CHARS, '').trim();
  const q = rawQ.replace(/'/g, "''");

  let limit = parseInt(url.searchParams.get('limit') || '20', 10);
  if (!Number.isFinite(limit)) limit = 20;
  limit = Math.max(1, Math.min(100, limit));

  // HTML-sanitise the reflected query (defence in depth — JSON encoding
  // is already safe, this just keeps the field inert if some future code
  // path interpolates it into the DOM).
  const safeReflect = rawQ.replace(/[<>&"'`]/g, '');

  let adql;
  if (q) {
    adql =
      `SELECT TOP ${limit} ${COLS} ` +
      `FROM pscomppars ` +
      `WHERE LOWER(pl_name) LIKE LOWER('%${q}%') ` +
      `OR LOWER(hostname) LIKE LOWER('%${q}%') ` +
      `ORDER BY disc_year DESC`;
  } else {
    adql =
      `SELECT TOP ${limit} ${COLS} ` +
      `FROM pscomppars ` +
      `ORDER BY disc_year DESC, pl_name`;
  }

  const nasaUrl = `${NASA_TAP}?${new URLSearchParams({ query: adql, format: 'json' })}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);

  try {
    const r = await fetch(nasaUrl, {
      headers: { 'user-agent': 'finding-nemo/0.2 (Vercel Edge Fn)' },
      signal: ctrl.signal,
    });
    clearTimeout(timer);

    if (!r.ok) {
      return errorJson('Upstream error', 502);
    }
    const rows = await r.json();

    const results = rows.map((row) => ({
      id: row.pl_name,
      name: row.pl_name,
      host: row.hostname,
      radiusEarth: row.pl_rade,
      radiusKm: row.pl_rade ? row.pl_rade * 6371 : null,
      massEarth: row.pl_bmasse,
      eqTempK: row.pl_eqt,
      starTempK: row.st_teff,
      starRadiusSun: row.st_rad,
      distancePc: row.sy_dist,
      discoveryMethod: row.discoverymethod,
      discoveryYear: row.disc_year,
    }));

    return json(
      { query: safeReflect, count: results.length, results },
      200,
      // max-age → browser cache; s-maxage → Vercel's edge cache (without
      // it, Vercel does NOT cache function responses at all).
      {
        'cache-control':
          'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
      },
    );
  } catch (err) {
    clearTimeout(timer);
    const aborted = err?.name === 'AbortError';
    return errorJson(
      aborted ? 'Upstream timeout' : 'Upstream error',
      aborted ? 504 : 502,
    );
  }
}

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

function errorJson(message, status) {
  return new Response(JSON.stringify({ detail: message }), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

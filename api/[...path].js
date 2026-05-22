// Vercel Edge proxy → FastAPI backend.
//
// All requests to /api/* on the Vercel domain land here. We forward them
// to the real backend whose URL is held in BACKEND_URL (set in the Vercel
// dashboard, NOT committed to the repo). The browser never sees the
// backend hostname, only the Vercel one.
//
// Hardening:
//   - method whitelist (we only need GET right now)
//   - header whitelist (cookies/auth are never forwarded)
//   - timeout (cuts off requests stuck > 24s, under the Edge 25s ceiling)
//   - safe error responses (no stack traces leaked)
//   - path normalisation: ".." segments are stripped
//
// Reference:
//   https://vercel.com/docs/functions/edge-functions

export const config = {
  runtime: 'edge',
};

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const FORWARD_HEADERS = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'content-type',
]);

const TIMEOUT_MS = 24_000;

export default async function handler(req) {
  // 1. Method check
  if (!ALLOWED_METHODS.has(req.method)) {
    return json({ error: 'Method not allowed' }, 405);
  }

  // 2. Env var must exist
  const backend = (globalThis.process?.env?.BACKEND_URL || '').trim();
  if (!backend || !/^https?:\/\//i.test(backend)) {
    return json({ error: 'Backend not configured' }, 503);
  }

  // 3. Normalise path: strip any '..' segments to prevent traversal
  const inUrl = new URL(req.url);
  const cleanPath = inUrl.pathname
    .split('/')
    .filter((s) => s && s !== '..' && s !== '.')
    .map((s) => encodeURIComponent(decodeURIComponent(s)))
    .join('/');
  const target = backend.replace(/\/$/, '') + '/' + cleanPath + inUrl.search;

  // 4. Forward, with timeout
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers: filterHeaders(req.headers),
      // Edge runtime doesn't allow body on GET/HEAD; explicit undefined
      body: undefined,
      signal: ctrl.signal,
      redirect: 'manual',
    });

    // 5. Copy response, stripping hop-by-hop + set CORS hint
    const outHeaders = new Headers();
    const ct = upstream.headers.get('content-type');
    if (ct) outHeaders.set('content-type', ct);
    const cl = upstream.headers.get('content-length');
    if (cl) outHeaders.set('content-length', cl);
    // Cache safety: pass through if backend set it, else don't
    const cc = upstream.headers.get('cache-control');
    if (cc) outHeaders.set('cache-control', cc);

    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  } catch (err) {
    const aborted = err?.name === 'AbortError';
    return json(
      aborted
        ? { error: 'Upstream timeout', hint: 'Backend may be cold-starting.' }
        : { error: 'Upstream unreachable' },
      aborted ? 504 : 502,
    );
  } finally {
    clearTimeout(t);
  }
}

function filterHeaders(headers) {
  const out = new Headers();
  for (const [k, v] of headers.entries()) {
    if (FORWARD_HEADERS.has(k.toLowerCase())) {
      out.set(k, v);
    }
  }
  // Identify ourselves to the backend; help with abuse tracing
  out.set('user-agent', 'nemo-edge-proxy/0.1');
  return out;
}

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

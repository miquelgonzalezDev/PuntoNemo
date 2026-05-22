# Finding Nemo — Interactive Planetary Pole of Inaccessibility

Single-page app that calculates and visualises the **Nemo Point** (the
farthest point on a body's surface from any boundary) on any planet,
moon, or custom mask. All the heavy lifting — Three.js 3D, the algorithm
in a Web Worker, FileReader for custom masks, procedural exoplanet
textures — happens **in the browser**.

Live demo: <https://findingnemo.pages.dev> (after first deploy)

## Architecture

```
PuntoNemo/
├── OGPRJECT/                 ← Original MATLAB project (reference)
├── backend/                  ← FastAPI, ONLY used for local dev
│   └── app/                    (mirrors the Cloudflare Function below)
├── frontend/                 ← What Cloudflare Pages deploys
│   ├── functions/
│   │   └── api/
│   │       └── exoplanets/
│   │           └── search.js  ← Edge Function: proxies NASA TAP
│   ├── public/
│   │   ├── _headers           ← CSP / HSTS / X-Frame-Options
│   │   ├── _redirects         ← SPA fallback
│   │   ├── data/planets.json  ← Static catalogue of 7 bodies
│   │   └── textures/          ← .jpg + _mask.png for each body
│   ├── src/
│   │   ├── main.js            ← Entry point
│   │   ├── scene.js           ← Three.js + OrbitControls + markers
│   │   ├── nemo.worker.js     ← Algorithm (great-circle + early-exit)
│   │   ├── ui.js              ← DOM bindings
│   │   ├── planets.js         ← fetch /data/planets.json + NASA proxy
│   │   ├── exoplanet-procedural.js  ← Procedural exoplanet maps
│   │   └── style.css
│   ├── package.json
│   └── vite.config.js
├── scripts/                  ← Texture/mask generators (Python, run locally)
└── README.md
```

### Why everything-on-the-edge

- **Catalogue**: `frontend/public/data/planets.json` is a static file. The
  browser fetches it like any image. Zero backend.
- **Heavy compute**: the Nemo Point algorithm runs in a Web Worker
  inside the browser. No round-trips.
- **3D visualisation**: Three.js renders client-side.
- **Custom planets**: `FileReader` → hidden `<canvas>` → `ImageData` →
  Web Worker. All local.
- **Exoplanet search** *(the only thing that needs server help)*: NASA's
  Exoplanet Archive TAP doesn't set CORS, so the browser can't call it
  directly. **One** Cloudflare Pages Function (`frontend/functions/api/
  exoplanets/search.js`) proxies the request at the edge.

That's the whole backend in production: a 70-line Edge Function on
Cloudflare's network.

## Deploy to Cloudflare Pages — step by step

### Prerequisites

1. Repo pushed to GitHub.
2. Textures committed: `frontend/public/textures/*.jpg` and `*_mask.png`
   (see `scripts/download_textures.py` if you need to regenerate them).

### Cloudflare Pages setup

1. Go to <https://dash.cloudflare.com/?to=/:account/pages> → **Create
   application** → **Pages** → **Connect to Git** → choose your repo.
2. **Build settings**:

   | Field | Value |
   |---|---|
   | **Production branch** | `main` |
   | **Framework preset** | `Vite` |
   | **Build command** | `npm install && npm run build` |
   | **Build output directory** | `dist` |
   | **Root directory (advanced)** | `frontend` |

3. **Environment variables**: none. The function proxies a public NASA
   endpoint and doesn't need secrets.
4. Click **Save and Deploy**. First build takes ~1 minute.

Once green, your site is live at `https://<project-name>.pages.dev`.

The Pages Function at `frontend/functions/api/exoplanets/search.js` is
auto-detected and deployed alongside the static assets — accessible at
`https://<project-name>.pages.dev/api/exoplanets/search?q=Kepler`.

### Verification

```
https://<project-name>.pages.dev/                 → SPA (Earth visible, rotating)
https://<project-name>.pages.dev/data/planets.json → catalogue JSON
https://<project-name>.pages.dev/api/exoplanets/search?q=Kepler  → NASA-proxied JSON
```

If `/api/exoplanets/search` returns `502` → NASA TAP is misbehaving, try
in a few seconds. If `504` → timeout (NASA is slow that moment).

## Local development

Two options.

### Option A: Vite alone (works for everything except exoplanet search)

```powershell
cd frontend
npm install
npm run dev          # http://localhost:5173
```

This serves the SPA on :5173. The catalogue, textures, custom masks,
Earth/Mars/Moon/Titan calculations, custom uploads — all work. The
exoplanet search will fail (no proxy in dev).

### Option B: Vite + FastAPI (full feature parity in dev)

The `backend/` folder mirrors the Pages Function in Python, so you can
test the exoplanet search locally.

Two terminals:

```powershell
# Terminal 1 — backend on :8000
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000

# Terminal 2 — frontend on :5173 (proxies /api/* to :8000)
cd frontend
npm run dev
```

Open <http://localhost:5173>. Vite proxies `/api/*` to FastAPI on
:8000, which then proxies to NASA TAP.

### Option C: Cloudflare-style dev (more authentic)

```powershell
cd frontend
npm install -D wrangler          # one-time
npm run build
npx wrangler pages dev dist      # serves built site + Functions
```

This serves the same code your prod deploy will run, including the
Pages Function. No FastAPI needed.

## Generating planet textures

Textures are committed but you can regenerate them with:

```powershell
pip install pillow numpy
python scripts/download_textures.py        # 6 bodies + Titan visual
python scripts/build_earth_mask.py         # high-quality Earth mask from
                                            # Natural Earth 10m vectors
python scripts/build_mars_mask.py          # MOLA topographic-derived mask
python scripts/build_titan_mask.py         # synthetic Titan lakes
python scripts/build_titan_texture.py      # procedural Titan surface
```

Output goes to `frontend/public/textures/`.

## Security

- **`_headers`**: CSP (`script-src 'self'`, no `unsafe-eval`),
  `Strict-Transport-Security` preload, `X-Frame-Options: DENY`,
  `Permissions-Policy` locked down, etc.
- **`_redirects`**: SPA fallback. Functions take priority so `/api/*`
  is never shadowed.
- **Upload validation**: 8 MB max, MIME + extension whitelist,
  4096×4096 source dimension cap, sanitised display names.
- **XSS**: all user-facing strings go through `textContent` or
  `createElement`. No `innerHTML` in the codebase.
- **Edge Function**: input sanitised, query-quote escaped, 20s timeout
  on the upstream NASA call.

## The original MATLAB project

[`OGPRJECT/`](OGPRJECT/) holds the first version — the offline MATLAB
algorithm that validated the approach (~13 km error vs the published
Earth Nemo Point). See [`OGPRJECT/README.md`](OGPRJECT/README.md).

## Licence

MIT. Planetary data:

- Textures: solarsystemscope.com (CC-BY 4.0), NASA/JPL (public domain).
- Earth coastlines: Natural Earth (public domain).
- Mars topography: NASA MOLA via Wikimedia (public domain).
- Pluto map: New Horizons / NASA (public domain).
- Exoplanet data: NASA Exoplanet Archive (IPAC/Caltech, public domain).

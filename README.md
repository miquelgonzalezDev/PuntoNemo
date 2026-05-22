# Finding Nemo — Planetary Pole of Inaccessibility

Interactive 3D web app that calculates and visualises the **Nemo Point** —
the spot on a planet's surface farthest from any boundary — for **13
worlds**: Earth (in 6 geological epochs!), Mars, the Moon, Venus,
Mercury, Pluto, Europa, Titan, plus any custom map you upload or any
exoplanet from NASA's archive.

**Live:** <https://findingnemo.pages.dev> · <https://findingnemo.vercel.app>

The 3D rendering, the algorithm, and the mask processing all run **in
the browser**. The only piece of server is a tiny edge function that
proxies NASA's exoplanet API.

## The catalogue

| # | Body | Real liquid? | What the algorithm searches |
|---|---|:-:|---|
| 1 | 🌍 Earth | 💧 | Oceans (vector data, Natural Earth 10m) |
| 2 | 🛰️ Europa (Jupiter moon) | 💧 | Dark lineae over subsurface ocean |
| 3 | 🛰️ Titan (Saturn moon) | 💧 | Real methane lakes (Kraken, Ligeia, Punga…) |
| 4 | 🌍 Earth — Pleistocene (21 ka) | 💧 | Last Glacial Maximum |
| 5 | 🌍 Earth — Cretaceous (120 Ma) | 💧 | Dinosaur-era seas |
| 6 | 🌍 Earth — Pangea (250 Ma) | 💧 | Panthalassa global ocean |
| 7 | 🌍 Earth — Devonian (370 Ma) | 💧 | Early forest era |
| 8 | 🌍 Earth — Cambrian (510 Ma) | 💧 | Cambrian explosion era |
| 9 | 🔴 Mars | — | Low elevation plains (NASA MOLA) |
| 10 | 🌑 Moon | — | Lunar maria (basaltic plains) |
| 11 | 🟠 Venus | — | Low albedo lowlands |
| 12 | ⚫ Mercury | — | Smooth impact basins |
| 13 | ❄️ Pluto | — | Sputnik Planitia & icy basins |

Plus **custom planet upload** (builder form: name, radius, rotation,
B/W mask + optional visual texture) and **exoplanet search** against
the NASA Exoplanet Archive with procedurally-generated visuals.

## How the calculation works

The Nemo Point is the centre of the **largest empty circle** that fits
in the "search region" (black pixels) of a mask without touching the
"boundary" (white pixels). Distances are great-circle on the sphere.

In short:
1. Load a B/W mask of the body (Vite serves it static).
2. Web Worker max-pool downsamples to 480 px and converts every black
   pixel into a 3-D unit vector.
3. For each candidate, find the minimum angular distance to any white
   pixel (with early exit when the candidate can't beat the current best).
4. The best candidate is the Nemo Point. A 4-level local grid search
   refines it sub-pixel.

Full explanation + diagrams inside the app — click the
**How it works ↗** button in the corner.

## Tech stack

- **Frontend**: Vanilla JS + Vite, Three.js (sphere + OrbitControls +
  ring-pool animation), Web Worker for the algorithm
- **Edge proxy**: Cloudflare Pages Function *or* Vercel Edge Function
  (same code, two file locations — both platforms work)
- **Data**: static JSON catalogue + downloadable planet textures
- **Optional dev backend**: FastAPI mirror (only useful for testing the
  exoplanet proxy locally)

## Project layout

```
PuntoNemo/
├── frontend/             ← What gets deployed
│   ├── api/              ←   Vercel Edge Function (NASA proxy)
│   ├── functions/        ←   Cloudflare Pages Function (same NASA proxy)
│   ├── public/
│   │   ├── _headers      ←   Cloudflare security headers
│   │   ├── _redirects    ←   Cloudflare SPA fallback
│   │   ├── data/
│   │   │   └── planets.json
│   │   └── textures/     ←   ~70 MB of planet maps + masks
│   ├── src/
│   │   ├── main.js              orchestrator
│   │   ├── scene.js             Three.js scene + markers
│   │   ├── nemo.worker.js       the algorithm
│   │   ├── ui.js                DOM bindings
│   │   ├── planets.js           data fetcher
│   │   ├── exoplanet-procedural.js   procedural exoplanet generator
│   │   └── style.css
│   ├── vercel.json       ← Vercel config (rewrites + headers)
│   ├── package.json
│   └── vite.config.js
├── backend/              ← Optional: FastAPI for local dev only
├── scripts/              ← Texture pipeline (Python)
└── OGPRJECT/             ← The original MATLAB version (legacy reference)
```

## Local development

Just the frontend (everything works except live exoplanet search):

```powershell
cd frontend
npm install
npm run dev
```

Full feature parity (with the optional FastAPI backend for the NASA
proxy):

```powershell
# Terminal 1
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000

# Terminal 2
cd frontend
npm run dev      # Vite proxies /api/* to :8000
```

Open <http://localhost:5173>.

## Deployment

### Cloudflare Pages (recommended — best CDN for textures)

1. <https://dash.cloudflare.com/?to=/:account/pages> → **Connect to Git**
2. **Root directory**: `frontend` · **Build command**: `npm install && npm run build` · **Output directory**: `dist`
3. **Deploy**. Cloudflare auto-detects `functions/` as edge functions.

No env vars needed. The NASA endpoint is hardcoded inside the function
(it's a public archive).

### Vercel (alternative)

Import the repo, set **Root Directory** to `frontend`, framework
preset = Vite. Vercel auto-detects `api/` as Edge Functions and
`vercel.json` for headers + rewrites.

Both platforms ignore the other's files — push once, both deploy
simultaneously. Drop the unused config (`api/` + `vercel.json` for
Cloudflare-only, or `functions/` + `_headers` + `_redirects` for
Vercel-only) when you commit to one.

## Regenerating the data

Textures and masks are committed, but if you want to rebuild them
(higher resolution, different sources, etc.):

```powershell
pip install -r scripts/requirements.txt numpy

# All planets (8K SolarSystemScope + Cretaceous Wikimedia + Europa Voyager)
python scripts/download_textures.py

# Earth: precise vector-derived mask from Natural Earth 10m
python scripts/build_earth_mask.py

# Mars: MOLA topographic mask (low elevation = search area)
python scripts/build_mars_mask.py

# Titan: synthetic mask with real lake positions
python scripts/build_titan_mask.py
python scripts/build_titan_texture.py

# 5 Earth epochs (downloads PALEOMAP Mollweide → reprojects)
python scripts/build_epoch_maps.py

# Per-body refinements
python scripts/fix_lunar_masks.py    # Moon, Mercury, Venus
python scripts/fix_pluto.py          # Patch the south-pole data gap

# Validate algorithm on all 13 bodies
python scripts/test_all_planets.py
```

## Security

- **CSP** (`script-src 'self'`, no eval), **HSTS preload**,
  `X-Frame-Options: DENY`, locked-down `Permissions-Policy`.
- **Upload validation**: 8 MB cap, MIME + extension whitelist,
  4096×4096 max dimension, sanitised display names.
- **XSS-safe**: every user-controlled string goes through `textContent`
  or `createElement`; no `innerHTML` in the codebase.
- **Edge function hardening**: input length-capped, control + bidi
  characters stripped (Trojan Source defence), ADQL escaped, generic
  error messages, 20 s timeout, errors not cached.

## The MATLAB origin

This project started years ago as a MATLAB script my brother and I were
toying with. That original (offline, vector-based, ~14 km error against
the published Earth Nemo) lives in
[`OGPRJECT/`](OGPRJECT/README.md) as a reference.

## Credits

Built with Three.js. Data:

- Earth coastlines: [Natural Earth](https://www.naturalearthdata.com/) (public domain)
- Modern planet textures: [Solar System Scope](https://www.solarsystemscope.com/textures/) (CC-BY 4.0)
- Mars topography: NASA MOLA (public domain, via Wikimedia)
- Pluto mosaic: NASA New Horizons (public domain, via Wikimedia)
- Europa / Titan / Cretaceous maps: NASA / Cassini / PALEOMAP (public domain, via Wikimedia)
- Earth epoch reconstructions: PALEOMAP project, Christopher Scotese
- Exoplanet data: [NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/)

MIT licence. See [`OGPRJECT/LICENSE`](OGPRJECT/LICENSE).

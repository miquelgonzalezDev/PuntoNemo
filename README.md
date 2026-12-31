# Finding Nemo — Planetary Pole of Inaccessibility (v2.0)

Interactive 3D web app that calculates and visualises the **Nemo Point** —
the spot on a planet's surface farthest from any boundary — for **23
worlds**: every Solar System planet (Earth in 6 geological epochs,
Mercury, Venus, Mars, Jupiter, Saturn with 3D rings, Uranus with rings,
Neptune), dwarf planets (Pluto, Ceres), and iconic moons (Moon, Europa,
Enceladus, Titan, Ganymede, Io, Callisto, Triton), plus any custom map
you upload or any exoplanet from NASA's archive.

**Live:** <https://findingnemo.vercel.app>
**Repo:** <https://github.com/miquelgonzalezDev/PuntoNemo>

Everything — the 3D rendering, the algorithm, the mask processing, the
procedural exoplanet generator — runs **entirely in the browser**. There
is no account, no cookies, no analytics, no upload server. The only
network call this app makes is the optional exoplanet search, which goes
to NASA's public Exoplanet Archive through a thin proxy edge function
(no logging — it exists only because NASA's TAP service blocks browser
CORS).

## What's new in v2.0

- **14× faster coastline-only solver + 720 px accuracy:** 8-connected perimeter extraction (`src/nemo-core.js`) strips interior land pixels with 0.000 km error, enabling higher-resolution 720 px masks, mode-aware max/min pooling (fixing Anti-Nemo boundary erosion on Earth and Europa), 3D tangent-plane polar refinement, an **Instant ⚡** mode, and automated Node unit tests (`npm test`).
- **Complete 23-world Solar System catalogue + real NASA mosaics:** Added **Jupiter, Saturn (3D Cassini rings), Uranus (3D rings), Neptune, Callisto, Ceres, Ganymede, Io, and Triton**, upgraded **Enceladus, Ganymede, Io, and Triton** to real NASA/USGS Cassini/Galileo/Voyager mosaics, fixed Mars's 180° MOLA alignment, Pluto's south-polar void & Sputnik Planitia mask, PALEOMAP epoch borders, and Mercury/Moon/Venus contiguous masks — all while keeping total textures compact (~17 MB vs 68 MB previously).
- **Cinematic 3D upgrades:** Per-planet Fresnel atmosphere halos, 3D planetary rings and quintic domain-warped fBM procedural exoplanets, toggleable lat/lon graticule, orbital laser triangulation scan with 3 converging emitters, Deep Time pole-to-pole continent sweep across Earth's 6 epochs, and smooth orbital fly-by transitions.
- **Redesigned observatory UI:** Unobstructed full-bleed space canvas, unified Deep Time + control dock, frameless telemetry readout with live sonar shore-bearing dial, clickable `#1/#2/#3` pole inspection, PNG snapshot export, keyboard shortcuts (`Space`, `M`, `G`, `V`, `I`, `1/2/3`), and handcrafted biological fish Easter-egg illustrations.
- **Security & maintenance:** Fixed the Vercel edge-function query regex (restoring hyphenated searches like `TRAPPIST-1`), strict ADQL allowlist, hardened FastAPI + non-root Docker, upgraded Vite to `6.4.6` (0 `npm audit` vulnerabilities), and Service Worker v3.

## The catalogue (23 worlds)

| # | Body | Real liquid? | What the algorithm searches |
|---|---|:-:|---|
| 1 | 🌍 Earth | 💧 | Oceans (vector data, Natural Earth 10m) |
| 2 | 🛰️ Europa (Jupiter moon) | 💧 | Dark lineae over subsurface ocean (Voyager + Galileo) |
| 3 | 🛰️ Enceladus (Saturn moon) | 💧 | South-polar tiger stripes (real Cassini PIA18435 mosaic) |
| 4 | 🛰️ Titan (Saturn moon) | 💧 | Real methane lakes (Kraken, Ligeia, Punga…) |
| 5 | 🛰️ Ganymede (Jupiter moon) | 💧 | Bright grooved icy sulci (real Voyager + Galileo mosaic) |
| 6 | 🌍 Earth — Pleistocene (21 ka) | 💧 | Last Glacial Maximum |
| 7 | 🌍 Earth — Cretaceous (120 Ma) | 💧 | Dinosaur-era seas |
| 8 | 🌍 Earth — Pangea (250 Ma) | 💧 | Panthalassa global ocean |
| 9 | 🌍 Earth — Devonian (370 Ma) | 💧 | Early forest era |
| 10 | 🌍 Earth — Cambrian (510 Ma) | 💧 | Cambrian explosion era |
| 11 | 🔴 Mars | proxy | Low-elevation plains (aligned NASA MOLA) |
| 12 | 🌑 Moon | proxy | Lunar maria (dark basaltic plains) |
| 13 | 🟠 Venus | proxy | Volcanic lowlands (Magellan radar) |
| 14 | ⚫ Mercury | proxy | Smooth impact plains (MESSENGER) |
| 15 | 🪨 Ceres | proxy | Dark smooth crater plains (NASA Dawn HAMO) |
| 16 | ❄️ Pluto | proxy | Sputnik Planitia ("heart") & nitrogen-ice plains¹ |
| 17 | 🌋 Io (Jupiter moon) | proxy | Sulfur plains away from volcanic paterae (Galileo SSI) |
| 18 | 🌑 Callisto (Jupiter moon) | proxy | Dark ancient plains (Voyager + Galileo) |
| 19 | 🧊 Triton (Neptune moon) | proxy | Smooth cryovolcanic plains (Voyager 2) |
| 20 | 🟠 Jupiter | cloud | Darker cyclonic belts vs bright zones/storms |
| 21 | 🪐 Saturn | cloud | Darker atmospheric belts (with 3D Cassini rings) |
| 22 | 🔵 Uranus | cloud | Deeper methane bands (with 3D tilted rings) |
| 23 | 💙 Neptune | cloud | Deep azure belts vs bright methane cloud bands |

The catalogue is split in two tiers. Bodies with real liquid (rows 1-9)
produce **geologically meaningful** Nemo points — the algorithm finds
the genuine remotest ocean point. The other rows use a proxy boundary
(elevation, albedo) so the result is still a well-defined pole of
inaccessibility, but in a fictional ocean. The body dropdown highlights
the tier-1 bodies in colour so the distinction is visible at a glance.

¹ New Horizons (2015) only imaged one hemisphere of Pluto at high
resolution. The encounter side is 100 % real NASA data; the south polar
region (~19 % of the cylindrical map) is procedurally extended from
Pluto's tonal palette to avoid an obvious flat patch.

² The Enceladus map is synthetic (like Titan's): the four tiger stripes
(Damascus, Baghdad, Cairo, Alexandria sulci) are placed with their real
geometry — subparallel, ~130 km long, ~35 km apart, near the south
pole — but the texture is procedural, not a Cassini mosaic. Fun fact:
its Anti-Nemo (the point farthest from any active fissure) is near the
north pole at ~700 km.

Plus **custom planet upload** (builder form: name, radius, rotation,
B/W mask **or** colour texture — if you only provide the texture, a mask
is auto-generated in the browser) and **exoplanet search** against the
NASA Exoplanet Archive with procedurally-generated visuals.

## Two modes

| Mode | Search region | Boundary | Earth result |
|---|---|---|---|
| **Nemo** (default) | Ocean | Land | 49.1° S, 122.6° W · 2,673 km from any coast |
| **Anti-Nemo** | Land | Ocean | 44.6° N, 85.9° E (Xinjiang, China) · 2,613 km from any coast |

Anti-Nemo is only offered for bodies with real liquid (Earth + 5 epochs,
Europa, Titan). On Mars / Moon / Venus / Mercury / Pluto the "ocean" we
use is already a proxy (elevation, albedo) so swapping the roles wouldn't
have a clean geological meaning.

The published continental pole of inaccessibility (Garcia-Castellanos &
Lombardo, 2007) sits at 44.29° N, 82.19° E at ~2,510 km — our result is
within the mask's pixel resolution.

## How the calculation works

The Nemo Point is the centre of the **largest empty circle** that fits
in the "search region" (black pixels) of a mask without touching the
"boundary" (white pixels). Distances are great-circle on the sphere.

In short:

1. Load a B/W mask of the body (Vite serves it static).
2. Web Worker max-pool downsamples to 480 px and converts every pixel
   into a 3-D unit vector. Pixels are split into a `boundary` set and a
   `searchRegion` set. **Anti-Nemo just swaps which set each pixel
   joins** — zero algorithmic overhead.
3. For each candidate, find the minimum angular distance to any boundary
   pixel (with early exit when the candidate can't beat the current best).
4. The best candidate is the result. A 4-level local grid search refines
   it sub-pixel.

There's also a **Surface view slider** that fades between the visual
texture and the mask — implemented as a shader uniform injected into
`MeshStandardMaterial` via `onBeforeCompile`, so the lighting model is
preserved across the transition.

### Beyond the main result

- **Nearest-coast arc** — the worker records *which* boundary pixel is
  closest to the winner and the scene draws the great-circle arc to it:
  visual proof that the empty circle really touches the coast.
- **Runner-up poles** — after the main result, the search re-runs with
  the winner's circle suppressed (non-maximum suppression) to find the
  2nd and 3rd most remote points. On Earth those are the remotest spots
  of the other ocean basins. They appear as small silver markers a
  couple of seconds after the main beacon.
- **Shareable URLs** — the address bar always encodes what you see
  (`?body=mars&mode=anti-nemo&run=1`); share links auto-run the same
  search for the recipient. Works for exoplanets too (`?body=exo:...`).
- **Copy coords / Open map** — on modern Earth the result box links
  straight to OpenStreetMap at the computed point.
- **Stop button** — running searches can be cancelled cleanly.
- **Offline (PWA)** — a service worker caches the app shell and every
  texture you've viewed; after the first visit everything except the
  live exoplanet search works with no connection.

Full explanation + diagrams inside the app — click the **How it works ↗**
button in the corner.

## Privacy

- No account, no cookies, no analytics, no tracking.
- Uploaded masks/textures are processed in your browser — never sent to
  any server. Reload the page and they're gone.
- Fonts are **self-hosted** (bundled by Vite) — no Google Fonts request,
  no third party sees your visit.
- The only outbound network call is the optional exoplanet search to
  NASA's public Exoplanet Archive (via a zero-logging proxy needed only
  for CORS).

## Tech stack

- **Frontend**: Vanilla JS + Vite, Three.js (sphere + OrbitControls +
  ring-pool animation + custom shader injection), Web Worker for the
  algorithm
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
│   │   ├── manifest.webmanifest + sw.js + icons/  ← PWA / offline
│   │   ├── og.png        ←   social preview (scripts/build_brand_assets.py)
│   │   ├── data/
│   │   │   └── planets.json
│   │   └── textures/     ←   ~70 MB of planet maps + masks
│   ├── src/
│   │   ├── main.js                  orchestrator
│   │   ├── scene.js                 Three.js scene + markers + mask shader
│   │   ├── nemo.worker.js           the algorithm (Nemo + Anti-Nemo)
│   │   ├── ui.js                    DOM bindings
│   │   ├── planets.js               data fetcher
│   │   ├── mask-generator.js        auto B/W mask from a colour texture
│   │   ├── exoplanet-procedural.js  procedural exoplanet generator
│   │   └── style.css
│   ├── vercel.json       ← Vercel config (rewrites + headers)
│   ├── package.json
│   └── vite.config.js
├── backend/              ← Optional: FastAPI for local dev only
├── scripts/              ← Texture pipeline + algorithm validation (Python)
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

Import the repo, set **Root Directory** to `frontend`, framework preset =
Vite. Vercel auto-detects `api/` as Edge Functions and `vercel.json` for
headers + rewrites.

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

# Enceladus: synthetic texture + mask with the real tiger-stripe geometry
python scripts/build_enceladus.py

# Social preview image (og.png) + PWA icons
python scripts/build_brand_assets.py

# 5 Earth epochs (downloads PALEOMAP Mollweide → reprojects)
python scripts/build_epoch_maps.py

# Per-body refinements
python scripts/fix_lunar_masks.py    # Moon, Mercury, Venus
python scripts/fix_pluto.py          # Procedural south-pole extension

# Validate the algorithm on all 13 bodies (Nemo direction)
python scripts/test_all_planets.py

# Validate Anti-Nemo against the published continental pole
python scripts/test_anti_nemo.py
```

`test_anti_nemo.py` checks the Earth result against
Garcia-Castellanos & Lombardo (2007) and reports the delta — useful as a
regression test if you ever touch the worker or rebuild the Earth mask.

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

## Contributing

Open-source under the MIT licence — PRs welcome. Ideas worth tackling:

- More moons with real liquid (Ganymede, Callisto, …)
- Better visual far-side reconstruction for Pluto (the current
  procedural fill is honest but not pretty)
- Charon, Triton, Io and other airless rocky moons
- Better procedural exoplanet variety (ring systems, clouds, etc.)
- Faster scans: extract only *coastline* pixels as the boundary set
  (identical result, ~8× less work) and/or a multi-worker "instant" mode

## The MATLAB origin

This project started years ago as a MATLAB script my brother and I were
toying with. That original (offline, vector-based, ~14 km error against
the published Earth Nemo) lives in
[`OGPRJECT/`](OGPRJECT/README.md) as a reference.

## Credits

Built with Three.js by **Miquel Gonzalez Armenteras**.

- [GitHub profile](https://github.com/Miquel44)
- [Source code](https://github.com/Miquel44/PuntoNemo)
- [LinkedIn](https://www.linkedin.com/in/miquel-gonzalez/)

Data:

- Earth coastlines: [Natural Earth](https://www.naturalearthdata.com/) (public domain)
- Modern planet textures: [Solar System Scope](https://www.solarsystemscope.com/textures/) (CC-BY 4.0)
- Mars topography: NASA MOLA (public domain, via Wikimedia)
- Pluto, Europa, Titan, Triton, Ganymede & Io HD mosaics: NASA New Horizons / Juno / Galileo / Cassini / Voyager 2 via [Steve Albers / NOAA Science on a Sphere](https://stevealbers.net/albers/sos/sos.html)
- Neptune global Voyager 2 mosaic: created by [Björn Jónsson](https://bjj.mmedia.is/) (27 Voyager 2 images)
- Enceladus, Callisto & Ceres mosaics: NASA Cassini / Galileo / Dawn via Wikimedia Commons
- Earth epoch reconstructions: PALEOMAP project, Christopher Scotese (reprojected & rendered with gridless bathymetric oceans)
- Exoplanet data: [NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/)
- Continental pole reference: Garcia-Castellanos &amp; Lombardo, *Scottish Geographical Journal* (2007)

The clownfish and blue-tang Easter-egg illustrations are original
stylized drawings of the real biological species (*Amphiprion ocellaris*
and *Paracanthurus hepatus*) and are not derived from any film or
character likeness.

## Licence

The Finding Nemo **web app** (`frontend/`, `backend/`, `scripts/`,
project root) is released under the **MIT licence** — see [`LICENSE`](LICENSE).

The original **MATLAB script** under [`OGPRJECT/`](OGPRJECT/) keeps its
original **GPLv3** licence (see [`OGPRJECT/LICENSE`](OGPRJECT/LICENSE)).
Re-using the MATLAB code triggers the copyleft; re-using the web app
code is MIT.

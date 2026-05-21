# Where is Nemo? — Interactive Planetary Point of Inaccessibility

App web interactiva que calcula y visualiza el **Punto Nemo** (el lugar
de la superficie más alejado de tierra firme) en cualquier planeta:
Tierra, Marte, Luna, Venus, Mercurio, Plutón, un PNG que tú subas, o un
exoplaneta del **NASA Exoplanet Archive**.

```
PuntoNemo/                  (raíz del repo, .git aquí)
├── OGPRJECT/               proyecto MATLAB original (versión offline)
├── frontend/               Vite + Three.js + Web Worker
├── backend/                FastAPI (catálogo + búsqueda NASA)
├── scripts/                descarga de texturas y generación de máscaras
└── docker-compose.yml      modo producción (frontend + backend)
```

## TL;DR

```bash
# 1. Texturas (~5 MB) — desde solarsystemscope.com y NASA
python -m pip install -r scripts/requirements.txt
python scripts/download_textures.py

# 2. Backend (FastAPI, puerto 8000)
cd backend
python -m venv .venv && source .venv/Scripts/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000

# 3. Frontend (Vite, puerto 5173) — en otra terminal
cd frontend
npm install
npm run dev
```

Abre <http://localhost:5173>.

---

## Arquitectura

| Capa | Tecnología | Puerto dev | Función |
|---|---|---|---|
| **Frontend** | Vite + Three.js + Web Worker | `5173` | Escena 3D, UI, algoritmo en worker |
| **Backend**  | FastAPI + httpx              | `8000` | Catálogo de planetas, proxy NASA TAP |
| **Datos**    | JSON estático + texturas PNG/JPG | — | `backend/app/data/planets.json` y `frontend/public/textures/` |

Vite hace **proxy** automático de `/api/*` al backend en `:8000`, así
que el frontend puede usar `fetch('/api/planets')` sin tocar CORS.

## Algoritmo (en el Web Worker)

`frontend/src/nemo.worker.js`:

1. La textura del planeta se acompaña de una **máscara B/N** (blanco = tierra,
   negro = mar). En el cliente extraemos sus píxeles con `ctx.getImageData`.
2. El worker separa los píxeles en dos conjuntos (océano vs tierra) y los
   convierte a **vectores unitarios 3D** sobre la esfera.
3. Para cada candidato oceánico, busca la **distancia angular mínima** a
   cualquier punto de tierra (productos punto contra todos los vectores
   de tierra) y se queda con el máximo global.
4. **Early exit** clave: si la distancia parcial a la tierra ya es menor
   que el mejor encontrado hasta ahora, el candidato no puede ganar y
   abortamos su búsqueda → 10–100× más rápido en práctica.
5. **Refinamiento sub-pixel** con grids locales que se reducen ×4 cada
   iteración (4 niveles → precisión sub-kilométrica).
6. El worker emite eventos `phase / progress / best / done` que el hilo
   principal consume para mover marcadores y actualizar la UI sin bloquear
   el render.

## Escena 3D (`scene.js`)

- `WebGLRenderer` con tone-mapping ACES y starfield procedural (3 000 puntos).
- `MeshStandardMaterial` con textura difusa del planeta.
- Conversión **lat/lon → Vector3** estándar (`(90-lat, lon+180)` en
  esféricas).
- 3 marcadores: punto azul que **sigue** la evaluación en curso, anillo
  expansivo dorado en el **best so far**, y al terminar un **núcleo neón
  pulsante** con un *beam* hacia fuera y el **círculo del área vacía**
  dibujado como `LineLoop` sobre la esfera (small-circle en geometría
  esférica).
- La cámara se reposiciona suavemente para enfocar el best en cada
  iteración usando `lerp` sobre el vector orbital.

## Catálogo de planetas

`backend/app/data/planets.json`:

| ID | Nombre | Radio (km) | Origen de la máscara |
|---|---|---|---|
| `earth`   | Tierra   | 6 371   | Detección de azul en mapa de día |
| `mars`    | Marte    | 3 389.5 | Brillo bajo umbral (océanos ficticios) |
| `moon`    | Luna     | 1 737.4 | Mares lunares (maria, oscuros) |
| `venus`   | Venus    | 6 051.8 | Llanuras bajas |
| `mercury` | Mercurio | 2 439.7 | Planicies de impacto |
| `pluto`   | Plutón   | 1 188.3 | Sputnik Planitia y compañía |

Además del catálogo:
- **PNG personalizado**: arrastra una máscara B/N (negro=océano).
- **Exoplaneta NASA**: el buscador consulta el TAP del Exoplanet Archive
  y rellena radio y nombre (la máscara cae a la de la Tierra como
  visualización por defecto).

## Ejecutar desde PyCharm

Recomendado: una **Run Configuration** por servicio.

### Backend — “Run/Debug Configurations → +” → **Python**
- **Script path**: `<venv>/Scripts/uvicorn` (o `uvicorn` si está en PATH)
- **Parameters**: `app.main:app --reload --port 8000`
- **Working directory**: `backend/`
- **Environment**: `PYTHONUNBUFFERED=1`

> En **PyCharm Pro**: hay un template *FastAPI* que rellena esto.

### Frontend — “Run/Debug Configurations → +” → **npm**
- **package.json**: `frontend/package.json`
- **Command**: `run`
- **Scripts**: `dev`

Con ambas config corriendo, PyCharm te marca cambios en JS en caliente
(HMR) y reinicia uvicorn al guardar Python.

### Alternativa Docker (un comando)

```bash
docker compose up --build
```

Frontend en `http://localhost:8080`, backend en `http://localhost:8000`.

## Texturas

Por licencia, no se commitean. El script las baja la primera vez:

```bash
python scripts/download_textures.py            # todas
python scripts/download_textures.py --planet earth --force
```

Genera un `<planet>.jpg` y un `<planet>_mask.png` en
`frontend/public/textures/`.

Las texturas de solarsystemscope.com están bajo CC-BY 4.0 (atribuir
[INOVE 2014](https://www.solarsystemscope.com/textures/)). El mapa de
Plutón es NASA New Horizons (dominio público).

## API

| Endpoint | Descripción |
|---|---|
| `GET /api/planets`             | Catálogo completo |
| `GET /api/planets/{id}`        | Detalle planeta concreto |
| `GET /api/exoplanets/search?q=K` | Búsqueda en NASA TAP (`pscomppars`) |
| `GET /healthz`                  | Liveness probe |

Docs OpenAPI auto-generadas en `http://localhost:8000/docs`.

## El proyecto MATLAB original

Está en [`OGPRJECT/`](OGPRJECT/). Es la primera versión, **offline**, que
calcula el Punto Nemo con datos vectoriales (GeoJSON Natural Earth) y
una optimización coarse-to-fine. Ver
[`OGPRJECT/README.md`](OGPRJECT/README.md) para correrlo desde MATLAB.

## Roadmap

- [ ] Bloom postprocessing para el marcador final
- [ ] Generación procedural de máscaras a partir del nombre del exoplaneta
- [ ] WebGPU compute shader para distancia (cuando esté listo)
- [ ] Histórico de cálculos en el panel
- [ ] Comparar Punto Nemo en distintos planetas lado a lado

## Licencia

Código: MIT (ver `LICENSE` en `OGPRJECT/`).
Datos planetarios: solarsystemscope.com (CC-BY 4.0), NASA (dominio público),
NASA Exoplanet Archive (dominio público, citar IPAC/Caltech).

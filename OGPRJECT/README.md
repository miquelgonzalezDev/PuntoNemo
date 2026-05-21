# PuntoNemo

Cálculo del **Punto Nemo** (polo oceánico de inaccesibilidad) sobre la Tierra
o sobre cualquier otro planeta dado un radio y unas costas.

> El Punto Nemo es el lugar de la superficie de un planeta más alejado de
> cualquier masa de tierra. En la Tierra está en el Pacífico Sur, a unos
> **2 688 km** de la costa más cercana, en torno a **48°52.6′ S, 123°23.6′ W**.

## Idea

Buscar el **círculo vacío máximo** sobre una esfera: el centro de ese círculo
es el Punto Nemo y su radio es la distancia a la costa más cercana.

Inicialmente se barajó usar un modelo de ML, pero el problema es una
optimización geométrica determinista con solución exacta. Maximizar la
distancia a la línea de costa sobre la esfera es más rápido, más preciso, no
necesita entrenamiento y generaliza a cualquier planeta sin cambios.

## Algoritmo

Estrategia **coarse-to-fine** sobre la esfera:

1. **Cargar costas** como vectores `lat / lon` y convertirlas a vectores
   unitarios 3D. Las distancias great-circle se calculan como `acos` de un
   producto punto — completamente vectorizado. La primera carga del JSON
   se cachea en `data/cached_coast.mat` (las siguientes ejecuciones son
   instantáneas).
2. **Fase gruesa**: barrido de toda la esfera con un grid (por defecto 2°),
   descartando los puntos sobre tierra. Si está disponible Image Processing
   Toolbox, las costas se rasterizan a un bitmap 1440×720 con `poly2mask`
   y el filtro mar/tierra es lookup O(1) (≈ 100× más rápido que `inpolygon`
   en datasets con cientos de miles de vértices).
3. Para cada punto oceánico se calcula la distancia angular mínima a la
   costa (matriz N×M de productos punto en chunks).
4. Se toman los **K mejores candidatos** (uno por cuenca oceánica).
5. **Refinamiento local con nearVec adaptativo**: para cada candidato se
   conservan los ~2000 puntos de costa más cercanos a la posición actual.
   Cuando el refinamiento mueve el óptimo, se recalcula el nearVec.
   Iteraciones sucesivas reducen la ventana a 1/5 cada vez (precisión
   sub-kilométrica con 4–5 niveles).
6. **Verificación final**: la distancia del óptimo se recalcula contra el
   coastVec completo (no contra nearVec) para garantizar exactitud.
7. Se devuelve el candidato global óptimo.

## Datos de costa

El proyecto **no depende de Mapping Toolbox**. Las costas se cargan de
`data/ne_*_land.json` (datasets [Natural Earth](https://www.naturalearthdata.com/)
en formato GeoJSON), parseados con `jsondecode` de MATLAB base.

| Archivo | Tamaño | Detalle | Notas |
|---|---|---|---|
| `ne_10m_land.json`           | 18 MB  | Máximo (1:10 000 000)    | Incluye islas pequeñas (Ducie, Pitcairn, etc.) |
| `ne_50m_land.json`           | 2.7 MB | Medio (1:50 000 000)    | Incluye Easter Island pero no Ducie |
| `ne_10m_minor_islands.json`  | 2 MB   | Complementario de islas pequeñas | Se concatena al primer dataset si está |
| `ne_110m_land.json`          | 232 KB | Bajo (1:110 000 000)    | Sólo continentes y mayores islas |

`PuntoNemo` prueba en orden 10m → 50m → 110m y se queda con el primero que
encuentre. Para conseguir el Punto Nemo real (≈ 2688 km), hace falta al
menos 10m porque Ducie Island (el límite oriental) no aparece en 50m.

Si tienes Mapping Toolbox instalado, también se usan automáticamente
`coastlines.mat` o `landareas.shp` (precedencia: toolbox → Natural Earth).

## Ficheros

| Fichero | Descripción |
|---|---|
| [`PuntoNemo.m`](PuntoNemo.m) | **Función principal**. Calcula el Punto Nemo para cualquier planeta. |
| [`demoTierra.m`](demoTierra.m) | Ejecuta `PuntoNemo` sobre la Tierra y compara con la referencia conocida. |
| [`demoPlanetaPersonalizado.m`](demoPlanetaPersonalizado.m) | Ejemplo con un planeta sintético (radio + costas inventadas). |
| [`Pnemo.m`](Pnemo.m) | Atajo: corre el cálculo de la Tierra con parámetros por defecto. |
| [`TestMar.m`](TestMar.m) | Test visual de `landmask` (requiere Mapping Toolbox). |
| [`CrearMapa.m`](CrearMapa.m) | Utilidad para dibujar el mapa mundial (requiere Mapping Toolbox). |
| [`landmask.m`](landmask.m) | Helper de terceros (Chad A. Greene) — sólo lo usa `TestMar.m`. |
| [`data/`](data/) | Archivos GeoJSON de Natural Earth (descarga automática descrita arriba). |

## Uso rápido

```matlab
% --- Tierra (por defecto)
[lat, lon, d] = PuntoNemo();
%   lat ≈ -48.88,  lon ≈ -123.39,  d ≈ 2688 km

% --- Planeta arbitrario
coast.lat = [...];   % vector de latitudes de costa (NaN separa polígonos)
coast.lon = [...];   % vector de longitudes de costa
[lat, lon, d] = PuntoNemo('PlanetRadius', 3389.5, ...   % km (Marte)
                          'Coastlines',   coast);
```

### Parámetros opcionales

| Nombre | Defecto | Descripción |
|---|---|---|
| `PlanetRadius`   | `6371`  | Radio del planeta en km. |
| `Coastlines`     | Tierra  | struct con `.lat` y `.lon` (vectores, NaN como separador). |
| `GridResolution` | `2`     | Paso del grid grueso en grados. |
| `NumCandidates`  | `25`    | Nº de candidatos refinados localmente. |
| `RefineSteps`    | `4`     | Niveles de refinamiento local. |
| `Verbose`        | `true`  | Imprime progreso. |
| `Plot`           | `true`  | Muestra el mapa resultante. |

## Requisitos

- **MATLAB R2018b o superior** (para `jsondecode`, sintaxis moderna).
- **Sin toolboxes obligatorios**. El algoritmo y la visualización básica
  funcionan con MATLAB base. Si tienes Mapping Toolbox, la visualización
  usa `geoplot` (mapa con basemap); si no, usa `plot` en proyección
  equirectangular simple.

## Descargar los datos de Natural Earth

Si la carpeta `data/` no existe, descárgala con:

```bash
mkdir -p data
curl -L -o data/ne_10m_land.json          https://raw.githubusercontent.com/martynafford/natural-earth-geojson/master/10m/physical/ne_10m_land.json
curl -L -o data/ne_10m_minor_islands.json https://raw.githubusercontent.com/martynafford/natural-earth-geojson/master/10m/physical/ne_10m_minor_islands.json
curl -L -o data/ne_50m_land.json          https://raw.githubusercontent.com/martynafford/natural-earth-geojson/master/50m/physical/ne_50m_land.json
curl -L -o data/ne_110m_land.json         https://raw.githubusercontent.com/martynafford/natural-earth-geojson/master/110m/physical/ne_110m_land.json
```

## Validación

Sobre la Tierra con dataset 10m + islas menores, el resultado queda a pocos
km del valor publicado (48.876°S, 123.393°W, 2688 km). Ver
[`demoTierra.m`](demoTierra.m).

## Licencia

MIT — ver [LICENSE](LICENSE). Los datos de Natural Earth son de dominio
público.

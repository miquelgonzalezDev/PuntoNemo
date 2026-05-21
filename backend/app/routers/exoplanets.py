"""Búsqueda en vivo del NASA Exoplanet Archive vía TAP sync.

Para evitar latencia y CORS desde el browser, hacemos el proxy desde FastAPI.
TAP endpoint: https://exoplanetarchive.ipac.caltech.edu/TAP/sync
"""
from __future__ import annotations

import httpx
from fastapi import APIRouter, HTTPException, Query

router = APIRouter(prefix="/api/exoplanets", tags=["exoplanets"])

NASA_TAP = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync"

# Campos que pedimos. Más en https://exoplanetarchive.ipac.caltech.edu/docs/API_PS_columns.html
DEFAULT_COLS = (
    "pl_name, hostname, pl_rade, pl_bmasse, pl_eqt, "
    "st_teff, st_rad, sy_dist, discoverymethod, disc_year"
)


@router.get("/search")
async def search_exoplanets(
    q: str = Query("", description="Sub-cadena por nombre del planeta o estrella"),
    limit: int = Query(20, ge=1, le=100, description="Máximo de resultados"),
) -> dict:
    """Busca exoplanetas confirmados cuyo nombre contiene `q`."""
    # pscomppars = composite parameters table (1 fila por planeta).
    # Aquí NO hay 'default_flag' (eso vive en la tabla `ps`). Filtramos
    # solo por subcadena del nombre / estrella.
    q_safe = q.replace("'", "''")
    if q_safe:
        where_sql = (
            f"LOWER(pl_name) LIKE LOWER('%{q_safe}%') "
            f"OR LOWER(hostname) LIKE LOWER('%{q_safe}%')"
        )
        adql = (
            f"SELECT TOP {limit} {DEFAULT_COLS} "
            f"FROM pscomppars "
            f"WHERE {where_sql} "
            f"ORDER BY disc_year DESC"
        )
    else:
        # Sin query: devolvemos los descubrimientos más recientes
        adql = (
            f"SELECT TOP {limit} {DEFAULT_COLS} "
            f"FROM pscomppars "
            f"ORDER BY disc_year DESC, pl_name"
        )
    params = {"query": adql, "format": "json"}

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            r = await client.get(NASA_TAP, params=params)
            r.raise_for_status()
            data = r.json()
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"NASA TAP error: {exc}") from exc

    # Normalizamos campos a algo más amigable para el front
    results = []
    for row in data:
        # pl_rade está en radios terrestres; calculamos el km equivalente
        r_earth = row.get("pl_rade")
        radius_km = r_earth * 6371 if r_earth else None
        results.append(
            {
                "id": row.get("pl_name"),
                "name": row.get("pl_name"),
                "host": row.get("hostname"),
                "radiusEarth": r_earth,
                "radiusKm": radius_km,
                "massEarth": row.get("pl_bmasse"),
                "eqTempK": row.get("pl_eqt"),
                "starTempK": row.get("st_teff"),
                "starRadiusSun": row.get("st_rad"),
                "distancePc": row.get("sy_dist"),
                "discoveryMethod": row.get("discoverymethod"),
                "discoveryYear": row.get("disc_year"),
            }
        )

    return {"query": q, "count": len(results), "results": results}

"""Live NASA Exoplanet Archive search proxy via TAP sync."""
from __future__ import annotations

import logging
import re

import httpx
from fastapi import APIRouter, HTTPException, Query, Response

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/exoplanets", tags=["exoplanets"])

NASA_TAP = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync"

DEFAULT_COLS = (
    "pl_name, hostname, pl_rade, pl_bmasse, pl_eqt, "
    "st_teff, st_rad, sy_dist, discoverymethod, disc_year"
)

_ALLOWED_QUERY_RE = re.compile(r"[^A-Za-z0-9 .+\-/]")


@router.get("/search")
async def search_exoplanets(
    response: Response,
    q: str = Query("", max_length=100, description="Substring of planet or host star name"),
    limit: int = Query(20, ge=1, le=100, description="Maximum results"),
) -> dict:
    """Search confirmed exoplanets whose name or host matches `q`."""
    clean_q = _ALLOWED_QUERY_RE.sub("", q).strip()
    q_safe = clean_q.replace("'", "''")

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
        adql = (
            f"SELECT TOP {limit} {DEFAULT_COLS} "
            f"FROM pscomppars "
            f"ORDER BY disc_year DESC, pl_name"
        )
    params = {"query": adql, "format": "json"}

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            r = await client.get(
                NASA_TAP,
                params=params,
                headers={"user-agent": "finding-nemo/2.0 (FastAPI)"},
            )
            r.raise_for_status()
            data = r.json()
    except httpx.TimeoutException as exc:
        logger.warning("NASA TAP timeout: %s", exc)
        raise HTTPException(
            status_code=504,
            detail="Upstream timeout",
            headers={"Cache-Control": "no-store"},
        ) from exc
    except httpx.HTTPError as exc:
        logger.warning("NASA TAP error: %s", exc)
        raise HTTPException(
            status_code=502,
            detail="Upstream error",
            headers={"Cache-Control": "no-store"},
        ) from exc

    results = []
    for row in data:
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

    response.headers["Cache-Control"] = "public, max-age=60"
    return {"query": clean_q, "count": len(results), "results": results}

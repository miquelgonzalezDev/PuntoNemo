"""Endpoint que sirve el catálogo de planetas locales."""
from __future__ import annotations

import json
from pathlib import Path

from fastapi import APIRouter, HTTPException

router = APIRouter(prefix="/api/planets", tags=["planets"])

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
PLANETS_FILE = DATA_DIR / "planets.json"


def _load_planets() -> list[dict]:
    with PLANETS_FILE.open(encoding="utf-8") as fh:
        return json.load(fh)["planets"]


@router.get("")
def list_planets() -> dict:
    """Devuelve el catálogo de planetas con textura, máscara y radio."""
    return {"planets": _load_planets()}


@router.get("/{planet_id}")
def get_planet(planet_id: str) -> dict:
    """Detalle de un planeta concreto."""
    for p in _load_planets():
        if p["id"] == planet_id:
            return p
    raise HTTPException(status_code=404, detail=f"Planet '{planet_id}' not found")

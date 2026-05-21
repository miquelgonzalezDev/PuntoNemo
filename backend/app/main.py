"""FastAPI app principal para Where-is-Nemo.

Endpoints:
    GET  /api/planets                  → catálogo de planetas del sistema solar
    GET  /api/planets/{id}             → detalle de un planeta
    GET  /api/exoplanets/search?q=X    → búsqueda en NASA Exoplanet Archive
    GET  /healthz                      → liveness probe

CORS abierto a localhost en desarrollo.
"""
from __future__ import annotations

import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.routers import exoplanets, planets

app = FastAPI(
    title="Where-is-Nemo API",
    version="0.1.0",
    description="Backend para la app interactiva del Punto Nemo planetario.",
)

# CORS: en desarrollo Vite corre en :5173. En docker compose lo expones donde toque.
_origins = os.environ.get("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in _origins.split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(planets.router)
app.include_router(exoplanets.router)


@app.get("/healthz")
def healthz() -> dict:
    return {"status": "ok"}


@app.get("/")
def root() -> dict:
    return {
        "name": "Where-is-Nemo API",
        "docs": "/docs",
        "endpoints": [
            "/api/planets",
            "/api/planets/{id}",
            "/api/exoplanets/search?q=...",
        ],
    }

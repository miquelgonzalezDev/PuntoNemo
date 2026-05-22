"""FastAPI app — Where-is-Nemo.

In **single-service mode** (Docker / Render) this same FastAPI process
also serves the built Vite SPA from /app/static. Routing order:

    /healthz, /api/*   → handled by routers
    /                  → static index.html
    /assets/*, ...     → static files
    /any/other/path    → falls back to index.html so SPA deep links work

In **dev** mode the static dir doesn't exist (Vite serves the frontend
on :5173 with its own dev server), and FastAPI only exposes the API.
"""
from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from app.routers import exoplanets, planets

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"

app = FastAPI(
    title="Where-is-Nemo API",
    version="0.2.0",
    description="API + bundled SPA for the planetary Nemo Point app.",
)

# CORS — in single-service mode the frontend is same-origin, so this is
# mostly defensive. We still honour CORS_ORIGINS for dev.
_origins = os.environ.get(
    "CORS_ORIGINS",
    "http://localhost:5173,http://127.0.0.1:5173",
)
allow_list = [o.strip() for o in _origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allow_list if allow_list != ["*"] else ["*"],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

# API routers FIRST so they win over the SPA catch-all below
app.include_router(planets.router)
app.include_router(exoplanets.router)


@app.get("/healthz", include_in_schema=False)
def healthz() -> dict:
    return {"status": "ok"}


# -----------------------------------------------------------------
# SPA: serve the built Vite bundle if it's bundled into the image.
# In dev (no /static folder) we fall back to a tiny JSON index.
# -----------------------------------------------------------------
if STATIC_DIR.is_dir():
    INDEX = STATIC_DIR / "index.html"

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa(full_path: str = ""):
        # Don't shadow API routes (routers handle them first, but be defensive)
        if full_path.startswith("api/") or full_path.startswith("healthz"):
            raise HTTPException(status_code=404)
        candidate = STATIC_DIR / full_path if full_path else INDEX
        # Block path traversal: candidate must stay inside STATIC_DIR
        try:
            candidate = candidate.resolve()
            candidate.relative_to(STATIC_DIR.resolve())
        except (ValueError, OSError):
            return FileResponse(INDEX)
        if candidate.is_file():
            return FileResponse(candidate)
        # SPA fallback — any unknown route hands off to index.html
        return FileResponse(INDEX)

else:
    @app.get("/")
    def root() -> dict:
        return {
            "name": "Where-is-Nemo API",
            "mode": "api-only (no static bundle)",
            "docs": "/docs",
            "endpoints": [
                "/api/planets",
                "/api/planets/{id}",
                "/api/exoplanets/search?q=...",
            ],
        }

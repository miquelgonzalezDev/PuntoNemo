"""FastAPI app — Finding Nemo (optional local dev / Docker server)."""
from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from app.routers import exoplanets, planets

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
IS_PROD_BUNDLE = STATIC_DIR.is_dir()

SECURITY_HEADERS = {
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": (
        "accelerometer=(), camera=(), geolocation=(), gyroscope=(), "
        "magnetometer=(), microphone=(), payment=(), usb=()"
    ),
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "font-src 'self'; img-src 'self' data: blob:; worker-src 'self' blob:; "
        "connect-src 'self'; object-src 'none'; base-uri 'self'; "
        "frame-src 'none'; frame-ancestors 'none'; form-action 'self'; "
        "upgrade-insecure-requests"
    ),
}

app = FastAPI(
    title="Finding Nemo API",
    version="2.0.0",
    description="API + bundled SPA for the planetary Nemo Point app.",
    docs_url=None if IS_PROD_BUNDLE else "/docs",
    redoc_url=None if IS_PROD_BUNDLE else "/redoc",
    openapi_url=None if IS_PROD_BUNDLE else "/openapi.json",
)

_origins = os.environ.get(
    "CORS_ORIGINS",
    "http://localhost:5173,http://127.0.0.1:5173",
)
allow_list = [o.strip() for o in _origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allow_list if allow_list != ["*"] else ["*"],
    allow_methods=["GET", "OPTIONS"],
    allow_headers=["Accept", "Content-Type"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    for k, v in SECURITY_HEADERS.items():
        response.headers.setdefault(k, v)
    return response


app.include_router(planets.router)
app.include_router(exoplanets.router)


@app.get("/healthz", include_in_schema=False)
def healthz() -> dict:
    return {"status": "ok"}


if IS_PROD_BUNDLE:
    INDEX = STATIC_DIR / "index.html"

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa(full_path: str = ""):
        if full_path.startswith("api/") or full_path.startswith("healthz"):
            raise HTTPException(status_code=404)
        candidate = STATIC_DIR / full_path if full_path else INDEX
        try:
            candidate = candidate.resolve()
            candidate.relative_to(STATIC_DIR.resolve())
        except (ValueError, OSError):
            return FileResponse(INDEX)
        if candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(INDEX)

else:
    @app.get("/")
    def root() -> dict:
        return {
            "name": "Finding Nemo API",
            "mode": "api-only (no static bundle)",
            "docs": "/docs",
            "endpoints": [
                "/api/planets",
                "/api/planets/{id}",
                "/api/exoplanets/search?q=...",
            ],
        }

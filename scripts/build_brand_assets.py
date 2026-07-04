"""Genera los assets de marca: imagen social (OG) + iconos PWA.

Salidas:
  frontend/public/og.png                      1200×630 (Open Graph / Twitter)
  frontend/public/icons/icon-192.png          PWA icon
  frontend/public/icons/icon-512.png          PWA icon
  frontend/public/icons/icon-maskable-512.png PWA icon (safe zone)

La imagen OG recorta la textura real de la Tierra alrededor del Punto
Nemo (49°S 123°W, Pacífico Sur) como "planeta", le superpone el círculo
vacío teal y el marcador, y compone el título a la izquierda.
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
PUB  = ROOT / 'frontend' / 'public'
ICONS_DIR = PUB / 'icons'
EARTH_TEX = PUB / 'textures' / 'earth.jpg'

BG     = (5, 5, 7)
FG     = (244, 241, 234)
MUTE   = (244, 241, 234, 120)
ACCENT = (255, 93, 63)
TEAL   = (0, 255, 213)

RNG = np.random.default_rng(42)


def find_font(candidates: list[str], size: int) -> ImageFont.FreeTypeFont:
    for name in candidates:
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size)


SERIF_BOLD = ['georgiab.ttf', 'georgia.ttf', 'times.ttf', 'DejaVuSerif-Bold.ttf']
MONO       = ['consola.ttf', 'consolas.ttf', 'DejaVuSansMono.ttf', 'cour.ttf']


def draw_stars(draw: ImageDraw.ImageDraw, w: int, h: int, n: int = 160) -> None:
    for _ in range(n):
        x = RNG.uniform(0, w)
        y = RNG.uniform(0, h)
        r = RNG.uniform(0.4, 1.3)
        alpha = int(RNG.uniform(60, 200))
        draw.ellipse([x - r, y - r, x + r, y + r], fill=(255, 255, 255, alpha))


# Recorte del disco: centrado un poco al noreste del Punto Nemo para que
# la costa de Sudamérica y la Antártida entren en el encuadre y el disco
# no sea un círculo azul plano. ±40° de "ventana" equirectangular.
DISC_CENTER_LAT = -42.0
DISC_CENTER_LON = -103.0
DISC_HALF_DEG   = 41.0
NEMO_LAT, NEMO_LON = -48.88, -123.39


def planet_disc(size: int) -> Image.Image:
    """Disco circular recortado de earth.jpg alrededor del Pacífico Sur."""
    earth = Image.open(EARTH_TEX).convert('RGB')
    ew, eh = earth.size
    cx = int((DISC_CENTER_LON + 180) / 360 * ew)
    cy = int((90 - DISC_CENTER_LAT) / 180 * eh)
    half = int(eh * DISC_HALF_DEG / 180)
    box = (max(0, cx - half), max(0, cy - half),
           min(ew, cx + half), min(eh, cy + half))
    crop = earth.crop(box).resize((size, size), Image.LANCZOS)

    # Máscara circular con antialias
    mask = Image.new('L', (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, size * 4 - 1, size * 4 - 1], fill=255)
    mask = mask.resize((size, size), Image.LANCZOS)

    # Limb darkening: gradiente radial que oscurece el borde del disco
    yy, xx = np.mgrid[0:size, 0:size]
    rr = np.hypot(xx - size / 2, yy - size / 2) / (size / 2)
    dark = np.clip(1.0 - 0.55 * np.clip(rr - 0.55, 0, 1) ** 1.6, 0, 1)
    arr = np.asarray(crop).astype(np.float64) * dark[..., None]
    disc = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    disc.putalpha(mask)
    return disc


def build_og() -> None:
    W, H = 1200, 630
    img = Image.new('RGBA', (W, H), BG + (255,))
    draw = ImageDraw.Draw(img, 'RGBA')

    draw_stars(draw, W, H)

    # --- Planeta a la derecha ---
    size = 470
    px, py = W - size - 70, (H - size) // 2
    disc = planet_disc(size)

    # Glow suave detrás del planeta
    glow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    pad = 26
    gd.ellipse([px - pad, py - pad, px + size + pad, py + size + pad],
               fill=(94, 236, 255, 38))
    glow = glow.filter(ImageFilter.GaussianBlur(38))
    img.alpha_composite(glow)
    img.alpha_composite(disc, (px, py))

    # --- Círculo vacío + marcador sobre el planeta ---
    # Posición geo-real del Punto Nemo dentro del recorte del disco.
    rel_x = 0.5 + (NEMO_LON - DISC_CENTER_LON) / (2 * DISC_HALF_DEG)
    rel_y = 0.5 + (DISC_CENTER_LAT - NEMO_LAT) / (2 * DISC_HALF_DEG)
    ccx, ccy = px + size * rel_x, py + size * rel_y
    cr = size * 0.26
    ring = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    rd = ImageDraw.Draw(ring)
    rd.ellipse([ccx - cr, ccy - cr * 0.62, ccx + cr, ccy + cr * 0.62],
               outline=TEAL + (220,), width=4)
    img.alpha_composite(ring)

    dot_glow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    dg = ImageDraw.Draw(dot_glow)
    dg.ellipse([ccx - 22, ccy - 22, ccx + 22, ccy + 22], fill=TEAL + (110,))
    dot_glow = dot_glow.filter(ImageFilter.GaussianBlur(10))
    img.alpha_composite(dot_glow)
    draw.ellipse([ccx - 8, ccy - 8, ccx + 8, ccy + 8], fill=TEAL + (255,))

    # --- Texto a la izquierda ---
    tx = 78
    tag_font   = find_font(MONO, 21)
    title_font = find_font(SERIF_BOLD, 92)
    sub_font   = find_font(MONO, 25)
    url_font   = find_font(MONO, 24)

    draw.text((tx, 150), 'PLANETARY POLE OF INACCESSIBILITY',
              font=tag_font, fill=MUTE)
    draw.text((tx, 195), 'Finding', font=title_font, fill=FG)
    draw.text((tx, 295), 'Nemo', font=title_font, fill=FG)
    draw.text((tx, 425),
              'The most remote point of 14 worlds,\ncomputed live in your browser.',
              font=sub_font, fill=(244, 241, 234, 190), spacing=10)
    draw.ellipse([tx, 533, tx + 14, 547], fill=ACCENT + (255,))
    draw.text((tx + 26, 528), 'findingnemo.vercel.app',
              font=url_font, fill=ACCENT + (255,))

    out = PUB / 'og.png'
    img.convert('RGB').save(out, optimize=True)
    print(f'✔ OG image → {out.relative_to(ROOT)}  (1200×630)')


def build_icon(size: int, maskable: bool = False) -> Image.Image:
    """Icono: planeta naranja (favicon) + marcador teal, fondo oscuro."""
    s4 = size * 4                     # supersample ×4 para bordes limpios
    img = Image.new('RGBA', (s4, s4), BG + (255,))
    draw = ImageDraw.Draw(img, 'RGBA')

    # Zona segura maskable: el contenido debe caber en el 80% central
    scale = 0.62 if maskable else 0.78
    pr = s4 * scale / 2
    cx = cy = s4 / 2

    # Planeta
    draw.ellipse([cx - pr, cy - pr, cx + pr, cy + pr], fill=ACCENT + (255,))
    # Sombra creciente (terminador) para darle volumen
    shade = Image.new('RGBA', (s4, s4), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shade)
    sd.ellipse([cx - pr * 0.55, cy - pr, cx + pr * 1.45, cy + pr],
               fill=(5, 5, 7, 70))
    shade = shade.filter(ImageFilter.GaussianBlur(s4 // 28))
    # Recorta la sombra al disco del planeta
    disc_mask = Image.new('L', (s4, s4), 0)
    ImageDraw.Draw(disc_mask).ellipse([cx - pr, cy - pr, cx + pr, cy + pr], fill=255)
    shade.putalpha(Image.composite(shade.getchannel('A'), Image.new('L', (s4, s4), 0), disc_mask))
    img.alpha_composite(shade)

    # Marcador Nemo: punto teal con halo, descentrado abajo-izquierda
    mx, my = cx - pr * 0.30, cy + pr * 0.22
    mr = pr * 0.16
    halo = Image.new('RGBA', (s4, s4), (0, 0, 0, 0))
    hd = ImageDraw.Draw(halo)
    hd.ellipse([mx - mr * 2.4, my - mr * 2.4, mx + mr * 2.4, my + mr * 2.4],
               fill=TEAL + (120,))
    halo = halo.filter(ImageFilter.GaussianBlur(s4 // 40))
    img.alpha_composite(halo)
    draw.ellipse([mx - mr, my - mr, mx + mr, my + mr], fill=TEAL + (255,))

    return img.resize((size, size), Image.LANCZOS)


def build_icons() -> None:
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    build_icon(192).convert('RGB').save(ICONS_DIR / 'icon-192.png', optimize=True)
    build_icon(512).convert('RGB').save(ICONS_DIR / 'icon-512.png', optimize=True)
    build_icon(512, maskable=True).convert('RGB').save(
        ICONS_DIR / 'icon-maskable-512.png', optimize=True)
    print(f'✔ PWA icons → {ICONS_DIR.relative_to(ROOT)}/ (192, 512, maskable)')


if __name__ == '__main__':
    build_og()
    build_icons()

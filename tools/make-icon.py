#!/usr/bin/env python3
"""Generate Heli Tach app icon: stylized Robinson dual tach (E / R),
needles married in the green zone (~101.5% RPM). 1024x1024 PNG.
Drawn at 4x and downsampled for antialiasing. Reproducible, no AI image.
"""
import math
from PIL import Image, ImageDraw, ImageFont

S = 4  # supersample
W = 1024 * S
img = Image.new("RGB", (W, W), (10, 10, 12))
d = ImageDraw.Draw(img)

FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
def font(px): return ImageFont.truetype(FONT, px * S)

WHITE = (245, 245, 245)
GREY = (150, 150, 155)
GREEN = (46, 204, 113)
RED = (220, 53, 47)
YELLOW = (241, 196, 15)

def X(x): return x * S
def Y(y): return y * S

# bezel
d.rounded_rectangle([X(28), X(28), X(996), X(996)], radius=X(90),
                    outline=(52, 52, 58), width=6 * S)
for cx, cy in [(92, 92), (932, 92), (92, 932), (932, 932)]:
    d.ellipse([X(cx - 17), Y(cy - 17), X(cx + 17), Y(cy + 17)],
              fill=(38, 38, 42), outline=(80, 80, 86), width=3 * S)
    d.line([X(cx - 10), Y(cy), X(cx + 10), Y(cy)], fill=(110, 110, 116), width=4 * S)

# scale geometry: percent 50 (bottom) .. 110 (top)
TOP, BOT = 252, 752
def y_of(pct): return BOT - (pct - 50) * (BOT - TOP) / 60.0
def curve(pct):  # outward bow of each arc scale
    t = (pct - 50) / 60.0
    return math.sin(t * math.pi) * 34
LX, RX = 408, 616  # scale x at ends (bow pushes outward)
def lx(pct): return LX - curve(pct)
def rx(pct): return RX + curve(pct)

# center zone diamond bands between the scales
def band(p_hi, p_lo, color):
    pts = []
    steps = 24
    for i in range(steps + 1):
        p = p_lo + (p_hi - p_lo) * i / steps
        pts.append((X(lx(p) + 46), Y(y_of(p))))
    for i in range(steps, -1, -1):
        p = p_lo + (p_hi - p_lo) * i / steps
        pts.append((X(rx(p) - 46), Y(y_of(p))))
    d.polygon(pts, fill=color)

band(110, 104, RED)          # above green (stylized, widened for icon legibility)
band(104, 99, GREEN)         # green zone (needles married at 101.5%)
band(99, 90, (196, 178, 62))      # yellow-green
band(90, 62, (150, 138, 58))      # yellow
band(62, 50, (110, 104, 52))

# scale arcs
for side in ("L", "R"):
    pts = []
    for i in range(121):
        p = 50 + 60 * i / 120
        x = lx(p) if side == "L" else rx(p)
        pts.append((X(x), Y(y_of(p))))
    d.line(pts, fill=WHITE, width=7 * S)

# ticks + labels every 10, minor ticks every 2
for pct in range(50, 111, 2):
    major = pct % 10 == 0
    ln = 34 if major else 18
    wdt = 7 if major else 4
    y = y_of(pct)
    d.line([X(lx(pct) - ln), Y(y), X(lx(pct)), Y(y)], fill=WHITE, width=wdt * S)
    d.line([X(rx(pct)), Y(y), X(rx(pct) + ln), Y(y)], fill=WHITE, width=wdt * S)
    if major:
        label = str(pct)
        f = font(52)
        tw = d.textlength(label, font=f)
        d.text((X(lx(pct) - ln - 14) - tw, Y(y) - 34 * S), label, font=f, fill=WHITE)
        d.text((X(rx(pct) + ln + 14), Y(y) - 34 * S), label, font=f, fill=WHITE)

# E / R headers
f = font(96)
for label, cx in [("E", 330), ("R", 694)]:
    tw = d.textlength(label, font=f)
    d.text((X(cx) - tw / 2, Y(96)), label, font=f, fill=WHITE)

# needles: married at 101.5%, tips meeting in the green zone
ny = y_of(101.5)
# left needle (engine), from left edge to center
d.polygon([(X(338), Y(ny - 11)), (X(498), Y(ny - 5)),
           (X(512), Y(ny)), (X(498), Y(ny + 5)), (X(338), Y(ny + 11))], fill=WHITE)
# right needle (rotor), from right edge to center
d.polygon([(X(686), Y(ny - 11)), (X(526), Y(ny - 5)),
           (X(512), Y(ny)), (X(526), Y(ny + 5)), (X(686), Y(ny + 11))], fill=WHITE)
d.ellipse([X(512 - 17), Y(ny - 17), X(512 + 17), Y(ny + 17)],
          fill=(20, 20, 22), outline=WHITE, width=5 * S)

# % RPM footer
f = font(72)
label = "% RPM"
tw = d.textlength(label, font=f)
d.text((X(512) - tw / 2, Y(812)), label, font=f, fill=WHITE)

img = img.resize((1024, 1024), Image.LANCZOS)
import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
img.save(os.path.join(ROOT, "app/assets/icon.png"))
# small preview to check legibility at home-screen size
img.resize((180, 180), Image.LANCZOS).save(
    os.path.join(ROOT, "app/assets/icon-preview-180.png"))
print("icon written")

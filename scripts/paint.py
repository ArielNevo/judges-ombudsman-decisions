"""Stroke-based painting of the Ministry of Justice photos (no AI model).

Each picture is repainted from scratch with thousands of brush strokes, coarse to fine
(after Hertzmann's painterly rendering): stroke colour from a blurred, warm-graded reference,
direction along the image's edges, and fine strokes only where the canvas still differs from the
reference. The result is a loose painting in the site's warm palette rather than a filtered photo.

Usage: paint.py <in> <out.webp> [crop_bottom_px] [seed]
"""
import math
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

PAPER = np.array([246, 243, 236], dtype=np.float64)
# warm hi-tech gradient used for grading: navy -> plum -> copper -> amber -> cream
STOPS = [(0.0, (16, 22, 58)), (0.28, (88, 52, 92)), (0.52, (197, 119, 63)), (0.74, (242, 166, 90)), (1.0, (250, 238, 214))]


def grade(a):
    lum = (a @ np.array([0.299, 0.587, 0.114])) / 255.0
    out = np.zeros_like(a)
    for (p0, c0), (p1, c1) in zip(STOPS, STOPS[1:]):
        m = (lum >= p0) & (lum <= p1)
        t = ((lum[m] - p0) / (p1 - p0))[:, None]
        out[m] = np.array(c0) * (1 - t) + np.array(c1) * t
    # keep part of the original hue so sky stays blue and trees green, but warmer
    a2 = 0.66 * a + 0.34 * out
    g = a2.mean(-1, keepdims=True)
    return g + (a2 - g) * 1.35                    # livelier colour


def stroke_poly(cx, cy, ang, length, width, wobble, rng):
    """a slightly curved, tapered brush stroke as a polygon"""
    pts_l, pts_r = [], []
    n = 7
    bend = rng.uniform(-wobble, wobble)
    for i in range(n + 1):
        t = i / n - 0.5
        taper = math.sin(math.pi * (i / n)) ** 0.6
        off = bend * (t * t * 4 - 1) * length * 0.15
        x = cx + math.cos(ang) * t * length - math.sin(ang) * off
        y = cy + math.sin(ang) * t * length + math.cos(ang) * off
        w = width / 2 * (0.35 + 0.65 * taper)
        pts_l.append((x - math.sin(ang) * w, y + math.cos(ang) * w))
        pts_r.append((x + math.sin(ang) * w, y - math.cos(ang) * w))
    return pts_l + pts_r[::-1]


def paint(src, dst, crop_bottom=0, seed=7):
    rng = np.random.default_rng(seed)
    im = Image.open(src).convert("RGB")
    if crop_bottom:
        im = im.crop((0, 0, im.width, im.height - crop_bottom))
    s = 1500 / max(im.size)
    im = im.resize((int(im.width * s), int(im.height * s)), Image.LANCZOS)
    W, H = im.size
    ref_full = grade(np.asarray(im).astype(np.float64))
    gray = np.asarray(im.convert("L").filter(ImageFilter.GaussianBlur(3))).astype(np.float64)
    gy, gx = np.gradient(gray)

    canvas = Image.new("RGB", (W, H), tuple(int(v) for v in PAPER))
    for size, alpha, thresh in ((60, 240, None), (30, 230, 20), (14, 220, 15), (6, 205, 13)):
        ref = Image.fromarray(np.clip(ref_full, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(size / 3))
        R = np.asarray(ref).astype(np.float64)
        cur = np.asarray(canvas).astype(np.float64)
        err = np.abs(cur - R).sum(2) / 3
        layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        dr = ImageDraw.Draw(layer)
        step = max(3, int(size * 0.55))
        pts = [(x, y) for y in range(0, H, step) for x in range(0, W, step)]
        rng.shuffle(pts)
        for x, y in pts:
            x = min(W - 1, int(x + rng.uniform(0, step)))
            y = min(H - 1, int(y + rng.uniform(0, step)))
            if thresh is not None:
                y0, y1, x0, x1 = max(0, y - step), min(H, y + step), max(0, x - step), min(W, x + step)
                if err[y0:y1, x0:x1].mean() < thresh:
                    continue
            g = math.hypot(gx[y, x], gy[y, x])
            ang = math.atan2(gy[y, x], gx[y, x]) + math.pi / 2 if g > 1.2 else rng.uniform(0, math.pi)
            ang += rng.normal(0, 0.18)
            col = R[y, x] + rng.normal(0, 7, 3)                      # painterly colour jitter
            col = np.clip(col, 0, 255).astype(int)
            length = size * rng.uniform(2.4, 3.8)
            width = size * rng.uniform(0.38, 0.6)
            dr.polygon(stroke_poly(x, y, ang, length, width, 0.6, rng), fill=(*col, alpha))
        canvas = Image.alpha_composite(canvas.convert("RGBA"), layer).convert("RGB")

    a = np.asarray(canvas).astype(np.float64)
    # canvas weave + grain
    yy, xx = np.mgrid[0:H, 0:W]
    weave = (np.sin(xx * 0.9) + np.sin(yy * 0.9)) * 1.1
    grain = rng.normal(0, 2.5, (H, W))
    a += (weave + grain)[..., None]
    Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).save(dst, quality=86)


if __name__ == "__main__":
    paint(sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 0, int(sys.argv[4]) if len(sys.argv) > 4 else 7)

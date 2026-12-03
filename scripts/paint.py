"""Turn the building photos into painterly illustrations (no AI model): Kuwahara oil-paint filter,
soft ink edges, warm grading and a paper texture. Usage: paint.py <in.png> <out.webp> [crop_bottom_px]"""
import sys
import numpy as np
from PIL import Image, ImageFilter


def box(a, r):
    """mean over a (2r+1) window via integral image, per channel"""
    pad = np.pad(a, ((r + 1, r), (r + 1, r), (0, 0)), mode="edge")
    c = pad.cumsum(0).cumsum(1)
    k = 2 * r + 1
    s = c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]
    return s / (k * k)


def kuwahara(img, r=5):
    a = img.astype(np.float64)
    lum = a.mean(2, keepdims=True)
    m = box(a, r // 2 + 1)
    v = box(lum ** 2, r // 2 + 1) - box(lum, r // 2 + 1) ** 2
    H, W = a.shape[:2]
    o = r // 2 + 1
    best = None
    out = np.zeros_like(a)
    for dy in (-o, o):
        for dx in (-o, o):
            mm = np.roll(np.roll(m, dy, 0), dx, 1)
            vv = np.roll(np.roll(v, dy, 0), dx, 1)[..., 0]
            if best is None:
                best, out = vv, mm
            else:
                sel = vv < best
                best = np.where(sel, vv, best)
                out[sel] = mm[sel]
    return out


def main(src, dst, crop_bottom=0):
    im = Image.open(src).convert("RGB")
    if crop_bottom:
        im = im.crop((0, 0, im.width, im.height - crop_bottom))
    scale = 1500 / max(im.size)
    im = im.resize((int(im.width * scale), int(im.height * scale)), Image.LANCZOS)
    # watercolour base: edge-preserving smoothing, mode filter for brush blobs, reduced palette
    sm = im
    for _ in range(3):
        sm = sm.filter(ImageFilter.SMOOTH_MORE)
    sm = sm.filter(ImageFilter.ModeFilter(9)).filter(ImageFilter.MedianFilter(5))
    sm = sm.quantize(colors=40, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).convert("RGB")
    sm = sm.filter(ImageFilter.GaussianBlur(1.4))
    p = np.asarray(sm).astype(np.float64)
    # keep some detail from the photo so windows and people stay readable
    detail = np.asarray(im.filter(ImageFilter.GaussianBlur(0.8))).astype(np.float64)
    p = 0.8 * p + 0.2 * detail
    # warm grade: lift shadows toward plum, highlights toward cream
    lum = p.mean(2, keepdims=True) / 255
    warm = np.array([255, 236, 214]) * lum + np.array([46, 28, 52]) * (1 - lum)
    p = 0.72 * p + 0.28 * warm
    # saturation boost
    g = p.mean(2, keepdims=True)
    p = g + (p - g) * 1.18
    # ink edges
    gray = Image.fromarray(np.clip(p, 0, 255).astype(np.uint8)).convert("L").filter(ImageFilter.GaussianBlur(1.2))
    e = np.asarray(gray.filter(ImageFilter.FIND_EDGES)).astype(np.float64)
    e = np.clip((e - 14) / 50, 0, 1)[..., None]
    p = p * (1 - 0.45 * e) + np.array([60, 38, 40]) * 0.45 * e
    # paper grain
    rng = np.random.default_rng(3)
    grain = rng.normal(0, 1, p.shape[:2])
    grain = np.asarray(Image.fromarray(((grain * 25) + 128).clip(0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.8))).astype(np.float64)
    p = p + (grain[..., None] - 128) * 0.18
    paper = np.array([246, 243, 236])
    p = p * 0.94 + paper * 0.06
    out = Image.fromarray(np.clip(p, 0, 255).astype(np.uint8))
    out.save(dst, quality=84)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 0)

"""Turns the source scans into the sheets in src/papers. Only needed to add or retone a paper.

    python3 tools/make-papers.py <folder with the scans>

Scans, from Wikimedia Commons:
  1610013, 1610008, 1610001  blank vellum leaves, Towneley Lectionary, NYPL b12455533 (public domain)
  warm                       Parchment.00.jpg by Caleb Kimbrough (CC BY 2.0)
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage as nd

SRC, OUT = Path(sys.argv[1]), Path(__file__).parent.parent / 'src/papers'
LONG = 1800  # pixels on the long side


def cut_out(name, trim_left=0.0):
    """Finds the leaf against its grey backdrop, squares it up and returns colour + edge mask."""
    im = Image.open(SRC / f'{name}.jpg').convert('RGB')
    px = nd.gaussian_filter(np.asarray(im).astype(float), (2, 2, 0))
    skin = (px.mean(2) > 84) & (px[..., 0] - px[..., 2] > 4)  # the backdrop is darker and bluish
    mask = nd.binary_opening(nd.binary_closing(skin, iterations=12), iterations=16)  # opening drops the binding threads
    labels, n = nd.label(mask)
    mask = nd.binary_fill_holes(labels == 1 + np.argmax(nd.sum(mask, labels, range(1, n + 1))))
    ys, xs = np.where(mask)
    if trim_left:  # leave out the gutter fold
        mask[:, : int(xs.min() + trim_left * np.ptp(xs))] = False
        ys, xs = np.where(mask)
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    rows = np.arange(y0 + (y1 - y0) // 10, y1 - (y1 - y0) // 10, 8)
    cols = np.arange(x0 + (x1 - x0) // 10, x1 - (x1 - x0) // 10, 8)
    left = np.polyfit(rows, [np.argmax(mask[r]) for r in rows], 1)
    right = np.polyfit(rows, [mask.shape[1] - 1 - np.argmax(mask[r][::-1]) for r in rows], 1)
    top = np.polyfit(cols, [np.argmax(mask[:, c]) for c in cols], 1)
    bottom = np.polyfit(cols, [mask.shape[0] - 1 - np.argmax(mask[::-1, c]) for c in cols], 1)

    def corner(v, h, dx, dy):  # x = v0*y + v1 meets y = h0*x + h1, nudged outward to keep the rough edge
        y = (h[0] * v[1] + h[1]) / (1 - h[0] * v[0])
        return (v[0] * y + v[1] + dx, y + dy)
    p = 1
    quad = [c for pt in (corner(left, top, -p, -p), corner(left, bottom, -p, p), corner(right, bottom, p, p), corner(right, top, p, -p)) for c in pt]
    size = (round(LONG * 0.68), LONG)
    rgb = np.asarray(im.transform(size, Image.QUAD, quad, Image.BICUBIC)).astype(float)
    m = np.asarray(Image.fromarray((mask * 255).astype('uint8')).transform(size, Image.QUAD, quad, Image.BILINEAR)) > 127
    m = nd.binary_erosion(m, iterations=3)
    # Cover the library's pencilled page number, top right, with skin from just below it.
    h, w = int(LONG * 0.085), int(size[0] * 0.13)
    x, y = size[0] - w - 12, 10
    f = np.ones((h, w))
    f = np.clip(nd.distance_transform_edt(np.pad(f, 1))[1:-1, 1:-1] / 28, 0, 1)[..., None]
    here, below = rgb[y : y + h, x : x + w], rgb[y + h : y + 2 * h, x : x + w]
    below = below * (nd.gaussian_filter(here, (40, 40, 0)) / nd.gaussian_filter(below, (40, 40, 0)))
    rgb[y : y + h, x : x + w] = here * (1 - f) + below * f
    return rgb, m


def tone(rgb, mask, target, gain):
    mean = rgb[mask].mean(0)
    detail = np.clip(rgb / mean, 0.35, 1.5) ** gain
    detail = detail * 0.15 + detail.mean(2, keepdims=True) * 0.85  # calm the scanner's colour cast
    return np.array(target) * detail


def join(a, cut):
    """Shortens a tall sheet by dropping its middle and feathering the join."""
    h = a.shape[0]
    over = h // 5
    keep = (cut + over) // 2
    f = np.linspace(0, 1, over)
    f = (f * f * (3 - 2 * f))[:, None, None]
    top, bot = a[:keep], a[h - (cut + over - keep):]
    return np.concatenate([top[:-over], top[-over:] * (1 - f) + bot[:over] * f, bot[over:]])


def save(name, shape, rgb, mask):
    depth = nd.distance_transform_edt(np.pad(mask, 1))[1:-1, 1:-1]
    rgb = rgb * (1 - 0.16 * np.exp(-depth / 26) - 0.10 * np.exp(-depth / 4))[..., None]
    alpha = nd.gaussian_filter(mask.astype(float), 0.9)[..., None] * 255
    im = Image.fromarray(np.concatenate([np.clip(rgb, 0, 255), alpha], 2).astype('uint8'))
    im.save(OUT / f'{name}-{shape}.webp', quality=80, method=6, alpha_quality=90)


def shapes(name, rgb, mask):
    w = rgb.shape[1]
    save(name, 'tall', rgb, mask)
    save(name, 'square', join(rgb, w), join(mask[..., None].astype(float), w)[..., 0] > 0.5)
    save(name, 'wide', np.rot90(rgb), np.rot90(mask))


leaf = {}
for name, scan, trim, target, gain in [
    ('vellum', '1610013', 0.045, (234, 225, 204), 0.8),
    ('parchment', '1610008', 0, (228, 206, 164), 1.0),
    ('weathered', '1610001', 0, (222, 202, 166), 0.9),
]:
    rgb, mask = cut_out(scan, trim)
    leaf[name] = mask
    shapes(name, tone(rgb, mask, target, gain), mask)

# The stained texture has no edges of its own, so it borrows a leaf's outline.
mask = leaf['parchment'][:, ::-1]
im = Image.open(SRC / 'warm.jpg').convert('RGB').rotate(90, expand=True)
im = im.resize((round(LONG * im.width / im.height), LONG), Image.LANCZOS)
x = (im.width - mask.shape[1]) // 2
rgb = np.asarray(im).astype(float)[:, x : x + mask.shape[1]]
shapes('stained', tone(rgb, mask, (222, 186, 138), 0.85) * 0.5 + rgb / rgb.mean((0, 1)) * np.array((222, 186, 138)) * 0.5, mask)

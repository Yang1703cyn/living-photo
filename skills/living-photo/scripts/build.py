# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy>=1.24", "opencv-python-headless>=4.8", "pillow>=10", "onnxruntime>=1.17"]
# ///
"""
living-photo / build.py — turn one photo into the assets of a living 2.5D scene.

    uv run scripts/build.py photo.jpg                 # -> photo-living/  (then serve it: see the last line it prints)
    uv run scripts/build.py photo.jpg -o out --focus 0.62,0.55 --ignite sweep

What it makes (per resolution tier: `sm` 1280 px, `md` 1800 px, `lg` 2560 px on the long side):
    photo.jpg   the photo itself, lights ON (also the no-WebGL fallback)
    base.jpg    the same scene with the lights OFF (moonlit, dark windows, lamps out)
    data.webp   lossless RGBA: R = how much this pixel is artificial light (0..1)
                               G = when it switches on (0..1 of the ignite timeline)
                               B = depth (0 = far, 1 = near; Depth Anything V2)
                               A = 1 - bulb/2 (where a light source itself is: flash + flicker)
plus scene.json (lights for bokeh, focus point, saliency, sky, stats), index.html + living-photo.js
(a ready-to-open page) and check.jpg (a contact sheet to eyeball every intermediate map).

Everything runs locally on the CPU. The depth model (Depth Anything V2 Small, Apache-2.0,
~95 MB) is downloaded once to ~/.cache/living-photo and verified by SHA-256.
"""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import gzip
import math
import os
import shutil
import sys
import time
import urllib.request
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps

VERSION = "1.0.0"
HERE = Path(__file__).resolve().parent
TEMPLATE = HERE.parent / "template"

# HF_ENDPOINT works as with the huggingface tools (e.g. HF_ENDPOINT=https://hf-mirror.com where huggingface.co is slow)
HF = os.environ.get("HF_ENDPOINT", "https://huggingface.co").rstrip("/")
MODEL_URL = HF + "/onnx-community/depth-anything-v2-small/resolve/main/onnx/model.onnx"
MODEL_SHA = "afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c"
CACHE = Path(os.environ.get("LIVING_PHOTO_CACHE", Path.home() / ".cache" / "living-photo"))

TIERS = {"sm": 1280, "md": 1800, "lg": 2560}   # phones load sm or md, big screens lg
WORK = 2560  # every map is computed at this long side, then resampled per tier


# ----------------------------------------------------------------------------- small helpers
def fail(msg: str):
    """A clear one-paragraph error instead of a traceback."""
    print(f"living-photo: {msg}", file=sys.stderr)
    sys.exit(2)


def log(msg: str) -> None:
    print(f"  {msg}", flush=True)


def smooth(x, a, b):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def odd(n: float) -> int:
    return max(1, int(round(n)) | 1)


def disk(r: float):
    k = odd(2 * r + 1)
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))


def guided_filter(guide: np.ndarray, src: np.ndarray, r: int, eps: float) -> np.ndarray:
    """He et al. guided filter (grey guide). Snaps a soft map (depth) to the photo's edges."""
    box = lambda a: cv2.boxFilter(a, -1, (2 * r + 1, 2 * r + 1))
    mI, mp = box(guide), box(src)
    cov = box(guide * src) - mI * mp
    var = box(guide * guide) - mI * mI
    a = cov / (var + eps)
    b = mp - a * mI
    return box(a) * guide + box(b)


def srgb_to_lin(x):
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def lin_to_srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - 0.055)


# ----------------------------------------------------------------------------- depth
def ensure_model() -> Path:
    path = CACHE / "depth-anything-v2-small.onnx"
    if path.exists() and sha256(path) == MODEL_SHA:
        return path
    CACHE.mkdir(parents=True, exist_ok=True)
    log(f"downloading depth model (Depth Anything V2 Small, Apache-2.0, ~95 MB) -> {path}")
    tmp = path.with_suffix(".part")
    req = urllib.request.Request(MODEL_URL, headers={"User-Agent": "living-photo/" + VERSION})
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=60) as r, open(tmp, "wb") as f:
            total = int(r.headers.get("Content-Length") or 0)
            done = 0
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                f.write(chunk)
                done += len(chunk)
                speed = done / 1e6 / max(time.time() - t0, 1e-3)
                pct = f"{done / total * 100:5.1f}%  " if total else ""
                print(f"\r  {pct}{done / 1e6:5.1f} / {total / 1e6:.0f} MB  {speed:4.1f} MB/s", end="", flush=True)
    except (OSError, ValueError) as e:  # URLError, timeouts, resets
        tmp.unlink(missing_ok=True)
        fail(f"could not download the depth model from {MODEL_URL}\n  ({e})\n"
             f"  Fix: check the connection, set HF_ENDPOINT to a mirror (e.g. https://hf-mirror.com), or download\n"
             f"  that file yourself to {path}")
    print()
    if sha256(tmp) != MODEL_SHA:
        tmp.unlink(missing_ok=True)
        fail("depth model checksum mismatch — run again to re-download, or put the right file in LIVING_PHOTO_CACHE")
    tmp.replace(path)
    return path


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def estimate_depth(rgb8: np.ndarray, model: Path) -> np.ndarray:
    """Relative inverse depth in 0..1 (1 = nearest), same size as rgb8, edge-aligned to the photo."""
    import onnxruntime as ort

    h, w, _ = rgb8.shape
    # Reflect-pad the borders: the network invents "near" values along the image edge otherwise,
    # which shows up as a strip that swims sideways when the camera moves.
    pad = max(8, round(0.04 * max(h, w)))
    padded = cv2.copyMakeBorder(rgb8, pad, pad, pad, pad, cv2.BORDER_REFLECT_101)
    ph, pw = padded.shape[:2]
    long_side = 1512  # multiple of 14; more detail than the stock 518 at a few seconds of CPU
    s = long_side / max(ph, pw)
    iw, ih = max(14, round(pw * s / 14) * 14), max(14, round(ph * s / 14) * 14)
    x = cv2.resize(padded, (iw, ih), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
    x = (x - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225]
    x = x.transpose(2, 0, 1)[None].astype(np.float32)
    opts = ort.SessionOptions()
    opts.log_severity_level = 3
    sess = ort.InferenceSession(str(model), opts, providers=["CPUExecutionProvider"])
    y = np.squeeze(sess.run(None, {sess.get_inputs()[0].name: x})[0]).astype(np.float32)
    y = cv2.resize(y, (pw, ph), interpolation=cv2.INTER_CUBIC)[pad:pad + h, pad:pad + w]
    lo, hi = np.percentile(y, [0.5, 99.7])
    y = np.clip((y - lo) / max(hi - lo, 1e-6), 0, 1)
    d = y
    # Snap depth edges to the photo's edges, so a lamp post moves as one piece with its own outline.
    grey = cv2.cvtColor(rgb8, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255
    k = w / 2560
    d = guided_filter(grey, d, odd(6 * k), 1e-3)
    # The guided filter copies the photo's fine texture (mortar, wood grain, compression blocks) into
    # depth as tiny islands; under parallax each island moves on its own and shows as crumbs. A median
    # removes islands smaller than its window but keeps straight edges where they are.
    d = cv2.medianBlur(d.astype(np.float32), 5)
    # Grow near things by a few pixels: the halo of background around an object's silhouette then
    # travels WITH the object instead of being smeared behind it while the camera moves.
    # Wide enough to push the whole depth ramp off the object: on the ramp, in-between depths cross the
    # focus plane and would draw a crisp ring around a blurred lamp, or gnaw at a sharp tower's corner.
    d = cv2.dilate(d, disk(8 * k))
    d = cv2.GaussianBlur(d, (0, 0), 1.0 * k)
    return np.clip(d, 0, 1).astype(np.float32)


# ----------------------------------------------------------------------------- lights
def drop_wall_sparkle(img, core, lum, sat, k):
    """A stone wall under a floodlight is full of clipped, high-contrast specks that pass the bulb
    test. Lamps are sparse; fairy lights are dense but sit in colourful light. So a white speck is not
    a bulb when many others crowd around it, on a bright wall, in light that is not colourful."""
    n, lab, _, cen = cv2.connectedComponentsWithStats((core > 0.3).astype(np.uint8))
    if n <= 1:
        return core
    h, w = core.shape
    imp = np.zeros((h, w), np.float32)
    cx = np.clip(cen[1:, 0].astype(int), 0, w - 1); cy = np.clip(cen[1:, 1].astype(int), 0, h - 1)
    np.add.at(imp, (cy, cx), 1)
    sig = 28 * k
    crowd = cv2.GaussianBlur(imp, (0, 0), sig) * (2 * np.pi * sig * sig)      # specks within ~sig
    wall = cv2.GaussianBlur(img.mean(2), (0, 0), 20 * k)                     # how bright the surroundings are
    lit = (lum > 60).astype(np.float32)
    nsat = cv2.GaussianBlur(sat * lit, (0, 0), 20 * k) / np.maximum(cv2.GaussianBlur(lit, (0, 0), 20 * k), 1e-3)
    own_sat = np.bincount(lab.ravel(), sat.ravel(), n) / np.maximum(np.bincount(lab.ravel(), None, n), 1)
    drop = (crowd[cy, cx] > 6) & (wall[cy, cx] > 105) & (nsat[cy, cx] < 0.56) & (own_sat[1:] <= 0.5)
    keep = np.concatenate([[True], ~drop])
    return core * keep[lab]


def analyse_lights(img: np.ndarray, sky: np.ndarray):
    """img float32 sRGB 0..255. Returns (R light map 0..1, point-light cores, ambient map, night score)."""
    h, w, _ = img.shape
    k = w / 2560
    lum = img.max(2)
    mean = img.mean(2)
    r, g, b = img[..., 0], img[..., 1], img[..., 2]
    night = float(1.0 - smooth(np.median(mean), 55, 120))  # 1 = clearly night, 0 = daylight

    # Point lights: bright AND brighter than their surroundings (white top-hat), anywhere incl. sky.
    bg = cv2.morphologyEx(lum, cv2.MORPH_OPEN, disk(14 * k))
    tophat = lum - bg
    p_hi = float(np.percentile(lum, 99.5))
    # a light source is (nearly) clipped in the photo and much brighter than what is around it;
    # sunlit-looking stone texture has bright specks too, but they are neither
    core = smooth(lum, max(215, p_hi * 0.90), max(245, p_hi * 0.985)) * smooth(tophat, 60, 120)
    # coloured bulbs (fairy lights, neon) are saturated rather than white — catch them too
    sat = (lum - img.min(2)) / np.maximum(lum, 1)
    core = np.maximum(core, smooth(sat, 0.55, 0.85) * smooth(lum, 180, 235) * smooth(tophat, 70, 130))
    core = cv2.morphologyEx(core.astype(np.float32), cv2.MORPH_OPEN, disk(0.8 * k))  # single hot pixels are texture, not bulbs
    core = drop_wall_sparkle(img, core, lum, sat, k)
    # bright sky between dark branches is not a bulb (but a lamp in front of the sky is: it is not sky-coloured)
    core *= 1 - cv2.dilate(sky, disk(2 * k))
    core = core.astype(np.float32)

    # Glow around each point light (the halo goes on and off with the bulb).
    halo = cv2.GaussianBlur(cv2.dilate(core, disk(4 * k)), (0, 0), 6 * k) * 1.6
    points = np.clip(np.maximum(core, halo), 0, 1)

    # Ambient artificial light: lit facades, pools of light on the street, glowing windows.
    # Warm or neutral-bright light that is NOT the sky. Blue-hour skies are bright but cool and smooth.
    warm = smooth(r - b, 8, 60)
    neutral = smooth(lum, 150, 230) * (1 - smooth(b - r, 10, 40))
    bright = smooth(cv2.GaussianBlur(mean, (0, 0), 3 * k), 22, 110)
    amb = bright * np.maximum(warm, neutral)
    amb = smooth(amb, 0.04, 0.55)
    amb = cv2.GaussianBlur(amb, (0, 0), 2 * k)
    amb *= 1 - sky
    amb *= night  # in daylight nothing is "artificial light"
    # At night, everything that is not sky is lit by *something* artificial — facades, windows, the
    # street, even the dark corners get spill. So the whole town goes dark before ignition and comes
    # back block by block; what differs per pixel is only how bright it ends up (that is the photo).
    # R must reach 1 on lit surfaces: it drives both the unlit base and the runtime blend, and a
    # facade at R = 0.6 would only ever get 60 % of its light back.
    town = (1 - sky) * night
    R = np.clip(np.maximum(points * max(night, 0.35), smooth(np.maximum(amb, town), 0.0, 0.6)), 0, 1)
    # the sky too: its unlit version only loses the town's glow (light pollution, halos), so R = 1 there
    # brings exactly the photo's sky back as the town lights up — and nothing can stay stuck unlit if
    # the sky mask happens to bite into a building
    R = np.maximum(R, sky * night)
    return R.astype(np.float32), core, amb.astype(np.float32), night


def find_sky(img: np.ndarray, depth: np.ndarray) -> np.ndarray:
    """Soft sky mask. Seed = the far, smooth region touching the top edge; then every far-ish pixel in
    the upper part whose colour matches that seed joins it — that catches sky seen through branches
    and between towers, which the connectivity test alone misses (and which would otherwise "switch
    on" block by block at dusk)."""
    h, w, _ = img.shape
    k = w / 2560
    far = depth < max(0.06, float(np.percentile(depth, 8)) + 0.02)
    tex = cv2.GaussianBlur(np.abs(cv2.Laplacian(img.mean(2), cv2.CV_32F)), (0, 0), 3 * k)
    cand = (far & (tex < 6)).astype(np.uint8)
    n, lab = cv2.connectedComponents(cand)
    top = set(np.unique(lab[: max(2, h // 50)])) - {0}
    # A dark wall at the top of the frame (no sky in the shot) also passes "far, smooth, touches the
    # top": darkness hides its texture. On a log scale the texture is back, and it has a direction:
    # rows of bricks, boards or tiles run one way (structure-tensor coherence about 0.5), while the
    # grain of a black sky runs every way (0.1-0.25). A clean gradient sky has no texture to judge.
    L = cv2.GaussianBlur(np.log(img.mean(2) + 12), (0, 0), 1.5 * k)
    gx, gy = cv2.Sobel(L, cv2.CV_32F, 1, 0), cv2.Sobel(L, cv2.CV_32F, 0, 1)
    rel_tex = cv2.GaussianBlur(np.sqrt(gx * gx + gy * gy), (0, 0), 4 * k)
    xx_, yy_, xy_ = (cv2.GaussianBlur(a, (0, 0), 14 * k) for a in (gx * gx, gy * gy, gx * gy))
    coherence = np.sqrt((xx_ - yy_) ** 2 + 4 * xy_ ** 2) / np.maximum(xx_ + yy_, 1e-9)
    for i in list(top):
        r = lab == i
        if float(np.median(coherence[r])) > 0.36 and float(np.median(rel_tex[r])) > 0.06:
            top.discard(i)
    seed = np.isin(lab, list(top))
    if seed.sum() < 0.002 * h * w:
        return np.zeros((h, w), np.float32)
    lab3 = cv2.cvtColor(img.astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
    # the sky is a gradient, so compare each pixel to the seed colour at its own height
    rows = np.zeros((h, 3), np.float32)
    have = seed.any(1)
    for c in range(3):
        num = (lab3[..., c] * seed).sum(1)
        rows[:, c] = np.where(have, num / np.maximum(seed.sum(1), 1), np.nan)
    ys = np.arange(h)
    for c in range(3):
        good = ~np.isnan(rows[:, c])
        rows[:, c] = np.interp(ys, ys[good], rows[good, c])
    dist = np.sqrt(((lab3 - rows[:, None, :]) ** 2 * np.float32([1.0, 1.6, 1.6])).sum(2))
    last = int(np.max(np.nonzero(have)[0]))
    upper = (ys[:, None] <= last + 0.03 * h)
    smooth_tex = cv2.GaussianBlur(np.abs(cv2.Laplacian(img.mean(2), cv2.CV_32F)), (0, 0), 2 * k) < 9
    like = (dist < 14) & upper & smooth_tex & (depth < max(0.12, float(np.percentile(depth, 8)) + 0.08))
    m = (seed | like).astype(np.float32)
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, disk(1.0 * k))
    # small islands of "not sky" fully inside the sky are noise (a grainy, cloudy or light-polluted sky),
    # not objects: fill them, or they stay behind as dark specks while the lights are off
    n, lab, st, _ = cv2.connectedComponentsWithStats((m < 0.5).astype(np.uint8), 8)
    small = np.zeros(n, bool)
    for i in range(1, n):
        x, y, bw, bh, area = st[i]
        touches = x == 0 or y == 0 or x + bw >= w or y + bh >= h
        small[i] = area < 0.0015 * h * w and not touches
    m = np.where(small[lab], 1.0, m).astype(np.float32)
    return np.clip(cv2.GaussianBlur(m, (0, 0), 1.5 * k), 0, 1)


def make_unlit(img: np.ndarray, R: np.ndarray, core: np.ndarray, sky: np.ndarray) -> np.ndarray:
    """The same photo with the lights off: dark moonlit stone instead of lit facades,
    dark glass instead of bright windows, lamp heads as dark iron instead of white blobs."""
    h, w, _ = img.shape
    k = w / 2560
    lin = srgb_to_lin(img / 255)
    # 1) the bulbs themselves: an unlit bulb or window is dark glass, not a white blob.
    #    Squash the cores' brightness to their surroundings' level before darkening everything.
    lin_f = lin.copy()
    cm = cv2.GaussianBlur(cv2.dilate(core, disk(1.5 * k)), (0, 0), 1.0 * k)[..., None]
    surround = srgb_to_lin(cv2.erode(img, disk(5 * k)) / 255)
    lin_f = lin_f * (1 - cm) + np.minimum(lin_f, surround * 0.6) * cm
    # 2) what a surface looks like under moonlight only. Scaling the photo down is not enough: the pool
    #    of light around every lamp would survive, just dimmer. So split the photo into reflectance x
    #    illumination (illumination ~ the local average brightness, a cheap intrinsic-image estimate),
    #    throw the illumination away and light the reflectance with a soft, cool, even moon instead.
    Y = lin_f @ np.float32([0.2126, 0.7152, 0.0722])
    # wide enough that stone texture stays texture (a narrow blur turns walls into a high-pass "relief"),
    # narrow enough that a lamp's pool of light is still recognised as light, not paint
    illum = cv2.GaussianBlur(Y, (0, 0), 34 * k)
    illum = np.maximum(illum, cv2.GaussianBlur(Y, (0, 0), 110 * k) * 0.55)
    albedo = lin_f / np.maximum(illum, 0.012)[..., None]
    albedo = albedo / (1.0 + albedo * 0.35)                     # tame specks that the division blows up
    grey = albedo @ np.float32([0.2126, 0.7152, 0.0722])
    albedo = albedo * 0.35 + grey[..., None] * 0.65             # moonlight is nearly colourless
    yy = (np.arange(h, dtype=np.float32) / h)[:, None, None]
    moon = np.float32([0.55, 0.68, 1.0]) * (0.0105 * (1.25 - 0.45 * yy))   # a little brighter towards the sky
    floor = np.float32([0.0012, 0.0019, 0.0042])                # night never goes pure black
    dark = albedo * moon + floor
    a = np.clip(R, 0, 1)[..., None]
    out = lin_f * (1 - a) + dark * a
    # 3) never brighten anything, and leave the sky alone. Compare luminance, not each channel: clamping
    #    blue to a red-lit wall's (almost no) blue would leave the moonlit wall green or red
    lw = np.float32([0.2126, 0.7152, 0.0722])
    out = out * np.minimum(1.0, (lin @ lw) / np.maximum(out @ lw, 1e-7))[..., None]
    # the sky: keep it, but without the glow the town's lights throw into it (halos around a lit
    # steeple, orange light pollution low on the horizon) — clamp each row to its own median colour
    sk = sky > 0.5
    if sk.any():
        rows = np.zeros((h, 3), np.float32)
        have = sk.any(1)
        for c in range(3):
            num = np.where(sk, lin[..., c], np.nan)
            with np.errstate(all="ignore"):
                med = np.nanmedian(num[have], 1)
            rows[have, c] = med
        ys = np.arange(h)
        for c in range(3):
            rows[:, c] = np.interp(ys, ys[have], rows[have, c])
        calm = np.minimum(lin, rows[:, None, :] * 1.08 + 0.0004)
        # without the town's lights there is no light pollution: the low sky is no brighter than the high sky
        top_rows = max(2, int(np.nonzero(have)[0].max() * 0.25))   # the upper quarter of the visible sky
        high = sk & (np.arange(h)[:, None] < top_rows)
        top = np.median(lin[high], 0) if high.any() else rows[0]
        calm = np.minimum(calm, top[None, None, :] * 1.3 + 0.0003)
        # a warm sky is the town's glow on haze: with the lights off it has the moon's colour instead
        warm = smooth(calm[..., 0] - calm[..., 2], 0.0, 0.004)[..., None]
        cool = (calm @ lw)[..., None] * np.float32([0.75, 0.95, 1.75])
        out_sky = calm * (1 - warm) + cool * warm
    else:
        out_sky = lin
    out = out * (1 - sky[..., None]) + out_sky * sky[..., None]
    return (lin_to_srgb(out) * 255).astype(np.float32)


def ignite_order(R: np.ndarray, core: np.ndarray, depth: np.ndarray, mode: str, focus, seed: int) -> np.ndarray:
    """G channel: when each pixel switches on, 0..1.

    Light comes from bulbs, so timing comes from bulbs too: bulbs are grouped into blocks (a row of
    windows, a lamp post, a string of fairy lights) that switch on together, slightly staggered inside.
    Every other pixel takes the time of the nearest bulb *at a similar depth* — so a facade lights up
    with its own lamps and the boundary between two blocks follows the edge of the building, not a
    random blob shape. Finally the field is smoothed edge-aware so the light washes across a wall
    instead of stepping."""
    h, w = R.shape
    k = w / 2560
    rng = np.random.default_rng(seed)
    cores = (core > 0.3).astype(np.uint8)
    n, lab, st, cen = cv2.connectedComponentsWithStats(cores)
    if n < 3:
        return np.zeros_like(R)
    cu, cv_ = cen[1:, 0] / w, cen[1:, 1] / h
    cd = np.array([float(depth[min(h - 1, int(y)), min(w - 1, int(x))]) for x, y in cen[1:]])
    # blocks: k-means on position + depth, so a lamp post and the wall behind it are different blocks
    feats = np.stack([cu, cv_ * h / w, cd * 0.6], 1).astype(np.float32)
    K = int(np.clip(round(math.sqrt(n - 1) * 0.9), 4, 16))
    if len(feats) <= K:
        blab = np.arange(len(feats))
        K = len(feats)
    else:
        _, blab, _ = cv2.kmeans(feats, K, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 50, 1e-4), 4, cv2.KMEANS_PP_CENTERS)
        blab = blab.ravel()
    bu = np.array([cu[blab == i].mean() for i in range(K)])
    bv = np.array([cv_[blab == i].mean() for i in range(K)])
    if mode == "sweep":
        key = bu * 0.85 + (1 - bv) * 0.15
    elif mode == "rise":
        key = 1 - bv
    elif mode == "focus":
        key = np.hypot(bu - focus[0], (bv - focus[1]) * h / w)
    else:
        # "blocks": the subject's block first, then outward; at the same distance, blocks at a depth similar
        # to the subject's come first. Seeded randomness so it reads as people switching lights on
        bd = np.array([cd[blab == i].mean() for i in range(K)])
        fd = float(depth[min(h - 1, int(focus[1] * h)), min(w - 1, int(focus[0] * w))])
        dist = np.hypot(bu - focus[0], (bv - focus[1]) * h / w) + 0.35 * np.abs(bd - fd)
        key = dist / max(dist.max(), 1e-6) + rng.uniform(0, 0.35, K)
    order = np.argsort(np.argsort(key))
    btime = order / max(K - 1, 1) * 0.82
    t_core = np.concatenate([[0.0], btime[blab] + rng.uniform(0, 0.10, n - 1)]).astype(np.float32)

    # nearest bulb at a similar depth: one distance transform per depth band, then the bands are
    # blended with soft weights (a hard band edge shows up as a dark shape sliding over the ground)
    centres = np.linspace(0.04, 0.96, 7)
    acc = np.zeros((h, w), np.float32)
    wsum = np.zeros((h, w), np.float32)
    for c in centres:
        near = np.abs(cd - c) < 0.16
        ids = np.nonzero(near)[0] + 1
        if len(ids) == 0:
            continue
        m = np.isin(lab, ids)
        src = (~m).astype(np.uint8)
        dist, nl = cv2.distanceTransformWithLabels(src, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
        lab_of = np.zeros(int(nl.max()) + 1, np.int32)
        ys, xs = np.nonzero(src == 0)
        lab_of[nl[ys, xs]] = lab[ys, xs]
        g = t_core[lab_of[nl]]
        wt = np.exp(-((depth - c) / 0.11) ** 2) / (1.0 + dist / (120 * k))
        acc += g * wt
        wsum += wt
    G = acc / np.maximum(wsum, 1e-6)
    G = np.where(wsum > 1e-6, G, float(np.median(t_core[1:])))
    # edge-aware smoothing: the guide is depth + brightness, so steps stay on real edges; the light that
    # spills onto walls and ground is smoothed much wider, so it washes in rather than appearing as shapes
    guide = (depth * 0.65 + np.clip(R, 0, 1) * 0.35).astype(np.float32)
    G_fine = guided_filter(guide, G, odd(10 * k), 4e-3)
    # Light on walls and ground: a very wide, soft field — a facade brightens as one gentle gradient
    # while its bulbs pop on, instead of showing the outline of "whose light this is" as a shape.
    G_wide = cv2.GaussianBlur(G, (0, 0), 0.045 * max(w, h))
    G_wide = guided_filter(depth.astype(np.float32), G_wide, odd(40 * k), 5e-2)
    bulbish = np.clip(cv2.GaussianBlur(cv2.dilate(core, disk(2 * k)), (0, 0), 2 * k) * 1.5, 0, 1)
    G = G_wide * (1 - bulbish) + G_fine * bulbish
    G = np.where(core > 0.3, np.maximum(G, 0), G)
    return np.clip(G, 0, 1).astype(np.float32)


def light_list(img, core, depth, G, max_n=420):
    """Individual bulbs for the bokeh pass: position, colour, intensity, size, depth, ignite time."""
    h, w, _ = img.shape
    k = w / 2560
    m = cv2.GaussianBlur(core, (0, 0), 1.5 * k)
    peaks = (m == cv2.dilate(m, disk(5 * k))) & (m > 0.35)
    ys, xs = np.nonzero(peaks)
    if len(xs) == 0:
        return []
    lum = cv2.GaussianBlur(img.max(2), (0, 0), 2 * k)
    score = m[ys, xs] * lum[ys, xs]
    order = np.argsort(-score)
    n, lab, st, _ = cv2.connectedComponentsWithStats((core > 0.3).astype(np.uint8))
    out, taken = [], np.zeros((h // 8 + 1, w // 8 + 1), bool)
    for i in order:
        y, x = int(ys[i]), int(xs[i])
        cell = (y // 8, x // 8)
        if taken[cell]:
            continue
        taken[max(0, cell[0] - 1):cell[0] + 2, max(0, cell[1] - 1):cell[1] + 2] = True
        r0 = max(0, y - 3), max(0, x - 3)
        patch = img[r0[0]:y + 4, r0[1]:x + 4].reshape(-1, 3)
        c = patch[np.argmax(patch.sum(1))]
        c = np.clip(c / max(c.max(), 1), 0, 1)
        area = st[lab[y, x], cv2.CC_STAT_AREA] if lab[y, x] > 0 else 4
        # a bulb is small, and either clipped white or saturated; a big, merely bright, pale area is a lit
        # wall, and a bokeh disc there would float on nothing
        sat = float((c.max() - c.min()) / max(c.max(), 1e-3))
        if area > (34 * k) ** 2 or (lum[y, x] < 238 and sat < 0.3):
            continue
        out.append([round(x / w, 4), round(y / h, 4), round(float(c[0]), 3), round(float(c[1]), 3), round(float(c[2]), 3),
                    round(float(min(1.0, lum[y, x] / 255 * m[y, x])), 3), round(float(min(1.0, math.sqrt(area) / (40 * k))), 3),
                    round(float(depth[y, x]), 3), round(float(G[y, x]), 3)])
        if len(out) >= max_n:
            break
    return out


def pick_focus(img, R, core, depth, sky):
    """The subject: where the camera pushes in and what a portrait phone screen is centred on.
    The densest bright cluster of light sources (a lit church front, a decorated tree, a bridge),
    preferring the middle of the frame, middle distances, and points whose surroundings are at a
    similar depth (so a push-in is not filled with blurred foreground)."""
    h, w = R.shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    centre = np.exp(-(((xx / w - 0.5) / 0.27) ** 2 + ((yy / h - 0.5) / 0.32) ** 2))
    mid = smooth(depth, 0.08, 0.25) * (1 - 0.7 * smooth(depth, 0.6, 0.9))
    lum = img.max(2) / 255 * R
    energy = cv2.GaussianBlur(core * 1.5 + lum ** 2, (0, 0), w / 30)
    # brightness alone lets one big lit sign beat a tree with hundreds of small bulbs: also count the
    # separate lights, at half weight (the five example photos pick the same subjects from 0.3 to 0.75)
    n, _, _, c = cv2.connectedComponentsWithStats((core > 0.3).astype(np.uint8), 8)
    dots = np.zeros((h, w), np.float32)
    if n > 1:
        c = c[1:].astype(int); dots[c[:, 1].clip(0, h - 1), c[:, 0].clip(0, w - 1)] = 1
    count = cv2.GaussianBlur(dots, (0, 0), w / 30)
    energy = energy / max(float(energy.max()), 1e-9) + 0.5 * count / max(float(count.max()), 1e-9)
    # pushing in on a point fills the screen with what is around it: prefer points whose surroundings
    # sit at a similar depth (they stay sharp) over points behind a blurred foreground (a fence, a bush)
    sw = 192; sh = max(1, round(h * sw / w))
    d_s = cv2.resize(depth, (sw, sh), interpolation=cv2.INTER_AREA)
    ns_s = 1 - cv2.resize(sky, (sw, sh), interpolation=cv2.INTER_AREA)
    sharp = np.zeros_like(d_s)
    for b in np.linspace(0, 1, 13):
        inb = (np.abs(d_s - b) < 0.1).astype(np.float32) * ns_s
        frac = cv2.GaussianBlur(inb, (0, 0), sw * 0.09) / np.maximum(cv2.GaussianBlur(ns_s, (0, 0), sw * 0.09), 1e-3)
        sel = np.abs(d_s - b) <= 1 / 24 + 1e-6
        sharp[sel] = frac[sel]
    # thin things (a statue, foliage, a railing) get a depth the model is unsure of, so the focus plane
    # misses them: prefer solid surfaces, where the depth around the point is steady
    m1 = cv2.GaussianBlur(d_s, (0, 0), sw / 64); m2 = cv2.GaussianBlur(d_s * d_s, (0, 0), sw / 64)
    steady = np.exp(-np.sqrt(np.maximum(m2 - m1 * m1, 0)) / 0.025)
    sharp = cv2.resize(sharp * (0.3 + 0.7 * steady), (w, h), interpolation=cv2.INTER_LINEAR)
    score = energy * centre * (0.2 + mid) * (1 - sky) * (0.25 + sharp)
    y, x = np.unravel_index(np.argmax(score), score.shape)
    # where the interesting stuff is, column by column and row by row: a narrow screen (a phone in
    # portrait) slides its crop window to hold as much of it as possible
    sal = (cv2.GaussianBlur(core * 1.5 + lum ** 2, (0, 0), w / 60) + 0.15 * lum) * (1 - sky)
    prof = lambda a: [round(float(v), 4) for v in (a / max(a.max(), 1e-6))]
    sx = cv2.resize(sal.sum(0)[None, :].astype(np.float32), (48, 1), interpolation=cv2.INTER_AREA)[0]
    sy = cv2.resize(sal.sum(1)[:, None].astype(np.float32), (1, 48), interpolation=cv2.INTER_AREA)[:, 0]
    return float(x / w), float(y / h), {"x": prof(sx), "y": prof(sy)}


# ----------------------------------------------------------------------------- output
def save_jpg(arr, path: Path, q=86):
    Image.fromarray(np.clip(arr + 0.5, 0, 255).astype(np.uint8)).save(path, "JPEG", quality=q, optimize=True, progressive=True, subsampling=0 if q >= 90 else 2)


def colormap(x):
    return cv2.applyColorMap((np.clip(x, 0, 1) * 255).astype(np.uint8), cv2.COLORMAP_TURBO)[..., ::-1]


def contact_sheet(path: Path, tiles: list[tuple[str, np.ndarray]], width=1800):
    cols = 3
    tw = width // cols
    h0, w0 = tiles[0][1].shape[:2]
    th = round(tw * h0 / w0)
    sheet = np.zeros((th * math.ceil(len(tiles) / cols), width, 3), np.uint8)
    for i, (name, im) in enumerate(tiles):
        if im.ndim == 2:
            im = np.repeat(im[..., None], 3, 2)
        t = cv2.resize(np.clip(im, 0, 255).astype(np.uint8), (tw, th), interpolation=cv2.INTER_AREA)
        cv2.rectangle(t, (0, 0), (len(name) * 11 + 14, 26), (0, 0, 0), -1)
        cv2.putText(t, name, (7, 19), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1, cv2.LINE_AA)
        r, c = divmod(i, cols)
        sheet[r * th:(r + 1) * th, c * tw:(c + 1) * tw] = t
    Image.fromarray(sheet).save(path, "JPEG", quality=85)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Turn one photo into a living 2.5D scene (depth parallax, lights that switch on, real bokeh).")
    ap.add_argument("photo")
    ap.add_argument("-o", "--out", help="output folder (default: <photo>-living)")
    ap.add_argument("--focus", help="push-in target as u,v in 0..1 (default: auto)")
    ap.add_argument("--ignite", default="blocks", choices=["blocks", "sweep", "rise", "focus"], help="how the lights come on (default: blocks)")
    ap.add_argument("--tiers", default="sm,md,lg", help="resolutions to export, comma-separated: sm (1280 px), md (1800), lg (2560)")
    ap.add_argument("--seed", type=int, default=7, help="randomness of the ignite order (same seed = same film)")
    ap.add_argument("--no-sky", action="store_true", help="the photo shows no sky: skip sky detection (if tile 7 of check.jpg marks a wall)")
    ap.add_argument("--no-page", action="store_true", help="only write assets, no index.html / living-photo.js")
    ap.add_argument("--title", default="", help="page title for index.html")
    a = ap.parse_args(argv)

    t0 = time.time()
    src = Path(a.photo)
    if not src.is_file():
        fail(f"no such photo: {src}")
    focus = None
    if a.focus:
        try:
            focus = tuple(float(x) for x in a.focus.split(","))
            assert len(focus) == 2 and all(0 <= f <= 1 for f in focus)
        except (ValueError, AssertionError):
            fail(f"--focus wants two numbers between 0 and 1, like --focus 0.62,0.48 (got {a.focus!r})")
    tiers = [t.strip() for t in a.tiers.split(",") if t.strip()]
    bad = [t for t in tiers if t not in TIERS]
    if bad or not tiers:
        fail(f"--tiers: unknown {', '.join(bad) or '(empty)'}; use any of {', '.join(TIERS)} (e.g. --tiers sm,lg)")
    try:
        im = ImageOps.exif_transpose(Image.open(src)).convert("RGB")  # re-encode: no EXIF/GPS leaks into the output
    except Exception as e:  # PIL raises several types for unreadable files
        fail(f"cannot read {src} as an image ({e.__class__.__name__}: {e}). JPEG, PNG, WebP, TIFF and HEIC-converted JPEGs work.")
    out = Path(a.out) if a.out else src.with_name(src.stem + "-living")
    out.mkdir(parents=True, exist_ok=True)
    print(f"living-photo {VERSION}: {src.name} -> {out}/")

    W0, H0 = im.size
    s = WORK / max(W0, H0)
    if s < 1:
        im = im.resize((round(W0 * s), round(H0 * s)), Image.LANCZOS)
    rgb8 = np.asarray(im)
    img = rgb8.astype(np.float32)
    h, w, _ = img.shape
    log(f"photo {W0}x{H0} -> working at {w}x{h}")

    log("depth (Depth Anything V2 Small)…")
    depth = estimate_depth(rgb8, ensure_model())
    sky = np.zeros(img.shape[:2], np.float32) if a.no_sky else find_sky(img, depth)
    log("lights…")
    R, core, amb, night = analyse_lights(img, sky)
    if focus:
        fu, fv = focus
        _, _, saliency = pick_focus(img, R, core, depth, sky)
    else:
        fu, fv, saliency = pick_focus(img, R, core, depth, sky)
    G = ignite_order(R, core, depth, a.ignite, (fu, fv), a.seed)
    base = make_unlit(img, R, core, sky) if night > 0.15 else img.copy()
    lights = light_list(img, core, depth, G)
    fy, fx = min(h - 1, int(fv * h)), min(w - 1, int(fu * w))
    fdepth = float(np.median(depth[max(0, fy - 8):fy + 9, max(0, fx - 8):fx + 9]))
    log(f"{len(lights)} bulbs, sky {float(sky.mean()) * 100:.0f}% of the photo, night score {night:.2f}, "
        f"subject at ({fu:.2f}, {fv:.2f}), depth {fdepth:.2f}")

    hotA = np.clip(cv2.GaussianBlur(np.maximum(core, cv2.dilate(core, disk(1.5 * w / 2560)) * 0.6), (0, 0), 0.8 * w / 2560), 0, 1)
    # alpha stores 1 - hot/2, never below 0.5: browsers may premultiply images on decode, and an alpha
    # of 0 would wipe the other three channels. Where there is no bulb, alpha is exactly 1 (lossless).
    data = np.dstack([R, G, depth, 1 - 0.5 * hotA])
    sizes = {}
    for t in tiers:
        L = TIERS[t]
        sc = min(1.0, L / max(w, h))
        tw_, th_ = round(w * sc), round(h * sc)
        if [tw_, th_] in sizes.values():
            continue   # the photo is smaller than this tier: it would be a byte-for-byte copy of the last one
        rs = lambda x, interp=cv2.INTER_AREA: cv2.resize(x, (tw_, th_), interpolation=interp)
        save_jpg(rs(img), out / f"{t}-photo.jpg", 88)
        save_jpg(rs(base), out / f"{t}-base.jpg", 86)
        # data (depth, light, timing): full resolution on the small tier, 2/3 on medium, half on large.
        # Phones crop and enlarge the photo, and half-res depth shows as stair steps along near
        # silhouettes; the large tier is seen at about 1:1, where half resolution is enough.
        div = {"sm": 1, "md": 1.5, "lg": 2}.get(t, 2)
        dw, dh = max(2, round(tw_ / div)), max(2, round(th_ / div))
        dat = cv2.resize(data, (dw, dh), interpolation=cv2.INTER_AREA)
        Image.fromarray(np.clip(dat * 255 + 0.5, 0, 255).astype(np.uint8), "RGBA").save(out / f"{t}-data.webp", "WEBP", lossless=True, quality=100, method=6)
        sizes[t] = [tw_, th_]

    sky_rows = float(np.mean(sky.mean(1) > 0.5))
    scene = {
        "version": VERSION,
        "aspect": round(w / h, 5),
        "tiers": sizes,
        "stats": {"night": round(night, 3), "sky": round(sky_rows, 3), "ignite": a.ignite},   # for people and tools; the player ignores it
        "focus": {"u": round(fu, 4), "v": round(fv, 4), "depth": round(fdepth, 4)},
        "saliency": saliency,
        "lights": lights,
        "lightFields": ["u", "v", "r", "g", "b", "intensity", "size", "depth", "delay"],
    }
    (out / "scene.json").write_text(json.dumps(scene, separators=(",", ":")))

    if not a.no_page:
        js = TEMPLATE / "living-photo.js"
        shutil.copy(js, out / "living-photo.js")
        shutil.copy(TEMPLATE / "living-photo.d.ts", out / "living-photo.d.ts")
        page = (TEMPLATE / "index.html").read_text()
        title = a.title or src.stem.replace("-", " ").replace("_", " ")
        page = page.replace("{{TITLE}}", html.escape(title))
        (out / "index.html").write_text(page)

    # contact sheet for eyeballing every map
    vis = img.copy()
    for L in lights[:400]:
        cv2.circle(vis, (int(L[0] * w), int(L[1] * h)), max(3, int(6 * w / 2560)), (0, 255, 120), max(1, int(2 * w / 2560)), cv2.LINE_AA)
    cv2.drawMarker(vis, (fx, fy), (255, 40, 200), cv2.MARKER_CROSS, int(60 * w / 2560), max(2, int(5 * w / 2560)))
    contact_sheet(out / "check.jpg", [
        ("1 photo (lights on)", img), ("2 base (lights off)", base), ("3 depth (red = near)", colormap(depth)),
        ("4 light map R", R * 255), ("5 ignite order G", colormap(G) * (0.25 + 0.75 * smooth(R, 0.05, 0.3))[..., None]),
        ("6 bulbs + focus", vis), ("7 sky mask", sky * 255), ("8 ambient light", amb * 255), ("9 cores", core * 255),
    ])
    js = (out / "scene.json").stat().st_size
    per = {t: sum((out / f"{t}-{n}").stat().st_size for n in ("photo.jpg", "base.jpg", "data.webp")) + js for t in sizes}
    js_gz = len(gzip.compress((TEMPLATE / "living-photo.js").read_bytes(), 9))
    log("download per tier: " + ", ".join(f"{t} {v / 1e6:.2f} MB" for t, v in per.items()) + f"  (+ living-photo.js {js_gz / 1e3:.1f} KB gzipped)")
    print(f"done in {time.time() - t0:.1f}s. Look at the maps first: {out / 'check.jpg'}")
    if a.no_page:
        return
    print(f"then serve it (ES modules don't run from file://):  python3 -m http.server -d \"{out}\" 8000"
          f"  ->  http://localhost:8000")


if __name__ == "__main__":
    main()

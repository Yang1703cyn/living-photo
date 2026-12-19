# /// script
# requires-python = ">=3.10"
# dependencies = ["pillow>=10", "numpy>=1.24"]
# ///
"""
living-photo / make_gif.py — turn PNG frames into a README-ready animation.
`node scripts/verify.mjs out/ --gif` calls this for you; run it by hand to change size or speed:

    uv run scripts/make_gif.py out/verify/frames --out hero.gif --width 1100

Writes an animated WebP (full colour, much smaller — GitHub renders it) and a GIF (works everywhere,
smaller and every other frame). The last frames fade into the first, so the loop has no hard cut, and
the loop starts on the first fully lit frame (a thumbnail shows the lights on; --lead to change it).
"""
import argparse
from pathlib import Path

import numpy as np
from PIL import Image


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("frames")
    ap.add_argument("--width", type=int, default=960)
    ap.add_argument("--fps", type=int, default=12)
    ap.add_argument("--quality", type=int, default=70, help="WebP quality (lower = smaller file)")
    ap.add_argument("--gif-width", type=int, default=480, help="GIFs are big: smaller, and every other frame")
    ap.add_argument("--lead", type=float, default=None,
                    help="seconds into the film to show first (default: the brightest frame, so a "
                         "thumbnail or a viewer that does not animate shows the lights on)")
    ap.add_argument("--out", help="output path without or with .gif (default: next to the frames folder)")
    a = ap.parse_args()
    src = Path(a.frames)
    files = sorted(src.glob("*.png"))
    if not files:
        raise SystemExit(f"no PNG frames in {src}")
    out = Path(a.out) if a.out else src.with_suffix(".gif")
    out = out.with_suffix(".gif")
    ims = []
    for f in files:
        im = Image.open(f).convert("RGB")
        h = round(im.height * a.width / im.width)
        ims.append(im.resize((a.width, h), Image.LANCZOS))
    # the stretch of near-black frames before the first light carries no picture, and dark gradients
    # are where WebP shows its blocks: keep half a second of it (the lights still come on in full)
    lum0 = [np.asarray(im.resize((64, 40)), np.float32).mean() for im in ims]
    dark = [v < 0.12 * max(lum0) for v in lum0]
    keep, run = [], 0
    for im, d in zip(ims, dark):
        run = run + 1 if d else 0
        if run <= max(1, round(a.fps * 0.5)):
            keep.append(im)
    ims = keep
    # close the loop: the last ~0.7 s cross-fade into the first frame
    n = min(len(ims) // 4, round(a.fps * 0.7))
    for j in range(n):
        k = (j + 1) / (n + 1)
        i = len(ims) - n + j
        ims[i] = Image.blend(ims[i], ims[0], k * k * (3 - 2 * k))
    # start the loop where the lights are on: rotating keeps every frame in order, and the only cut
    # is the faded seam above. Thumbnails and still previews show the first frame.
    if a.lead is None:
        lum = [np.asarray(im.resize((64, 40)), np.float32).mean() for im in ims]
        top = max(lum)
        lead = next(i for i, v in enumerate(lum) if v >= 0.97 * top)   # first frame that is fully lit
    else:
        lead = min(len(ims) - 1, max(0, round(a.lead * a.fps)))
    ims = ims[lead:] + ims[:lead]
    ms = round(1000 / a.fps)
    ims[0].save(out.with_suffix(".webp"), save_all=True, append_images=ims[1:], duration=ms, loop=0, quality=a.quality, method=6)
    # one shared palette for the GIF, built from a spread of frames: no palette flicker between frames
    sample = np.concatenate([np.asarray(ims[i]) for i in np.linspace(0, len(ims) - 1, 8).astype(int)], 0)
    pal = Image.fromarray(sample).quantize(colors=255, method=Image.Quantize.MEDIANCUT)
    gw = min(a.gif_width, a.width)
    small = [im.resize((gw, round(im.height * gw / im.width)), Image.LANCZOS) for im in ims[::2]]
    gif = [im.quantize(palette=pal, dither=Image.Dither.FLOYDSTEINBERG) for im in small]
    gif[0].save(out, save_all=True, append_images=gif[1:], duration=ms * 2, loop=0, optimize=True, disposal=1)
    for p in (out, out.with_suffix(".webp")):
        print(f"{p}  {p.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()

# How it works

Read this when you need to change the pipeline or the shader, not just run it. Everything below is in
`scripts/build.py` (offline, Python) and `template/living-photo.js` (runtime, WebGL2).

## 1. Offline: `build.py`

The build works on a 2560 px long side and then writes up to three resolution tiers (1280 / 1800 / 2560 px).

| Step | Function | Idea |
|---|---|---|
| Depth | `estimate_depth` | Depth Anything V2 Small (ONNX, CPU). Input long side 1512 (a multiple of 14), with a 4% reflect pad so the image border doesn't come out "near". Guided-filter edge snapping to the photo, a 5 px median that removes the tiny depth islands the filter copies from fine texture, and near objects grown by 8 px, so silhouettes keep their own depth and the depth ramp falls on the background (on the object it would draw crisp rings in the blur). Output is 0 = far, 1 = near. |
| Sky | `find_sky` | A seed connected to the top edge, grown by matching each row's seed colour, and kept only where the texture is smooth and the depth is far. Roofs and dark trees fail at least one of those tests. A dark wall filling the top of the frame passes them, so the seed is also rejected if its texture runs one way (structure-tensor coherence on log brightness: rows of bricks are near 0.5, the grain of a night sky below 0.25). `--no-sky` skips the step. |
| Lights | `analyse_lights` | **Cores** are pixels close to clipping that are much brighter than their surroundings (white top-hat), plus saturated coloured bulbs, cleaned with a morphological open, never in the sky. **R** (how much a pixel is lit by artificial light) is the cores spread to their glow, plus everything that isn't sky in a night photo: at night, every lit surface is lit by something. Also computes the **night score**. |
| Lights off | `make_unlit` | A cheap intrinsic-image split: albedo ≈ linear colour / local illumination (Gaussians of 34 and 110 px at 2560). If the scale is narrower, stone walls turn into a high-pass "relief"; if it is wider, lamp pools survive as paint. Re-lit by a cool, even moon (brighter at the top) with a floor, mixed by R, and never brighter than the photo (in luminance, so a red-lit wall turns moonlit, not dark red). Bulbs are first squashed to the colour of their surround, so they read as dark glass. The sky loses its light pollution: each row is clamped to its median, the horizon to the top of the sky, and a warm glow takes the moon's colour. |
| Order | `ignite_order` | Bulbs are clustered by k-means on (u, v, depth) into 4–16 blocks. They are ordered by the `--ignite` mode: `blocks` sorts by distance from the subject (plus a depth difference term) with seeded randomness, and there is a little jitter inside each block. Every pixel takes the time of the nearest bulb at a similar depth: 7 depth bands, one distance transform each, blended with soft weights. Two smoothings follow: a fine edge-aware one near bulbs, so they pop individually, and a very wide one elsewhere, so walls and ground wash in as gradients instead of showing "whose light this is" as a shape. |
| Bokeh list | `light_list` | Up to 420 bulbs: position, colour, intensity, size, depth, ignite delay. Large pale blobs that are not clipped are skipped: they are lit walls, not bulbs. The player draws the bulbs as instanced aperture discs. |
| Subject | `pick_focus` | The argmax of ((blurred light energy + the number of separate lights nearby) × centre preference × mid-distance preference × not sky × a push-in preference). The push-in preference favours points whose surroundings lie at a similar depth (so they stay sharp when the camera pushes in) and whose depth is steady (solid walls, not statues or foliage, whose depth the model is unsure of). Also writes column and row **saliency profiles**, so a narrow screen can slide its crop: among the windows that keep the subject inside (with a fifth of the window to spare), the one holding the most light. |

The data texture (`*-data.webp`, lossless; full resolution on `sm`, 2/3 on `md`, half on `lg`, so phones that crop and enlarge the photo get no stair steps along near edges) packs four maps into one image:
`R` light amount, `G` ignite time, `B` depth, and `A = 1 − bulb/2`. Alpha never goes below 0.5, because
browsers may premultiply on decode and an alpha of 0 would wipe RGB.

## 2. Runtime: `living-photo.js`

All passes run every frame. Their resolution scales with `_scale`, which adapts to the frame time.

1. **Scene pass** (linear colour, depth in alpha):
   - **Reprojection.** For each screen pixel it marches depth from near to far, finding which photo
     pixel lands there under the current camera (`srcOf`). The camera is a dolly-zoom around the focus
     depth: `s = (1 − D·wf) / (1 − D·w)`, plus a lateral offset proportional to depth. The depth range
     is compressed around the focus plane (`gain`, 0.55), because a single photo has no pixels behind
     near objects to reveal. The march takes 20 steps; when it finds a hit, 5 bisection steps between
     the last miss and the hit remove the staircase along near edges.
   - **The push-in** is mostly zoom (`1 + amount`). Only 40% of `amount` is a real dolly, which is the
     part that moves layers against each other. The frame centres on the target as it pushes.
   - **Behind near edges.** One photo has no pixels for what a moving camera would reveal behind a
     near object. The player does not invent them: it keeps the reveal narrow instead (a small
     sway, and a push-in that is only 40% real dolly), so the thin band where the ray meets the
     depth slope stays a few pixels wide and is hidden in the depth-of-field blur of the near layer.
   - **Ignition.** Each pixel mixes base → photo by `smoothstep` over its own time (`G`). Bulbs rise
     about 3× faster and get a small overshoot flash. A slow breathing on bulbs only.
   - **Stars.** Procedural, in the sky only, fading as the town lights up.
2. **Depth of field** (half resolution): a golden-angle disc gather (48 samples) in two layers.
   - This pixel's own surface and anything behind it, gathered within the larger of the two blur discs.
   - Nearer surfaces whose blur disc reaches this pixel. They are composited on top with the fraction
     of the aperture they cover, so a blurred foreground fades out over a sharp background, as with
     a real lens. Sharp things never bleed into blurred ones.
   - Each sample reads a mip level of the scene as wide as the gap between samples. This makes the
     disc a smooth integral instead of a scatter of single texels.
   - Highlights are weighted, with a clamp so that one hot texel can't ring.
   - The focus plane is animated: it racks.
3. **Bokeh sprites**: the bulb list, forward-projected with `dstOf` and drawn as soft aperture
   discs whose size follows the circle of confusion at their depth. A sprite is hidden where the
   scene in front of it is nearer: a pillar covers a far lamp's disc.
4. **Glow**: a bright-pass, then a separable blur at quarter resolution.
5. **Weather**: GPU particles whose position is a pure function of time (deterministic for `seek`).
   They are hidden behind nearer scene depth and lit warmer near glowing areas.
6. **Compose**: exposure, a soft ACES shoulder, vignette, grain, fade.

Camera:
- Cover-fit with a 1.06 margin, so parallax never shows an edge.
- `crane` intro: lift and zoom settle over the ignite.
- Pointer and gyro parallax, idle sway.
- Tap → `pushIn` + aperture open; tap again → `pullOut`.

Robustness:
- Context loss is restored by rebuilding every GL object from the kept images.
- IntersectionObserver plus `visibilitychange` pause rendering off-screen.
- `prefers-reduced-motion` means no camera motion, a short fade, and frozen weather, stars and
  grain. The loop also sleeps once nothing changes; any API call or input wakes it (`_kick`).
- Resolution tier (`_tier`):
  - First, the long side of the photo that the element needs in device pixels (cover-fit, DPR ≤ 2).
  - Then the smallest tier that covers it, with a 10% upscale allowed.
  - Phones (coarse pointer, small screen) never load `lg`, and accept a 1.3× upscale.
- Events are dispatched from a timer after `create()` resolves. `lit` comes from the player's own
  clock, so `seek()` and `pause()` agree with it.
- Without WebGL2, two `<img>` elements crossfade with a slow CSS zoom.

## 3. Changing things safely

- After any change to `build.py`, rebuild one photo and look at `check.jpg`.
- After a change to the player, run `node scripts/verify.mjs out/`. It fails on:
  - blank frames;
  - brightness jumps during ignition: per 1/15 s, a whole-frame step of 9/255 or more, or 20/255 or
    more in any 1/64 region;
  - a subject outside the frame (desktop or phone) at rest;
  - a tap on the subject that does not push in, or a push-in that smears or blurs the subject (fine
    detail around the subject, measured as mean |Laplacian|, must keep at least 60% of its value);
  - a page opened in a background tab that does not play once shown;
  - `ignite()` called during the intro that cuts the frame back to dark (it must join the running
    ignition);
  - context loss that is not restored;
  - console errors;
  - lights that don't come on;
  - a real frame cost (CPU + GPU, measured with `benchmark()`, which waits for the GPU) of 16.7 ms or
    more, at desktop and phone resolution;
  - real downloaded bytes (network responses, not file sizes) over 1.5 MB on the phone viewport or
    3.5 MB on desktop;
  - a broken fallback;
  - under reduced motion, a frame that still changes, or a render loop that keeps running;
  - a black frame (mean ≤ 10/255 or spread ≤ 6) under reduced motion, with `autoplay: false`, or with
    `autoplay: 'visible'` and `ignite()` called while the scene is still below the fold;
  - an `autoplay: 'visible'` scene taller than the screen that never lights up;
  - `seek(8)` then `play()` that does not continue from 8 s;
  - `destroy()` during loading that leaves a canvas behind when a new scene is created on the element;
  - after a tap, a subject that keeps less than 70% of the detail it has in the same frame without depth
    of field, or out-of-focus areas that keep 25% or more of theirs (99th percentile of 12 px cells);
  - an element that grows without ending on the resolution its final size needs, also when it grows
    again or loses the GPU context during that load;
  - `ignite()` and `extinguish()` in any order (half-way, before a `'visible'` scene is seen, before
    loading ends) where the last call does not win;
  - in the fallback, `lit` not fired exactly once on autoplay, or an `ignite()` that never resolves;
  - on either path, an ignition put out by `extinguish()` that still fires `lit`, or whose promise
    never resolves.

  `--quick` skips the phone viewport, the background tab and the ignite-twice check; it still runs
  the API and fallback checks.

  The cost numbers come from the machine that runs the check, and the report names its GPU. They
  show that the scene is not wasteful. They do not tell you how a particular phone will perform:
  for that, open the page on the phone.
- The `scene.json` format is versioned (`version`). Keep `lightFields` in sync with `LIGHT_FIELDS` in the player.

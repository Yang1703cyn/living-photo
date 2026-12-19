---
name: living-photo
description: "Turn one still photo into a living 2.5D scene for the web — real depth parallax as the camera drifts and follows the pointer/gyro, the lights of a night photo switching on building by building, optical bokeh with tap-to-focus push-in, optional snow or rain, all in one dependency-free WebGL2 file with an <img> fallback. Use when the user wants to animate, bring to life, add parallax/depth/3D/2.5D to, or make a \"living photo\" / cinemagraph-like hero, header, landing page or greeting card from a picture — especially night cities, streets, Christmas lights, festivals, bridges and lit houses — or asks for a \"photo that lights up\", Ken Burns that looks 3D, or 照片动起来 / 2.5D 夜景 / 视差 / 景深 / 亮灯. Runs locally: one command, no API keys, no GPU."
license: MIT
compatibility: "Needs uv (or Python 3.10+ with numpy, opencv-python-headless, pillow, onnxruntime) and ~100 MB disk for the depth model, downloaded once. verify.mjs needs Node 18+ and Playwright. The output runs in any modern browser."
---

# living-photo

One photo in, a folder out that you can open, host or embed:

```
out/
  index.html          ready-to-open page (full-bleed, Lights / Snow / replay buttons)
  living-photo.js     the player: one ES module, zero dependencies, about 22 KB gzipped
  living-photo.d.ts   TypeScript types for it
  sm|md|lg-*.jpg/webp three resolutions (1280 / 1800 / 2560 px); the player downloads one
  scene.json          lights, subject, saliency, sky
  check.jpg           contact sheet of every intermediate map (for you; don't ship it)
```

What the viewer sees:
1. The town at dusk, lights off.
2. Windows, lamps and light strings switch on block by block, starting at the subject.
3. The camera settles and keeps breathing; the parallax follows the mouse or the phone's tilt.
4. A tap (or Enter) racks focus and pushes in, with real bokeh discs on the lights.

## Before you start: what to settle with the user

Decide these yourself when the request already answers them. Ask only for what is missing, all in one message:

- **Which photo.** If none was given, ask for one. Don't use a stock photo unless the user asks for one.
  If the photo is not the user's own, they need the right to publish it: say so, and put a credit next to it.
- **Day or night.** In a daylight photo there are no lights to switch on: you get parallax and bokeh only.
  Say this before building. Offer a night or blue-hour photo of the same place if they have one.
- **Where it goes.** Two choices, defaulting to the standalone page:
  - a standalone page: ship `out/` as it is;
  - embedded in their site: copy `out/` into its static files and add the 2-line embed below.
- **Extras.** Snow or rain, when it plays (`autoplay: 'visible'` for a section lower down the page),
  and text over it. Default: no weather, the intro plays on load, no text.

## Workflow

`SKILL_DIR` below is this skill's folder: the one that holds this SKILL.md. Run the commands from
the user's project folder and give the photo's path as it is from there.

1. **Build.** One command. The depth model (Depth Anything V2 Small, Apache-2.0, ~95 MB) downloads
   on the first run and is checked by SHA-256.
   ```bash
   uv run "$SKILL_DIR/scripts/build.py" photos/street.jpg -o public/street
   ```
   It takes 10–40 s on a laptop CPU. Without `uv`, run
   `pip install numpy opencv-python-headless pillow onnxruntime`, then `python "$SKILL_DIR/scripts/build.py" …`.

   | Flag | Default | What it does |
   |---|---|---|
   | `-o, --out` | `<photo>-living/` | Output folder. |
   | `--focus u,v` | auto | The subject, in 0..1 from top-left. The push-in target, where the lights start, and what a phone frames. |
   | `--ignite` | `blocks` | How the lights come on. `blocks`: from the subject outward, block by block, slightly random. `sweep`: left → right. `rise`: bottom → top. `focus`: rings out from the subject, no randomness. |
   | `--tiers` | `sm,md,lg` | Which resolutions to write. Tiers larger than the photo are skipped. |
   | `--no-sky` | off | The photo shows no sky (a facade, a courtyard). Only needed when tile 7 marks something. |
   | `--seed` | 7 | Randomness of the `blocks` order. The same seed gives the same film. |
   | `--title` | file name | `<title>` of the bundled index.html. |
   | `--no-page` | off | Write only the assets, no index.html, .js or .d.ts. |

   Env vars: `LIVING_PHOTO_CACHE` sets the model folder. `HF_ENDPOINT` sets a Hugging Face mirror,
   e.g. `https://hf-mirror.com` where huggingface.co is slow.

2. **Look at `out/check.jpg` before anything else.** Check these tiles, in order:
   - **2 base:** the scene with its lights off. It should read as the same place, darker, with dark windows.
   - **3 depth:** near is red. The sky should be far, and the foreground near and warm.
   - **7 sky:** white is sky. Nothing on a roof or a tree should be white.
   - **5 ignite order:** soft colour fields that follow buildings. Blue switches on first.
   - **6 bulbs + focus:** green circles on light sources, the magenta cross on the subject.

   If a tile is wrong, go to [Troubleshooting](#troubleshooting).

3. **See it move.** Browsers block ES modules on `file://`, so serve the folder:
   ```bash
   python3 -m http.server -d public/street 8000      # then open http://localhost:8000
   ```

4. **Verify it the way a person would, then look at the pictures yourself.** One command checks a
   desktop and a phone viewport. It looks at:
   - the timeline frames;
   - the real download bytes per device;
   - flicker per region;
   - the subject is in the frame, on both screens;
   - tap-to-focus: it pushes in, the subject stays sharp, and what is out of focus is really blurred;
   - a page opened in a background tab, and `ignite()` called during the intro;
   - the real CPU+GPU frame cost;
   - GPU context loss;
   - the no-WebGL fallback;
   - reduced motion, `autoplay: false` and `autoplay: 'visible'` (a lit frame, never black; a scene
     taller than the screen too);
   - `seek()` then `play()`, `destroy()` while loading, an element that grows, and `extinguish()`
     during an ignition or before the scene is seen or loaded (WebGL and fallback).

   It exits 1 if anything fails. Run it where Playwright is installed:
   ```bash
   npm i -D playwright && npx playwright install chromium     # once
   node "$SKILL_DIR/scripts/verify.mjs" public/street          # add --gif for film.webp + film.gif
   ```
   It writes `public/street/verify/`: `sheet-desktop.jpg`, `sheet-phone.jpg`, `push-*.jpg`, `still-*.jpg`,
   `fallback-nogl.jpg` and `report.json`. Open the sheets and the push shots.

   A pass means it works. It does not mean it looks good. You still check two things:
   - the lights-off frames read as the same place;
   - nothing smears near edges in `push-*.jpg`.

5. **Clean up and hand over.** Delete `check.jpg` and `verify/` from what gets deployed, then go
   through the [self-check](#self-check-before-you-hand-it-over).

## Embedding

```html
<div data-living-photo="/street/" data-weather="snow" style="height:100vh"></div>
<script type="module" src="/street/living-photo.js"></script>
```

**Data attributes** (all optional):

| Attribute | Value |
|---|---|
| `data-weather` | `snow` or `rain` |
| `data-autoplay` | `visible` or `false` |
| `data-focus` | `0.6,0.45` |
| `data-strength` | `0.7` |
| `data-bokeh` | `0`–`1` |
| `data-quality` | `low` or `high` |
| `data-tap` | `false` |
| `data-gyro` | `false` |
| `data-stars` | `false` |
| `data-webgl` | `false`: always the `<img>` fallback |
| `data-glow` | `0.8` |
| `data-exposure` | `1.1` |
| `data-sway` | `0.5` |
| `data-intro` | `dolly` or `none` |
| `data-alt` | text |

The instance is on `el.livingPhoto`. Elements added later (single-page apps) mount themselves; to
mount by hand, call `LivingPhoto.mountAll(root)`.

```js
import { LivingPhoto } from '/street/living-photo.js';
const lp = await LivingPhoto.create(document.querySelector('#hero'), {
  src: '/street/',                   // the folder with scene.json
  autoplay: true,                    // true: intro on load · 'visible': when scrolled into view · false: lit and still
  weather: 'none',                   // 'snow' | 'rain'
  focus: 'auto',                     // or { u: 0.6, v: 0.45 }
  ignite: { delay: 1, duration: 4.2, flash: 0.55 },
  camera: { intro: 'crane', sway: 1, pointer: 1, gyro: true, strength: 1, tapToFocus: true },
  bokeh: 1, stars: true,
  grade: { exposure: 1, vignette: 0.35, grain: 0.035, glow: 0.55 },
  quality: 'auto',                   // 'high' | 'low'
  webgl: true,                       // false: always use the <img> fallback
  alt: 'Petit Champlain street at night',
});
if (lp.gl === null) console.log('fallback:', lp.failed);   // no WebGL2, or a wrong src
lp.addEventListener('lit', () => {/* every light is on */});
```

| Method | What it does |
|---|---|
| `ignite({delay, duration, flash})` | Switches the lights on block by block. Resolves (and fires `lit`) when the last one is on; at once if they already are. A call during a running ignition joins it (its options are ignored). A scene off screen does not render, so `lit` fires once it is scrolled into view. |
| `extinguish(sec)` | Fades every light out, and the last call wins: called before the scene has loaded or been seen, it cancels the intro and the scene stays dark until `ignite()`. An ignition it interrupts ends without `lit`; its `ignite()` promise resolves at once. |
| `pushIn(u, v, {duration, amount})` | Racks focus to that point of the photo and pushes in. With no arguments, it pushes in on the subject. |
| `pullOut({duration})` | Back to the wide shot. |
| `focusAt(u, v, sec)` | Racks focus there without moving the camera. |
| `setWeather('snow' \| 'rain' \| 'none', sec)` | Fades the weather in or out. |
| `seek(t)` · `play()` · `pause()` | Deterministic time, for recording and tests. |
| `benchmark(n)` | Real CPU+GPU milliseconds per frame. |
| `destroy()` | Removes only what it added, frees the GPU and settles pending promises. Auto-mounted scenes destroy themselves when their element is removed. |

Events: `ready`, `lit`, `push`, `pull`, `fallback` (`detail.reason`). They fire after `create()`
resolves, so a listener added right after it hears them.

**Input:**
- Click or tap pushes in, again pulls out. On iOS, the first tap also asks for tilt permission.
- Enter or Space pushes in, Escape pulls out. The canvas is focusable.

The element needs a size. The canvas cover-fits it, so on a narrow phone screen it shows a column:
always one that contains the subject, and among those the one with the most light. Types are in `living-photo.d.ts`.

## Decisions it makes for you

| Situation | What happens | Change it with |
|---|---|---|
| Which part is the subject | The densest cluster of lights, preferring the middle and mid-distance | `--focus` · `focus` |
| Order the lights come on | From the subject outward, block by block; at the same distance, blocks at the subject's depth first | `--ignite`, `--seed` |
| Day photo (night score < 0.15) | No lights-off pass: parallax, bokeh and weather only | Use a night photo |
| Which resolution downloads | Phones: `md` at most, usually `md` on today's high-density screens (0.6–1.4 MB for the examples). Desktops: the smallest tier that isn't upscaled. If the element grows later, the next tier loads in the background and swaps in | `quality: 'low' \| 'high'`, `--tiers` |
| A slow device | Render scale drops step by step, to 55% at most | `quality: 'low'`, `bokeh: 0` |
| `prefers-reduced-motion` | The camera holds still. The lights fade in once, without a flash. Weather, stars and grain freeze, and the render loop sleeps | Nothing to do |
| No WebGL2, or the GPU is lost | An `<img>` crossfade with a slow zoom. A lost GPU context is restored automatically | `webgl: false` forces the fallback (`?nogl` on the bundled page) |

Player tuning that matters most:
- `camera.strength`: parallax amount. Lower it (0.5–0.7) when big objects stand close to the lens.
- `ignite.duration`: 3–6 s feels natural; under 2 s looks like a switch, not a town.
- `grade.glow`: bloom around lights. 0.8 is dreamy, 0.3 is crisp and architectural.
- `bokeh: 0`: no depth of field. Cheaper, and the push-in becomes a plain zoom.

## Troubleshooting

Start from what you see. Each item names the check.jpg tile to look at.

- **Something smears or stretches near an edge while the camera moves.**
  - Cause: the depth there is wrong, or an object is very close. Look at tile 3.
  - Fix: lower `camera.strength`.
  - For a close subject, also pass `--focus` on it. The camera pivots on the focus plane, so the subject itself stays still.
- **The lights-off frame still shows bright windows or lamp glow.** Tile 4 is dark on those pixels.
  - Cause: warm, low-contrast blue-hour lighting can escape detection.
  - Fix: use a darker exposure of the same scene, or accept a softer ignite.
- **A roof or tree stays dark, or the sky flashes.**
  - Cause: tile 7 marks part of a building as sky.
  - No sky in the photo at all (a wall fills the top, and stars appear on it): build with `--no-sky`.
  - Otherwise crop the photo so the sky is one connected region at the top. If that is not enough, report it with the photo.
- **The lights come on in an odd order.**
  - Check tile 5 first.
  - Fix: `--ignite focus` (rings from the subject) or `--ignite rise`. Both are geometric, with no randomness. Or try another `--seed`.
- **The wrong subject, or a phone frames the wrong part.**
  - Check tile 6 (the magenta cross).
  - Fix: pass `--focus u,v`.
- **Faint vertical streaks in the blur at the very edge of the frame when pushed in.**
  - Cause: a near object is cut off by the frame, and the photo has nothing beyond it to blur with.
  - Fix: crop the photo so the object is fully in or fully out, or lower `bokeh`.
- **A bokeh disc floats over a plain wall when pushed in.**
  - Cause: a bright, pale highlight was taken for a bulb (tile 6, a green circle there).
  - Fix: `bokeh: 0.6` makes the discs smaller. Moving `--focus` onto that wall keeps it sharp.
- **A black box, or the bare photo with no motion.** The console says `living-photo: fallback (<reason>)`.
  - `no scene at …`: the `src` folder is wrong.
  - `WebGL2 unavailable`: the browser has no WebGL2. That is expected on very old devices.
  - Page opened on `file://`: serve the folder instead (step 3).
- **Black, and the console names no fallback.** The player is running but draws nothing visible.
  - Run `node "$SKILL_DIR/scripts/verify.mjs" <folder> --quick` on the scene: even the quick run
    reports whether the frames are lit (`mean`, `spread`) under autoplay, `autoplay: false`,
    `'visible'` and reduced motion.
  - Check that the element has a size (a `height`); a 0-px box shows nothing.
  - `scene.json` from another version: the console says so (`fields per light`); rebuild it.
- **Jank on an old phone.** Set `quality: 'low'` and `bokeh: 0`, and build with `--tiers sm`.
- **The model download fails** (offline, firewall, slow network). Pick one:
  - Set `HF_ENDPOINT` to a mirror.
  - Download the file yourself: the URL is printed in the error. Save it as `~/.cache/living-photo/depth-anything-v2-small.onnx`.

## Good photos for it

These work best:
- night or blue hour;
- depth: a street, a square, a bridge over water, a house behind a garden;
- visible light sources: windows, lamps, light strings.

Landscape and portrait photos both work, phone photos included.

These are weak:
- a flat facade shot head-on (little parallax);
- heavy fog;
- a photo already blown out to white;
- portraits of people (switching lights on means nothing there).

## Self-check before you hand it over

- [ ] Looked at `check.jpg`:
  - base is dark and recognisable;
  - the sky mask is clean;
  - bulbs sit on lights;
  - the cross is on the subject.
- [ ] `verify.mjs` printed `all … checks passed`, and you opened both sheets and both push shots.
- [ ] Deleted `check.jpg` and `verify/` from the deploy. (The build re-encodes the photo, so no EXIF or GPS goes out.)
- [ ] Credited the photographer if the photo isn't the user's own.
- [ ] Told the user what to tune if they want more or less motion (`camera.strength`) or a different start (`--focus`).

More:
- [references/how-it-works.md](references/how-it-works.md): the pipeline and the shaders, for changing them.
- [references/recipes.md](references/recipes.md): hero with text, scroll-triggered, greeting card, React, Vue, recording a video.

<div align="center">

# living-photo

**One photo in. A living 2.5D night scene out.**

Real depth parallax · the town's lights switching on block by block · optical bokeh on tap · snow  
One command, one dependency-free WebGL2 file, no GPU, no API keys.

[![MIT](https://img.shields.io/badge/license-MIT-e8c27a)](LICENSE) [![Claude Code skill](https://img.shields.io/badge/Claude%20Code-skill%20%2B%20plugin-d97757)](#use-it-as-a-skill-claude-code-and-other-agents) [![CI](https://github.com/Yang1703cyn/living-photo/actions/workflows/ci.yml/badge.svg)](https://github.com/Yang1703cyn/living-photo/actions/workflows/ci.yml) ![zero dependencies](https://img.shields.io/badge/player-0%20deps%20%C2%B7%2022%20KB%20gz-7aa2e8)

[**Live demo**](https://yang1703cyn.github.io/living-photo/) · [中文说明](README.zh-CN.md) · [How it works](skills/living-photo/references/how-it-works.md)

<img src="docs/media/hero.webp" width="960" alt="A still photo of the Chain Bridge in Budapest comes alive: the lights switch on, the camera drifts in depth, then pushes in with bokeh">

</div>

## What it does

<table>
<tr>
<td width="33%"><img src="docs/media/step-photo.jpg" alt="The input photo"><br><sub><b>1 · Your photo.</b> Any night or blue-hour shot with lights in it.</sub></td>
<td width="33%"><img src="docs/media/step-base.jpg" alt="The generated lights-off version"><br><sub><b>2 · Lights off,</b> generated: dark windows, lamps out, moonlit stone, a clean sky.</sub></td>
<td width="33%"><img src="docs/media/step-push.jpg" alt="Tap to focus: push-in with bokeh"><br><sub><b>3 · Alive.</b> The lights come back block by block; tap to rack focus and push in.</sub></td>
</tr>
</table>

- **Lights that switch on.** It finds every window, lamp and light string, builds the same scene with
  the lights off, and lights it back up near the subject first, building by building. A bulb pops; a
  wall washes in.
- **Real depth.** Depth Anything V2 gives every pixel a distance, so the camera moves *through* the photo:
  a crane-down intro, pointer and gyro parallax, an idle drift. On a phone held upright, it frames
  a column that always contains the subject, and among those the one with the most light.
- **Optical bokeh.** Tap anywhere: focus racks to that depth and the camera pushes in. Lights out of focus
  open into aperture discs.
- **Built to ship.**
  - It downloads one resolution tier sized to the screen: 0.6–1.4 MB on phones for the examples (the player itself is 22 KB gzipped).
  - A frame costs 1–3 ms of CPU+GPU on an Apple M5 laptop (measured by `verify.mjs`, which waits for the GPU; run it on your own hardware).
  - It pauses off-screen and recovers from GPU context loss.
  - It respects `prefers-reduced-motion`: everything holds still and the loop sleeps.
  - It is keyboard-accessible.
  - Without WebGL2, it falls back to an `<img>` crossfade.

## Use it as a skill (Claude Code and other agents)

**Claude Code plugin**
```
/plugin marketplace add Yang1703cyn/living-photo
/plugin install living-photo@living-photo
```

**Any agent with skills (Claude Code, Cursor, Codex, …)**
```bash
npx skills add Yang1703cyn/living-photo
```

**By hand**
```bash
git clone https://github.com/Yang1703cyn/living-photo
cp -R living-photo/skills/living-photo ~/.claude/skills/
```

Then just ask: *"make this photo come alive"*, *"turn hero.jpg into a living night scene with snow"*, *"把这张照片做成会亮灯的 2.5D 夜景"*.

## Use it directly

```bash
# 1. build (the depth model, ~95 MB, downloads once; 10–40 s on a laptop CPU)
uv run skills/living-photo/scripts/build.py photo.jpg -o out

# 2. look
python3 -m http.server -d out 8000          # http://localhost:8000

# 3. check it like a person would (desktop + phone, frame cost, push-in sharpness, fallbacks)
npm i -D playwright && npx playwright install chromium
node skills/living-photo/scripts/verify.mjs out
```

No `uv`? Run `pip install numpy opencv-python-headless pillow onnxruntime`, then `python skills/living-photo/scripts/build.py …`.

## Embed

```html
<div data-living-photo="/scenes/bridge/" data-weather="snow" style="height:100vh"></div>
<script type="module" src="/scenes/bridge/living-photo.js"></script>
```

```js
import { LivingPhoto } from './living-photo.js';
const lp = await LivingPhoto.create(el, { src: '/scenes/bridge/', autoplay: 'visible' });
lp.pushIn(0.6, 0.5);   lp.pullOut();   lp.setWeather('snow');   lp.extinguish();   lp.ignite();
```

No build step, no npm. The player can also come straight from a CDN (your scene folder stays on your site):

```html
<script type="module" src="https://cdn.jsdelivr.net/gh/Yang1703cyn/living-photo@v1.0.0/skills/living-photo/template/living-photo.js"></script>
```

Every option, method and event is in [SKILL.md](skills/living-photo/SKILL.md#embedding). Patterns for a hero
header, a greeting card, scroll-driven push-in, React and Vue, and recording a video are in
[recipes.md](skills/living-photo/references/recipes.md).

## Gallery

<img src="docs/media/gallery.webp" width="100%" alt="Four more example photos as living scenes, lights switching on: Place Royale, Petit Champlain, a Christmas tree at a hotel door, the Château Frontenac at Christmas">

None of the five was tuned by hand. Each is the output of the same command. [Open them live →](https://yang1703cyn.github.io/living-photo/)

## How it compares

| | Lights switch on | Real depth | Interactive in the page | Output | Runs |
|---|---|---|---|---|---|
| CSS Ken Burns (pan and zoom) | – | – | – | the page | browser |
| Depth-to-video tools (depth parallax renderers, phone "3D photo" apps) | – | ✓ | – | a video file | desktop or cloud |
| **living-photo** | **✓** | **✓** | **✓** tap to focus, pointer and tilt parallax | **one JS file + images** | **your laptop (CPU), then any browser** |

The lights are the point. A photo of a town at night already contains the light; living-photo takes
it away, then gives it back while you watch.

## Which photos work

| Works best | Weaker |
|---|---|
| Night or blue hour, with visible light sources | Daylight: you get parallax and bokeh, but no ignite |
| Depth: a street, a square, a bridge over water | A flat facade shot head-on |
| Phone photos are fine, landscape or portrait | Heavy fog, or a photo already blown out to white |

## How it works, in one breath

The offline pass (Python, CPU) estimates depth and finds the sky and the light sources. It then
separates albedo from illumination to make the lights-off plate, and solves for when each pixel
switches on. The result is packed into one lossless RGBA texture: light, time, depth, bulb.

The player (one WebGL2 module) reprojects the photo through a dolly-zoom camera by marching that
depth, and mixes the lights on per pixel. On top come a depth-of-field gather, instanced bokeh
discs, a glow, and weather particles.

[The details →](skills/living-photo/references/how-it-works.md)

## Credits

- Depth: [Depth Anything V2 Small](https://github.com/DepthAnything/Depth-Anything-V2) (Apache-2.0), as
  [ONNX](https://huggingface.co/onnx-community/depth-anything-v2-small). It is downloaded at run time,
  not bundled.
- Example photos: CC0 1.0, by Wilfredo Rodríguez (Wilfredor) on Wikimedia Commons. See
  [CREDITS.md](examples/photos/CREDITS.md).
- Code: MIT.

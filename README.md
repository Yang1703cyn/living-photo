<h1 align="center"><a href="https://yang1703cyn.github.io/living-photo/"><img src="docs/media/hero.webp" width="100%" alt="living photo, written in lights over the Chain Bridge in Budapest. The city lights up, then the camera pushes in and the far lights melt into bokeh"></a></h1>

<h3 align="center">Give it one photo of a town at night.<br>It turns the lights off, then lets them come back on while you watch.</h3>

<p align="center">
<a href="https://yang1703cyn.github.io/living-photo/"><img src="docs/media/button-demo.png" height="46" alt="Open the live demo"></a>&nbsp;
<a href="#light-your-own-photo"><img src="docs/media/button-install.png" height="46" alt="Install the skill"></a>&nbsp;
<a href="docs/README.zh-CN.md"><img src="docs/media/button-zh.png" height="46" alt="中文说明"></a>
</p>

<br>

A Claude skill and a 22 KB WebGL2 player. You get a real scene on your page, not a video: the camera drifts through the photo in depth, follows the pointer or the tilt of a phone, and racks focus wherever you tap. It needs no GPU to build, no API key, and the player has no dependencies.

<br>

## One command takes the photo apart

<img src="docs/media/layers.webp" width="100%" alt="One photo splits into five panels: your photo, how far away everything is, the lights off, who lights first, every lamp">

From a single JPEG, it works out how far away everything is, what the place looks like with the lights off, which block should light up first, and where every lamp is. The player puts the layers back together, sixty times a second.

<br>

## Five photos, the same command, nothing tuned

<p align="center">
<a href="https://yang1703cyn.github.io/living-photo/place-royale/"><img src="docs/media/film-place-royale.webp" width="49.6%" alt="Place Royale, Québec: the square lights up, then the camera pushes in on the houses"></a>
<a href="https://yang1703cyn.github.io/living-photo/petit-champlain/"><img src="docs/media/film-petit-champlain.webp" width="49.6%" alt="Petit Champlain, Québec: a stone street lights up and the far lamps turn into bokeh"></a>
<a href="https://yang1703cyn.github.io/living-photo/port-royal-christmas/?weather=snow"><img src="docs/media/film-port-royal-christmas.webp" width="32.9%" alt="A Christmas tree at a hotel door lights up in falling snow"></a>
<a href="https://yang1703cyn.github.io/living-photo/frontenac-christmas/"><img src="docs/media/film-frontenac-christmas.webp" width="32.9%" alt="Château Frontenac lights up in red and green"></a>
<a href="https://yang1703cyn.github.io/living-photo/chain-bridge/?weather=snow"><img src="docs/media/film-chain-bridge.webp" width="32.9%" alt="The Chain Bridge in Budapest, framed for a phone, in falling snow"></a>
</p>

<p align="center">Click any of them to walk into the live scene. Snow is one option. On a phone, the frame finds the subject by itself.</p>

<br>

## Light your own photo

Install the skill, in Claude Code or any agent that reads skills:

```bash
npx skills add Yang1703cyn/living-photo
```

Then ask for it in your own words:

> Make this photo come alive, with snow.

Claude builds the scene, checks it on a desktop and a phone, looks at the pictures, and puts it on your page.

<details>
<summary><b>Install it as a Claude Code plugin, or by hand</b></summary>
<br>

```
/plugin marketplace add Yang1703cyn/living-photo
/plugin install living-photo@living-photo
```

```bash
git clone https://github.com/Yang1703cyn/living-photo
cp -R living-photo/skills/living-photo ~/.claude/skills/
```
</details>

<details>
<summary><b>Run it without an agent</b></summary>
<br>

```bash
# the depth model (about 95 MB) downloads once; a photo then takes 10 to 40 s on a laptop CPU
uv run skills/living-photo/scripts/build.py photo.jpg -o out

# look at it on http://localhost:8000
python3 -m http.server -d out 8000

# check it on a desktop and a phone: frame cost, sharpness, fallbacks
npm i -D playwright && npx playwright install chromium
node skills/living-photo/scripts/verify.mjs out
```

No `uv`? Run `pip install numpy opencv-python-headless pillow onnxruntime`, then call `build.py` with `python`.
</details>

<br>

## Put it on your page

```html
<div data-living-photo="/scenes/bridge/" data-weather="snow" style="height:100vh"></div>
<script type="module" src="/scenes/bridge/living-photo.js"></script>
```

Or direct it like a film:

```js
import { LivingPhoto } from './living-photo.js';

const lp = await LivingPhoto.create(el, { src: '/scenes/bridge/', autoplay: 'visible' });
await lp.ignite();          // the lights come on
await lp.pushIn(0.6, 0.5);  // focus there and move in
lp.setWeather('snow');
await lp.extinguish();      // good night
```

There is no build step and nothing to install. The player can also come from a CDN, while your scene folder stays on your site:

```html
<script type="module" src="https://cdn.jsdelivr.net/gh/Yang1703cyn/living-photo@v1.0.0/skills/living-photo/template/living-photo.js"></script>
```

Every option, method and event is in [SKILL.md](skills/living-photo/SKILL.md#embedding). The [recipes](skills/living-photo/references/recipes.md) cover a hero header, a greeting card, a scroll-driven push-in, React and Vue, and recording a video.

<br>

## Safe to ship

| | |
|---|---|
| **Download** | 0.6 to 1.4 MB on a phone for the five examples. One resolution loads, sized to the screen |
| **Frame cost** | 1 to 3 ms of CPU and GPU on an Apple M5 laptop. Run `verify.mjs` to measure yours |
| **Off screen** | The loop stops. A lost GPU context comes back by itself |
| **Reduced motion** | Everything holds still, and the loop sleeps |
| **No WebGL2** | Two images and a crossfade, with the same API |
| **Keyboard** | Enter focuses on the subject, Escape pulls back |

## Which photos work

| Works best | Weaker |
|---|---|
| Night or blue hour, with visible light sources | Daylight: you get depth and bokeh, but no lights coming on |
| Depth: a street, a square, a bridge over water | A flat facade shot head-on |
| Phone photos, landscape or portrait | Heavy fog, or highlights blown out to white |

<details>
<summary><b>How it compares with other ways to move a photo</b></summary>
<br>

| | Lights switch on | Real depth | Interactive | What you get |
|---|---|---|---|---|
| CSS pan and zoom | no | no | no | the page itself |
| Depth-to-video tools and phone "3D photo" apps | no | yes | no | a video file |
| **living-photo** | **yes** | **yes** | **yes** | **one JS file and images** |
</details>

<details>
<summary><b>How it works</b></summary>
<br>

The offline pass (Python, CPU) estimates depth and finds the sky and the light sources. It separates what things look like from how they are lit, which gives the lights-off plate, and works out when each pixel should switch on. Light, time, depth and lamps are packed into one lossless RGBA texture.

The player reprojects the photo through a dolly-zoom camera by marching that depth, and mixes the lights on per pixel. On top come a depth-of-field gather, instanced bokeh discs, a glow and weather.

[Read the details](skills/living-photo/references/how-it-works.md).
</details>

<br>

## Credits

The photos are CC0, by Wilfredo Rodríguez (Wilfredor) on Wikimedia Commons: [sources and notes](examples/photos/CREDITS.md). The night sky above the bridge was extended to make room for the title. Depth comes from [Depth Anything V2 Small](https://github.com/DepthAnything/Depth-Anything-V2) (Apache-2.0), in its [ONNX version](https://huggingface.co/onnx-community/depth-anything-v2-small), downloaded at run time. The code is [MIT](LICENSE).

[![ci](https://github.com/Yang1703cyn/living-photo/actions/workflows/ci.yml/badge.svg)](https://github.com/Yang1703cyn/living-photo/actions/workflows/ci.yml)

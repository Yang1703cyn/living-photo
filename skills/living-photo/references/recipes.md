# Recipes

Copy-paste patterns for common uses. Each one assumes you built a scene folder with `scripts/build.py`
and copied it to where your site serves static files (here `/scenes/town/`).

## Hero header with text on top

```html
<section class="hero">
  <div data-living-photo="/scenes/town/" data-alt="Old town at night"></div>
  <div class="hero-text"><h1>Winter Market</h1><p>Dec 1 – 24 · Old Town</p></div>
</section>
<script type="module" src="/scenes/town/living-photo.js"></script>
<style>
  .hero { position: relative; height: min(100svh, 900px); }
  .hero > [data-living-photo] { position: absolute; inset: 0; }
  .hero-text { position: absolute; left: 6vw; bottom: 10vh; color: #fff8ec; pointer-events: none;
               text-shadow: 0 2px 24px rgba(0,0,0,.55); }
</style>
```

`pointer-events: none` on the text keeps tap-to-focus working through it. To turn tap-to-focus off
(for example when the hero is a link), use the JS form with `camera: { tapToFocus: false }`.

## Light up when scrolled into view

```html
<div data-living-photo="/scenes/town/" data-autoplay="visible" style="height:80vh"></div>
```

The town waits dark until a third of it (or of the screen, if it is taller than the screen) is in view, then runs the intro. Off-screen, it stops
rendering on its own.

## Single-page apps

Elements with `data-living-photo` that are added later mount themselves; the instance is on
`el.livingPhoto`. When such an element leaves the page (your router swaps the view), the scene
destroys itself and frees the GPU; moving the element within the page does not. Scenes you made
yourself with `LivingPhoto.create()` are yours: call `destroy()` when you are done (it removes only
what it added and settles any pending promise).

## Greeting card: lights on a click, then snow

```js
import { LivingPhoto } from '/scenes/town/living-photo.js';
const lp = await LivingPhoto.create(card, { src: '/scenes/town/', autoplay: false, camera: { intro: 'none' } });
await lp.extinguish(0);                         // start dark
button.onclick = async () => {
  await lp.ignite({ duration: 5 });             // resolves when the last block is on
  lp.setWeather('snow', 3);
  lp.pushIn();                                  // to the auto-detected subject
};
```

## Scroll-driven push-in

```js
const lp = await LivingPhoto.create(el, { src: '/scenes/town/', camera: { tapToFocus: false } });
let inside = false;
new IntersectionObserver(([e]) => {
  const deep = e.intersectionRatio > 0.9;
  if (deep && !inside) lp.pushIn(); else if (!deep && inside) lp.pullOut();
  inside = deep;
}, { threshold: [0, 0.9, 1] }).observe(el);
```

## React

```jsx
import { useEffect, useRef } from 'react';
import { LivingPhoto } from './living-photo.js';   // copy the file into your src

export function Living({ src, ...options }) {
  const ref = useRef(null);
  useEffect(() => {
    let lp, dead = false;
    LivingPhoto.create(ref.current, { src, ...options }).then((x) => { lp = x; if (dead) lp.destroy(); });
    return () => { dead = true; lp?.destroy(); };   // StrictMode-safe: each instance removes only its own canvas
  }, [src]);
  return <div ref={ref} style={{ position: 'relative', height: '100vh' }} />;
}
```

## Vue 3

```vue
<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { LivingPhoto } from './living-photo.js';
const props = defineProps({ src: String });
const el = ref(null); let lp, gone = false;
onMounted(async () => {
  const x = await LivingPhoto.create(el.value, { src: props.src });
  if (gone) x.destroy(); else lp = x;   // unmounted while it was loading
});
onBeforeUnmount(() => { gone = true; lp?.destroy(); });
</script>
<template><div ref="el" style="position:relative;height:100vh" /></template>
```

## Record a video or GIF

The player has a deterministic clock: `seek(t)` renders exactly the frame at `t` seconds, whatever
the machine's speed. `verify.mjs --gif` uses it to record the film:
- the intro (7.5 s);
- the tap-to-focus push-in and a hold (4.6 s);
- at 12 fps, with grain off.

It then writes `verify/film.webp` and `verify/film.gif`, with the last frames cross-faded into the
first so the loop has no hard cut.

```bash
node scripts/verify.mjs out/ --quick --gif
uv run scripts/make_gif.py out/verify/frames --width 1100 --out hero.gif           # other size / speed
ffmpeg -framerate 12 -pattern_type glob -i 'out/verify/frames/*.png' \
       -c:v libx264 -pix_fmt yuv420p -crf 18 film.mp4                            # if you have ffmpeg
```

For another length or viewport, copy `film()` in `verify.mjs`. It is a plain loop of `seek` plus a
screenshot.

## Several scenes on one page

Every `data-living-photo` element is its own scene. Only the ones on screen render. On phones, keep
two or three per page at most: each holds its textures on the GPU.

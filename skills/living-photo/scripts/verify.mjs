#!/usr/bin/env node
/**
 * living-photo / verify.mjs — look at a built scene the way a person would, and measure it.
 *
 *   node scripts/verify.mjs photo-living/            # desktop + phone: frames, cost, fallbacks, bytes
 *   node scripts/verify.mjs photo-living/ --quick    # desktop only, plus the API and fallback checks
 *   node scripts/verify.mjs photo-living/ --gif      # + photo-living/verify/film.webp and film.gif
 *   node scripts/verify.mjs photo-living/ --ci       # no GPU (CI): report frame cost, don't judge it
 *
 * Writes <scene>/verify/:
 *   sheet-desktop.jpg, sheet-phone.jpg   timeline contact sheets (t = 0.3 … 9 s)
 *   still-*.jpg, push-*.jpg              the settled frame, and after a tap (push-in + bokeh)
 *   fallback-nogl.jpg                    what browsers without WebGL2 show
 *   report.json                          every check and number (bytes, ms, renderer)
 * Exit code 1 if any check fails.
 *
 * Needs Playwright:  npm i -D playwright && npx playwright install chromium
 * (run this from the folder where you installed it, or install it globally)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const dir = path.resolve(args.find((a) => !a.startsWith('--')) || '.');
const flag = (f) => args.includes(f);
if (!fs.existsSync(path.join(dir, 'scene.json'))) {
  console.error(`no scene.json in ${dir} — run scripts/build.py first`);
  process.exit(2);
}
let chromium;
try { ({ chromium } = await import('playwright')); } catch {
  // also look next to the current folder (npm i -D playwright in the user's project)
  try { ({ chromium } = createRequire(path.join(process.cwd(), 'noop.js'))('playwright')); } catch {
    console.error('Playwright is not installed. Run:  npm i -D playwright && npx playwright install chromium');
    process.exit(2);
  }
}

// ---- tiny static server (no caching surprises, correct MIME types)
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const p = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
  const type = MIME[path.extname(p)] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const out = path.join(dir, 'verify');
fs.mkdirSync(out, { recursive: true });

const report = { scene: path.basename(dir), when: new Date().toISOString(), checks: [], numbers: {} };
// --ci: machines without a GPU render in software, so frame-cost checks only report their number
const soft = (name) => flag('--ci') && /frame cost/.test(name);
const check = (name, ok, detail = '') => {
  if (soft(name) && !ok) { ok = true; detail += ' (not judged: --ci)'; }
  report.checks.push({ name, ok, detail });
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${detail ? '  — ' + detail : ''}`);
};

// a real GPU where there is one (headless Chromium otherwise falls back to software rendering)
const gpuArgs = ['--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])];
const browser = await chromium.launch({ args: gpuArgs }).catch(() => chromium.launch());
const PATIENCE = flag('--ci') ? 60000 : 8000;   // software rendering takes about a second per frame
const TIMES = [0.3, 1.2, 2.0, 2.8, 3.6, 4.6, 6.0, 9.0];

async function open(viewport, query = 'clean', { mobile = false, reducedMotion } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, reducedMotion });
  const page = await ctx.newPage();
  const errors = [], bytes = { n: 0, files: {} };
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  // what the browser really downloads (not what is in the folder)
  page.on('response', async (r) => {
    try { const b = await r.body(); bytes.n += b.length; bytes.files[new URL(r.url()).pathname.slice(1)] = b.length; } catch {}
  });
  await page.goto(base + 'index.html?' + query);
  await page.waitForFunction(() => window.__lp, null, { timeout: 30000 + PATIENCE });
  await page.waitForLoadState('networkidle');
  return { ctx, page, errors, bytes };
}

// luminance on a 64x64 grid: mean, spread, and the 8x8 block means (for local flicker)
async function grid(page, buf) {
  return page.evaluate(async (b64) => {
    const im = new Image(); im.src = 'data:image/png;base64,' + b64; await im.decode();
    const c = new OffscreenCanvas(64, 64), x = c.getContext('2d'); x.drawImage(im, 0, 0, 64, 64);
    const d = x.getImageData(0, 0, 64, 64).data, blocks = new Array(64).fill(0);
    for (let y = 0; y < 64; y++) for (let X = 0; X < 64; X++) {
      const i = (y * 64 + X) * 4; blocks[(y >> 3) * 8 + (X >> 3)] += (0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]) / 64;
    }
    return blocks;
  }, buf.toString('base64'));
}

// blank / black / flat frame detector (screenshot -> mean & spread of luminance, computed in page)
async function stats(page, buf) {
  return page.evaluate(async (b64) => {
    const im = new Image(); im.src = 'data:image/png;base64,' + b64; await im.decode();
    const c = new OffscreenCanvas(64, 64), x = c.getContext('2d'); x.drawImage(im, 0, 0, 64, 64);
    const d = x.getImageData(0, 0, 64, 64).data; let s = 0, s2 = 0;
    for (let i = 0; i < d.length; i += 4) { const l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]; s += l; s2 += l * l; }
    const n = d.length / 4, m = s / n; return { mean: m, sd: Math.sqrt(Math.max(0, s2 / n - m * m)) };
  }, buf.toString('base64'));
}

// mean |Laplacian| in a square window (sx, sy in 0..1 of the screenshot): how much fine detail is there
async function sharpness(page, buf, sx, sy, half = 48) {
  return page.evaluate(async ({ b64, sx, sy, half }) => {
    const im = new Image(); im.src = 'data:image/png;base64,' + b64; await im.decode();
    const n = half * 2, c = new OffscreenCanvas(n, n), x = c.getContext('2d');
    x.drawImage(im, Math.round(sx * im.width) - half, Math.round(sy * im.height) - half, n, n, 0, 0, n, n);
    const d = x.getImageData(0, 0, n, n).data, L = (i, j) => { const k = (j * n + i) * 4; return 0.3 * d[k] + 0.59 * d[k + 1] + 0.11 * d[k + 2]; };
    let s = 0;
    for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) s += Math.abs(4 * L(i, j) - L(i - 1, j) - L(i + 1, j) - L(i, j - 1) - L(i, j + 1));
    return s / ((n - 2) * (n - 2));
  }, { b64: buf.toString('base64'), sx, sy, half });
}

// Fine detail left where the lens should have blurred it. `a` is the pushed-in frame, `b` the same
// frame without depth of field; 12 px cells whose surroundings also lie far from the focus plane (the
// edge of a blurred object may well show something sharp behind it) must lose their
// detail. Returns the 99th-percentile cell. Only detail one can see counts (a step of 24/255 or more):
// in a black sky the ratio of two noise levels means nothing.
async function blurResidue(page, a, b) {
  return page.evaluate(async ([a, b]) => {
    const px = async (b64) => {
      const im = new Image(); im.src = 'data:image/png;base64,' + b64; await im.decode();
      const c = new OffscreenCanvas(im.width, im.height), x = c.getContext('2d'); x.drawImage(im, 0, 0);
      const d = x.getImageData(0, 0, im.width, im.height).data, l = new Float32Array(im.width * im.height);
      for (let i = 0; i < l.length; i++) l[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2];
      return { l, w: im.width, h: im.height };
    };
    const A = await px(a), B = await px(b), n = 12, f = __lp._lastF, m = __lp._map, out = [];
    const coc = (x, y) => {
      const u = (x / A.w - 0.5) * m[0] + m[2], v = (y / A.h - 0.5) * m[1] + m[3];
      return Math.max(0, Math.abs(__lp._depthAt(Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v))) - f.focusD) - 0.025) * f.aperture;
    };
    const top = (P, X, Y) => {   // 98th percentile of |Laplacian| in the cell
      const v = [];
      for (let y = Y; y < Y + n; y++) for (let x = X; x < X + n; x++) { const i = y * P.w + x; v.push(Math.abs(4 * P.l[i] - P.l[i - 1] - P.l[i + 1] - P.l[i - P.w] - P.l[i + P.w])); }
      return v.sort((p, q) => p - q)[Math.floor(v.length * 0.98)];
    };
    for (let Y = n; Y < A.h - 2 * n; Y += n) for (let X = n; X < A.w - 2 * n; X += n) {
      let near = Infinity;
      for (let j = -1; j <= 2; j++) for (let i = -1; i <= 2; i++) near = Math.min(near, coc(X + i * n, Y + j * n));
      if (near < f.maxR * 0.5) continue;
      const tb = top(B, X, Y); if (tb > 24) out.push(top(A, X, Y) / tb);
    }
    out.sort((p, q) => p - q);
    return { cells: out.length, p99: out.length ? out[Math.floor(out.length * 0.99)] : 0 };
  }, [a.toString('base64'), b.toString('base64')]);
}

// contact sheet built in a browser canvas (no image libraries needed)
async function sheet(page, shots, file, cols = 4) {
  const data = shots.map((s) => ({ label: s.label, b64: s.buf.toString('base64') }));
  const b64 = await page.evaluate(async ({ data, cols }) => {
    const ims = await Promise.all(data.map(async (d) => { const im = new Image(); im.src = 'data:image/png;base64,' + d.b64; await im.decode(); return im; }));
    const tw = 480, th = Math.round(tw * ims[0].height / ims[0].width), rows = Math.ceil(ims.length / cols);
    const c = document.createElement('canvas'); c.width = tw * cols; c.height = th * rows; const x = c.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height);
    ims.forEach((im, i) => {
      const X = (i % cols) * tw, Y = Math.floor(i / cols) * th; x.drawImage(im, X, Y, tw, th);
      x.fillStyle = 'rgba(0,0,0,.6)'; x.fillRect(X, Y, 120, 24); x.fillStyle = '#fff'; x.font = '14px sans-serif'; x.fillText(data[i].label, X + 8, Y + 17);
    });
    return c.toDataURL('image/jpeg', 0.86).split(',')[1];
  }, { data, cols });
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
}

async function timeline(name, viewport, mobile) {
  const { ctx, page, errors, bytes } = await open(viewport, 'clean', { mobile });
  const gl = await page.evaluate(() => !!__lp.gl);
  const renderer = await page.evaluate(() => {
    const g = __lp.gl, e = g && g.getExtension('WEBGL_debug_renderer_info');
    return g ? g.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : g.RENDERER) : 'none';
  });
  report.numbers[`${name}.renderer`] = renderer;
  check(`${name}: WebGL2 renderer active`, gl, gl ? renderer : 'fell back to <img> — see console');
  const budget = mobile ? 1.5e6 : 3.5e6;
  report.numbers[`${name}.downloadBytes`] = bytes.n; report.numbers[`${name}.files`] = bytes.files;
  const imgs = Object.keys(bytes.files).filter((f) => /-(photo|base|data)/.test(f)).sort().join(', ');
  check(`${name}: download under ${budget / 1e6} MB`, bytes.n < budget, `${(bytes.n / 1e6).toFixed(2)} MB (${imgs})`);
  const shots = [];
  for (const t of TIMES) {
    await page.evaluate((t) => __lp.seek(t), t);
    await page.waitForTimeout(60);
    const buf = await page.screenshot();
    shots.push({ label: `t = ${t}s`, buf, st: await stats(page, buf) });
  }
  await sheet(page, shots, path.join(out, `sheet-${name}.jpg`));
  fs.writeFileSync(path.join(out, `still-${name}.jpg`), await page.screenshot({ type: 'jpeg', quality: 90 }));   // the settled frame
  const first = shots[0].st, last = shots[shots.length - 1].st;
  // (the first frames are the fade-in from black and the town before its lights: dark on purpose;
  // a narrow phone crop can sit away from where the lights start, so judge from 2.8 s on)
  check(`${name}: frames are not blank`, shots.filter((s, i) => TIMES[i] >= 2.8).every((s) => s.st.sd > 6), shots.map((s) => s.st.sd.toFixed(0)).join(' '));
  check(`${name}: lights come on (end brighter than start)`, last.mean > first.mean * 1.35, `${first.mean.toFixed(0)} -> ${last.mean.toFixed(0)}`);
  // brightness must rise smoothly: sample the ignite window at 15 fps, frame and 8x8 regions
  const g = [];
  for (let t = 0.8; t <= 6.0; t += 1 / 15) { await page.evaluate((t) => __lp.seek(t), t); g.push(await grid(page, await page.screenshot({ scale: 'css' }))); }
  const mean = (b) => b.reduce((a, v) => a + v, 0) / b.length;
  const jump = Math.max(...g.slice(1).map((b, i) => Math.abs(mean(b) - mean(g[i]))));
  const local = Math.max(...g.slice(1).map((b, i) => Math.max(...b.map((v, j) => Math.abs(v - g[i][j])))));
  report.numbers[`${name}.maxFrameStep`] = +jump.toFixed(2); report.numbers[`${name}.maxRegionStep`] = +local.toFixed(2);
  check(`${name}: ignition has no hard jumps`, jump < 9 && local < 20, `whole frame ${jump.toFixed(1)}, worst 1/64 region ${local.toFixed(1)} (/255 per 1/15 s)`);

  // tap to focus: tap the subject; the camera must push in, and the subject must stay sharp (in focus,
  // not smeared by the parallax) while what is around it changes
  const toScreen = () => page.evaluate(() => {
    const m = __lp._map, f = __lp.focus; return [(f.u - m[2]) / m[0] + 0.5, (f.v - m[3]) / m[1] + 0.5];
  });
  await page.evaluate(() => __lp.seek(9));
  const raw = await toScreen();
  check(`${name}: the subject is in the frame`, raw.every((x) => x > 0.05 && x < 0.95),
    `subject at ${raw.map((x) => x.toFixed(2)).join(', ')} of the screen`);
  const at = raw.map((x) => Math.min(0.92, Math.max(0.08, x)));
  const shot0 = await page.screenshot(), sharp0 = await sharpness(page, shot0, at[0], at[1]);
  await page.evaluate(() => { __lp.play(); });
  const vp = page.viewportSize();
  // listen first, then click: a click can overtake a script that is still on its way to a slow page
  await page.evaluate(() => { window.__pushed = false; __lp.addEventListener('push', () => { window.__pushed = true; }, { once: true }); });
  await page.mouse.click(vp.width * at[0], vp.height * at[1]);
  const pushed = await page.waitForFunction(() => window.__pushed, null, { timeout: PATIENCE }).then(() => true, () => false);
  await page.waitForTimeout(3800);
  await page.evaluate(() => __lp.pause());
  const shot1 = await page.screenshot();
  fs.writeFileSync(path.join(out, `push-${name}.jpg`), await page.screenshot({ type: 'jpeg', quality: 88 }));
  const at2 = (await toScreen()).map((x) => Math.min(0.92, Math.max(0.08, x)));
  // the same camera without grain and bokeh sprites, with and without depth of field
  const plain = async (bokeh) => {
    await page.evaluate((b) => { __lp._keep ??= [__lp.o.bokeh, __lp.o.grade.grain]; __lp.o.bokeh = b; __lp.o.grade.grain = 0; __lp.r.setLights([]); __lp._frame(); }, bokeh);
    await page.waitForTimeout(60);
    return page.screenshot();
  };
  const dof = await plain(1), noDof = await plain(0);
  const residue = await page.evaluate(() => { __lp.o.bokeh = 1; __lp._frame(); }).then(() => blurResidue(page, dof, noDof));
  await page.evaluate(() => { [__lp.o.bokeh, __lp.o.grade.grain] = __lp._keep; __lp.r.setLights(__lp.scene.lights || []); __lp._frame(); });
  const sharp1 = await sharpness(page, dof, at2[0], at2[1]), ref = await sharpness(page, noDof, at2[0], at2[1]);
  const g0 = await grid(page, shot0), g1 = await grid(page, shot1);
  const moved = g0.reduce((a, v, i) => a + Math.abs(v - g1[i]), 0) / g0.length;
  report.numbers[`${name}.push`] = {
    subjectDetail: +sharp1.toFixed(2), withoutDof: +ref.toFixed(2), wideShot: +sharp0.toFixed(2), blurResidue: +residue.p99.toFixed(3), blurredCells: residue.cells, frameChange: +moved.toFixed(2),
  };
  check(`${name}: tap pushes in, subject stays sharp`, pushed && moved > 3 && sharp1 > ref * 0.7,
    `frame changed ${moved.toFixed(1)}/255, subject keeps ${(100 * sharp1 / ref).toFixed(0)}% of its detail with depth of field on`);
  check(`${name}: what is out of focus is really blurred`, residue.p99 < 0.25,
    `${(100 * residue.p99).toFixed(0)}% of the detail left in the worst of ${residue.cells} blurred cells (99th percentile)`);
  await page.evaluate(() => __lp.play());

  // the real cost of a frame (CPU + GPU, waited for), at this viewport's resolution
  const ms = await page.evaluate(() => __lp.benchmark(40));
  report.numbers[`${name}.frameCostMs`] = +ms.toFixed(2);
  check(`${name}: frame cost under 16.7 ms (60 fps)`, ms < 16.7, `${ms.toFixed(1)} ms on ${renderer}`);

  // GPU context loss -> recovery
  const lost = await page.evaluate(async () => {
    const ext = __lp.gl.getExtension('WEBGL_lose_context'); if (!ext) return 'no-ext';
    ext.loseContext(); await new Promise((r) => setTimeout(r, 300)); ext.restoreContext(); await new Promise((r) => setTimeout(r, 800));
    return __lp.gl && !__lp.gl.isContextLost() ? 'ok' : 'lost';
  });
  const after = await stats(page, await page.screenshot());
  check(`${name}: recovers from GPU context loss`, lost === 'ok' && after.sd > 4, lost);
  check(`${name}: no console errors`, errors.length === 0, errors.slice(0, 3).join(' | '));

  if (flag('--gif') && name === 'desktop') await film(page);
  await ctx.close();
}

// a README film: the intro (7.5 s), the tap-to-focus push-in and a hold (4.6 s), at 12 fps, no grain;
// then make_gif.py turns it into film.webp + film.gif (it closes the loop with a fade to the first frame)
async function film(page) {
  const fd = path.join(out, 'frames'); fs.rmSync(fd, { recursive: true, force: true }); fs.mkdirSync(fd, { recursive: true });
  await page.reload(); await page.waitForFunction(() => window.__lp);
  await page.evaluate(() => { __lp.o.grade.grain = 0; });
  const fps = 12, n0 = Math.round(fps * 7.5), n1 = Math.round(fps * 4.6);
  let i = 0;
  const shot = async () => fs.writeFileSync(path.join(fd, `${String(i++).padStart(4, '0')}.png`), await page.screenshot());
  for (let k = 0; k < n0; k++) { await page.evaluate((t) => __lp.seek(t), 0.6 + k / fps); await shot(); }
  await page.evaluate(() => { __lp.seek(9); __lp.pushIn(); });
  for (let k = 0; k < n1; k++) { await page.evaluate((t) => __lp.seek(t), 9 + k / fps); await shot(); }
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'make_gif.py');
  const run = (cmd, a) => spawnSync(cmd, a, { stdio: 'inherit' }).status === 0;
  const a = [script, fd, '--out', path.join(out, 'film.gif'), '--fps', String(fps)];
  const ok = run('uv', ['run', '--quiet', ...a]) || run('python3', a);
  check('film encoded (film.webp, film.gif)', ok, ok ? out : 'needs uv, or python3 with pillow + numpy: see make_gif.py');
}

// ignite() called while the intro is still switching lights on (a double click on a Lights button)
// joins it: the frame must not cut back to dark
async function igniteTwice() {
  const { ctx, page } = await open({ width: 1000, height: 640 });
  await page.evaluate(() => new Promise((r) => (__lp.gl ? r() : __lp.addEventListener('ready', r, { once: true }))));
  await page.waitForFunction(() => __lp._igStart != null && __lp.now > __lp._igStart + __lp._ig.duration * 0.6, null, { timeout: 20000 + PATIENCE });
  const m0 = (await stats(page, await page.screenshot())).mean;
  await page.evaluate(() => { __lp.ignite(); });
  await page.waitForTimeout(250);
  const m1 = (await stats(page, await page.screenshot())).mean;
  check('ignite() during the intro joins it (no cut to dark)', m1 > m0 * 0.85, `mean ${m0.toFixed(0)} -> ${m1.toFixed(0)}`);
  await ctx.close();
}

// a page opened in a background tab must start playing when it is first shown (regression test)
async function backgroundTab() {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 640 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    let hidden = true;
    Object.defineProperty(document, 'hidden', { get: () => hidden });
    Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible') });
    window.__show = () => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); };
  });
  await page.goto(base + 'index.html?clean'); await page.waitForFunction(() => window.__lp);
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.__show());
  await page.waitForTimeout(7000);
  const st = await stats(page, await page.screenshot());
  const now = await page.evaluate(() => __lp.now);
  check('opened in a background tab: plays once shown', Number.isFinite(now) && st.sd > 6, `clock ${now.toFixed(1)} s, frame spread ${st.sd.toFixed(0)}`);
  await ctx.close();
}

async function fallback() {
  const { ctx, page, errors } = await open({ width: 1280, height: 800 }, 'clean&nogl');
  await page.waitForTimeout(3500);
  const buf = await page.screenshot({ type: 'jpeg', quality: 80 });
  fs.writeFileSync(path.join(out, 'fallback-nogl.jpg'), buf);
  const st = await stats(page, await page.screenshot());
  check('no-WebGL fallback shows the photo', st.sd > 4 && st.mean > 10, `mean ${st.mean.toFixed(0)}`);
  check('fallback: no console errors', errors.filter((e) => !/fallback/.test(e)).length === 0, errors.join(' | '));
  // the fallback keeps the API's promises: autoplay fires 'lit', and ignite() resolves
  const fbLit = await page.evaluate(async () => {
    const { LivingPhoto } = await import('./living-photo.js');
    __lp.destroy();
    const el = document.querySelector('.stage');
    const t0 = performance.now();
    const lp = new LivingPhoto(el, { src: './', webgl: false, ignite: { duration: 1.5 } });
    let n = 0; lp.addEventListener('lit', () => n++);
    await new Promise((r) => setTimeout(r, 4000));
    const lit = n;
    const again = await Promise.race([lp.extinguish(0.2).then(() => lp.ignite({ duration: 0.5 })).then(() => true),
      new Promise((r) => setTimeout(() => r(false), 4000))]);
    lp.destroy();
    return { lit, again, s: (performance.now() - t0) / 1000 };
  });
  check("fallback: autoplay fires 'lit' once, ignite() resolves", fbLit.lit === 1 && fbLit.again, JSON.stringify(fbLit));
  // both paths: an ignition put out half-way ends without 'lit', and its promise still resolves
  for (const q of ['clean&still&nogl', 'clean&still']) {
    const { ctx: cx, page: px } = await open({ width: 1000, height: 640 }, q);
    const r = await px.evaluate(async () => {
      let n = 0; __lp.addEventListener('lit', () => n++);
      await __lp.extinguish(0);
      const p = __lp.ignite({ duration: 2 });
      await new Promise((r) => setTimeout(r, 600));
      await __lp.extinguish(0.3);
      const settled = await Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), 3000))]);
      await new Promise((r) => setTimeout(r, 2000));
      return { lit: n, settled };
    });
    check(`${q.includes('nogl') ? 'fallback' : 'WebGL'}: extinguish() during ignition, no 'lit', promise resolves`,
      r.lit === 0 && r.settled, JSON.stringify(r));
    // the page's last call wins, whatever state the scene was in
    const webgl = !q.includes('nogl');
    const w = await px.evaluate(async (webgl) => {
      const { LivingPhoto } = await import('./living-photo.js');
      const el = document.querySelector('.stage'), wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const make = (o) => { const lp = new LivingPhoto(el, { src: './', webgl, ignite: { delay: 0, duration: 0.8 }, ...o }); lp.n = 0; lp.addEventListener('lit', () => lp.n++); return lp; };
      const level = (lp) => (lp._fb ? +getComputedStyle(lp._fb.photo).opacity : lp._igStart > 1e8 ? 0 : lp.anim.on.v);
      const up = (lp) => new Promise((r) => { lp.addEventListener('ready', r); lp.addEventListener('fallback', r); });
      const out = {};
      // dimmed half-way, brought back, put out again at once
      __lp.destroy(); let lp = make({ autoplay: true }); await up(lp); await wait(1500); lp.n = 0;
      lp.extinguish(2); await wait(700); lp.ignite(); await wait(100); lp.extinguish(0.2); await wait(1800);
      out.dimmed = [lp.n, level(lp)];
      // put out before a 'visible' scene is seen
      lp.destroy(); el.style.cssText = 'position:absolute;left:0;right:0;top:2000px;height:640px'; document.body.style.height = '4000px'; scrollTo(0, 0);
      lp = make({ autoplay: 'visible' }); await up(lp); lp.extinguish(0); scrollTo(0, 2000); await wait(1600);
      out.unseen = [lp.n, level(lp)];
      await Promise.race([lp.ignite({ duration: 0.5 }), wait(3000)]); await wait(200); out.relit = [lp.n, +(level(lp) > 0.9)];
      // ignite(), then extinguish(), before the scene has loaded
      lp.destroy(); lp = make({ autoplay: true }); const p = lp.ignite(); lp.extinguish(0);
      out.early = [+(await Promise.race([p.then(() => true), wait(300).then(() => false)]))]; await up(lp); await wait(1600);
      out.early.push(lp.n, level(lp));
      lp.destroy(); return out;
    }, webgl);
    check(`${webgl ? 'WebGL' : 'fallback'}: the last of ignite() / extinguish() wins (dimmed, unseen, still loading)`,
      JSON.stringify(w) === '{"dimmed":[0,0],"unseen":[0,0],"relit":[1,1],"early":[1,0,0]}', JSON.stringify(w));
    await cx.close();
  }
  await ctx.close();
  // reduced motion: once the lights are on, nothing moves at all (camera, snow, stars, grain) and the
  // render loop goes to sleep
  const { ctx: c2, page: p2 } = await open({ width: 1280, height: 800 }, 'clean&weather=snow', { reducedMotion: 'reduce' });
  await p2.waitForTimeout(3500);
  const a = await p2.screenshot(), f0 = await p2.evaluate(() => __lp._frames.length + ':' + __lp._rafOn);
  await p2.waitForTimeout(1500);
  const b = await p2.screenshot(), f1 = await p2.evaluate(() => __lp._frames.length + ':' + __lp._rafOn);
  const ga = await grid(p2, a), gb = await grid(p2, b);
  const diff = Math.max(...ga.map((v, i) => Math.abs(v - gb[i])));
  const sb = await stats(p2, b);   // still must not mean black
  check('prefers-reduced-motion: lit, still frame, loop asleep', sb.mean > 10 && sb.sd > 6 && diff < 0.5 && f0 === f1,
    `mean ${sb.mean.toFixed(0)}, spread ${sb.sd.toFixed(0)}, max region change ${diff.toFixed(2)}, loop ${f0} -> ${f1}`);
  await c2.close();

  // autoplay off (?still): the lit photo, at once and holding still
  const { ctx: c3, page: p3 } = await open({ width: 1280, height: 800 }, 'clean&still');
  await p3.waitForTimeout(2500);
  const s3 = await stats(p3, await p3.screenshot());
  check('autoplay off: shows the lit scene', s3.mean > 10 && s3.sd > 6, `mean ${s3.mean.toFixed(0)}, spread ${s3.sd.toFixed(0)}`);
  await c3.close();

  // autoplay 'visible', and ignite() called before the scene has been seen: it lights up, not black
  // the scene starts below the fold; it is scrolled into view only after ignite()
  const { ctx: c4, page: p4 } = await open({ width: 1000, height: 640 }, 'clean&still');
  await p4.evaluate(async () => {
    const { LivingPhoto } = await import('./living-photo.js');
    __lp.destroy();
    const el = document.querySelector('.stage');
    el.style.cssText = 'position:absolute;left:0;right:0;top:2000px;height:640px';
    document.body.style.height = '4000px';
    window.__lp = await LivingPhoto.create(el, { src: './', autoplay: 'visible' });
    __lp.ignite({ duration: 1.5 });
  });
  await p4.waitForTimeout(500);
  await p4.evaluate(() => scrollTo(0, 2000));
  await p4.waitForTimeout(3500);
  const s4 = await stats(p4, await p4.screenshot());
  check("autoplay 'visible' + an early ignite(): lights up", s4.mean > 10 && s4.sd > 6, `mean ${s4.mean.toFixed(0)}, spread ${s4.sd.toFixed(0)}`);
  await c4.close();

  // a scene much taller than the screen, autoplay 'visible': it can never be 35% in view, still lights up
  const { ctx: c5, page: p5 } = await open({ width: 1000, height: 640 }, 'clean&still');
  await p5.evaluate(async () => {
    const { LivingPhoto } = await import('./living-photo.js');
    __lp.destroy();
    const el = document.querySelector('.stage');
    el.style.cssText = 'position:absolute;left:0;right:0;top:0;height:2400px';
    window.__lp = await LivingPhoto.create(el, { src: './', autoplay: 'visible', ignite: { duration: 1.5 } });
  });
  const lit5 = await p5.waitForFunction(() => __lp._litSent === true, null, { timeout: PATIENCE }).then(() => true, () => false);
  check("autoplay 'visible' on a scene taller than the screen: lights up", lit5, lit5 ? "'lit' fired" : "'lit' never fired");
  await c5.close();

  // seek, then play: the clock continues from the seeked time, it does not jump back to the start
  const { ctx: c6, page: p6 } = await open({ width: 1000, height: 640 });
  await p6.waitForTimeout(1500);
  const t6 = await p6.evaluate(async () => { __lp.seek(8); __lp.play(); await new Promise((r) => setTimeout(r, 500)); return __lp.now; });
  check('seek(8) then play(): continues from 8 s', t6 > 8 && t6 < 9.5, `clock at ${t6.toFixed(2)} s`);
  await c6.close();

  // the element grows (a small window maximised): the next resolution loads in the background
  const { ctx: c8, page: p8 } = await open({ width: 480, height: 320 }, 'clean&still');
  await p8.waitForTimeout(1500);
  const t8a = await p8.evaluate(() => __lp._tierNow), tiers8 = await p8.evaluate(() => Object.keys(__lp.scene.tiers));
  await p8.setViewportSize({ width: 1800, height: 1100 });
  await p8.waitForFunction((t) => __lp._tierNow !== t, t8a, { timeout: PATIENCE / 2 }).catch(() => {});
  await p8.waitForTimeout(400);
  const t8b = await p8.evaluate(() => __lp._tierNow);
  const s8 = await stats(p8, await p8.screenshot());
  const order = ['sm', 'md', 'lg'], top = tiers8.sort((a, b) => order.indexOf(a) - order.indexOf(b)).at(-1);
  check('element grows: a sharper resolution loads, frame stays lit',
    (t8a === top || order.indexOf(t8b) > order.indexOf(t8a)) && s8.mean > 10 && s8.sd > 6,
    `${t8a} -> ${t8b} (largest ${top}), mean ${s8.mean.toFixed(0)}`);
  await c8.close();

  // it grows again, and the GPU context is lost, while that next resolution is loading: it still ends
  // up on the resolution the final size needs
  if (tiers8.includes('lg')) for (const how of ['grows again', 'loses the GPU']) {
    const { ctx: c9, page: p9 } = await open({ width: 480, height: 320 }, 'clean&still');
    let seen; const asked = new Promise((r) => { seen = r; });
    await p9.route(/(md|lg)-photo/, async (r) => { seen(); await new Promise((z) => setTimeout(z, 900)); await r.continue(); });
    await p9.setViewportSize(how === 'grows again' ? { width: 1400, height: 800 } : { width: 2200, height: 1400 });
    await asked;
    if (how === 'grows again') await p9.setViewportSize({ width: 2400, height: 1500 });
    else await p9.evaluate(async () => { const e = __lp.gl.getExtension('WEBGL_lose_context'); e.loseContext(); await new Promise((r) => setTimeout(r, 1500)); e.restoreContext(); });
    const ok9 = await p9.waitForFunction(() => __lp._tierNow === 'lg', null, { timeout: PATIENCE }).then(() => true, () => false);
    const s9 = await stats(p9, await p9.screenshot());
    check(`element ${how} during that load: still ends on the right resolution`, ok9 && s9.mean > 10, `${await p9.evaluate(() => __lp._tierNow)}, mean ${s9.mean.toFixed(0)}`);
    await c9.close();
  }

  // destroy() while loading, then a new scene on the same element: one canvas, a lit frame
  const { ctx: c7, page: p7 } = await open({ width: 1000, height: 640 }, 'clean&still');
  const n7 = await p7.evaluate(async () => {
    const { LivingPhoto } = await import('./living-photo.js');
    __lp.destroy();
    const el = document.querySelector('.stage');
    const early = new LivingPhoto(el, { src: './' }); early.destroy();
    window.__lp = await LivingPhoto.create(el, { src: './', autoplay: false });
    await new Promise((r) => setTimeout(r, 800));
    return el.querySelectorAll('canvas').length;
  });
  const s7 = await stats(p7, await p7.screenshot());
  check('destroy() during loading, then create() again: one canvas, lit', n7 === 1 && s7.mean > 10 && s7.sd > 6,
    `${n7} canvas, mean ${s7.mean.toFixed(0)}, spread ${s7.sd.toFixed(0)}`);
  await c7.close();
}

console.log(`verify ${dir}`);
await timeline('desktop', { width: 1440, height: 900 }, false);
await fallback();   // the API and fallback checks are quick, and catch black frames: always run them
if (!flag('--quick')) {
  await timeline('phone', { width: 390, height: 844 }, true);
  await backgroundTab();
  await igniteTwice();
}
await browser.close();
server.close();
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
const failed = report.checks.filter((c) => !c.ok).length;
console.log(failed ? `${failed} check(s) failed — see ${out}` : `all ${report.checks.length} checks passed — look at ${out}/sheet-*.jpg`);
process.exit(failed ? 1 : 0);

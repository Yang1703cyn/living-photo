/*! The title of the demo page, written in lights in the sky of a living-photo scene.
 *  Not part of the player: it reads the player's camera each frame and draws on its own canvas, so the
 *  lettering sits in the photo at the far depth, follows the camera, lights up with the town and opens
 *  into bokeh discs when the lens focuses on something nearer. */
const W = 2000;   // bulb positions below: x, y pairs, 0..2000 across the lettering, left to right
const BULBS = [0,179,0,204,2,153,2,230,2,255,4,128,7,102,9,304,11,77,11,279,15,330,16,51,24,27,24,353,29,259,38,373,38,5,40,235,51,211,58,188,62,386,64,0,66,164,73,140,78,22,78,115,82,73,82,47,86,379,106,362,120,342,133,169,138,324,142,299,144,355,144,273,151,188,155,379,155,157,179,388,202,381,222,364,237,344,255,326,259,301,262,275,268,348,281,370,304,381,322,362,335,341,346,317,353,293,353,268,375,306,395,324,421,328,439,169,444,321,448,346,448,295,450,270,455,372,457,188,461,157,475,386,501,386,521,372,537,352,552,330,565,306,576,282,590,262,607,353,608,328,610,277,610,302,632,355,645,332,658,310,672,290,692,273,714,286,714,337,716,311,718,362,736,381,761,377,781,361,801,342,812,319,816,362,818,617,818,643,821,592,823,295,825,667,829,568,836,545,836,379,842,277,847,521,858,497,862,375,865,266,869,665,872,475,882,641,883,362,889,616,891,268,893,461,893,590,894,514,894,539,894,488,894,410,894,565,894,339,896,384,896,435,918,417,933,397,947,377,960,355,974,333,985,310,1051,601,1051,627,1055,576,1058,650,1058,550,1066,526,1073,501,1080,477,1082,658,1087,454,1097,430,1102,641,1107,406,1111,617,1117,592,1120,566,1124,541,1126,515,1126,388,1128,490,1128,286,1129,439,1129,464,1129,260,1131,362,1131,311,1131,235,1131,413,1133,337,1157,308,1169,286,1177,379,1188,268,1202,383,1213,268,1217,361,1226,390,1228,288,1230,339,1231,313,1250,383,1270,368,1286,348,1306,333,1311,224,1311,250,1311,359,1311,308,1313,199,1313,282,1313,148,1313,173,1315,122,1317,97,1319,71,1324,46,1330,20,1332,264,1337,361,1342,240,1344,0,1348,337,1353,217,1361,315,1362,193,1370,169,1375,144,1375,295,1377,16,1381,118,1383,42,1383,93,1384,67,1393,275,1419,277,1423,328,1423,353,1424,302,1434,377,1459,381,1481,368,1499,348,1517,330,1523,355,1525,306,1537,375,1539,286,1561,384,1583,286,1587,383,1587,311,1601,332,1601,113,1608,368,1612,271,1621,346,1623,295,1627,113,1627,321,1647,348,1652,113,1670,341,1678,113,1690,326,1692,202,1692,228,1692,253,1694,177,1694,279,1696,151,1699,126,1701,302,1707,102,1712,339,1716,78,1719,281,1725,361,1729,257,1736,233,1743,208,1745,379,1747,80,1747,182,1750,157,1752,106,1754,131,1770,381,1776,113,1792,368,1801,113,1809,348,1827,113,1827,330,1832,355,1834,306,1847,375,1849,286,1852,113,1871,384,1878,113,1894,282,1896,308,1896,383,1903,113,1909,330,1918,370,1923,273,1929,346,1934,297,1936,322,1954,348,1980,341,2000,326];
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const ease = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const noise = (i) => { const s = Math.sin(i * 127.1) * 43758.5453; return s - Math.floor(s); };

function dot(stops) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [at, col] of stops) g.addColorStop(at, col);
  x.fillStyle = g; x.fillRect(0, 0, 128, 128); return c;
}

export class TitleLights {
  /** width, top: the lettering's width and top margin as a share of the visible frame. */
  constructor(lp, { width = 0.6, top = 0.07, start = 0.4, span = 2.6 } = {}) {
    this.lp = lp; this.width = width; this.top = top; this.start = start; this.span = span;
    const c = this.canvas = document.createElement('canvas');
    c.setAttribute('aria-hidden', 'true');
    c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;mix-blend-mode:screen';
    lp.el.append(c); this.x = c.getContext('2d');
    this.halo = dot([[0, 'rgba(255,186,92,.55)'], [0.12, 'rgba(255,160,64,.26)'], [0.4, 'rgba(255,132,40,.07)'], [1, 'rgba(255,120,30,0)']]);
    this.core = dot([[0, '#fffdf4'], [0.34, '#fff1cf'], [0.62, 'rgba(255,196,104,.75)'], [1, 'rgba(255,150,50,0)']]);
    this.disc = dot([[0, 'rgba(255,206,130,.62)'], [0.8, 'rgba(255,206,130,.7)'], [0.93, 'rgba(255,232,186,1)'], [1, 'rgba(255,200,120,0)']]);
  }
  /** Centre the lettering in the frame as it is at rest (no push-in), in photo coordinates. */
  place() {
    const { lp } = this, z = lp.anim.zoom.v, mw = lp._map[0] * z, mh = lp._map[1] * z;
    const cu = mw < 0.92 ? lp._bestCrop('x', mw) : 0.5, cv = mh < 0.92 ? lp._bestCrop('y', mh) : 0.5;
    const u0 = clamp(cu, mw / 2, 1 - mw / 2), v0 = clamp(cv, mh / 2, 1 - mh / 2);
    this.box = { x: u0 - mw * this.width / 2, y: v0 - mh / 2 + mh * this.top, width: mw * this.width };
  }
  /** Draw with the camera of the player's last frame. */
  draw() {
    const { lp, canvas: c, x } = this, f = lp._lastF, m = lp._map;
    if (!f || !m) return;
    const w = lp.canvas.width, h = lp.canvas.height, aspect = lp.scene.aspect;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; this.place(); }
    const box = this.box;
    x.clearRect(0, 0, w, h);
    const on = f.on * f.fade; if (on <= 0) return;
    // the same projection as dstOf() in the player, at depth 0 (the sky)
    const [cx, cy, D, fd] = f.cam, g = fd - fd * 0.55, s = (1 - D * fd) / (1 - D * g);
    const unit = (w / m[0]) * box.width * s;                       // px across the whole lettering
    const coc = clamp((fd - 0.025) * f.aperture, 0, f.maxR) * 1.5; // blur radius of the sky
    const r0 = Math.max(1.1, unit * 0.0034), open = ease(coc / (r0 * 5));
    x.globalCompositeOperation = 'lighter';
    for (let i = 0; i < BULBS.length; i += 2) {
      const k = i / BULBS.length, t = f.t - this.start - this.span * (k + 0.05 * noise(i));
      if (t <= 0) continue;
      const flash = 1 + 1.1 * Math.exp(-t * 5), breath = 0.9 + 0.1 * Math.sin(f.time * (0.9 + noise(i + 1)) + i);
      const a = on * ease(t / 0.18) * breath;
      const u = box.x + BULBS[i] / W * box.width, v = box.y + BULBS[i + 1] / W * box.width * aspect;
      const px = ((f.target[0] + (u - f.target[0]) * s + cx * (g - fd) - m[2]) / m[0] + 0.5) * w;
      const py = ((f.target[1] + (v - f.target[1]) * s + cy * (g - fd) - m[3]) / m[1] + 0.5) * h;
      if (px < -80 || py < -80 || px > w + 80 || py > h + 80) continue;
      const put = (img, r, al) => { x.globalAlpha = clamp(al, 0, 1); x.drawImage(img, px - r, py - r, r * 2, r * 2); };
      put(this.halo, r0 * 11 * Math.min(1.6, flash), a * 0.5 * flash * (1 - 0.8 * open));
      if (open < 1) put(this.core, r0 * 1.9 * Math.min(1.35, flash) + coc * 0.5, a * Math.sqrt(1 - open));
      // the discs overlap: every third bulb carries the blur, or the string would burn out to white
      if (open > 0 && i % 6 === 0) put(this.disc, r0 + coc, a * open * 0.3 * (0.6 + 0.8 * noise(i + 2)));
    }
    x.globalAlpha = 1;
  }
  /** Redraw after every frame the player draws. */
  follow() { const lp = this.lp, frame = lp._frame; lp._frame = (...a) => { frame.apply(lp, a); this.draw(); }; this.draw(); return this; }
}

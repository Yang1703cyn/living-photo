<div align="center">

# living-photo

**一张照片进去，一段会动的 2.5D 夜景出来。**

真实景深视差 · 城里的灯一栋一栋亮起来 · 点一下就有光学焦外 · 可以下雪  
一条命令，一个零依赖的 WebGL2 文件，不要显卡，不要 API key。

[![MIT](https://img.shields.io/badge/license-MIT-e8c27a)](LICENSE) [![Claude Code skill](https://img.shields.io/badge/Claude%20Code-skill%20%2B%20plugin-d97757)](#作为-skill-使用claude-code-和其他智能体) [![CI](https://github.com/Yang1703cyn/living-photo/actions/workflows/ci.yml/badge.svg)](https://github.com/Yang1703cyn/living-photo/actions/workflows/ci.yml) ![zero dependencies](https://img.shields.io/badge/player-0%20deps%20%C2%B7%2022%20KB%20gz-7aa2e8)

[**在线演示**](https://yang1703cyn.github.io/living-photo/) · [English](README.md) · [原理](skills/living-photo/references/how-it-works.md)

<img src="docs/media/hero.webp" width="960" alt="布达佩斯链子桥的一张静态照片活了过来：灯亮起，镜头在景深里移动，再推近出现焦外光斑">

</div>

## 它做什么

<table>
<tr>
<td width="33%"><img src="docs/media/step-photo.jpg" alt="输入的照片"><br><sub><b>1 · 你的照片。</b>只要是夜景或蓝调时刻、画面里有灯就行。</sub></td>
<td width="33%"><img src="docs/media/step-base.jpg" alt="自动生成的熄灯版本"><br><sub><b>2 · 自动熄灯：</b>窗户变暗、路灯熄灭、石墙只剩月光、天空干净。</sub></td>
<td width="33%"><img src="docs/media/step-push.jpg" alt="点击对焦推近，出现焦外"><br><sub><b>3 · 活了。</b>灯一块一块亮回来；点哪里就对焦到哪里并推近。</sub></td>
</tr>
</table>

- **灯会亮起来。**
  - 自动找出每扇窗、每盏路灯、每串灯带，算出同一场景熄灯后的样子。
  - 播放时从主体附近开始，一栋一栋把灯点亮：灯泡是"啪"地亮，墙面是慢慢被照亮。
- **真的有景深。**
  - Depth Anything V2 给每个像素一个距离，镜头是在照片"里面"移动，不是贴着照片平移。
  - 开场有一段摇臂下降，之后跟随鼠标和陀螺仪，静止时轻轻呼吸。
  - 手机竖屏时，取景始终包含主体，在此前提下取灯最多的那一块。
- **光学焦外。** 点任意位置，焦点拉到那个深度、镜头推近，失焦的灯化成光圈形状的光斑。
- **能直接上线。**
  - 按屏幕大小只下载一档分辨率，手机上的示例是 0.6–1.4 MB，播放器本身 gzip 后 22 KB。
  - 在 Apple M5 笔记本上每帧 CPU 加 GPU 1–3 毫秒，由 `verify.mjs` 等 GPU 跑完后实测，你也可以在自己的设备上跑。
  - 滚出屏幕会暂停，GPU 上下文丢失会自动恢复。
  - 尊重"减少动态效果"设置：全部静止，渲染循环也会休眠。
  - 可以用键盘操作。
  - 不支持 WebGL2 时退回 `<img>` 交叉淡入。

## 作为 skill 使用（Claude Code 和其他智能体）

装好之后直接说："把这张照片做成会亮灯的 2.5D 夜景"、"给 hero.jpg 做个会动的夜景，加点雪"。

**Claude Code 插件**
```
/plugin marketplace add Yang1703cyn/living-photo
/plugin install living-photo@living-photo
```

**任何支持 skills 的智能体**
```bash
npx skills add Yang1703cyn/living-photo
```

**手动安装**
```bash
git clone https://github.com/Yang1703cyn/living-photo
cp -R living-photo/skills/living-photo ~/.claude/skills/
```

## 直接使用

```bash
# 1. 生成：深度模型约 95 MB，只下载一次；笔记本 CPU 上 10–40 秒
uv run skills/living-photo/scripts/build.py photo.jpg -o out

# 2. 打开看
python3 -m http.server -d out 8000          # 浏览器打开 http://localhost:8000

# 3. 像人一样验收：桌面加手机、帧耗时、推近清晰度、各种退路
npm i -D playwright && npx playwright install chromium
node skills/living-photo/scripts/verify.mjs out
```

没有 `uv` 的话，先运行 `pip install numpy opencv-python-headless pillow onnxruntime`，再用 `python skills/living-photo/scripts/build.py …`。

## 嵌入网页

```html
<div data-living-photo="/scenes/bridge/" data-weather="snow" style="height:100vh"></div>
<script type="module" src="/scenes/bridge/living-photo.js"></script>
```

```js
import { LivingPhoto } from './living-photo.js';
const lp = await LivingPhoto.create(el, { src: '/scenes/bridge/', autoplay: 'visible' });
lp.pushIn(0.6, 0.5);   lp.pullOut();   lp.setWeather('snow');   lp.extinguish();   lp.ignite();
```

不需要构建，也不需要 npm。播放器也可以直接从 CDN 加载，场景文件夹仍放在你自己的网站上：

```html
<script type="module" src="https://cdn.jsdelivr.net/gh/Yang1703cyn/living-photo@v1.0.0/skills/living-photo/template/living-photo.js"></script>
```

- 全部选项、方法和事件见 [SKILL.md](skills/living-photo/SKILL.md#embedding)。
- 下面这些用法见 [recipes.md](skills/living-photo/references/recipes.md)：
  - 首屏大图
  - 贺卡
  - 滚动推近
  - React / Vue 组件
  - 录视频

## 示例

<img src="docs/media/gallery.webp" width="100%" alt="另外四张示例照片变成的动态场景，灯一片片亮起">

五张都没有手动调过参数，全是同一条命令的输出。[在线打开 →](https://yang1703cyn.github.io/living-photo/)

## 和同类方案比

| | 灯会亮起来 | 真实景深 | 在网页里可交互 | 产出 | 在哪跑 |
|---|---|---|---|---|---|
| CSS Ken Burns（平移缩放） | – | – | – | 网页本身 | 浏览器 |
| 深度转视频工具（深度视差渲染器、手机"3D 照片"） | – | ✓ | – | 一个视频文件 | 电脑或云端 |
| **living-photo** | **✓** | **✓** | **✓** 点击对焦、鼠标和陀螺仪视差 | **一个 JS 文件加图片** | **你的笔记本（CPU），之后任何浏览器** |

重点是灯。夜景照片里本来就有光：living-photo 先把光拿走，再当着你的面还回来。

## 什么照片效果好

| 效果最好 | 效果弱一些 |
|---|---|
| 夜景或蓝调时刻，画面里看得到灯 | 白天：有视差和焦外，但没有亮灯过程 |
| 有纵深：街道、广场、河上的桥 | 正对着拍的平面墙 |
| 手机照片、横竖构图都可以 | 大雾，或者本来就过曝发白的照片 |

## 一口气讲完原理

离线阶段（Python，只用 CPU）估计深度，找出天空和光源。然后把反照率和光照分开，做出"关灯"那一版，再算出每个像素什么时候亮起。结果打包进一张无损 RGBA 贴图：光、时间、深度、灯泡。

播放器（一个 WebGL2 模块）沿这张深度图做光线步进，用推拉变焦相机重新投影照片，并逐像素把灯混合亮起。上面再叠景深、实例化的光斑、辉光和天气粒子。

[详细原理 →](skills/living-photo/references/how-it-works.md)

## 鸣谢

- 深度模型：[Depth Anything V2 Small](https://github.com/DepthAnything/Depth-Anything-V2)（Apache-2.0），使用 [ONNX 版本](https://huggingface.co/onnx-community/depth-anything-v2-small)。运行时下载，不随仓库分发。
- 示例照片：CC0 1.0，作者 Wilfredo Rodríguez（Wilfredor，Wikimedia Commons），见 [CREDITS.md](examples/photos/CREDITS.md)。
- 代码：MIT。

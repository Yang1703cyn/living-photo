<h1 align="center"><a href="https://yang1703cyn.github.io/living-photo/?lang=zh"><img src="docs/media/hero.webp" width="100%" alt="布达佩斯链子桥的夜空里，一串灯写着 living photo。全城亮起，镜头推近，远处的灯化成光斑"></a></h1>

<h3 align="center">给它一张夜景照片。<br>它先把灯关掉，再当着你的面一盏盏亮回来。</h3>

<p align="center">
<a href="https://yang1703cyn.github.io/living-photo/?lang=zh"><img src="docs/media/button-demo.zh.png" height="46" alt="打开在线演示"></a>&nbsp;
<a href="#点亮你自己的照片"><img src="docs/media/button-install.zh.png" height="46" alt="安装 skill"></a>&nbsp;
<a href="README.md"><img src="docs/media/button-en.png" height="46" alt="English"></a>
</p>

<br>

一个 Claude skill，加一个 22 KB 的 WebGL2 播放器。放到网页上的是真正的场景，不是视频：镜头在照片的纵深里缓缓移动，跟着鼠标或手机倾斜，点哪里就对焦到哪里。生成时不需要显卡，不需要 API key，播放器没有任何依赖。

<br>

## 一条命令，把照片拆成五层

<img src="docs/media/layers.zh.webp" width="100%" alt="一张照片拆成五块：你的照片、每点多远、关掉灯、谁先亮起、每一盏灯">

只凭一张 JPEG，它就能算出每个东西有多远、关了灯是什么样子、哪一片先亮、每盏灯在哪里。播放器再把这几层合起来，每秒六十次。

<br>

## 五张照片，同一条命令，没有手动调参

<p align="center">
<a href="https://yang1703cyn.github.io/living-photo/place-royale/"><img src="docs/media/film-place-royale.webp" width="49.6%" alt="魁北克皇家广场：整个广场亮起，镜头推向老房子"></a>
<a href="https://yang1703cyn.github.io/living-photo/petit-champlain/"><img src="docs/media/film-petit-champlain.webp" width="49.6%" alt="魁北克小尚普兰街：石头街道亮起，远处的灯化成光斑"></a>
<a href="https://yang1703cyn.github.io/living-photo/port-royal-christmas/?weather=snow"><img src="docs/media/film-port-royal-christmas.webp" width="32.9%" alt="酒店门口的圣诞树在雪中亮起"></a>
<a href="https://yang1703cyn.github.io/living-photo/frontenac-christmas/"><img src="docs/media/film-frontenac-christmas.webp" width="32.9%" alt="芳堤娜城堡亮起红绿彩灯"></a>
<a href="https://yang1703cyn.github.io/living-photo/chain-bridge/?weather=snow"><img src="docs/media/film-chain-bridge.webp" width="32.9%" alt="手机构图的布达佩斯链子桥，下着雪"></a>
</p>

<p align="center">点任意一张，就能走进在线场景。下雪只是一个选项。在手机上，画面会自己找到主体。</p>

<br>

## 点亮你自己的照片

在 Claude Code 或任何支持 skill 的智能体里安装：

```bash
npx skills add Yang1703cyn/living-photo
```

然后用你自己的话说：

> 把这张照片做成会亮灯的夜景，加点雪。

Claude 会生成场景，在电脑和手机尺寸下检查，亲眼看过画面，再放进你的网页。

<details>
<summary><b>装成 Claude Code 插件，或者手动安装</b></summary>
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
<summary><b>不用智能体，直接运行</b></summary>
<br>

```bash
# 深度模型约 95 MB，只下载一次；之后一张照片在笔记本 CPU 上要 10 到 40 秒
uv run skills/living-photo/scripts/build.py photo.jpg -o out

# 在 http://localhost:8000 查看
python3 -m http.server -d out 8000

# 在电脑和手机尺寸下检查：每帧耗时、清晰度、降级方案
npm i -D playwright && npx playwright install chromium
node skills/living-photo/scripts/verify.mjs out
```

没有 `uv`？先 `pip install numpy opencv-python-headless pillow onnxruntime`，再用 `python` 运行 `build.py`。
</details>

<br>

## 放进你的网页

```html
<div data-living-photo="/scenes/bridge/" data-weather="snow" style="height:100vh"></div>
<script type="module" src="/scenes/bridge/living-photo.js"></script>
```

也可以像导演一样调度它：

```js
import { LivingPhoto } from './living-photo.js';

const lp = await LivingPhoto.create(el, { src: '/scenes/bridge/', autoplay: 'visible' });
await lp.ignite();          // 亮灯
await lp.pushIn(0.6, 0.5);  // 对焦到这里并推近
lp.setWeather('snow');      // 下雪
await lp.extinguish();      // 晚安
```

不用构建，也不用装任何东西。播放器还可以从 CDN 加载，场景文件夹放在你自己的网站上：

```html
<script type="module" src="https://cdn.jsdelivr.net/gh/Yang1703cyn/living-photo@v1.0.0/skills/living-photo/template/living-photo.js"></script>
```

全部选项、方法和事件见 [SKILL.md](skills/living-photo/SKILL.md#embedding)。首屏大图、贺卡、滚动推近、React 和 Vue、录视频的写法见 [recipes.md](skills/living-photo/references/recipes.md)。

<br>

## 可以放心上线

| | |
|---|---|
| **下载量** | 五个示例在手机上是 0.6 到 1.4 MB，只下载适合屏幕的那一档 |
| **每帧耗时** | Apple M5 笔记本上 CPU 加 GPU 共 1 到 3 毫秒，用 `verify.mjs` 可以测你自己的设备 |
| **滚出屏幕** | 停止渲染。显卡上下文丢失后会自己恢复 |
| **减少动态效果** | 画面全部静止，渲染循环休眠 |
| **没有 WebGL2** | 退回两张图片交叉淡入，接口不变 |
| **键盘** | 回车对焦到主体，Esc 拉远 |

## 什么照片效果好

| 效果最好 | 效果弱一些 |
|---|---|
| 夜景或蓝调时刻，看得到灯 | 白天：有纵深和光斑，但没有亮灯的过程 |
| 有纵深：街道、广场、河上的桥 | 正对着拍的平面墙 |
| 手机照片，横竖都可以 | 大雾，或者过曝发白的照片 |

<details>
<summary><b>和其他让照片动起来的办法相比</b></summary>
<br>

| | 灯会亮起来 | 真实纵深 | 可以互动 | 得到什么 |
|---|---|---|---|---|
| CSS 平移缩放 | 否 | 否 | 否 | 网页本身 |
| 深度转视频工具、手机“3D 照片” | 否 | 是 | 否 | 一个视频文件 |
| **living-photo** | **是** | **是** | **是** | **一个 JS 文件加图片** |
</details>

<details>
<summary><b>工作原理</b></summary>
<br>

离线阶段（Python，只用 CPU）估计深度，找出天空和光源。再把物体本身的样子和照在上面的光分开，得到关灯的画面，并算出每个像素什么时候亮起。光、时间、深度和灯打包进一张无损 RGBA 贴图。

播放器沿着深度做光线步进，用推拉变焦相机重新投影照片，并逐像素把灯混合亮起。上面再叠景深、光斑、辉光和天气。

[详细原理（英文）](skills/living-photo/references/how-it-works.md)
</details>

<br>

## 鸣谢

照片都是 CC0，作者是 Wikimedia Commons 的 Wilfredo Rodríguez（Wilfredor），见[出处和说明](examples/photos/CREDITS.md)。桥上方的夜空是补画的，用来写标题。深度来自 [Depth Anything V2 Small](https://github.com/DepthAnything/Depth-Anything-V2)（Apache-2.0）的 [ONNX 版本](https://huggingface.co/onnx-community/depth-anything-v2-small)，运行时下载。代码采用 [MIT](LICENSE) 许可。

[![ci](https://github.com/Yang1703cyn/living-photo/actions/workflows/ci.yml/badge.svg)](https://github.com/Yang1703cyn/living-photo/actions/workflows/ci.yml)

# Pixel Art Creation Helper Skill (`pixelart-creation-helper`)

用于规范 AI 像素画创作与验收的 Agent Skill。在支持生图工具的大模型（如 GPT 的 `imagegen`、Antigravity 的 `image-generator` 等）中会自动注入像素规范驱动生图，同时也支持代码绘图与零依赖工程质检，覆盖角色、立绘、场景、道具、界面、特效与动画：

1. **像素网格与原稿比例**：取消固定画布尺寸限制，由 AI 根据题材与细节密度自主判断画布大小（立绘与复杂场景给足像素空间，不因小尺寸惯性缩水细节）；坚持目标尺寸直接绘制、禁止高清图缩采；内置零依赖偶数网格/伪像素检测脚本，并可一键引导开源 [Pixel Art Fixer](https://github.com/Retro-Diffusion/pixel-art-fixer#python) 生成网格叠图。
2. **完美像素线条、描边色偏与清除死黑**：保持无重影（Doubles）、无锯齿（Jaggies）的完美像素线条；清除可见区域 `#000000` 纯黑像素，对描边线条使用色偏，让描边兼顾高光、阴影与质感。
3. **光源统一、整片概括与克制抖动**：全局锁死唯一主光源（严禁枕头阴影与头身光源割裂）；高光阴影直接用整片颜色概括、**禁止使用条带**；**合理少量使用抗锯齿与抖动**，抖动仅作为替代（而非在阴影上再叠一层）用于毛绒/发流/树石/云朵等质感边缘，光滑区域整片一刀切；暖光偏暖/冷光偏冷，默认总色数 **2–25 种**、禁用大面积高饱和色块、多用偏灰中间调并少量冷暖互补。
4. **同时验收浅底和深底**：同尺度双底对比预览，保留暗部深度（禁止为迎合深底整体提亮暗部），检查部件遮挡与穿模。
5. **动画停留、躯干和脚点**：克制帧设计、合理停留节奏、核对躯干体积及地面脚点基准，防止脚点漂移。
6. **翅膀等部件按三维运动画关键帧**：先定三维关节朝向与轨迹再画视角关键帧，禁止用平面旋转替代空间运动。

---

## 效果对比示例 / Before & After

以下是用本 Skill 指导 AI 生图工具对一张存在典型缺陷的像素图进行重绘优化的**真实对比**：

### 样例 1：立绘全身优化（去假棋盘格、去死黑、整片概括与鞋袜分离）

| 优化前（Before：原始 AI 出图） | 优化后（After：使用本 Skill 重绘） |
| :---: | :---: |
| <img src="./assets/example-before.jpg" width="300" alt="Before Skill Optimization" /> | <img src="./assets/example-after.jpg" width="300" alt="After Skill Optimization" /> |

**生图阶段实测改善**：
- **消除假透明背景**：去掉原图顶部烤入的灰白棋盘格与竖条纹杂色，换为干净平坦的纯色背景（`#EAEDF2`）。
- **清除压黑与建立色偏层次**：原图发黑成一团的大腿袜与皮鞋被分离为**深灰蓝大腿袜 + 暖棕小皮鞋**；顶部受光白发改为浅银蓝随光收边，暗侧转为深靛紫收边。
- **整片概括与去除冗余抖动**：去掉光滑非像素软渐变以及“阴影上叠阴影”的马赛克式抖动，直接用干净利落的整片色块切分高光与阴影（如裙下投影与西装块面一刀切分干净）。

### 样例 2：Q 版角色优化（统一左上光源、随光收边、发流稀疏抖动与鞋袜分离）

| 优化前（Before：Q 版原图） | 优化后（After：使用本 Skill 重绘） |
| :---: | :---: |
| <img src="./assets/chibi-before.jpg" width="300" alt="Chibi Before Skill Optimization" /> | <img src="./assets/chibi-after.jpg" width="300" alt="Chibi After Skill Optimization" /> |

**生图阶段实测改善与客观边界**：
- **统一左上方主光源（消除枕头阴影与光向割裂）**：发顶外缘不再反向压暗，改为全图统一左上方 45° 来光；右半边暗面雪花发饰顺势退入柔和冷影，西装、裙下投影、大腿袜与皮鞋高光阴影全部向右侧统一退让。
- **发流稀疏抖动 + 随光收边去死黑**：白发交界处顺发丝走势加入极少量、有呼吸感的稀疏抖动过渡，皮肤与裙下投影保持单层整片一刀切（无阴影叠阴影）；顶部受光发缘用浅银蓝（`#96A0B8`）随光收边、暗侧用深靛紫（`#2C283C`），`inspect` 实测 `#000000` 纯黑像素为 **0**。
- **分离鞋袜材质与平底去光晕**：发黑粘连的袜子与皮鞋拉出**深灰蓝大腿袜 + 暖棕小皮鞋**层次，背景改为均匀平坦的 `#EAEDF2`。

---

## 一句话安装 / One-Line Installation

### 方式 1：终端一行命令安装（`npx skills`）

```bash
# 安装到当前项目
npx skills add Natsumi-07/pixelart-creation-helper --skill pixelart-creation-helper

# 或全局安装（所有项目通用）
npx skills add Natsumi-07/pixelart-creation-helper --skill pixelart-creation-helper -g
```

### 方式 2：直接对 AI 助手说一句话安装

把下面这句话发给你的 AI 编程助手（Antigravity、Cursor、GitHub Copilot、Claude Code、Codex 等）：

> 请帮我安装这个 Skill：`https://github.com/Natsumi-07/pixelart-creation-helper/tree/main/skills/pixelart-creation-helper`

---

## 目录结构

```text
.
├── LICENSE
├── README.md
├── package.json
├── assets/                       # README 对比展示图（不随 Skill 安装包下载）
│   ├── chibi-after.jpg
│   ├── chibi-before.jpg
│   ├── example-after.jpg
│   └── example-before.jpg
├── tests/                        # 仓库根目录自测集（不随 Skill 安装包下载）
│   ├── pixelart_check.test.mjs
│   ├── run_all.mjs
│   ├── run_pixelfixer.test.mjs
│   └── skill_manifest.test.mjs
└── skills/
│   └── pixelart-creation-helper/
│       ├── SKILL.md
│       ├── references/
│       │   ├── examples.md
│       │   └── palettes.md
│       └── scripts/
│           ├── pixelart_check.mjs
│           ├── pixelart_clean.mjs
│           ├── pixelart_pipeline.mjs
│           └── run_pixelfixer.mjs
```

## 自带辅助脚本（Node.js 18+）

安装 Skill 后即可直接运行，无需安装 Python 或任何第三方 npm 包即可检查 `.png`（若传入 `.jpg`/`.webp` 等格式，脚本会自动尝试调用系统中已有的 Pillow / `magick` / `ffmpeg` / Windows `.NET` 转为临时 PNG 后检测）：

```bash
# 1. 检测偶数像素网格对齐、拦截伪像素/奇数错位，并生成高亮异常格的网格叠图
node skills/pixelart-creation-helper/scripts/pixelart_check.mjs check-grid sprite.png --overlay grid.png

# 2. 检测可见纯黑 (#000000)、半透明毛边与偶数网格对齐
node skills/pixelart-creation-helper/scripts/pixelart_check.mjs inspect sprite.png --even

# 3. 生成同尺度浅底（左）+ 深底（右）对比预览图
node skills/pixelart-creation-helper/scripts/pixelart_check.mjs preview sprite.png preview_dual.png --scale 4

# 4. 检测精灵表（Sprite Sheet）多帧脚点基准、重心与体积一致性，并输出红线基准对比图
node skills/pixelart-creation-helper/scripts/pixelart_check.mjs check-sheet sheet.png --frame-w 32 --frame-h 32 --baseline-out sheet_check.png

# 5. 一键清洗大模型伪像素原图（洪水抠底 + 测周期重建 1x1 + 降色 <=24 + 去毛边）
node skills/pixelart-creation-helper/scripts/pixelart_clean.mjs artsource/characters/raw_girl.jpg clean.png

# 6. artsource -> 清洗与质检 -> 合格后归类命名入 Assets/ 完整工作流
node skills/pixelart-creation-helper/scripts/pixelart_pipeline.mjs init
node skills/pixelart-creation-helper/scripts/pixelart_pipeline.mjs run --archive-raw

# 7. 一键运行 Retro Diffusion Pixel Art Fixer（需 git + uv 或 Python 3.9+；首次运行自动拉取并修复 cli.py）
node skills/pixelart-creation-helper/scripts/run_pixelfixer.mjs sprite.png --overlay grid.png
```

## 运行仓库测试 / Tests

仓库根目录自带零依赖自测套件（覆盖 `SKILL.md` 清单完整性、`pixelart_check.mjs` 全部子命令与 `run_pixelfixer.mjs` 引导补丁逻辑）：

```bash
npm test
# 或直接用 Node 运行
node tests/run_all.mjs
```

## 开源协议 / License

本项目采用 [MIT License](./LICENSE) 开源。

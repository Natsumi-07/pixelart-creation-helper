---
name: pixelart-creation-helper
description: >-
  Guides AI image-generation tools (such as imagegen or image-generator),
  programmatic pixel drawing, and acceptance review for characters, scenes,
  props, UI, VFX, and animations. Automatically injects pixel-art rules into
  image-generation prompts while letting the AI pick suitable canvas proportions
  for detail, enforcing clean pixel grids, pixel-perfect lines without doubles or
  jaggies, hue-shifted directional outlines without pure black (#000000), 2-25
  color palette discipline, simplified color-blocking without banding,
  restrained anti-aliasing and dithering, warm/cool light color temperature,
  dual light/dark background inspection, animation timing and foot-anchor
  consistency, 3D-space keyframing for wings/limbs, raw AI image cleaning into
  native 1x1 transparent PNGs, artsource-to-Assets staging and naming workflows,
  and Godot/engine pixel import rules. Use when creating, generating, cleaning,
  redrawing, or reviewing pixel art.
---

# 像素素材绘制与验收规范

本 Skill 适用于角色、场景、道具、界面、特效与动画等所有新绘及重绘像素素材的创作与验收。

> **路径解析说明**：下文中所有的 `scripts/...` 与 `references/...` 均指**本 `SKILL.md` 所在目录**下的相对路径；执行脚本时请定位到本 Skill 目录（或使用完整路径），不要直接在用户项目根目录运行 `node scripts/...`。
>
> **参考资料**：
> - 正反图例对照：[references/examples.md](references/examples.md)
> - 标准化色板预设（12–18 色可直接复用）：[references/palettes.md](references/palettes.md)

---

## 核心规范与优先级（创作与验收共同基准）

- **P0 必守红线**：由 AI 自主判断合适的目标画布尺寸、目标尺寸直接绘制（或生图后严格通过网格校验）、偶数网格对齐无伪像素、无 `#000000` 纯黑、完美线条无重影/锯齿、高光阴影整片概括无条带、总色数 2–25 色、偏灰中间调、同尺度浅/深底验收（不整体提亮暗部）、动画脚点与三维关键帧规范。
- **P1 酌情加分项**：少量抗锯齿、局部克制抖动、少量冷暖互补点缀、复杂光影下的精细色偏描边。
- **冲突裁决原则**：当画布尺寸较小导致加入抖动或抗锯齿后显得碎、脏或色数超过 25 色时，**无条件砍掉 P1 的抖动与抗锯齿，优先保住 P0 的整片概括与干净度**。

### 1. 像素网格与原稿比例
- **由 AI 自行判断画布大小（拒绝偷懒缩水）**：若用户未指定尺寸，由 AI 根据需要表现的细节密度（五官神态、精致发饰、手指姿态、服装褶皱、背景层次等）反推所需像素预算，自主确定目标像素画布尺寸：
  - 小图标、紧凑瓦片或极简像素角色可使用较小画布；
  - **人物立绘、全身像或精细背景/像素画作品，禁止受限于小图标或正方形尺寸惯性**（避免硬塞进过小画布导致头身缩水、五官与手部糊成一团），应按构图比例大胆给足像素空间（如竖幅立绘 `200×320`、`240×384` 或更大画布）。
- **像素块保持 `1×1`**：按目标交付尺寸在像素画布上直接绘制，每个逻辑像素保持 **`1×1`**，保持原稿宽高比例与主体各部位比例；**不使用非整数缩放或模糊滤镜**（若需整数/偶数倍放大交付或预览，必须严格对齐统一网格、避免混入伪像素）。
- **禁止将高清图缩小采样后当作像素素材**。
- **放大做像素级检查**：以整数倍放大检查**边缘、脚点、碰撞轮廓与帧间位置**，并检查**透明边缘、纯黑像素、色阶与浅深背景下的可读性**。AI 生成素材可能出现假网格或局部错位，发现问题必须进行像素级排查并**重绘修正**，**禁止用滤镜掩盖问题**。

### 2. 完美像素线条、描边色偏与清除死黑
- **完美像素线条，禁止重影与锯齿**：所有 `1px` 线条与轮廓必须流畅干净——消除斜线拐角多余的 L 型**重影（Doubles）**与步长突变的**锯齿（Jaggies）**，弧线与斜线步长应平缓递变（如 `4 -> 3 -> 2 -> 1 -> 2 -> 3 -> 4`）。
- 清除素材可见区域（`alpha > 0`）内的纯黑像素（`#000000`）。
- **对描边线条使用色偏**：让描边成为集**高光、阴影、质感**为一体的利器，不要只靠死板加深单一颜色来描边。
- 按光源方向与局部材质决定轮廓位置、深浅及色相偏移：
  - **亮侧**：用能接入受光面的受光/高光色偏收边。
  - **暗侧**：保留与阴影色相协调的深色收边。
- 验收时检查**亮面、暗面和外轮廓**能否分别读清。

### 3. 光源统一、整片概括、禁用条带与克制抖动
- **全局锁死唯一主光源，严禁枕头阴影（Pillow Shading）**：动笔或生图前先确定**唯一明确的主光源方向**（如统一左上方 45° 来光）。**头部、发饰、面部、服装与投射阴影必须全部服从同一光源**——受光顶面/亮侧保持最亮（严禁头顶外缘反而莫名暗一圈、把高光挤在中间的枕头阴影），暗侧与背光部件顺理成章退入暗面；严禁出现“头用左上光、身体用正面平光”的光源割裂。
- **少就是多，整片概括**：把造型与结构简化，不要揪住不必要的琐碎细节；特别是**高光与阴影的过渡，直接用整片的颜色概括出来**，只在光照、材质和体积确实需要时保留清晰的主体明暗层次。
- **不要使用条带（Banding）**：禁止在轮廓或明暗交界处堆叠平行的渐变色条带，条带往往会让画面看起来**很糊、很脏**。
- **合理少量使用抗锯齿（Anti-Aliasing）**：可在关键斜线、弧线锯齿拐角处合理、少量使用抗锯齿柔化过渡（优先在内部用实色中间像素衔接），**不要过度使用**；过度抗锯齿会让边缘发虚、画面变脏。
- **克制使用抖动（Dithering），严禁“阴影叠阴影”与马赛克感**：真正的像素抖动是**替代而不是叠加**，而且只用在确实需要质感的地方（例如**毛绒围巾、蓬松动物毛发、头发发流丝状蓬松过渡、粗糙树皮/石面、云朵过渡**），做法是用**极少数、有间隔、有呼吸感、顺着结构走势的像素**去打破生硬边界。**光滑皮肤、硬挺衣物、常规投影等普通明暗交界直接用整片色块一遍切分干净——严禁画完一层暗部阴影后又在边缘再叠一层抖动**（否则会变成“阴影上叠阴影”和马赛克噪点）。
- **区分光的颜色冷暖**：暖光环境下受光色用偏暖色调，冷光环境下用偏冷色调。
- **默认调色约束**（除非用户严格/明确要求，否则必须遵守）：
  - **控制总色数（2–25 色）**：不要使用太多颜色，常规素材一般控制在 **2–25 种**左右。
  - **克制高饱和**：不要使用大面积的高饱和度色块。
  - **多用偏灰中间调**：尽量使用更多调色板中间的偏灰色调来画画，保证整体耐看统一。
  - **冷暖色互补**：以一种温度为主导的同时，少量使用另一冷暖倾向的互补色点缀并丰富画面。

### 4. 同时验收浅底和深底
- 用**同一份素材、同一尺度**分别在浅底和深底预览，放在一起比较轮廓、暗部和内部结构是否都清晰。
- **保留暗部深度**：禁止为适应深底而整体提亮暗部。
- 涉及叠层或运动时，在组合预览中检查前后遮挡与部件连接，修正穿模。

### 5. 动画停留、躯干和脚点
- 绘制动画帧时保持克制。逐个观察关键姿态，为每个姿态安排合适的停留时间并连续播放确认节奏。
- 逐帧核对躯干结构、体积、碰撞轮廓、定位基准与帧间位置，保持清晰一致。
- 接地帧检查脚点贴合地面，腾空和落地帧沿用同一地面基准，避免脚点意外漂移。

### 6. 翅膀等部件按三维运动画关键帧
- 先在三维空间确定关节朝向、转轴与部件的运动轨迹，再按游戏视角绘制关键帧。
- 逐帧检查透视缩短、厚度和前后遮挡的变化；**禁止把同一张平面图直接旋转**来替代这类空间运动。

---

## 工作流程

### 路径 A：调用生图工具创作（默认首选）
只要当前环境具备生图工具（例如 GPT 的 `imagegen`、Antigravity 的 `image-generator` 或外部生图 MCP），且用户未要求你写代码绘图，**优先直接调用生图工具完成绘制**（不要用 JS/Python 拼简单几何块代替美术绘制）。

1. **注入本 Skill 规范构建生图提示词**：在给生图工具的 Prompt 中明确要求以下全部约束：
   - **构图与比例**：按题材与细节密度给足画面空间（如全身立绘用竖幅完整构图），表情、手部动作、发饰、服装褶皱与鞋袜细节清晰。
   - **网格与背景**：纯正清晰、大小一致的方形像素网格；孤立在完全平坦纯色的中性背景上（**禁止**画假透明棋盘格、多余场景或地面投影）。
   - **描边与无死黑**：采用**随光色偏描边**（受光侧偏浅柔和、暗侧偏深冷/深暖），**严格禁止 `#000000` 纯黑死黑硬线**；线条流畅，消除重影与锯齿。
   - **全局统一主光源**：在 Prompt 中写死单一明确主光源方向（如“统一左上方 45° 来光”），要求头部、发饰、衣服、鞋袜和投影受同一光源控制，禁止头顶发暗的枕头阴影（Pillow Shading）与头身光源割裂。
   - **整片概括与禁止条带**：少就是多，高光与阴影直接用整片干净色块概括；**不要条带（Banding）**，不要糊成渐变；**光滑区域（皮肤/硬挺布料/普通投影）直接用整片实色切分，严禁在已有阴影上再叠一层抖动变成马赛克**；抖动仅在毛绒、动物毛发、头发发流、云朵或粗糙树石等少数需要质感处顺着结构用稀疏、有呼吸感的像素点缀。
   - **调色规范**：限制调色板约 **2–25 色感**，以**偏灰中间调**为主，避免大面积高饱和刺眼色块；区分暖光偏暖/冷光偏冷，并用少量冷暖互补色点缀丰富画面。
2. **生图后必须执行暂存、清洗、视觉自检与工程校验（禁止免检跳过）**：
   - **暂存入 `artsource/`**：将生图模型直出的原图放入项目 `artsource/<分类>/` 暂存区（如 `characters` / `animations` / `scenes` / `tilesets` / `props` / `ui` / `vfx`），不要直接把未经清洗的高清生图放进正式 `Assets/`。
   - **视觉自检**：打开图片核对是否出现假透明棋盘格、死黑描边、条带、过饱和、枕头阴影/头身光源不统一、未体现或滥用抖动或造型偏差；结构不对必须调 Prompt 重绘。
   - **清洗重构与工程验收**：运行路径 C 的自动化流水线 `pixelart_pipeline.mjs`（或单独用 `pixelart_clean.mjs` + `pixelart_check.mjs`）：
     1. 自动去除平坦纯底（`scenes`/`tilesets` 默认保留满画幅背景）、反推视觉像素周期并重心众数重构为原生 **`1×1` PNG**、收敛至 2–25 色并清零半透明毛边与 `#000000`；
     2. 在 `artsource/_qa/` 生成同尺度浅/深双底对比预览并执行 `inspect` 质检；
     3. 质检通过后自动按 `chr_` / `anim_` / `scene_` / `tile_` / `prop_` / `ui_` / `vfx_` 标准化命名归类进入 `Assets/<分类>/` 并写入 `Assets/asset_manifest.json`（不通过则拦截到 `artsource/_rejected/`）。
   - 若仍检出网格扭曲或局部错位，配合 `run_pixelfixer.mjs` 或人工像素级精修后复检；若当前环境受限无法运行脚本，**必须在交付说明中如实注明**，严禁默许通过。

### 路径 B：代码 / 像素矩阵绘制（仅当用户要求写代码，或模型无生图工具时）
1. **定尺寸与光源**：若用户未指定尺寸，根据题材与细节密度反推所需像素预算并自主确定画布大小（立绘/精致插画按构图给足像素空间，不硬套小尺寸），并确认主光源方向与冷暖色温。
2. **配定调色板**：优先从 [references/palettes.md](references/palettes.md) 选用或仿照其结构配色；默认控制在 **2–25 种颜色**左右，以偏灰中间调为主，搭配少量冷暖互补点缀色与亮/暗侧色偏描边色（无 `#000000`）。
3. **完美线条与整片起稿**：用无重影（Doubles）、无锯齿（Jaggies）的完美像素线条起稿；大块面概括高光与阴影，避免条带；仅在毛绒、突起或局部交界处克制使用抖动与少量抗锯齿。
4. **动画/三维校验**：若为动画或带翅膀/肢体部件，先确定三维轨迹、固定躯干体积与地面脚点基准后再逐帧绘制。
5. **进入路径 C 验收**。

### 路径 C：像素素材验收与脚本排查
所有脚本均支持直接传入 `.png`；若传入 `.jpg`/`.jpeg`/`.webp` 等格式，`pixelart_check.mjs` 会尝试自动调用系统已有的 `python`（Pillow）、`magick`、`ffmpeg` 或 Windows `.NET` 转为临时 PNG 后再执行检测（`run_pixelfixer.mjs` 亦可直接读取 `.jpg`/`.png`）：

1. **偶数网格对齐与伪像素检测**（确保偶数宽高与偶数倍率对齐，高亮标红任何 `1px`/奇数伪像素）：
   ```bash
   node scripts/pixelart_check.mjs check-grid sprite.png --overlay grid.png
   # 可显式指定偶数倍率，例如强制检查 4x4 网格：
   node scripts/pixelart_check.mjs check-grid sprite.png --scale 4 --overlay grid.png
   ```
2. **像素质量、死黑与调色预警检测**（拦截 `#000000` 纯黑与半透明毛边，并对大面积高饱和色块与孤立单像素噪点输出软警告）：
   ```bash
   node scripts/pixelart_check.mjs inspect sprite.png --even
   ```
3. **同尺度浅底 + 深底对比预览**（生成左浅底、右深底对比图，供人工或视觉模型直接核对第 4 条）：
   ```bash
   node scripts/pixelart_check.mjs preview sprite.png preview_dual.png --scale 4
   ```
4. **精灵表（Sprite Sheet）动画帧基准检测**（核对每帧脚点基准线、横向重心与体积变化，并可输出带红色地面基准线与青色包围盒的对比图）：
   ```bash
   node scripts/pixelart_check.mjs check-sheet sheet.png --frame-w 32 --frame-h 32 --baseline-out sheet_check.png
   ```
5. **一键洗图重构与 `artsource -> Assets` 归类流水线**（零依赖 Node.js，将大模型直出伪像素图洗为标准 `1×1` 透明 PNG，质检合格后自动归类命名入库）：
   ```bash
   # 初始化标准暂存区 (artsource/) 与正式资源目录 (Assets/)
   node scripts/pixelart_pipeline.mjs init

   # 单图洗图测试（角点洪水抠底 + 测周期重建 1x1 + 降色 <=24 + 去毛边）
   node scripts/pixelart_clean.mjs artsource/characters/raw_girl.jpg clean.png

   # 批量跑通流水线：artsource/ -> 洗图 -> 质检 & 双底预览 -> 合格后归类命名入 Assets/
   node scripts/pixelart_pipeline.mjs run --archive-raw
   ```
6. **Retro Diffusion Pixel Art Fixer 网格叠图**（[使用说明](https://github.com/Retro-Diffusion/pixel-art-fixer#python)）：需要反推复杂网格时运行本 Skill 一键引导脚本（首次运行自动克隆仓库到 `~/.cache/pixel-art-fixer`、自动修复 `cli.py` 中 `from detector import detect` 报错，并优先用 `uv` 或独立 `.venv` 运行）：
   ```bash
   node scripts/run_pixelfixer.mjs sprite.png --overlay grid.png
   ```
   *(若自行在下载的仓库 `python/` 目录手动运行 `python -m pixelfixer.cli` 且报 `No module named 'detector'`，请将 `python/pixelfixer/cli.py` 中的 `from detector import detect` 改为 `from pixelfixer import detect`。)*

### 7. 游戏引擎导入规范（如 Godot）
- 导入任何像素 PNG 时，**纹理过滤（Texture Filter）设为 `Nearest`（最近邻）**，严禁使用 Linear 双线性过滤。
- **关闭 Mipmaps**（`Generate Mipmaps = false`），防止缩小时产生模糊灰边。
- **关闭有损压缩**，压缩模式选 **`Lossless`（无损）**，禁止使用 VRAM 有损压缩（BPTC/S3TC 等会毁掉像素锐边并引入色偏）。
- 在 Godot 2D 项目设置中建议开启像素坐标对齐（`Snap 2D Transforms to Pixel` / `Snap 2D Vertices to Pixel`），尽量保持整数倍缩放或使用偶数缩放。

---

## 交付前检查清单

- [ ] 画布/构图比例符合题材细节需求；禁止用普通高清图缩采冒充像素素材。
- [ ] **已实际运行 `pixelart_pipeline.mjs` / `check-grid` / `run_pixelfixer.mjs` 完成洗图、原生 `1×1`（或偶数网格对齐）确认**（若因环境限制未能运行，已在交付说明中如实注明“未完成网格校验”）。
- [ ] `inspect` 无可见 `#000000` 纯黑像素、无半透明毛边与过度抗锯齿发脏问题；线条/轮廓为完美像素线条（无重影 Doubles、无明显锯齿 Jaggies），描边已做色偏处理，亮/暗/轮廓层次清晰。
- [ ] 高光阴影符合**全局统一主光源**（无枕头阴影、头身光源不割裂），以整片色块概括，**无条带（Banding）**、**无“阴影上叠阴影”或马赛克式过度抖动**（光滑区域直接整片一刀切，仅毛绒/发流/粗糙材质极克制点缀）；符合暖光偏暖/冷光偏冷，且默认控制在 **2–25 色**左右、偏灰中间调为主、少量冷暖互补、无大面积高饱和约束。
- [ ] 在同尺度浅底与深底对比预览中均清晰可读，且未整体提亮暗部；组合无穿模；已归类命名放入 `Assets/<category>/` 并按引擎无损设置（`Nearest` + 关 `Mipmaps` + `Lossless`）导入。
- [ ] 若为动画：停留节奏合理，躯干体积与地面脚点基准一致；翅膀/肢体无纯平面旋转敷衍。

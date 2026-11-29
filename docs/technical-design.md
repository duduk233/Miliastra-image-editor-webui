# 维护说明

用户操作见 [使用指南](README.md)，AI 接入见 [WebMCP](webmcp.md)。本文只保留源码入口、兼容契约和验证边界。

## 结构与检查

| 模块 | 入口 |
|---|---|
| 页面、场景状态与历史 | `frontend/src/App.tsx` |
| 人类多选与键盘操作 | `editorSelection.ts`、`ShortcutHelp.tsx` |
| 图层树、分组与片段复制 | `sceneLayers.ts`、`LayerTree.tsx`；后端 `scene_layers.py`、`lua_layers.py` |
| 页面 AI 工具 | `webmcp.ts` |
| 图片和元件目录 | 前端 `imageLibrary.ts` / `prefabLibrary.ts`；后端同名模块 |
| 图片类型与切片 | `imageStretch.ts`、`SlicedSprite.tsx`、`ImageAssetControls.tsx`；后端 `image_stretch.py` |
| 蒙版编辑与预览 | `LuaMaskInspector.tsx`、`MaskImagePicker.tsx`、`maskPreview.ts`、`maskGuides.ts`、`useMaskPreview.ts` |
| 场景模型、格式解析与 HTTP API | `backend/app/main.py` |
| Lua 数据回导与导出适配 | `backend/app/lua_scene.py`、`lua_mask.py` |
| 三轴投影 | 前端 `rotation.ts`、后端 `rotation.py` |

前端：在 `frontend/` 执行 `npm test`、`npm run build`。后端：在 `backend/` 的虚拟环境中执行 `python -m unittest discover -s tests -v`。`FENGARI_MODULE_PATH` 指向已安装的 Fengari 模块时，后端测试还会执行 Lua 控件契约检查；未配置时相关用例跳过。依赖清单见各目录，不要求外部知识库或模拟器源码。

前端构建含 TypeScript 检查，输出到 `backend/app/static/`；Vite 配置以 `frontend/vite.config.ts` 为准。Docker 自动构建前端，运行方式见 [部署](deploy.md)。

## 场景与格式契约

- 场景为 `{canvas,elements,layers,meta,library}`。图元仍使用画布绝对坐标：`x/y` 是中心，X 右、Y 下；`rotation` 是逆时针 Z，`rotationX/Y` 缺省 0。`layers` 根和孩子都按底→顶保存，深度优先遍历派生连续 `zIndex`。
- 图片用 `imageAssetId`，元件用 `prefabId/prefabVariable`，文字设置在 `textBox`，图元蒙版在 `luaMask`。不要把这些 ID 与 Lua 控件模板索引混用。
- 查看背景不进场景，导出透明底；实底用矩形图元。`canvas.mask` 是 GIA 素材组遮罩，与 `luaMask` 分开。
- JSON 保留完整规范化场景。缺少画布的简化 JSON 根据内容拟合画布；不接受嵌套 `center/size` 替代扁平几何。
- CSS 画布支持 `-miliastra-canvas-size` 和 `-miliastra-canvas-fit: lock|expand|fit`。SVG 是有限子集，圆环导出省略并警告。详细生成约束留在对应 [CSS](../skills/miliastra-image-css-builder/SKILL.md) / [SVG](../skills/miliastra-image-svg-builder/SKILL.md) 技能。
- 含元件的绘图出口只支持 Lua；JSON 始终可保存。`luaMask.enabled` 是分区唯一生效开关：启用的场景还允许容器节点 GIA，未启用的羽化/填充配置仅存 JSON（编辑预览数据）。浏览器辅助轮廓、候选蒙版、选择集合与撤销历史不序列化。
- 手工编辑与 WebMCP 共用 `commitScene`。批量修改先校验再原子提交，原值操作不创建历史。鼠标事务和方向键长按在结束时提交一次；历史保留最近 100 次编辑。

### 分组兼容

`LayerNode` 公共字段为 `id/kind/visible/locked`，`kind:"element"` 的 ID 对应一个图元，`kind:"group"` 另有 `name/children`。组与图元共用 ID 空间，每个图元必须且只能出现一次。后端拒绝重复、漏项、无效引用和超过 32 层的树。旧输入没有 `layers` 时按原 `zIndex` 生成平铺结构；完整场景、`{scene:...}`、`{elements:...}` 和纯数组继续支持。只更换 `elements` 的内部调用必须同时更新树，或明确置 `layers=None` 来构造旧格式场景。

组内几何不改成相对坐标。移动组展开叶子统一平移，父子重复选择去重；换父级只改树。父级的显隐／锁定在遍历时计算，不覆盖孩子自身值。解组将被移除组的状态合并给直接孩子，保留有效状态。编辑范围、折叠状态、选择、框选辅助线都不序列化。收藏兼容旧 `element` 项；新组项使用 `group:{elements,layers}`，单图元可附 `layer` 保存显隐／锁定。

带组场景的各出口使用树层序，忽略旧 `isBackground` 优先排序以免打散组。JSON 与 Lua 快照保留完整树；PNG/CSS/SVG/素材组 GIA 先按有效可见性展开再执行现有格式限制。Lua／容器节点 GIA 保留隐藏节点及成员自身状态；容器节点仍拒绝文本框、元件、其他图元，不静默省略。

## Lua 兼容

上游导出器在 [vendor/primitive_shape](../backend/vendor/primitive_shape/PROVENANCE.md) 按原样保留；修改应用适配层，不修改来源文件或许可证。

支持 PALETTE/ELEMENTS、ROOT/ELEMENTS 和本编辑器 TEXTBOXES/DRAW_ORDER 等受限字面量，不执行上传代码。文件上限 10 MiB、表深度上限 64；拒绝非有限数、重复声明、无效引用及数据区表达式。

末尾 `MILIASTRA_EDITOR_SCENE_V1` 保存编辑快照及绘图摘要。模板索引更改不影响快照；绘图数据修改后重新解析当前记录，不能恢复陈旧元数据。`IMAGE_TYPES`、`ROTATIONS`、`IMAGE_MASKS/TEXT_MASKS` 参与摘要；新增默认字段时须保留旧摘要兼容。

文本框直接设置字号、自适应、颜色、描边、对齐和显隐；字号为整数。图片和文字使用独立模板。启用蒙版的文字也需要图片模板；蒙版父先子后创建。带蒙版路径防止 OnStart 重入，失败回收，宿主销毁时不重复销毁其子树。

分组脚本增加 `GROUP_PREFAB_ID`，必须指向仅存为模板的空客户端根容器，不能使用某个模板的子节点索引。`game.InstantiateClientUIControl(index,parent)` 的 parent 传控件对象。组采用与画布同尺寸、中心锚点、单位缩放、零旋转的中性容器，保留原文字自定义锚点布局；每层子组偏移为零，图元相对位置仍为画布中心偏移。组与成员分别 `SetVisible`，隐藏不改成 `SetActive(false)`。

`LAYER_GROUPS/IMAGE_LAYERS/TEXT_LAYERS/LAYER_ORDER` 作为可校验字面量参与绘图摘要，缺少这些表的旧 Lua 保留原摘要路径。改动父级、顺序或显隐会丢弃陈旧快照，再从当前绘图数据恢复；编辑专属锁定信息只在快照中保存。运行时按父先子后创建，最后按每层底→顶顺序排列同级；`GetPrimitiveGroup(id)` 返回组控件。测试覆盖嵌套、隐藏恢复、文字锚点、蒙版、重入及失败清理，仍需新产物真机验收。

## 渲染策略与证据边界

- 图片类型按素材边框判断：任一边界大于零可拉伸，无边框只支持基础。浏览器整数切片与 PNG 共用边界语义，缩略图不作绘图贴图。
- 图片原生 `imageType` 是条件能力，Lua 设置需兼容保护。模板实例化成功不表示图片绑定成功，蒙版读取来源和 ID 核对绑定。
- 正交投影采用 Z-X-Y（`Ry * Rx * Rz`）；单轴图片压缩/翻面有真机观察，混合轴及其它控件不据此宣称已通过。
- 矩形遮罩裁切后代、透明着色仍遮罩、Pixel 羽化向内有 MASK v1 真机观察。网页反转只在蒙版矩形内取 alpha 补集，框外仍裁掉，与 issue 中的真机观察一致。非矩形轮廓、反转时的半透明边缘、百分比及精确合成仍待验。向内羽化按扫描线近似，辅助虚线沿原轮廓。 [Issue #1](https://github.com/1475505/Miliastra-image-editor-webui/issues/1)
- 百分比网页过渡宽度为 `轴尺寸 × (1-clamp(range,0,100)/100)/2`，不回写原参数。不能当作原生公式。
- 进度填充的 Lua 写入使用官方脚本 API 的 `SetFillHorizontal/Vertical/Radial90/Radial180/Radial360`（属性 `fillType/fillAmount` 与方向枚举均有文档，不是 GIA 推断）；API 没有 enableFill 或顺时针开关，`fillType` 决定方式、扫描固定顺时针。填充随 `enabled` 生效：未启用时运行时 `SetFillUnused`、容器 GIA 不写字段。面板百分比仅用于显示，模型与 Lua 传 `0–1`，容器 GIA 写整数百分比。网页横向/纵向为精确半平面，环绕按 ugc-tool 的 CSS conic 近似，均非真机公式。
- 容器节点 GIA 按 ugc-tool 的 84 组件映射写 `enable_fill(514)`、`fill_type(515)`、方向/起点（503/504/506/507）与 `field508` 整数百分比；环绕固定顺时针，505 保持模板默认 1，不提供开关。`03_客户端控件字段表` 仅确认 515=1/4 与默认进度，2/3/5、508≠100 及方向字段仍在 `probes/image-fill-gia` 待回收。
- 容器节点 GIA 把图元蒙版导出为透明父图片控件（`enable_mask(501)`、羽化 509/510/511/512/513、反转 516），与 Lua 的父子控件结构一致；矩形裁切后代沿用 MASK v1 真机结论，GIA 专属蒙版字段仍按 ugc-tool 映射，未单独做真机验证。
- 旧 Lua 的 `IMAGE_MASKS/TEXT_MASKS` 只在填充组偏离默认时写入；`validate_mask` 只回显输入中出现的填充键，保持 `MILIASTRA_EDITOR_SCENE_V1` 摘要不变。
- 预览缓冲最长边 2048、轮廓 1536、辅助轮廓提取 768。辅助轮廓先排除近透明噪声（全图峰值 1%，至少 alpha=1），分离连通图案，再按各图案自身峰值的 50% 插值；避免约半透明素材的 127/129 像素被固定 128 阈值割裂。此处理只用于辅助线，不改变实际蒙版 alpha。辅助描边、选框及手柄按视图缩放补偿屏幕尺寸。素材请求共享缓存、失败可重试，迟到结果不覆盖新选择。

### 必须保留的 GIA 差异

| 项目 | 依据／边界 |
|---|---|
| 文本框自适应 | 7.1.0 对照文件的 textbox(19) `506` 从 0 变 1，`503` 保持 1；原始消息在 `test_textbox_gia.py`。字号 `502`、最小字号 `507`、对齐 `508/509`；不要把 visible 写入 `506` |
| 拉伸类型 | 客户端 class=70 样本为 image_slot(84).field504；本项目旧素材组 class=15 尝试 image_settings(31).field5=1，**仍是未真机确认的映射** |
| 三轴 GIA | 四平台 RectTransform 508 写 XYZ；客户端单轴探针成功不替代旧素材组导出的真机验证 |

拉伸样本 SHA-256：`10f04eba8af9d18a3ada66e88f328e15bbccacf0567c4cf1070e76707fcaaf6b`；仓库模板：`212633c935566155ede68d5b9b4bb9feec1b5d98152c3646d91b5bad6f9fede3`。

### 客户端「容器节点」GIA

`/api/export/container-node` 由 `backend/app/client_ui_export.py` 生成控件模板，不复用素材组 `json_to_gia` 链路。根资产是 `UIControlTemplate(70)`（preset=25、中心锚点、画布像素宽高）；图元为其图片子控件 `which=15`，基础形状与图片素材直接引用 `100001`–`100006` 或自带素材 ID，sibling 按底→顶写入。禁止生成服务端 `UIControlGroup(21)` 包装层、preset=24 或根引用槽 62/82。画布矩形遮罩生成透明遮罩父图片并重算子控件相对位置；圆形遮罩、文本框、元件暂不导出。图片图元可写进度填充 `514/515/508`（整数百分比），方向与起点不写。控件坐标为容器中心原点、Y 向上、Z 逆时针，旋转轴直接沿用场景值。四平台 RectTransform 同步写入 float32；根/新建子控件各自登记独立 Info.index。测试覆盖纯 Python 结构断言，并可在设置 `UGC_GIA_CODEC` 后用 ugc-tool 独立编解码器复核。

Lua API 核对来源为[官方页面](https://act.mihoyo.com/ys/ugc/tutorial/detail/mhtakr07vej4)的本地加工快照，SHA-256 `4a43f93f2b322be8336ff33d9cb07b3bc3a8d4c8a931a45d18f90e4e64941bab`；原始快照标记 `2026-08-26T2213_rev223`。上述运行观察来自 MASK v1、ROTXY2；不是本项目每个新导出文件的真机验收。维护时按测试断言保留边界，不把浏览器或 VM 通过写成真机通过。

子组使用 tag78/preset25、`which=15`，所有后代平铺入 accessories。每层 `relatedIds` 与 `children(503)` 同序列出直接孩子，孩子 `parent(504)` 指向直接父级。组和图片各分配独立 Info.index；初始隐藏写入 `Details.field14.field17.503=1`，不写未激活 `field14.502=1`。组使用与 Lua 相同的中性布局，画布遮罩的偏移只在直属孩子上抵消。结构测试可证明字节和坐标关系，不能证明任意深度分组已在游戏中验收。

## 接口入口

`POST /api/import` 接收 `{sourceType,content,sourceName?}`，返回 `{scene,warnings}`。

`POST /api/export/{json|css|svg|lua|png|gia|container-node}` 接收 `{scene,giaGroupName?}`。`container-node` 返回客户端「容器节点」控件模板 GIA；`gia` 仍是素材组资产。普通场景可经 PNG 出口验证导入后的渲染；受限场景查看网页截图。

素材目录、元数据、PNG 代理、总览和 ZIP 由 `/api/library/*` 提供；元件目录和 ID 查询由 `/api/prefabs/*` 提供。具体使用见 [WebMCP](webmcp.md)、[图片源](image-library-upload.md)、[元件源](prefab-library-upload.md)。

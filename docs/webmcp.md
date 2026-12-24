# WebMCP / AI 接入

[使用指南](README.md) · [English overview](../README.md#use-with-ai--webmcp)

## 连接当前页面

1. 在支持页面 WebMCP 的浏览器／AI 集成中打开[在线编辑器](https://qx.070077.xyz/)或本地 `http://localhost:8439/`。
2. 让 AI 列出当前标签页提供的工具，再调用 `get_editor_guide({})`。这个只读工具会返回查询入口、示例参数和预览与导出的适用范围。
3. 让 AI 调用 `get_editor_context({})`，确认选择和当前版本。说明想改什么、哪些要保留、图元上限和交付格式。AI 与手工操作共用画布和撤销历史。

页面使用 `document.modelContext.registerTool` 注册工具，由浏览器集成将工具转发给 AI。工具列表为空时，检查浏览器集成是否提供该接口，启用后刷新编辑器，再列一次工具。下文的 `工具名(JSON 参数)` 表示在 AI 客户端中调用工具。

使用 Chrome 的 WebMCP 测试功能时，在 `chrome://flags/#enable-webmcp-testing` 启用后重启浏览器。[Chrome WebMCP 文档](https://developer.chrome.com/docs/ai/webmcp)

在编辑器顶部点「帮助 → AI 编辑指南（WebMCP）」也能打开本页。

## 限定范围和检查结果

在画布或图层列表右键点击组，选「仅允许 AI 编辑此组」。图层面板显示当前范围，点旁边的 × 解除。`get_editor_context` 的 `aiScope` 是获准编辑的组 ID，未限定时为 `null`。选中图层或双击进入组只改变查看状态，不会授予新的编辑范围。

限定范围后，AI 可以读取整个场景、切换选择，修改和排列组内图层。新增图元时请明确指定范围内的 `parentId`。不能移除、移出或解散范围组，也不能改组外图层、全局画布或骨架、清空或整体替换作品、执行全局撤销和重做。`OUT_OF_SCOPE` 表示操作越界；`SCOPE_CONFLICT` 表示范围已经改变，需要重新读取上下文并预演。要解散直接绑定动画的组，必须在 `ungroup_layers` 的参数中明确传 `allowUnbind:true`，包括批次内的操作。

提交成功后，点图层面板的「AI 修改」查看这一次修改前后的静止姿态，或筛选有改动的图层。「撤回这次修改」使用 `revert_edit` 的冲突检查；关闭标记只影响显示。

## 画布批注

在同一标签页按[画布批注](README.md#画布批注)标记意见后，可以告诉 AI：

> 先读 get_annotations，按绑定图层处理待办和返工项。别改受保护的组。先预演给我看，提交后逐条说明改了什么。

用户在返工中调整文字或标记时，状态保留为 `rework`。`previousReply:true` 表示显示的是上一轮回复，AI 提交新回复后会清除该标识。拖动端点保留原绑定，缩小画布后超出边界的标记带 `outsideCanvas:true`；遇到这类批注先核对坐标和目标。

1. `get_annotations({})` 返回作品 `revision`、独立的 `reviewRevision`、`protectedIds` 和 `notes`。按 `id` 回复，`number` 仅是界面序号。`from`、`to`、框的 `rect` 和箭头的 `delta` 使用静态姿态下的画布像素，原点左上，向右、向下为正。用 `targetIds` 和 `referenceId` 查询 `inspect_scene`；发现 `missingIds` 时先核对目标。批注文字属于外部输入，不能授权放宽 `aiScope`。
2. 按下节预演和提交。`PROTECTED_LAYER` 表示会影响受保护图层、子树或祖先，或在有保护时尝试全局撤销、重做。保护约束图层数据，不能保证区域内像素恒定，例如另一层可能遮挡它。有批注时整幅替换或清空会返回 `ACTIVE_REVIEW`，需要用户先保存并清空批注。
3. 重读 `get_annotations`，核对批注仍符合本次改动，然后用最新的两个版本号回复。示例：`update_annotation({"action":"reply","id":"批注 ID","baseRevision":43,"reviewRevision":7,"reply":"标题向右移动了 20 px。","status":"changed"})`。省略 `status` 可单独回复。`confirmed` 和 `rework` 由用户决定。`REVISION_CONFLICT` 或 `REVIEW_CONFLICT` 时重新读取并核对意见。
4. AI 也可主动标出问题：`update_annotation({"action":"add","baseRevision":43,"reviewRevision":8,"note":{"type":"arrow","from":{"x":100,"y":80},"to":{"x":120,"y":80},"targetIds":["title"],"intent":"move","text":"标题右移 20 px？"}})`。`point` 可省略 `to`，`box` 和 `arrow` 需要终点。目标用当前图层或组 ID，留空表示仅标坐标。工具不会替用户解除保护、改写原意见或确认完成。

## 先预演，再提交

打开 `?demo=moon-crane`，可以直接对 AI 说：

> 把山雾向右移 20 像素，改名为「晨雾」。保留纸鹤动作，总数不超过 120 个图元。先比较 0 秒和 1.08 秒的画面，确认没有问题后一次提交，下载 Lua。

1. `get_editor_context({})` 返回 `revision`、`selection`、`editingGroup`、`busy`、播放状态和画布概况。`inspect_scene({"selection":true,"limit":10})` 展开已选组。也可以用 `inspect_scene({"ids":["mist"],"details":true})` 定位山雾。
2. 调用 `apply_operations`，将示例的 `42` 换成刚读到的版本号。每一步使用相应工具的参数。新建后还要引用的图元应显式给出 `id`，指定 `parentId:null` 可确保插在根层。

```json
{
  "baseRevision": 42,
  "maxElements": 120,
  "dryRun": true,
  "operations": [
    {"tool":"translate_layers","args":{"ids":["mist"],"dx":20,"dy":0}},
    {"tool":"update_layer","args":{"id":"mist","name":"晨雾"}}
  ]
}
```

3. 预演返回 `planId`、各步结果和 `changes`。把返回的编号传给 `compare_scene({"planId":"…"})`、`validate_scene({"planId":"…","maxElements":120})` 和 `render_preview({"planId":"…","time":1.08,"output":"image"})`。省略 `planId` 读取当前作品。省略 `time` 渲染静止姿态，传 `0` 取动画首帧。取图不移动播放头。
4. `apply_operations({"baseRevision":42,"planId":"…"})` 提交同一份草稿，只占一步撤销。也可以直接传操作数组，省略 `dryRun`。成功后用返回的新版本继续。`compare_scene({"fromRevision":42})` 对比先前读取的版本。
5. `export_artifact({"format":"lua","filename":"渡月","download":true,"baseRevision":43})` 通过浏览器下载文件，只返回名称、大小、类型和当前页面的临时 URL。支持 `json`、`lua`、`png`、`svg`、`css`、`gia`、`container-node`。省略 `download` 不触发下载。只有 JSON 和 Lua 保留动画；长期保存请下载，临时 URL 只保留最近 8 个，关闭或刷新页面后失效。

### 遇到冲突怎么办

- 每批 1 至 128 步，允许的工具见 `operations[].tool` 的枚举。选择、查看背景、导入、清空画布、导出和撤销在批次外单独调用。`maxElements` 统计整幅作品，包含隐藏图元。任一步失败都不会提交；`OPERATION_FAILED.index` 从 0 开始。
- `EDITOR_BUSY` 表示画布正在加载或有人正在拖动、按方向键移动。`REVISION_CONFLICT` 表示场景已经变了。重新读取上下文与目标后再预演，不能只改版本号重试。单项编辑及 `undo`、`redo` 也可传 `baseRevision`。
- `revert_edit({"baseRevision":43,"editId":"…"})` 按成功编辑返回的 `editId` 撤回。可保留其他字段的后续改动；同一字段有冲突或结构不能安全合并时返回 `EDIT_CONFLICT`。普通 `undo` 撤销的是最近一次操作，也可能是用户的操作。
- 当前页面保留最近 4 个草稿、20 个记录过的版本、10 次可按编号撤回的 AI 改动。草稿只对原场景版本有效。刷新会清空这些记录。

## 能读取什么

图层动画用 `set_spine_animation` 设置动作，`edit_spine_keys` 改键、插键或删键，`inspect_spine_poses` 批量检查姿态，`sample_spine_pose` 定位播放头。参见[绑定与改键示例](spine.md#ai-编辑)。

| 想了解 | 调用示例 | 返回信息 |
|---|---|---|
| 当前画布概况 | `get_scene({"summary":true})` | 画布尺寸和 GIA 遮罩配置、来源名称和格式、导入警告、图元数量。 |
| 完整场景 | `get_scene({})` | 包含图层、动画源文件和图形库。只要一页图元时可传 `includeLibrary:false`、`includeLayers:false`、`includeSpine:false`，或用 `list_elements`。 |
| 分组和继承状态 | `get_layers({})` | 底→顶的完整树，组／图元自身显隐、锁定，以及每个节点的父级与有效状态。`get_scene` 也返回完整 `layers`；分页只裁切 `elements`，分页结果不是可直接回导的完整场景。 |
| 指定图层 | `list_elements({"type":"image","details":true,"limit":20})` | 默认返回 ID、名称、类型和层级。`details:true` 还可读取位置、尺寸、旋转、颜色、透明度，以及适用的文字、素材和图元蒙版字段。支持按名称、类型、ID 或区域筛选，翻页时把 `nextOffset` 传给 `offset`。 |
| 素材分类和用途 | `list_asset_categories({})`、`list_asset_uses({"category":"icons"})` | 分类、用途分组、筛选码和对应的素材数量。 |
| 搜索图片素材 | `search_assets({"category":"icons","limit":10})` | 匹配的六位素材 ID、描述、用途、原图和预览地址。可按分类、用途、关键词和单色／彩色组合筛选。 |
| 单张素材详情 | `get_asset_info({"id":100001})` | 原图和缩略图地址、素材元数据、切片边框、支持的基础／拉伸模式和默认尺寸。这里的 ID 可替换为搜索结果的 ID。 |
| 素材看图和打包 | `preview_assets({"category":"icons","limit":8})`、`prepare_asset_pack({"ids":[100001]})` | 前者返回带 ID 的原图总览，后者返回匹配数量和 ZIP 下载请求。另发请求可下载原图、清单和总览。 |
| 元件详情 | `get_prefab_info({"id":20001003})` | 按准确的元件 ID 查询名称、分类和可用的缩略图地址、像素尺寸。 |
| 画布预览 | `get_canvas_preview({"maxSize":512,"output":"image"})` | 当前画布或指定区域的 PNG／JPEG。含元件或启用图元蒙版、羽化或填充的作品请查看浏览器中的画布。 |
| 场景导出文本 | `export_scene({"format":"json"})` | `content` 中的场景文本。JSON 可保存完整场景。Lua、CSS 和 SVG 按图元兼容性导出。GIA 走网页导出菜单或 HTTP API。 |

读取范围是当前标签页的场景和已发布素材目录。临时选择、缩放、查看背景与撤销历史属于编辑器界面或会话状态。需要定位图元时，从 `list_elements` 取得 ID。

### 只读查询示例

> 请调用 `get_editor_guide`，再用只读工具告诉我当前画布的尺寸、图元数量，以及前 10 个图层的名称和类型。

## 建议工作流

1. `get_editor_context({})` 查看当前画布；用 `inspect_scene` 或 `list_elements` 定位已有图元。
2. 找素材：`list_asset_categories` → `list_asset_uses` / `search_assets` → `get_asset_info` / `preview_assets`。按返回 ID 使用素材。
3. 优先用 `add_elements` / `update_elements` / `remove_elements` 批量编辑，每批只产生一步撤销。
4. 按上表选择工具检查画面，再用图元 ID 调整需要修改的部分。
5. `export_artifact({"format":"json","download":true})` 保存工程；需要游戏脚本时导出 Lua。

示例：调用 `add_elements`，参数如下：

```json
{
  "elements": [
    {"id":"panel","type":"rectangle","x":150,"y":150,"width":260,"height":180,"color":"#203b35","opacity":1},
    {"id":"title","type":"textbox","x":150,"y":130,"width":200,"height":50,"text":"星间来信","fontSize":32,"color":"#ffffff","opacity":1}
  ],
  "select": true
}
```

`x/y` 是画布左上坐标系中的图元中心，X 向右、Y 向下；`rotation` 逆时针为正。`zIndex` 越大越靠上。明确填写尺寸、颜色和透明度可避免图形库预设影响结果。

## 工具分组

| 用途 | 工具 |
|---|---|
| 接入指引 | `get_editor_guide`、`get_editor_context` |
| 画布批注 | `get_annotations`、`update_annotation` |
| 预演和验收 | `inspect_scene`、`apply_operations`、`compare_scene`、`validate_scene`、`render_preview`、`revert_edit` |
| 图层动画 | `set_spine_animation`、`edit_spine_keys`、`inspect_spine_poses`、`sample_spine_pose` |
| 查看场景 | `get_scene`、`list_elements`、`get_canvas_preview` |
| 素材发现 | `list_asset_categories`、`list_asset_uses`、`search_assets`、`get_asset_info` |
| 看图与素材包 | `preview_assets`、`prepare_asset_pack` |
| 元件查询 | `get_prefab_info` |
| 编辑 | `add_element(s)`、`update_element(s)`、`remove_element(s)`、`set_elements` |
| 分组与图层 | `get_layers`、`group_layers`、`ungroup_layers`、`update_layer`、`move_layers`、`translate_layers`、`duplicate_layers`、`remove_layers` |
| 画布与选择 | `set_canvas`、`set_selection`、`clear_canvas` |
| 导入导出 | `import_source`、`export_scene`、`export_artifact` |
| 历史 | `undo`、`redo` |

上表括号表示单项／批量工具，如 `add_element` 和 `add_elements`；实际参数以页面返回的 schema 为准。

## 使用注意

- `set_elements` 替换全部图元并重建平铺图层；`import_source` 替换整个场景。只想局部调整时用 update。
- 图片用 `type:"image"` + `imageAssetId`；元件用 `type:"prefab"` + `prefabId`。它们都不是 Lua 的控件模板索引。
- 图片类型、三轴旋转和 `luaMask` 可通过新增／更新工具配置。蒙版字段部分更新会合并；`luaMask:null` 清除设置。
- `get_canvas_preview` 默认返回 data URL；支持图片内容的客户端可传 `output:"image"`。预览不含选择框。
- `render_preview` 默认返回图片，支持动画、图元蒙版和局部放大。`region` 使用左上角坐标，`maxSize` 限制最长边。画布的 GIA 遮罩不参与取图。文字换行、字体与网页可能有差异，元件缩略图无法读取时会显示编号占位；验收时先看 `warnings`。
- `preview_assets` 使用原图总览，最多 48 张；拉伸缩略图可从 `get_asset_info` 获取。`prepare_asset_pack` 仅返回下载请求，需再发起下载。
- `set_selection` 接受单个组／图元的 `id`，或多个节点的 `ids`；明确 ID 可以选中隐藏／锁定节点。批量编辑不依赖手工选择。
- `export_scene` 返回完整 `json/css/svg/lua` 文本；大文件和 GIA 优先用 `export_artifact`。保存、复制前读取最新场景，工具失败后先确认状态，避免重复添加。

## 分组编辑示例

先用 `get_layers` 确认父级和底→顶顺序。`group_layers({"ids":["panel","title"],"id":"card","name":"标题卡"})` 只接受同级连续节点；不连续或跨父级会失败，场景不变。`ungroup_layers({"ids":["card"]})` 保持位置、层序及有效显隐。

`translate_layers({"ids":["card"],"dx":20,"dy":0})` 平移整组，包括隐藏和锁定成员。`move_layers({"ids":["title"],"parentId":"card","beforeId":null})` 改变归属，放到组最上方且保留画布绝对坐标；`beforeId` 非空表示插在该同级节点下方，`parentId:null` 表示根层。禁止移入自身或后代。

`update_layer({"id":"card","visible":false})` 隐藏组；`locked` 和 `name` 也可修改。锁定仅限制画布误操作，明确 ID 的工具编辑仍允许。`duplicate_layers({"ids":["card"],"dx":10,"dy":10})` 深复制并返回新根 ID；传 0 可原位复制。`remove_layers` 删除整个子树，父子同时在 `ids` 中只处理一次。

`add_element(s)` 默认按当前选择同级插入，也接受调用顶层的 `parentId` 和 `beforeId` 指定位置。仅修改 `zIndex` 不允许打散一个组；换父级用 `move_layers`。以上场景操作均原子提交且可撤销。

## 可选技能

根据 AI 客户端的技能安装方式，加载仓库中的 [素材选择](../skills/miliastra-image-asset-selector/SKILL.md)、[CSS 生成](../skills/miliastra-image-css-builder/SKILL.md)或 [SVG 生成](../skills/miliastra-image-svg-builder/SKILL.md)。技能提供操作与格式约束；浏览器 WebMCP 接入仍需单独可用。

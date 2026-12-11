# Spine JSON 图层动画

从「导入」打开场景 JSON，或在编辑器网址末尾加上下方对应的 `?demo=…`。点击「静止姿态」可回到图层编辑。

- [渡月](../demo/moon-crane.json) `?demo=moon-crane`：110 个图元，6 秒。拖到 1.08 秒看纸鹤压翼，留意金色水光和山腰雾气的移动速度。
- [逐日](../demo/solar-skiff.json) `?demo=solar-skiff`：116 个图元，5 秒。比较 1.6 秒和 2.25 秒的机身俯仰、尾流长度和地平线位置。
- [月港](../demo/shuttle-hatch.json) `?demo=shuttle-hatch`：107 个图元，1.5 秒时玻璃舱盖打开、座椅露出、绿色信号灯亮起。可在 [Blender 工程](../demo/shuttle-hatch.blend) 修改模型。
- [云海巡光](../demo/sky-lens.json) `?demo=sky-lens`：97 个图元，4 秒。用光圈的眨眼动作检查非均匀缩放。

从「导入」打开 [35° 座舱示例](../demo/spine-hatch.json)，点播放条的「播放」，或者将时间拖到 0.75 秒。舱盖绕右侧铰点打开，保持到 1.25 秒，然后合上。点「静止姿态」回到图层编辑。

画布工具栏的「图层动画」面板提供动画说明和可以直接发给 AI 的飞船示例指令。先把要一起运动的图元编组。已有 Spine 动作时，可以在面板选择骨骼文件，或者粘贴 JSON 后点「读取文本」。选动作，将骨骼或槽位绑定到图层组，输入骨骼原点在静止画布上的 X、Y 坐标，再点「应用并预览」。原点默认在画布中心，画布向下为正，Spine 坐标向上为正。若铰链骨骼自身有位置偏移，原点应填整个骨架的原点。

一个场景保存一份原始骨骼 JSON、当前动作名、循环开关和图层 ID 绑定。可以在面板里切换骨骼文件内的其他动作。场景 JSON 和本编辑器导出的 Lua 保留原始动作。图片、CSS、SVG 和 GIA 导出静止作品。运行 Lua 沿用[图片和容器模板设置](lua-mask.md#使用导出的-lua)，脚本启动后自动播放当前动作。

| 动画效果 | 设置方式 |
|---|---|
| 平移、转轴旋转、缩放、剪切、父子关节、停留和循环 | 直接导入 Spine 3.8 或 4.2 的普通继承骨骼轨，按静止姿态绑定。每个图层组只能绑定一次，已绑定组之间不能再嵌套。骨骼层级仍可嵌套。 |
| 缓入缓出 | 线性、阶梯和贝塞尔曲线。预览和 Lua 共用每秒 60 次的姿态采样，另保留关键帧时刻及跳变前的姿态。 |
| 灯色、整组渐隐 | 绑定槽位。颜色轨与各图元原色和透明度相乘。 |
| 眨眼、换件、显隐 | 为同一槽的每个附件准备一个组，绑定同一个槽，并在 Attachment 中分别填附件名。切到空附件会隐藏。原始 region 的图案和静止位置由画布美术提供。 |
| 动态遮挡 | 将参与排序的槽位绑到同一父层下的组。未绑定的兄弟节点保留层序位置。 |
| 时间事件 | 游戏脚本可实现 `OnSpineEvent(name, intValue, floatValue, stringValue)`。跨越键时触发，每轮从头播放会再次触发；拖动网页播放头只看姿态。 |
| IK、路径跟随、动作过渡、网格变形 | 4.2 骨架可用下方离线工具烘焙，再导入结果。网格每个三角面需要对应的 qx 图元组，纹理需自行准备。 |
| 千星进度填充 | 在「高级 → 蒙版」启用蒙版和进度填充，在槽位绑定中选「填充量」。该槽的 alpha 值驱动组内启用填充的控件，沿用各自的直线或径向填充方向。 |

### 从 Blender 直接烘焙动作

打开 [云海巡光](../demo/sky-lens.json) 或访问 `?demo=sky-lens`。侧翼、机身、光圈和镜面分成 5 个运动组，整件作品 97 个图元。拖到 0.5 秒看上浮，到 1.53 秒看光圈闭合，4 秒回到起点。

Blender to qx JSON 0.4.0 的「分层 UI · 正交」可勾选「烘焙 Spine 动画」。当前帧提供造型，时间轴提供动作。先让所有附件在装配帧可见，为每个独立运动部件建集合，给共用转轴的物体设置同一父空物体。导出的 JSON 可直接从编辑器左侧「导入」打开。自动生成的骨名采用集合 ID，原点在画布中心，铰链偏移在骨骼自身。按面转动且会露出新侧面的物体要拆分或准备多视角附件。

### 从 Blender 更新造型，复用动作

1. 按活动部件划分集合。使用「初始化集合图层 ID」，保存工程。集合的 `qx_layer_id` 对应动画的 `layerId`，改显示名时保留该值。飞船已设好 `canopy` 和 `lamp`。
2. 在装配帧让所有附件可见，转动部件回到静止姿态。飞船用 **第 -1 帧**，第 0 帧灯已隐藏。选择「分层 UI · 正交」，640 × 360，关闭实色背景，合并共面角度 0，防缝 0.45 px。另存为新 JSON。
3. 先在左侧「导入」加载新造型，再到「图层动画 → 骨骼文件」选择之前保存的**带动作场景 JSON**。检查原点后点「应用并预览」。只复用 `spine`，包括关键帧、原点、循环和绑定。画布尺寸必须相同，目标组 ID 必须存在且不能重复绑定。
4. 改过转轴或构图时，查导出报告的 `pivots`。复用飞船网页示例的 `hinge` 动作时，骨骼自身无偏移，可将 `舱盖铰链` 的 `[389,195]` 直接填为原点。检查 0 秒闭合、1.1 秒开到 42° 并亮灯、2.35 秒熄灯和 3.1 秒归位。

Blender 导出当前帧的造型，Spine JSON 提供动作。若直接导入原始骨骼文件，首次绑定按组 ID 与槽名或骨名精确匹配，也可手动选择。

### 烘焙 4.2 动作

`frontend/scripts/bake-spine.mjs` 在 Node 中使用 Spine 4.2 官方 Runtime 求解，输出可导入的 Spine JSON。运行工具的环境需自备 `@esotericsoftware/spine-core` 4.2，也可以用环境变量 `SPINE_RUNTIME` 指向本机安装的 `dist/index.js`。本项目验证的版本是 4.2.95。

```sh
node frontend/scripts/bake-spine.mjs rig.json walk walk-baked.json
node frontend/scripts/bake-spine.mjs rig.json idle idle-to-walk.json walk 0.75 0.25
```

第二个例子从 0.75 秒开始，用 0.25 秒从 `idle` 混合到 `walk`。混合入口接受骨骼几何动作。单动作烘焙保留源槽位、绘制顺序和事件轨。默认皮肤中当前选中的网格会生成 `槽名/tri0` 等骨骼。终端输出每个三角面的静止顶点，画布上一个对应组的图案随该三角面运动。图案跨越三角面时先分组。裁剪、连续切换网格和图片序列需要另行制作。

### AI 编辑

在能访问当前标签页 WebMCP 工具的 AI 客户端中，`get_editor_guide({})` 返回 `spineWorkflow`，其中有新建动作和编辑现有动作的完整调用示例。`get_layers({})` 查稳定图层 ID。`set_spine_animation({motion})` 验证后应用场景的 `spine` 字段，`get_scene({includeLibrary:false})` 可读回。对 35° 座舱示例调用下面两步，可只改中间两个关键帧，再读取 1 秒时的姿态。

```js
edit_spine_keys({target:'bones', name:'hinge', property:'rotate',
  edits:[{time:0.75,key:{value:-45}},{time:1.25,key:{value:-45}}]})
sample_spine_pose({time:1})
```

要在已有轨道上插键或删键，给每项指定 `op`。默认 `patch` 修改已有键。一次调用中的时刻不能重复，整批可撤销。先用 `inspect_scene({bone:'hinge',property:'rotate'})` 查这一条轨道，保留曲线和其他动作。槽位轨道用 `slot` 代替 `bone`。

```js
edit_spine_keys({target:'bones', name:'hinge', property:'rotate',
  edits:[{op:'insert',time:0.6,key:{value:-20}},{op:'delete',time:0.75}]})
inspect_spine_poses({times:[0,0.6,1,1.25]})
```

`inspect_spine_poses` 一次读取 1 到 64 个时刻，保持播放头不动。`sample_spine_pose` 更新当前画面。两者的姿态按 `ids` 顺序排列，每行包含以画布中心为原点、Y 向上的仿射矩阵、RGBA 倍率、显隐和层序。

`render_preview({time:1})` 生成第 1 秒画面，不移动播放头。把改键放入 `apply_operations` 里预演后，可传 `planId` 查看草稿同一时刻的画面。省略 `time` 或调用 `get_canvas_preview` 返回静止画布。用 `export_artifact({format:'lua',download:true})` 下载脚本。[预演、提交与按编号撤回](webmcp.md#先预演再提交)

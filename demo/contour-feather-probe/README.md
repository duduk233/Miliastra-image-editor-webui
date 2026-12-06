# FEATHER-02：其他图形的羽化对照

**已根据原始 PNG 修正 WebUI 和模拟器的非矩形 Pixel 羽化。** 受测图形保留原始轮廓，再乘上控件矩形四边的渐变；三角斜边、星形凹角和圆环内缘不会另起一圈羽化。

[原图局部与修改前后对照](preview-comparison.png) · [判读与测量](device-20261206-2108.md) · [修正后的模拟器](simulator-fixed.png) · [实际 WebUI 页面](webui-fixed-browser.png)

## 原始探针

导入 **[contour-feather.gia](contour-feather.gia)**，将客户端容器模板 **「FEATHER-02 图形羽化对照」** 放到当前客户端界面。根缩放保持 `(1,1,1)`，无需挂脚本。

已回收一张完整原始 PNG：原生编辑器画布缩放 90%，包含全部六行及四角黑白定位块。该回传已足够完成本轮修复。

[编号位置示意](layout.png) · [精确参数](probe.json) · [文件摘要](manifest.json) · [本地校验](verification.json)

| 行 | 蒙版图形 | 素材 ID |
|---|---|---:|
| A | 矩形，作为同图参照 | 100001 |
| B | 圆形 | 100002 |
| C | 三角形 | 100003 |
| D | 四角星 | 100004 |
| E | 五角星 | 100005 |
| F | 圆环，检查内外边缘 | 100006 |

每行从左到右：

| 列 | 羽化设置 |
|---|---|
| 1 | 关闭羽化，保留原始轮廓 |
| 2 | Pixel：X=16、Y=0 |
| 3 | Pixel：X=0、Y=16 |
| 4 | Pixel：X=8、Y=8 |
| 5 | Pixel：X=16、Y=16 |

例如 **F5** 是圆环双轴 16，**C2** 是三角形仅横向 16。所有蒙版尺寸均为 **112×112**，蒙版本身全透明，内部是一块超过蒙版大小的纯白矩形。这样能直接比较蒙版怎样裁切和羽化，避免把内容图形的边缘混进测量。

底部是同背景已知透明度标尺。所有样本均为 Basic、缩放 1、旋转 0，关闭填充和反转；本轮只检查 Pixel 模式。

`layout.png` 仅标位置，所有形状都画成硬边代理图形；它不预测原生羽化。GIA 中已按各列写入不同参数。[原模拟器导入预览](simulator-import.png)和 `verification.json` 保留为修正前基线。`probe.json`、`manifest.json` 中的 `pending` 是生成探针时的历史状态，当前观察范围见判读记录。

## 构建与校验

构建依赖本仓库的客户端容器 GIA 编码适配层和 Pillow：

```powershell
.\backend\.venv\Scripts\python.exe demo/contour-feather-probe/build.py
```

独立校验使用已有的 ugc-tool 和模拟器检出，仅将它们作为读取输入：

```powershell
node demo/contour-feather-probe/verify.mjs "<ugc-tool 检出目录>" "<模拟器检出目录>"
```

此命令输出 `simulator-fixed.png` 和 [verification-current.json](verification-current.json)，不会覆盖修正前基线。原 GIA 已通过独立解码、四平台布局、编解码往返及模拟器实际导入检查；30 个蒙版参数和 82 个标尺、孔洞、框外、定位块像素检查通过。

将本地原图 `device-20261206-2108.png` 放入本目录并安装 Pillow、numpy、scipy、matplotlib。运行 `python demo/contour-feather-probe/analyze.py` 可重建测量和回归样本。再运行 `node demo/contour-feather-probe/compare-preview.mjs "<模拟器检出目录>"`，用两端预览代码生成对照。[回归样本](observed.json) · [误差数据](preview-fix.json) · [WebUI 导入 JSON](webui-preview.json) · [本地验证](preview-fix-verification.json)

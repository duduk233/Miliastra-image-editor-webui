"""Show original PNG crops beside old and current production coverage samples."""
import base64
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

here = Path(__file__).resolve().parent
report = json.loads((here / "preview-fix.json").read_text(encoding="utf-8"))
source = Image.open(here / report["source"]).convert("RGB")
font_path = Path("C:/Windows/Fonts/msyh.ttc")
font = ImageFont.truetype(str(font_path), 22) if font_path.exists() else ImageFont.load_default(size=22)
small = ImageFont.truetype(str(font_path), 17) if font_path.exists() else ImageFont.load_default(size=17)
page = Image.new("RGB", (1050, 1320), "#101b2b")
draw = ImageDraw.Draw(page)
draw.text((28, 20), "矩形 Pixel 羽化：与原始 PNG 对齐", font=font, fill="white")
draw.text((28, 57), "同一位置、同一比例；局部放大 3 倍，便于看清软边。", font=small, fill="#b7c5d8")
for x, title in zip((115, 435, 755), ("原生编辑器 PNG", "修改前：线性", "修改后：平滑过渡")):
    draw.text((x, 94), title, font=small, fill="white")
for row, crop in enumerate(report["crops"]):
    x, y, width, height = crop["rectangle"]
    original = source.crop((x, y, x + width, y + height))
    images = [original]
    colors = [np.array([int(crop[key][i:i+2], 16) for i in (1, 3, 5)]) for key in ("background", "foreground")]
    for name in ("beforeAlpha", "afterAlpha"):
        alpha = np.frombuffer(base64.b64decode(crop[name]), dtype=np.uint8).reshape(height, width, 1) / 255
        rgb = np.rint(colors[0] + alpha * (colors[1] - colors[0])).astype(np.uint8)
        images.append(Image.fromarray(rgb))
    top = 132 + row * 282
    draw.text((22, top + 110), crop["id"], font=small, fill="white")
    for left, image in zip((115, 435, 755), images):
        page.paste(image.resize((width * 3, height * 3), Image.Resampling.NEAREST), (left, top))
draw.text((28, 1270), "右侧来自修正后预览代码的采样；这张图只比较羽化。", font=small, fill="#b7c5d8")
page.save(here / "preview-comparison.png")

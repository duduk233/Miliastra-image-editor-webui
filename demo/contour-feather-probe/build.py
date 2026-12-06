"""Build FEATHER-02: native shape masks with hard, single-axis and two-axis edges.

The location diagram shows hard geometric proxies only. Device feathering is
the subject of this probe, not a prediction made by its diagram.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import struct
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from app import client_ui_export as wire
from PIL import Image, ImageDraw, ImageFont

WIDTH, HEIGHT = 1600, 900
FILENAME = "contour-feather.gia"
BACKGROUND, PANEL = "#101b2b", "#1a2b3d"
SHAPES = [
    ("A", 100001, "RECTANGLE"), ("B", 100002, "CIRCLE"),
    ("C", 100003, "TRIANGLE"), ("D", 100004, "4-POINT STAR"),
    ("E", 100005, "5-POINT STAR"), ("F", 100006, "RING"),
]
COLUMNS = [
    {"id": "1", "label": "1  HARD / OFF", "enabled": False, "feather": [0, 0]},
    {"id": "2", "label": "2  X=16  Y=0", "enabled": True, "feather": [16, 0]},
    {"id": "3", "label": "3  X=0  Y=16", "enabled": True, "feather": [0, 16]},
    {"id": "4", "label": "4  X=8  Y=8", "enabled": True, "feather": [8, 8]},
    {"id": "5", "label": "5  X=16  Y=16", "enabled": True, "feather": [16, 16]},
]
ALPHAS = [0, 8, 16, 32, 64, 96, 128, 160, 192, 224, 240, 248, 255]
nodes, samples, calibrations, fiducials = [], [], [], []


def node(name, kind, center, size, parent=None, **extra):
    assert name not in {n["id"] for n in nodes}, name
    value = {"id": name, "kind": kind, "parent": parent["id"] if parent else None,
             "center": list(center), "size": list(size), **extra}
    nodes.append(value)
    return value


root = node("FEATHER-02 图形羽化对照", "container", (800, 450), (WIDTH, HEIGHT))


def image(name, center, size, color, alpha=255, parent=root, asset=100001, **extra):
    assert isinstance(alpha, int) and 0 <= alpha <= 255
    return node(name, "image", center, size, parent, color=color, alphaByte=alpha, asset=asset, **extra)


def text(name, value, center, width=200, size=18, color="#edf3fb"):
    return node(name, "text", center, (width, size + 20), root, text=value, fontSize=size,
                minimumFontSize=max(9, size - 6), color=color, alphaByte=255)


image("Board background", (800, 450), (WIDTH, HEIGHT), BACKGROUND)
text("Title", "FEATHER-02  /  SHAPE MASK FEATHER", (800, 34), 1400, 26)
text("Instruction", "ROOT SCALE 1  |  ONE FULL ORIGINAL PNG  |  ALL MASKS 112 x 112", (800, 70), 1440, 16)
centers_x = [320 + 260 * i for i in range(5)]
for cx, column in zip(centers_x, COLUMNS):
    text(f"Column {column['id']}", column["label"], (cx, 104), 232, 18)
for row, (row_id, asset, shape) in enumerate(SHAPES):
    cy = 176 + 118 * row
    image(f"{row_id} background", (800, cy), (1528, 114), PANEL)
    text(f"{row_id} label", f"{row_id}  {shape}", (142, cy - 15), 196, 18)
    text(f"{row_id} asset", str(asset), (142, cy + 18), 190, 14, "#9cb2ca")
    for cx, column in zip(centers_x, COLUMNS):
        sample_id = row_id + column["id"]
        mask = image(f"{sample_id} mask", (cx, cy), (112, 112), "#ffffff", alpha=0,
                     asset=asset, mask=True, enableSoftEdge=column["enabled"], feather=column["feather"][:])
        content = image(f"{sample_id} content", (cx, cy), (152, 152), "#ffffff", parent=mask)
        samples.append({"id": sample_id, "row": row_id, "column": column["id"], "asset": asset,
                        "shape": shape, "center": [cx, cy], "size": [112, 112],
                        "bounds": [cx - 56, cy - 56, cx + 56, cy + 56],
                        "enabled": column["enabled"], "feather": column["feather"][:],
                        "background": PANEL, "foreground": "#ffffff",
                        "mask": mask["id"], "content": content["id"]})

image("Alpha background", (800, 855), (1528, 58), PANEL)
text("Alpha label", "ALPHA / 255", (142, 850), 190, 16)
for i, alpha in enumerate(ALPHAS):
    cx = 305 + 90 * i
    swatch = image(f"Alpha {alpha} swatch", (cx, 848), (64, 18), "#ffffff", alpha)
    text(f"Alpha {alpha} label", str(alpha), (cx, 871), 72, 12)
    calibrations.append({"id": f"A{alpha:03d}", "center": [cx, 848], "size": [64, 18],
                         "alphaByte": alpha, "alpha": alpha / 255, "background": PANEL,
                         "foreground": "#ffffff", "node": swatch["id"]})
for name, cx, cy in [("TL", 22, 22), ("TR", 1578, 22), ("BL", 22, 878), ("BR", 1578, 878)]:
    for size, color in [(24, "#ffffff"), (16, "#000000"), (8, "#ffffff")]:
        image(f"Fiducial {name} {size}", (cx, cy), (size, size), color)
    fiducials.append({"id": name, "center": [cx, cy], "sizes": [24, 16, 8]})
by_id = {n["id"]: n for n in nodes}


def packed_color(n):
    return n["alphaByte"] << 24 | int(n["color"].lstrip("#"), 16)


def encode_gia():
    ids = {n["id"]: wire.FIRST_GUID + i for i, n in enumerate(nodes)}
    children = {name: [] for name in ids}
    for n in nodes:
        if n["parent"]:
            children[n["parent"]].append(ids[n["id"]])
    units = []
    for n in nodes:
        guid, parent = ids[n["id"]], ids.get(n["parent"])
        origin = by_id[n["parent"]]["center"] if parent else n["center"]
        offset = (n["center"][0] - origin[0], origin[1] - n["center"][1])
        if n["kind"] == "text":
            values = {501: 20, 502: 1, 503: 12, 504: packed_color(n), 505: 0, 506: 1,
                      507: 0, 508: 1, 509: 1, 512: n["fontSize"], 513: n["minimumFontSize"]}
            config = b"".join(wire._uint(k, v) for k, v in values.items()) + wire._blob(510, wire._text(501, n["text"]))
            slot = (wire._blob(74) + wire._uint(501, 64) + wire._uint(502, 84)
                    + wire._blob(503, wire._details(guid, 66, 84, wire._blob(75, config))))
            parts = [wire._name_component(n["id"]), wire._type_component(guid),
                     wire._transform(guid, 31, offset, n["size"]), wire._slot(guid, 73), slot, wire._slot(guid, 77)]
            units.append(wire._unit(guid, n["id"], parts, children[n["id"]], parent))
        elif n.get("mask"):
            values = {501: 1, 502: 1, 504: 1, 505: 1, 507: 2, 508: 100,
                      509: int(n["enableSoftEdge"]), 510: 1, 515: 1}
            # Preserve an inactive axis as a literal zero, not a default width.
            widths = b"".join(wire._varint((tag << 3) | 5) + struct.pack("<f", float(value))
                              for tag, value in zip((501, 502), n["feather"]))
            config = (b"".join(wire._uint(tag, value) for tag, value in values.items())
                      + wire._blob(511, widths) + wire._vector((85, 85), (512, 513)))
            parts = [wire._name_component(n["id"]), wire._type_component(guid),
                     wire._transform(guid, 23, offset, n["size"]), wire._slot(guid, 73),
                     wire._slot(guid, 83, wire._uint(502, packed_color(n)) + wire._uint(503, n["asset"]) + wire._uint(504, 0)),
                     wire._slot(guid, 84, config), wire._slot(guid, 77)]
            units.append(wire._unit(guid, n["id"], parts, children[n["id"]], parent))
        else:
            units.append(wire._control(guid, n["id"], 78 if n["kind"] == "container" else 83,
                         children[n["id"]], parent, offset=offset, size=n["size"],
                         color=packed_color(n) if n["kind"] == "image" else 0xffffffff,
                         asset=n.get("asset", 100001), template=n is root, stretch=False))
    body = wire._blob(1, units[0]) + b"".join(wire._blob(2, unit) for unit in units[1:]) + wire._text(5, wire.GAME_VERSION)
    return struct.pack(">5I", len(body) + 20, 1, 0x326, 3, len(body)) + body + struct.pack(">I", 0x679)


def font(size):
    for name in ["C:/Windows/Fonts/segoeui.ttf", "DejaVuSans.ttf"]:
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            pass
    return ImageFont.load_default()


def shape_alpha(asset, size):
    # Location-only geometric proxies, matching the editor's basic-shape sketch.
    factor = 4
    w, h = (value * factor for value in size)
    alpha = Image.new("L", (w, h))
    draw = ImageDraw.Draw(alpha)
    if asset == 100001:
        draw.rectangle((0, 0, w - 1, h - 1), fill=255)
    elif asset in (100002, 100006):
        draw.ellipse((0, 0, w - 1, h - 1), fill=255)
        if asset == 100006:
            draw.ellipse((w * .1, h * .1, w * .9, h * .9), fill=0)
    else:
        polygons = {
            100003: [(0.5, 0), (0, 1), (1, 1)],
            100004: [(.5, 0), (.62, .38), (1, .5), (.62, .62), (.5, 1), (.38, .62), (0, .5), (.38, .38)],
            100005: [(.5, 0), (.61, .35), (.98, .35), (.68, .57), (.79, .92), (.5, .71), (.21, .92), (.32, .57), (.02, .35), (.39, .35)],
        }
        draw.polygon([(x * w, y * h) for x, y in polygons[asset]], fill=255)
    return alpha.resize(tuple(size), Image.Resampling.LANCZOS)


def diagram():
    board = Image.new("RGBA", (WIDTH, HEIGHT), BACKGROUND)
    for n in nodes:
        if n["kind"] == "container" or n.get("mask"):
            continue
        if n["kind"] == "text":
            value = "LOCATION GUIDE / ALL SHAPES SHOWN HARD / NOT A FEATHER PREDICTION" if n["id"] == "Instruction" else n["text"]
            ImageDraw.Draw(board).text(n["center"], value, fill=n["color"], font=font(n["fontSize"]), anchor="mm")
            continue
        parent = by_id.get(n["parent"])
        shape = parent if parent and parent.get("mask") else n
        patch = Image.new("RGBA", tuple(shape["size"]), n["color"])
        patch.putalpha(shape_alpha(shape["asset"], shape["size"]) if shape.get("mask") else n["alphaByte"])
        cx, cy = shape["center"]
        board.alpha_composite(patch, (round(cx - patch.width / 2), round(cy - patch.height / 2)))
    board.convert("RGB").save(HERE / "layout.png")


def main():
    assert len(samples) == 30 and len(calibrations) == 13 and len(fiducials) == 4
    for n in nodes:
        assert all(v > 0 for v in n["size"])
        assert n is root or n["parent"] in by_id
        if n.get("mask"):
            assert n["alphaByte"] == 0 and n["size"] == [112, 112]
    data = encode_gia()
    (HERE / FILENAME).write_bytes(data)
    probe = {"format": "native-contour-feather-v1", "id": "FEATHER-02", "date": "2026-12-06",
             "canvas": [WIDTH, HEIGHT], "nodes": nodes, "samples": samples, "calibrations": calibrations,
             "fiducials": fiducials, "columns": COLUMNS,
             "fixed": {"maskSize": [112, 112], "contentSize": [152, 152], "imageType": "Basic",
                       "mode": "Pixel", "ranges": [85, 85], "maskAlpha": 0, "contentAlpha": 255,
                       "scale": [1, 1, 1], "rotation": [0, 0, 0], "fillEnabled": False, "reverse": False},
             "capture": {"format": "original lossless PNG", "count": 1,
                         "keep": ["root scale 1", "all four fiducials", "full board", "same editor view as prior PNG if available"],
                         "preferredEditorZoomPercent": 90},
             "previewStatus": "location diagram shows only hard geometric proxies; simulator preview is separate",
             "deviceStatus": "pending"}
    (HERE / "probe.json").write_text(json.dumps(probe, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    diagram()
    manifest = {"id": "FEATHER-02", "date": "2026-12-06", "filename": FILENAME, "bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(), "rootAsset": "UIControlTemplate(70)",
                "rootName": root["id"], "canvas": [WIDTH, HEIGHT], "controls": len(nodes), "scripts": 0,
                "maskSamples": 30, "featherEnabledSamples": 24, "hardReferences": 6, "alphaSwatches": 13,
                "imageAssets": [asset for _, asset, _ in SHAPES], "deviceStatus": "pending"}
    (HERE / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

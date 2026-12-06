"""Build FEATHER-01: one static native client template and a location diagram.

Uses only this repository's client-container wire helpers and Pillow. The
diagram uses a linear preview policy; it is not a predicted device result.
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
FILENAME = "feather-calibration.gia"
LEVELS = [0, 1, 2, 4, 8, 16, 32]
ALPHAS = [0, 8, 16, 32, 64, 96, 128, 160, 192, 224, 240, 248, 255]
DARK, LIGHT, BACK = "#1a2b3d", "#e6e6e6", "#101b2b"
nodes, samples, calibrations, fiducials = [], [], [], []


def node(name, kind, center, size, parent=None, **extra):
    assert name not in {n["id"] for n in nodes}, name
    value = {"id": name, "kind": kind, "parent": parent["id"] if parent else None,
             "center": list(center), "size": list(size), **extra}
    nodes.append(value)
    return value


root = node("FEATHER-01 羽化标定", "container", (800, 450), (WIDTH, HEIGHT))


def image(name, center, size, color, alpha=255, parent=root, **extra):
    assert isinstance(alpha, int) and 0 <= alpha <= 255
    return node(name, "image", center, size, parent, color=color, alphaByte=alpha, asset=100001, **extra)


def text(name, value, center, width=180, size=18, color="#edf3fb"):
    return node(name, "text", center, (width, size + 20), root, text=value, fontSize=size,
                minimumFontSize=max(9, size - 6), adaptiveFontSize=True, color=color, alphaByte=255)


image("Board background", (800, 450), (WIDTH, HEIGHT), BACK)
text("Title", "FEATHER-01  /  PIXEL FEATHER CALIBRATION", (800, 36), 1440, 26)
text("Instruction", "ROOT SCALE 1  |  SAME BOARD AT TWO RESOLUTIONS  |  ORIGINAL PNG", (800, 76), 1440, 16)
columns = [305 + 190 * i for i in range(7)]
for cx, value in zip(columns, LEVELS):
    text(f"Width heading {value}", f"W = {value}", (cx, 112), 170, 20)

rows = [
    ("X", 202, DARK, "#ffffff", "WHITE / DARK", "FX = W; FY = 0", "x"),
    ("Y", 360, DARK, "#ffffff", "WHITE / DARK", "FX = 0; FY = W", "y"),
    ("B", 518, LIGHT, "#000000", "BLACK / LIGHT", "FX = W; FY = 0", "x"),
]
for row_id, cy, background, foreground, caption, parameter_text, axis in rows:
    image(f"{row_id} row background", (800, cy + 2), (1528, 144), background)
    label_color = "#edf3fb" if background == DARK else "#172330"
    text(f"{row_id} title", row_id, (128, cy - 18), 180, 30, label_color)
    text(f"{row_id} subtitle", caption, (128, cy + 18), 180, 14, label_color)
    text(f"{row_id} parameters", parameter_text, (128, cy + 46), 180, 14, label_color)
    for column, (cx, value) in enumerate(zip(columns, LEVELS)):
        name = f"{row_id}{value:02d}"
        feather = [value, 0] if axis == "x" else [0, value]
        mask = image(f"{name} mask", (cx, cy), (160, 120), "#ffffff", 0,
                     mask=True, feather=feather, softEdgeMode="Pixel", softRange=[85, 85])
        paint = image(f"{name} content", (cx, cy), (208, 168), foreground, parent=mask)
        # Marks are root siblings, outside the mask, and never cross a scan line.
        marker_color = "#39c9e1" if background == DARK else "#375d82"
        for side_x in (-1, 1):
            for side_y in (-1, 1):
                if axis == "x":
                    point, size = (cx + side_x * 80, cy + side_y * 66), (2, 6)
                else:
                    point, size = (cx + side_x * 87, cy + side_y * 60), (6, 2)
                image(f"{name} tick {side_x} {side_y}", point, size, marker_color)
        samples.append({"id": name, "row": row_id, "column": column, "widthParameter": value,
                        "axis": axis, "center": [cx, cy], "size": [160, 120],
                        "bounds": [cx - 80, cy - 60, cx + 80, cy + 60],
                        "background": background, "foreground": foreground,
                        "feather": feather, "mask": mask["id"], "content": paint["id"],
                        "enabledAtZero": True})

for prefix, cy, background, foreground, caption in [
    ("A", 683, DARK, "#ffffff", "WHITE ALPHA"),
    ("C", 803, LIGHT, "#000000", "BLACK ALPHA"),
]:
    image(f"{prefix} calibration background", (800, cy - 8), (1528, 106), background)
    label_color = "#edf3fb" if background == DARK else "#172330"
    text(f"{prefix} calibration label", caption, (128, cy - 8), 180, 18, label_color)
    text(f"{prefix} calibration unit", "A / 255", (128, cy + 24), 180, 14, label_color)
    for column, alpha in enumerate(ALPHAS):
        cx = 280 + 100 * column
        name = f"{prefix}{alpha:03d}"
        text(f"{name} heading", str(alpha), (cx, cy - 43), 88, 15, label_color)
        swatch = image(f"{name} swatch", (cx, cy), (80, 48), foreground, alpha)
        calibrations.append({"id": name, "column": column, "center": [cx, cy], "size": [80, 48],
                             "alphaByte": alpha, "alpha": alpha / 255, "background": background,
                             "foreground": foreground, "node": swatch["id"]})

text("Footer", "X / Y / B: FEATHER WIDTH    A / C: KNOWN ALPHA    KEEP ALL FOUR CORNER MARKS", (800, 860), 1450, 13)
for name, cx, cy in [("TL", 22, 22), ("TR", 1578, 22), ("BL", 22, 878), ("BR", 1578, 878)]:
    for size, color in [(24, "#ffffff"), (16, "#000000"), (8, "#ffffff")]:
        image(f"Fiducial {name} {size}", (cx, cy), (size, size), color)
    fiducials.append({"id": name, "center": [cx, cy], "sizes": [24, 16, 8]})

by_id = {n["id"]: n for n in nodes}


def packed_color(n):
    return n.get("alphaByte", 255) << 24 | int(n["color"].lstrip("#"), 16)


def text_unit(n, guid, children, parent):
    offset = (n["center"][0] - by_id[n["parent"]]["center"][0],
              by_id[n["parent"]]["center"][1] - n["center"][1])
    values = {501: 20, 502: 1, 503: 12, 504: packed_color(n), 505: 0, 506: 1,
              507: 0, 508: 1, 509: 1, 512: n["fontSize"], 513: n["minimumFontSize"]}
    config = b"".join(wire._uint(k, v) for k, v in values.items()) + wire._blob(510, wire._text(501, n["text"]))
    slot = (wire._blob(74) + wire._uint(501, 64) + wire._uint(502, 84)
            + wire._blob(503, wire._details(guid, 66, 84, wire._blob(75, config))))
    parts = [wire._name_component(n["id"]), wire._type_component(guid),
             wire._transform(guid, 31, offset, n["size"]), wire._slot(guid, 73), slot, wire._slot(guid, 77)]
    return wire._unit(guid, n["id"], parts, children, parent)


def mask_unit(n, guid, children, parent, offset):
    # Width zero is a measured condition here. Write both float fields explicitly:
    # some semantic importers apply the editor default 8 to an omitted component.
    values = {501: 1, 502: 1, 504: 1, 505: 1, 507: 2, 508: 100,
              509: 1, 510: 1, 515: 1}
    widths = b"".join(wire._varint((tag << 3) | 5) + struct.pack("<f", float(value))
                      for tag, value in zip((501, 502), n["feather"]))
    config = (b"".join(wire._uint(tag, value) for tag, value in values.items())
              + wire._blob(511, widths) + wire._vector((85, 85), (512, 513)))
    parts = [wire._name_component(n["id"]), wire._type_component(guid),
             wire._transform(guid, 23, offset, n["size"]), wire._slot(guid, 73),
             wire._slot(guid, 83, wire._uint(502, packed_color(n)) + wire._uint(503, 100001) + wire._uint(504, 0)),
             wire._slot(guid, 84, config), wire._slot(guid, 77)]
    return wire._unit(guid, n["id"], parts, children, parent)


def encode_gia():
    ids = {n["id"]: wire.FIRST_GUID + i for i, n in enumerate(nodes)}
    children = {name: [] for name in ids}
    for n in nodes:
        if n["parent"]:
            children[n["parent"]].append(ids[n["id"]])
    units = []
    for n in nodes:
        guid, parent = ids[n["id"]], ids.get(n["parent"])
        if n["kind"] == "text":
            units.append(text_unit(n, guid, children[n["id"]], parent))
            continue
        origin = by_id[n["parent"]]["center"] if parent else n["center"]
        offset = (n["center"][0] - origin[0], origin[1] - n["center"][1])
        if n.get("mask"):
            units.append(mask_unit(n, guid, children[n["id"]], parent, offset))
            continue
        units.append(wire._control(guid, n["id"], 78 if n["kind"] == "container" else 83,
                     children[n["id"]], parent, offset=offset, size=n["size"],
                     color=packed_color(n) if n["kind"] == "image" else 0xffffffff,
                     asset=100001, template=n is root, stretch=False))
    body = wire._blob(1, units[0]) + b"".join(wire._blob(2, unit) for unit in units[1:]) + wire._text(5, wire.GAME_VERSION)
    return struct.pack(">5I", len(body) + 20, 1, 0x326, 3, len(body)) + body + struct.pack(">I", 0x679)


def font(size):
    for name in ["C:/Windows/Fonts/segoeui.ttf", "DejaVuSans.ttf"]:
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            pass
    return ImageFont.load_default()


def diagram():
    board = Image.new("RGBA", (WIDTH, HEIGHT), BACK)
    for n in nodes:
        if n["kind"] == "container" or n.get("mask"):
            continue
        if n["kind"] == "text":
            ImageDraw.Draw(board).text(n["center"], n["text"], fill=n["color"], font=font(n["fontSize"]), anchor="mm")
            continue
        parent = by_id.get(n["parent"])
        shape = parent if parent and parent.get("mask") else n
        w, h = shape["size"]
        patch = Image.new("RGBA", (w, h), n["color"])
        if shape.get("mask"):
            fx, fy = shape["feather"]
            alpha = [round(255 * (min(1, min(x + .5, w - x - .5) / fx) if fx else 1)
                           * (min(1, min(y + .5, h - y - .5) / fy) if fy else 1))
                     for y in range(h) for x in range(w)]
            channel = Image.new("L", (w, h)); channel.putdata(alpha); patch.putalpha(channel)
        else:
            patch.putalpha(n["alphaByte"])
        cx, cy = shape["center"]
        board.alpha_composite(patch, (round(cx - w / 2), round(cy - h / 2)))
    board.convert("RGB").save(HERE / "layout.png")


def main():
    assert len(samples) == 21 and len(calibrations) == 26 and len(fiducials) == 4
    assert len(by_id) == len(nodes)
    for n in nodes:
        assert all(v > 0 for v in n["size"])
        assert n is root or n["parent"] in by_id
    data = encode_gia()
    (HERE / FILENAME).write_bytes(data)
    probe = {"format": "native-feather-calibration-v1", "id": "FEATHER-01", "canvas": [WIDTH, HEIGHT],
             "date": "2026-12-06", "nodes": nodes, "samples": samples, "calibrations": calibrations,
             "fiducials": fiducials, "levels": LEVELS, "alphaBytes": ALPHAS,
             "fixed": {"asset": 100001, "imageType": "Basic", "mode": "Pixel", "ranges": [85, 85],
                       "maskAlpha": 0, "contentAlpha": 255, "scale": [1, 1, 1], "rotation": [0, 0, 0],
                       "fillEnabled": False, "reverse": False},
             "capture": {"format": "original lossless PNG", "count": 2, "vary": "game output/window resolution only",
                         "keep": ["root scale 1", "same scene and UI settings", "all four fiducials", "full image without resampling"]},
             "encoding": {"zeroFeatherWidths": "both float32 components explicitly present, including zero"},
             "previewStatus": "location diagram with linear feather; not a device expectation", "deviceStatus": "pending"}
    (HERE / "probe.json").write_text(json.dumps(probe, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    diagram()
    manifest = {"id": "FEATHER-01", "date": "2026-12-06", "filename": FILENAME, "bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(), "rootAsset": "UIControlTemplate(70)",
                "rootName": root["id"], "canvas": [WIDTH, HEIGHT], "controls": len(nodes), "scripts": 0,
                "featherSamples": len(samples), "alphaSwatches": len(calibrations),
                "deviceStatus": "pending", "buildSource": "build.py", "probe": "probe.json"}
    (HERE / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False))


if __name__ == "__main__":
    main()

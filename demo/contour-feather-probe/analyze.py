"""Register FEATHER-02 and retain measured pixels for preview regressions.

Requires Pillow, numpy, scipy and matplotlib (the FEATHER-01 measurement tools).
The capture is never resampled. Hard references identify stable interior/hole
points; this does not fit a shader or change the FEATHER-01 width calibration.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("rect_measurements", HERE.parent / "feather-calibration-probe/analyze.py")
rect = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rect)


def main():
    probe = json.loads((HERE / "probe.json").read_text(encoding="utf-8"))
    source = HERE / "device-20261206-2108.png"
    image = Image.open(source)
    assert image.format == "PNG" and image.size == (3840, 2160)
    pixels = np.asarray(image.convert("RGB"), dtype=float)
    scale, offset, registration = rect.register(pixels, probe, [860, 286, 2880, 1620])
    swatches = []
    for swatch in probe["calibrations"]:
        rgb, spread = rect.patch_rgb(pixels, swatch["center"], [30, 8], scale, offset)
        swatches.append({"alpha": swatch["alpha"], "rgb": rgb.tolist(), "p05p95": spread.tolist()})
    background, foreground = np.array(swatches[0]["rgb"]), np.array(swatches[-1]["rgb"])
    delta = foreground - background
    knots = (np.array([s["rgb"] for s in swatches]) - background) @ delta / (delta @ delta)
    known = np.array([s["alpha"] for s in swatches])
    assert np.all(np.diff(knots) > 0)
    calibration = {"background": background.tolist(), "foreground": foreground.tolist(),
                   "knots": knots.tolist(), "knownAlpha": known.tolist(), "swatches": swatches,
                   "linearMixRmse": float(np.sqrt(np.mean((knots - known) ** 2)))}
    common = [(0, 0), (-50, 0), (-48, 0), (-44, 0), (44, 0), (48, 0), (50, 0),
              (0, -50), (0, -48), (0, -44), (0, 44), (0, 48), (0, 50)]
    diagnostics = {
        "A": [(48, 48), (-48, -48)],
        "B": [(36, 36), (-36, -36), (38, 30), (-40, 25)],
        "C": [(-25, 0), (25, 0), (0, 16), (-40, 36), (40, 36)],
        "D": [(11, 11), (-11, -11), (20, 0), (0, -20)],
        "E": [(-16, -12), (16, -12), (0, -28), (-23, 32), (23, 32)],
        "F": [(35, 35), (-35, 35), (30, 30), (-30, -30)],
    }
    samples = []
    for sample in probe["samples"]:
        center = np.array(sample["center"])
        hard = next(s for s in probe["samples"] if s["id"] == sample["row"] + "1")
        lo = np.floor((center - 58) * scale + offset).astype(int)
        hi = np.ceil((center + 58) * scale + offset).astype(int)
        points = []
        for target in common + diagnostics[sample["row"]]:
            pixel = np.floor((center + target) * scale + offset).astype(int)
            local = (pixel + .5 - offset) / scale - center
            hard_pixel = np.floor((np.array(hard["center"]) + local) * scale + offset).astype(int)
            rgb = pixels[pixel[1], pixel[0]]
            hard_patch = pixels[hard_pixel[1] - 1:hard_pixel[1] + 2, hard_pixel[0] - 1:hard_pixel[0] + 2]
            hard_alpha = rect.estimate_alpha(hard_patch, calibration)
            stable = bool(np.max(hard_alpha) < .01 or np.min(hard_alpha) > .99)
            points.append({"local": local.tolist(), "pixel": pixel.tolist(), "rgb": rgb.tolist(),
                           "alpha": float(rect.estimate_alpha(rgb, calibration)),
                           "hardAlpha": float(hard_alpha[1, 1]), "stableHardReference": stable})
        samples.append({"id": sample["id"], "imageId": sample["asset"], "center": sample["center"],
                        "size": sample["size"], "feather": sample["feather"], "enabled": sample["enabled"],
                        "crop": [int(lo[0]), int(lo[1]), int(hi[0] - lo[0]), int(hi[1] - lo[1])], "points": points})
    result = {"id": "FEATHER-02", "date": "2026-12-06", "source": {"filename": source.name,
              "sha256": hashlib.sha256(source.read_bytes()).hexdigest(), "format": image.format, "size": list(image.size),
              "view": "native-editor", "editorZoomPercent": 90, "clientVersion": None,
              "pngColorMetadata": {k: image.info[k] for k in ("srgb", "gamma") if k in image.info}},
              "evidence_source": "observed", "runtime": "device", "device_status": "passed",
              "scope": "Basic assets 100001-100006, 112x112, Pixel 0/8/16, scale 1; native editor capture only",
              "registration": registration, "calibration": calibration, "samples": samples,
              "method": "Original PNG pixel centers under one global marker registration. Opacity estimated from same-background swatches. No per-shape alignment or width fit.",
              "limits": "Display RGB is not GPU alpha. Proxy contours and antialiasing can differ. Percentage, custom assets, other sizes/scales and play view were not sampled."}
    (HERE / "device-20261206-2108.measurements.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    regression = {"source": source.name, "sourceSha256": result["source"]["sha256"],
                  "evidence_source": "observed", "runtime": "device", "device_status": "passed",
                  "scope": result["scope"], "coordinates": "local X right, Y down; original PNG pixel centers",
                  "samples": [{"id": s["id"], "imageId": s["imageId"], "size": s["size"], "feather": s["feather"],
                               "points": [[round(p["local"][0], 6), round(p["local"][1], 6),
                                           round(p["hardAlpha"], 6), round(p["alpha"], 6)]
                                          for p in s["points"] if p["stableHardReference"]]} for s in samples]}
    (HERE / "observed.json").write_text(json.dumps(regression, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"source": result["source"], "registration": registration,
                      "calibrationRmse": calibration["linearMixRmse"],
                      "stablePoints": sum(len(s["points"]) for s in regression["samples"])}, indent=2))


if __name__ == "__main__":
    main()

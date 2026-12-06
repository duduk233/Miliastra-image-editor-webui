"""Measure a FEATHER-01 screenshot without resampling its pixels.

Requires Pillow, numpy, scipy and matplotlib. The two swatch rows calibrate
display RGB into estimated opacity; this never reads the device's GPU alpha.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image
from scipy.ndimage import label, find_objects
from scipy.optimize import least_squares

HERE = Path(__file__).resolve().parent
MODELS = [
    ("current", "Current linear", "#7a8697"),
    ("unity-direct", "Prior Unity-direct hypothesis", "#d55e00"),
    ("linear-fit", "Linear: fitted width", "#0072b2"),
    ("smooth-fit", "Smoothstep: fitted width", "#009e73"),
]


def monotonic(values):
    """Unweighted PAVA, used only for crossings and calibration knots."""
    groups = []
    for value in values:
        groups.append([float(value), 1])
        while len(groups) > 1 and groups[-2][0] > groups[-1][0]:
            right, nr = groups.pop()
            left, nl = groups.pop()
            groups.append([(left * nl + right * nr) / (nl + nr), nl + nr])
    return np.array([value for value, count in groups for _ in range(count)])


def crossing(x, y, target):
    for i in range(len(y) - 1):
        if y[i] <= target < y[i + 1]:
            return float(x[i] + (target - y[i]) * (x[i + 1] - x[i]) / (y[i + 1] - y[i]))
    raise ValueError(f"Missing opacity crossing {target}")


def register(pixels, probe, search_box=None):
    height, width = pixels.shape[:2]
    # A full editor screenshot includes toolbars around the board. The optional
    # search rectangle locates its corners only; all sampling stays in the
    # original, unresampled image coordinates.
    bx, by, bw, bh = search_box or (0, 0, width, height)
    assert bx >= 0 and by >= 0 and bw > 0 and bh > 0 and bx + bw <= width and by + bh <= height
    search_span = max(100, round(min(bw / 1600, bh / 900) * 60))
    marker_size = 24 * min(bw / 1600, bh / 900)
    measured = []
    for marker in probe["fiducials"]:
        right, bottom = marker["id"] in ("TR", "BR"), marker["id"] in ("BL", "BR")
        x0, x1 = (bx + bw - search_span, bx + bw) if right else (bx, bx + search_span)
        y0, y1 = (by + bh - search_span, by + bh) if bottom else (by, by + search_span)
        region = pixels[y0:y1, x0:x1]
        bright = (region.min(axis=2) > 210) & (np.ptp(region, axis=2) < 30)
        components, _ = label(bright)
        candidates = []
        for slices in find_objects(components):
            if slices is None:
                continue
            sy, sx = slices
            w, h = sx.stop - sx.start, sy.stop - sy.start
            if .6 * marker_size <= w <= 1.5 * marker_size and .6 * marker_size <= h <= 1.5 * marker_size and .8 < w / h < 1.2:
                candidates.append((w * h, sx, sy))
        assert candidates, marker["id"]
        _, sx, sy = max(candidates, key=lambda c: c[0])
        center = [x0 + (sx.start + sx.stop) / 2, y0 + (sy.start + sy.stop) / 2]
        measured.append({"id": marker["id"], "canvas": marker["center"], "capture": center})
    source = np.array([m["canvas"] for m in measured])
    target = np.array([m["capture"] for m in measured])
    fits = [np.linalg.lstsq(np.column_stack([source[:, axis], np.ones(4)]), target[:, axis], rcond=None)[0]
            for axis in (0, 1)]
    scale, offset = np.array([f[0] for f in fits]), np.array([f[1] for f in fits])
    residual = np.linalg.norm(target - source * scale - offset, axis=1)
    assert max(residual) < 1, residual
    return scale, offset, {"fiducials": measured, "scale": scale.tolist(), "offset": offset.tolist(),
                           "searchBox": [bx, by, bw, bh],
                           "maxResidualPixels": float(max(residual)), "pixelCoordinates": "pixel centers at index + 0.5"}


def patch_rgb(pixels, center, size, scale, offset):
    center, size = np.array(center) * scale + offset, np.array(size) * scale
    lo, hi = np.floor(center - size / 2).astype(int), np.ceil(center + size / 2).astype(int)
    assert (lo >= 0).all() and hi[0] <= pixels.shape[1] and hi[1] <= pixels.shape[0]
    patch = pixels[lo[1]:hi[1], lo[0]:hi[0]].reshape(-1, 3)
    return np.median(patch, axis=0), np.percentile(patch, [5, 95], axis=0)


def calibrate(pixels, probe, scale, offset):
    result = {}
    for row in ("A", "C"):
        swatches = [s for s in probe["calibrations"] if s["id"].startswith(row)]
        samples = []
        for swatch in swatches:
            rgb, spread = patch_rgb(pixels, swatch["center"], [32, 20], scale, offset)
            samples.append({"id": swatch["id"], "alpha": swatch["alpha"], "rgb": rgb.tolist(), "p05p95": spread.tolist()})
        bg, fg = np.array(samples[0]["rgb"]), np.array(samples[-1]["rgb"])
        delta = fg - bg
        known = np.array([s["alpha"] for s in samples])
        intensity = (np.array([s["rgb"] for s in samples]) - bg) @ delta / (delta @ delta)
        knots = monotonic(intensity)
        assert np.all(np.diff(knots) > 0), "Calibration levels must remain distinguishable"
        result[row] = {"samples": samples, "background": bg.tolist(), "foreground": fg.tolist(),
                       "normalizedRgb": intensity.tolist(), "knots": knots.tolist(), "knownAlpha": known.tolist(),
                       "linearMixRmse": float(np.sqrt(np.mean((intensity - known) ** 2))),
                       "linearMixMaxError": float(np.max(np.abs(intensity - known)))}
    return result


def estimate_alpha(rgb, calibration):
    bg, fg = np.array(calibration["background"]), np.array(calibration["foreground"])
    delta = fg - bg
    intensity = (rgb - bg) @ delta / (delta @ delta)
    return np.interp(intensity, calibration["knots"], calibration["knownAlpha"])


def profiles_for(pixels, probe, scale, offset, calibration):
    profiles = []
    for sample in probe["samples"]:
        axis = 0 if sample["axis"] == "x" else 1
        center = np.array(sample["center"]) * scale + offset
        size = np.array(sample["size"]) * scale
        band = 16 * scale[1 - axis]
        perp = slice(int(np.ceil(center[1 - axis] - band)), int(np.floor(center[1 - axis] + band)))
        inner = min(sample["size"][axis] / 2 - 4, max(12, sample["widthParameter"] * 1.65 + 4)) * scale[axis]
        for sign, side in [(1, "left" if axis == 0 else "top"), (-1, "right" if axis == 0 else "bottom")]:
            edge = center[axis] - sign * size[axis] / 2
            limits = sorted([edge - sign * 8 * scale[axis], edge + sign * inner])
            indices = np.arange(int(np.floor(limits[0])), int(np.ceil(limits[1])))
            rgb = np.median(pixels[perp, indices] if axis == 0 else pixels[indices, perp], axis=0 if axis == 0 else 1)
            distance = (indices + .5 - edge) * sign
            order = np.argsort(distance)
            distance, rgb = distance[order], rgb[order]
            alpha = estimate_alpha(rgb, calibration["C" if sample["row"] == "B" else "A"])
            fitted = monotonic(alpha)
            positions = {str(target): crossing(distance, fitted, target) for target in [.1, .2, .5, .8, .9]}
            transition = positions["0.8"] - positions["0.2"]
            profiles.append({"id": sample["id"], "row": sample["row"], "side": side, "axis": axis,
                             "widthParameter": sample["widthParameter"], "scale": float(scale[axis]),
                             "distancePixels": distance.tolist(), "rgb": rgb.tolist(), "alpha": alpha.tolist(),
                             "centeredPixels": (distance - positions["0.5"]).tolist(), "crossingsPixels": positions,
                             "transition20to80Pixels": transition, "transition20to80Canvas": transition / float(scale[axis]),
                             "narrowEdgeLimited": sample["widthParameter"] <= 2})
    return profiles


def prediction(model, factor, centered, width, scale):
    span = width * scale * factor
    if model == "unity-direct":
        span = width * scale / 2 + 1
    t = np.clip(.5 + np.asarray(centered) / max(span, 1e-9), 0, 1)
    return t * t * (3 - 2 * t) if model == "smooth-fit" else t


def compare_models(profiles):
    # Fit X16 only; hold all other rows and widths out. Pixel-limited narrow edges are
    # reported but excluded from the model comparison.
    training = [p for p in profiles if p["id"] == "X16"]
    validation = [p for p in profiles if p["widthParameter"] >= 4 and p["id"] != "X16"]
    def errors(model, factor, selected):
        groups = []
        for p in selected:
            y = np.array(p["alpha"])
            mask = (y > .02) & (y < .98)
            predicted = prediction(model, factor, p["centeredPixels"], p["widthParameter"], p["scale"])
            groups.append((predicted - y)[mask])
        return np.concatenate(groups)
    result = []
    for model, title, color in MODELS:
        factor = float(least_squares(lambda x: errors(model, x[0], training), [1], bounds=([.1], [3])).x[0]) if model.endswith("fit") else 1
        metrics = {}
        for row in ("X", "Y", "B", "all"):
            selected = [p for p in validation if row == "all" or p["row"] == row]
            residual = errors(model, factor, selected)
            metrics[row] = {"rmse": float(np.sqrt(np.mean(residual ** 2))), "points": len(residual)}
        result.append({"id": model, "title": title, "color": color, "factor": factor, "validation": metrics,
                       "trainingRmse": float(np.sqrt(np.mean(errors(model, factor, training) ** 2)))})
    return result


def plots(result, prefix):
    source_format = result["source"]["format"]
    fig, axes = plt.subplots(3, 4, figsize=(14, 9), sharey=True)
    for row_index, row in enumerate(("X", "Y", "B")):
        for column, width in enumerate((4, 8, 16, 32)):
            ax = axes[row_index, column]
            selected = [p for p in result["profiles"] if p["id"] == f"{row}{width:02d}"]
            scale = selected[0]["scale"]
            span = max(4, width * .65)
            x = np.linspace(-span, span, 401)
            for model in result["models"]:
                ax.plot(x, prediction(model["id"], model["factor"], x * scale, width, scale),
                        color=model["color"], label=model["title"], linewidth=1.25)
            for p, marker in zip(selected, ("o", "x")):
                ax.scatter(np.array(p["centeredPixels"]) / scale, p["alpha"], s=13, marker=marker,
                           color="#222222", label=f"{source_format} left / top" if marker == "o" else f"{source_format} right / bottom", zorder=5)
            ax.set(title=f'{row}{width:02d}' + (" (fit)" if row == "X" and width == 16 else " (held out)"),
                   xlim=(-span, span), ylim=(-.04, 1.04))
            ax.grid(alpha=.2)
    handles, labels = axes[0, 0].get_legend_handles_labels()
    fig.legend(handles, labels, loc="upper center", ncol=3, bbox_to_anchor=(.5, .955), frameon=False)
    fig.suptitle(f"FEATHER-01: calibrated edge curves from one returned {source_format}", fontsize=16, y=.995)
    fig.supxlabel("Canvas units from each edge's measured 50% crossing", y=.04)
    fig.supylabel("Estimated opacity from same-background alpha swatches", x=.01)
    fig.text(.5, .012, "Fit X16 only. Other widths/axes/polarity are held out within the same capture; no cross-resolution conclusion.", ha="center", fontsize=9)
    fig.tight_layout(rect=(.02, .06, 1, .895))
    fig.savefig(str(prefix) + ".curves.png", dpi=150)
    plt.close(fig)

    fig, axes = plt.subplots(1, 2, figsize=(10, 4))
    for ax, row in zip(axes, ("A", "C")):
        cal = result["calibration"][row]
        assigned = np.array(cal["knownAlpha"])
        difference = (np.array(cal["normalizedRgb"]) - assigned) * 100
        ax.axhline(0, color="#777777", linewidth=.7)
        ax.plot(assigned, difference, "o-", color="#0072b2")
        ax.set(title=f'{row}: {"white / dark" if row == "A" else "black / light"}', xlabel="Assigned alpha", ylabel="Deviation from linear RGB mix (pp)", ylim=(-2, 2))
        ax.grid(alpha=.2)
    fig.suptitle(f"FEATHER-01: alpha swatches in the returned {source_format}")
    fig.tight_layout()
    fig.savefig(str(prefix) + ".calibration.png", dpi=150)
    plt.close(fig)


def verify_pipeline(probe):
    source = HERE / "simulator-import.png"
    pixels = np.asarray(Image.open(source).convert("RGB"), dtype=float)
    scale, offset, registration = register(pixels, probe)
    calibration = calibrate(pixels, probe, scale, offset)
    profiles = profiles_for(pixels, probe, scale, offset, calibration)
    models = {m["id"]: m for m in compare_models(profiles)}
    current = models["current"]["validation"]["all"]["rmse"]
    smooth = models["smooth-fit"]["validation"]["all"]["rmse"]
    factor = models["linear-fit"]["factor"]
    transition_error = max(abs(p["transition20to80Canvas"] - .6 * p["widthParameter"])
                           for p in profiles if p["widthParameter"] >= 4)
    assert np.max(np.abs(scale - 1)) < 1e-9 and np.max(np.abs(offset)) < 1e-9
    assert current < .005 and abs(factor - 1) < .02 and smooth > current
    assert transition_error < .12
    # The search box must only guide marker detection. Translating the unchanged
    # board into a larger screenshot must preserve every measured opacity.
    padded = np.pad(pixels, ((47, 59), (83, 97), (0, 0)))
    padded_scale, padded_offset, _ = register(padded, probe, [83, 47, 1600, 900])
    assert np.max(np.abs(padded_scale - 1)) < 1e-9
    assert np.max(np.abs(padded_offset - [83, 47])) < 1e-9
    padded_calibration = calibrate(padded, probe, padded_scale, padded_offset)
    padded_profiles = profiles_for(padded, probe, padded_scale, padded_offset, padded_calibration)
    for original, translated in zip(profiles, padded_profiles):
        assert original["alpha"] == translated["alpha"]
    result = {"source": source.name, "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
              "meaning": "measurement-pipeline control using an existing known linear renderer; not device evidence",
              "registration": registration, "currentLinearRmse": current, "recoveredLinearFactor": factor,
              "smoothControlRmse": smooth, "maxTransitionErrorCanvas": transition_error,
              "translatedBoardCheck": {"offset": [83, 47], "searchBox": [83, 47, 1600, 900], "allProfilesUnchanged": True}}
    (HERE / "analysis-verification.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", nargs="?", default=str(HERE / "device-20261206-01.jpg"))
    parser.add_argument("--search-box", type=int, nargs=4, metavar=("X", "Y", "WIDTH", "HEIGHT"),
                        help="Search the four markers near this rectangle's corners; never resample the image")
    parser.add_argument("--view", choices=["unknown", "native-editor", "play"], default="unknown")
    parser.add_argument("--editor-zoom", type=float, help="Visible editor canvas zoom in percent; separate from output resolution")
    parser.add_argument("--output", type=Path, help="Output filename prefix; defaults beside the input image")
    args = parser.parse_args()
    file = Path(args.image).resolve()
    source = file.read_bytes()
    image = Image.open(file)
    pixels = np.asarray(image.convert("RGB"), dtype=float)
    probe = json.loads((HERE / "probe.json").read_text(encoding="utf-8"))
    verify_pipeline(probe)
    scale, offset, registration = register(pixels, probe, args.search_box)
    calibration = calibrate(pixels, probe, scale, offset)
    profiles = profiles_for(pixels, probe, scale, offset, calibration)
    result = {"id": probe["id"], "date": "2026-12-06", "source": {"filename": file.name,
              "sha256": hashlib.sha256(source).hexdigest(), "format": image.format, "size": list(image.size),
              "clientVersion": None, "device": None, "gameResolution": None, "resamplingHistory": "unknown",
              "view": args.view, "editorZoomPercent": args.editor_zoom,
              "pngColorMetadata": {key: image.info[key] for key in ("srgb", "gamma") if key in image.info}},
              "evidence": {"source": "user-supplied capture in response to the calibration request",
                           "evidence_source": "observed", "runtime": "unknown" if args.view == "unknown" else "device",
                           "view": args.view, "device_status": "pending",
                           "scope": "visible screenshot and measured display RGB; view/zoom recorded from visible UI when supplied; client version unknown"},
              "inputSha256": {name: hashlib.sha256((HERE / name).read_bytes()).hexdigest()
                              for name in ("probe.json", "feather-calibration.gia", "analyze.py")},
              "registration": registration, "calibration": calibration, "profiles": profiles,
              "models": compare_models(profiles), "widths": [],
              "method": {"profile": "median RGB across the central 32 canvas units; no image resampling",
                         "alpha": "piecewise-linear inverse of measured same-background alpha swatches, RGB projection onto endpoint segment",
                         "crossings": "linear interpolation after isotonic regression; original unsmoothed estimates retained for model errors",
                         "fit": "X16, both edges only", "validation": "all other X/Y/B samples with width >= 4; within one capture",
                         "alignment": "one global axis-aligned marker fit; model curves individually centered at measured 50% crossing",
                          "limits": "Screenshot RGB is not GPU alpha; pixel-limited 0/1/2 edges and cross-resolution behavior need separate checks; one capture per result"}}
    for width in probe["levels"]:
        record = {"widthParameter": width}
        for row in ("X", "Y", "B"):
            selected = [p for p in profiles if p["row"] == row and p["widthParameter"] == width]
            values = [p["transition20to80Canvas"] for p in selected]
            record[row] = {"meanCanvas": float(np.mean(values)), "minCanvas": min(values), "maxCanvas": max(values),
                           "meanCapturePixels": float(np.mean([p["transition20to80Pixels"] for p in selected]))}
        result["widths"].append(record)
    prefix = args.output.resolve() if args.output else file.with_suffix("")
    Path(str(prefix) + ".measurements.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    plots(result, prefix)
    print(json.dumps({"source": result["source"], "registration": registration, "widths": result["widths"],
                      "calibrationRmse": {row: calibration[row]["linearMixRmse"] for row in calibration},
                      "models": result["models"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

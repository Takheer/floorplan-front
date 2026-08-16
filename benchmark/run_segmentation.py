#!/usr/bin/env python3
"""Local, offline benchmark for floor-plan structural segmentation.

The script never performs network requests. It reads raster files from disk,
runs a locally installed model and writes masks, overlays and a JSON report.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import cv2
import numpy as np
import segmentation_models_pytorch as smp
import torch
import yaml
from PIL import Image
from safetensors import safe_open
from safetensors.torch import load_file


CLASS_NAMES = ("floor", "wall", "door", "window")
CLASS_COLORS = np.array(
    [
        [240, 240, 235],
        [38, 38, 44],
        [245, 139, 68],
        [65, 165, 245],
    ],
    dtype=np.uint8,
)
IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)
SUPPORTED_SUFFIXES = {".jpg", ".jpeg", ".png"}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Compare a local floor-plan segmentation model")
    parser.add_argument("inputs", nargs="+", type=Path, help="JPG/PNG files or directories")
    parser.add_argument("--weights", required=True, type=Path, help="local .safetensors weights")
    parser.add_argument("--config", required=True, type=Path, help="local model config.yaml")
    parser.add_argument("--out", type=Path, default=Path("work/benchmark-results"))
    parser.add_argument("--device", choices=("auto", "cpu", "mps", "cuda"), default="auto")
    parser.add_argument("--model-id", default="floorplan-to-3d-walls-cubicasa5k")
    return parser.parse_args()


def collect_inputs(paths: list[Path]) -> list[Path]:
    files: list[Path] = []
    for path in paths:
        if path.is_dir():
            files.extend(item for item in path.iterdir() if item.suffix.lower() in SUPPORTED_SUFFIXES)
        elif path.suffix.lower() in SUPPORTED_SUFFIXES:
            files.append(path)
    unique = {item.resolve(): item.resolve() for item in files}
    return sorted(unique.values(), key=lambda item: item.name.lower())


def resolve_device(name: str) -> torch.device:
    if name != "auto":
        return torch.device(name)
    if torch.cuda.is_available():
        return torch.device("cuda")
    # MPS availability can be reported incorrectly on preview/new macOS builds.
    # CPU is slower but makes the default benchmark reproducible everywhere;
    # an explicitly requested --device mps still remains available.
    return torch.device("cpu")


def load_model(config_path: Path, weights_path: Path, device: torch.device):
    with config_path.open(encoding="utf-8") as handle:
        config = yaml.safe_load(handle)
    height, width = config["data"]["image_size"]
    model = smp.Unet(
        encoder_name=config["model"]["encoder_name"],
        encoder_weights=None,
        in_channels=3,
        classes=len(CLASS_NAMES),
    ).to(device)
    target = "cuda" if device.type == "cuda" else "cpu"
    model.load_state_dict(load_file(str(weights_path), device=target))
    model.eval()
    with safe_open(str(weights_path), framework="pt") as handle:
        metadata = handle.metadata() or {}
    return model, (width, height), bool(config["data"].get("normalize", True)), metadata


def find_plan_roi(source: np.ndarray) -> tuple[int, int, int, int]:
    """Trim large dark scanner/screenshot margins without touching the plan."""
    height, width = source.shape[:2]
    light = np.min(source, axis=2) >= 225
    ys, xs = np.nonzero(light)
    if not len(xs) or len(xs) < width * height * 0.08:
        return 0, 0, width, height
    padding = max(2, round(min(width, height) * 0.004))
    left = max(0, int(xs.min()) - padding)
    top = max(0, int(ys.min()) - padding)
    right = min(width, int(xs.max()) + 1 + padding)
    bottom = min(height, int(ys.max()) + 1 + padding)
    if (right - left) * (bottom - top) > width * height * 0.97:
        return 0, 0, width, height
    return left, top, right, bottom


def prepare_image(image: Image.Image, size: tuple[int, int], normalize: bool):
    target_width, target_height = size
    source = np.asarray(image.convert("RGB"), dtype=np.uint8)
    source_height, source_width = source.shape[:2]
    roi = find_plan_roi(source)
    roi_left, roi_top, roi_right, roi_bottom = roi
    cropped = source[roi_top:roi_bottom, roi_left:roi_right]
    cropped_height, cropped_width = cropped.shape[:2]
    scale = min(target_width / cropped_width, target_height / cropped_height)
    inner_width = max(1, round(cropped_width * scale))
    inner_height = max(1, round(cropped_height * scale))
    resized = cv2.resize(cropped, (inner_width, inner_height), interpolation=cv2.INTER_AREA)
    left = (target_width - inner_width) // 2
    top = (target_height - inner_height) // 2
    canvas = np.empty((target_height, target_width, 3), dtype=np.float32)
    canvas[:] = IMAGENET_MEAN
    canvas[top : top + inner_height, left : left + inner_width] = resized.astype(np.float32) / 255.0
    if normalize:
        canvas = (canvas - IMAGENET_MEAN) / IMAGENET_STD
    tensor = torch.from_numpy(canvas).permute(2, 0, 1).contiguous().unsqueeze(0)
    return tensor, (left, top, inner_width, inner_height), (source_width, source_height), roi


def restore_mask(
    mask: np.ndarray,
    rect: tuple[int, int, int, int],
    source_size: tuple[int, int],
    roi: tuple[int, int, int, int],
):
    left, top, inner_width, inner_height = rect
    cropped = mask[top : top + inner_height, left : left + inner_width]
    roi_left, roi_top, roi_right, roi_bottom = roi
    restored_roi = cv2.resize(
        cropped,
        (roi_right - roi_left, roi_bottom - roi_top),
        interpolation=cv2.INTER_NEAREST,
    ).astype(np.uint8)
    restored = np.zeros((source_size[1], source_size[0]), dtype=np.uint8)
    restored[roi_top:roi_bottom, roi_left:roi_right] = restored_roi
    return restored


def component_count(mask: np.ndarray, class_id: int, minimum_area: int) -> int:
    count, _, stats, _ = cv2.connectedComponentsWithStats((mask == class_id).astype(np.uint8), 8)
    return sum(int(stats[index, cv2.CC_STAT_AREA]) >= minimum_area for index in range(1, count))


def write_visuals(image: Image.Image, mask: np.ndarray, output_dir: Path) -> None:
    original = np.asarray(image.convert("RGB"), dtype=np.uint8)
    color_mask = CLASS_COLORS[mask]
    structural = mask != 0
    overlay = original.copy()
    overlay[structural] = np.rint(original[structural] * 0.42 + color_mask[structural] * 0.58).astype(np.uint8)
    Image.fromarray(color_mask).save(output_dir / "classes.png")
    Image.fromarray(overlay).save(output_dir / "overlay.png")
    for class_id, name in enumerate(CLASS_NAMES[1:], start=1):
        Image.fromarray(np.where(mask == class_id, 255, 0).astype(np.uint8)).save(output_dir / f"{name}.png")


def main() -> int:
    args = parse_args()
    inputs = collect_inputs(args.inputs)
    if not inputs:
        raise SystemExit("No JPG/PNG inputs found")
    if not args.weights.is_file() or not args.config.is_file():
        raise SystemExit("Weights/config are missing; see benchmark/README.md")

    device = resolve_device(args.device)
    model, model_size, normalize, metadata = load_model(args.config, args.weights, device)
    args.out.mkdir(parents=True, exist_ok=True)
    results: list[dict[str, object]] = []

    for index, input_path in enumerate(inputs, start=1):
        image = Image.open(input_path)
        tensor, rect, source_size, roi = prepare_image(image, model_size, normalize)
        started = time.perf_counter()
        with torch.inference_mode():
            logits = model(tensor.to(device))
            predicted = logits.argmax(dim=1).squeeze(0).to("cpu", torch.uint8).numpy()
        elapsed_ms = round((time.perf_counter() - started) * 1000, 1)
        mask = restore_mask(predicted, rect, source_size, roi)
        sample_dir = args.out / f"{index:02d}-{input_path.stem}"
        sample_dir.mkdir(parents=True, exist_ok=True)
        write_visuals(image, mask, sample_dir)
        total = mask.size
        minimum_area = max(12, round(total * 0.00005))
        class_pixels = {name: int((mask == class_id).sum()) for class_id, name in enumerate(CLASS_NAMES)}
        results.append(
            {
                "fileName": input_path.name,
                "width": source_size[0],
                "height": source_size[1],
                "planRoi": list(roi),
                "inferenceMs": elapsed_ms,
                "classPixels": class_pixels,
                "classRatios": {name: round(pixels / total, 6) for name, pixels in class_pixels.items()},
                "components": {
                    name: component_count(mask, class_id, minimum_area)
                    for class_id, name in enumerate(CLASS_NAMES[1:], start=1)
                },
                "outputs": {
                    "classes": str((sample_dir / "classes.png").relative_to(args.out)),
                    "overlay": str((sample_dir / "overlay.png").relative_to(args.out)),
                },
            }
        )
        print(f"[{index}/{len(inputs)}] {input_path.name}: {elapsed_ms} ms")

    report = {
        "version": 1,
        "privacy": "local-offline-inference",
        "model": {
            "id": args.model_id,
            "device": str(device),
            "inputSize": list(model_size),
            "checkpointEpoch": metadata.get("epoch"),
            "shippingStatus": "research-only: trained on CC-BY-NC-4.0 CubiCasa5K",
        },
        "samples": results,
    }
    report_path = args.out / "report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Report: {report_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Export the local research-only CubiCasa wall model to browser ONNX.

This script never downloads anything. It reads the already installed checkpoint
and writes a fixed-size ONNX model that is loaded only when the experimental
browser mode is enabled.
"""

from __future__ import annotations

import argparse
from pathlib import Path

import onnx
import segmentation_models_pytorch as smp
import torch
import yaml
from safetensors.torch import load_file


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Export CubiCasa wall segmentation to ONNX")
    parser.add_argument("--weights", required=True, type=Path)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    with args.config.open(encoding="utf-8") as handle:
        config = yaml.safe_load(handle)

    height, width = config["data"]["image_size"]
    model = smp.Unet(
        encoder_name=config["model"]["encoder_name"],
        encoder_weights=None,
        in_channels=3,
        classes=4,
    )
    model.load_state_dict(load_file(str(args.weights), device="cpu"))
    model.eval()

    args.out.parent.mkdir(parents=True, exist_ok=True)
    sample = torch.zeros(1, 3, height, width, dtype=torch.float32)
    with torch.inference_mode():
        torch.onnx.export(
            model,
            sample,
            str(args.out),
            input_names=["image"],
            output_names=["logits"],
            opset_version=17,
            do_constant_folding=True,
            dynamo=False,
        )

    exported = onnx.load(str(args.out))
    onnx.checker.check_model(exported)
    print(f"Exported {args.out} ({args.out.stat().st_size / 1024 / 1024:.1f} MiB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Write a Depth Pro 2 RGB-D archive from a photo and its predicted metric depth."""

from __future__ import annotations

import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

import numpy as np
from PIL import Image

INFINITE_DEPTH_CODE = 65535


def write_rgbd(
    path: Path,
    source_path: Path,
    image: np.ndarray,
    depth: np.ndarray,
    *,
    focal_length_px: float,
    focal_length_source: Literal["exif", "estimated"],
    model: str,
) -> None:
    """Package the source photo, its upright RGB pixels and aligned metric depth."""
    if image.ndim != 3 or image.shape[2] != 3 or image.dtype != np.uint8:
        raise ValueError("RGB-D image must be an H × W × 3 uint8 array.")
    height, width = image.shape[:2]
    if not height or not width or depth.shape != (height, width):
        raise ValueError("RGB-D depth and image must have the same non-empty dimensions.")
    if not math.isfinite(focal_length_px) or focal_length_px <= 0:
        raise ValueError("RGB-D focal length must be finite and positive.")

    depth_bytes, log2_min, log2_step = encode_depth(depth)
    metadata = {
        "format": "depth-pro-rgbd",
        "version": 1,
        "width": width,
        "height": height,
        "camera": {
            "fx": focal_length_px,
            "fy": focal_length_px,
            "cx": (width - 1) / 2,
            "cy": (height - 1) / 2,
            "focal_length_source": focal_length_source,
        },
        "depth": {"encoding": "log16", "log2_min": log2_min, "log2_step": log2_step},
        "source_filename": source_path.name,
        "model": model,
    }
    manifest = json.dumps(metadata, indent=2, allow_nan=False) + "\n"

    # Publish only after the ZIP is complete, even when replacing an earlier export.
    with TemporaryDirectory(dir=path.parent, prefix=".rgbd-") as directory:
        temporary_path = Path(directory) / path.name
        with ZipFile(temporary_path, "w", strict_timestamps=False) as archive:
            archive.writestr("manifest.json", manifest)
            archive.write(source_path, "original", compress_type=ZIP_STORED)
            with archive.open("image.png", "w") as image_file:
                Image.fromarray(image).save(image_file, format="PNG", compress_level=3)
            archive.writestr(
                "depth.bin",
                memoryview(depth_bytes).cast("B"),
                compress_type=ZIP_DEFLATED,
                compresslevel=1,
            )
        temporary_path.replace(path)


def encode_depth(depth: np.ndarray) -> tuple[np.ndarray, float, float]:
    """Quantize positive finite depths in log space and return the byte planes and scale."""
    valid = np.isfinite(depth) & (depth > 0)
    log_depth = np.log2(depth[valid], dtype=np.float64)
    codes = np.zeros(depth.shape, dtype="<u2")
    codes[np.isposinf(depth)] = INFINITE_DEPTH_CODE

    log2_min = log2_step = 0.0
    if log_depth.size:
        log2_min = float(log_depth.min())
        log2_step = (float(log_depth.max()) - log2_min) / (INFINITE_DEPTH_CODE - 2)
        if log2_step > 0:
            log_depth -= log2_min
            log_depth /= log2_step
            np.rint(log_depth, out=log_depth)
        else:
            log_depth.fill(0)
        codes[valid] = log_depth + 1

    # Group low and high bytes into separate planes so DEFLATE can compress each more effectively.
    byte_planes = np.ascontiguousarray(codes.view(np.uint8).reshape(-1, 2).T)
    return byte_planes, log2_min, log2_step

"""Export Depth Pro 2 Small for single-photo ONNX inference."""

from __future__ import annotations

import logging
import math
from fractions import Fraction
from pathlib import Path
from tempfile import NamedTemporaryFile
from unittest.mock import patch

import click
import numpy as np
import onnx
import onnxruntime as ort
import torch
from depth_pro_2.model import (
    IMAGENET_MEAN,
    IMAGENET_STD,
    INPUT_MULTIPLE,
    DepthPro2,
    create_model_and_transforms,
)
from depth_pro_2.network import fov
from onnx import TensorProto, compose, helper, numpy_helper
from timm.layers.pos_embed_sincos import RotaryEmbeddingDinoV3
from torch import nn

OPSET = 18
PRESET = "depthpro2-s"
IMAGE_INPUT = "image_rgb"
OUTPUTS = ("depth", "inverse_depth", "focallength_px")
WEIGHT_OPERATORS = {"MatMul", "Gemm", "Conv", "ConvTranspose"}


class DynamicRotaryEmbedding(nn.Module):
    """Keep DINOv3 grid normalization dynamic, reusing timm's frequency and rotation math."""

    def __init__(self, embedding: RotaryEmbeddingDinoV3):
        super().__init__()
        if embedding.normalize_coords != "max" or embedding.grid_indexing != "ij":
            raise ValueError("Expected row-major DINOv3 embeddings normalized by the longer axis.")
        self.embedding = embedding

    def get_embed(self, shape: tuple[int, int]) -> torch.Tensor:
        height, width = shape
        embedding = self.embedding
        args = {"device": embedding.periods.device, "dtype": torch.float32}
        rows = torch.arange(height, **args) + 0.5
        cols = torch.arange(width, **args) + 0.5
        longest = torch.maximum(rows[-1], cols[-1]) + 0.5
        offset = embedding.grid_offset
        ys, xs = torch.meshgrid((rows + offset) / longest, (cols + offset) / longest, indexing="ij")
        coords = (2 * torch.stack((ys, xs), dim=-1) - 1).flatten(0, -2)
        return torch.cat(embedding._get_pos_embed_from_coords(coords), dim=-1)


# Adapted from Apple's depth_pro_2/network/fov.py (see upstream/ml-depth-pro-2/LICENSE).
def dynamic_sincos_2d(gh: int, gw: int, dim: int, device: torch.device) -> torch.Tensor:
    """``(gh*gw, dim)`` sin-cos code; both axes scale by the longer side, so it carries aspect."""
    rows = torch.arange(gh, device=device) + 0.5
    cols = torch.arange(gw, device=device) + 0.5
    # Keep the longer side in the graph when tracing dynamic input sizes.
    height, width = rows[-1] + 0.5, cols[-1] + 0.5
    scale = torch.maximum(height, width)
    ys, xs = (rows - height / 2) / scale, (cols - width / 2) / scale
    yy, xx = torch.meshgrid(ys, xs, indexing="ij")
    freq = torch.pi * 2.0 ** torch.linspace(0.0, 7.0, dim // 4, device=device)
    return torch.cat(
        [f(c.reshape(-1, 1) * freq) for c in (yy, xx) for f in (torch.sin, torch.cos)], dim=-1
    )


class FocalAngles(nn.Module):
    """Predict both FoV angles of a normalized, resized, and cropped photo."""

    def __init__(self, estimator: fov.FOVEstimator):
        super().__init__()
        self.estimator = estimator

    def forward(self, image: torch.Tensor) -> torch.Tensor:
        # PhotoGraph already resized and cropped the image. Trace only the FP32 estimator.
        estimator = self.estimator
        tokens, grid_size = estimator.encode(image)
        logits = estimator.head(tokens, grid_size)
        span = estimator.max_fov_deg - estimator.min_fov_deg
        return estimator.min_fov_deg + torch.sigmoid(logits) * span


def export_core(network: nn.Module, prefix: str) -> onnx.GraphProto:
    """Export one normalized-image graph with dynamic spatial axes in blocks of 32 pixels."""
    height = torch.export.Dim("height_blocks", min=1)
    width = torch.export.Dim("width_blocks", min=1)
    program = torch.onnx.export(
        network.eval(),
        (torch.zeros(1, 3, 128, 192, dtype=torch.float32),),
        dynamo=True,
        opset_version=OPSET,
        input_names=["input"],
        output_names=["output"],
        dynamic_shapes=({2: INPUT_MULTIPLE * height, 3: INPUT_MULTIPLE * width},),
    )
    model = program.model_proto
    if model.functions or any(item.domain or item.version != OPSET for item in model.opset_import):
        raise RuntimeError("Expected a standard opset 18 graph with inlined functions.")
    return compose.add_prefix_graph(model.graph, prefix)


class PhotoGraph:
    """Join two normalized-image graphs with the single-photo preprocessing and depth formula."""

    def __init__(self):
        self.nodes: list[onnx.NodeProto] = []
        self.initializers: list[onnx.TensorProto] = []

    def op(self, output: str, operator: str, *inputs: str, **attrs) -> str:
        self.nodes.append(helper.make_node(operator, inputs, [output], name=output, **attrs))
        return output

    def constant(self, name: str, data, dtype) -> str:
        self.initializers.append(numpy_helper.from_array(np.asarray(data, dtype=dtype), name))
        return name

    def prepare_image(self) -> tuple[str, str]:
        c = self.constant
        op = self.op
        rgb255 = c("rgb_scale", 255, np.float32)
        mean = c("rgb_mean", np.reshape(IMAGENET_MEAN, (1, 3, 1, 1)), np.float32)
        std = c("rgb_std", np.reshape(IMAGENET_STD, (1, 3, 1, 1)), np.float32)
        rgb_float = op("rgb_float", "Cast", IMAGE_INPUT, to=TensorProto.FLOAT)
        rgb = op("rgb_01", "Div", rgb_float, rgb255)
        centered = op("rgb_centered", "Sub", rgb, mean)
        normalized = op("rgb_normalized", "Div", centered, std)
        return normalized, op("image_hw", "Shape", IMAGE_INPUT, start=2, end=4)

    def prepare_depth(self, image: str, hw: str, multiple: str) -> None:
        c = self.constant
        op = self.op
        round_up = op("depth_round_up", "Add", hw, c("round_up_bias", INPUT_MULTIPLE - 1, np.int64))
        blocks = op("depth_blocks", "Div", round_up, multiple)
        padded_hw = op("depth_padded_hw", "Mul", blocks, multiple)
        pad = op("depth_pad", "Sub", padded_hw, hw)
        pads = op("depth_pads", "Concat", c("leading_pads", [0] * 6, np.int64), pad, axis=0)
        op("depth_input", "Pad", image, pads, mode="edge")

    def round_focal_blocks(self, numer: str, denom: str, two: str) -> str:
        """Round the exact positive resize ratio to the nearest integer, ties to even."""
        op = self.op
        blocks = op("focal_floor_blocks", "Div", numer, denom)
        remainder = op("focal_block_remainder", "Mod", numer, denom)
        doubled = op("focal_doubled_remainder", "Mul", remainder, two)
        above_half = op("focal_above_half", "Greater", doubled, denom)
        at_half = op("focal_at_half", "Equal", doubled, denom)
        parity = op("focal_parity", "Mod", blocks, two)
        odd = op("focal_odd", "Cast", parity, to=TensorProto.BOOL)
        round_tie_up = op("focal_round_tie_up", "And", at_half, odd)
        round_up = op("focal_round_up", "Or", above_half, round_tie_up)
        increment = op("focal_round_increment", "Cast", round_up, to=TensorProto.INT64)
        return op("focal_blocks", "Add", blocks, increment)

    def prepare_focal(self, image: str, hw: str, multiple: str, max_short_side: int) -> None:
        c = self.constant
        op = self.op
        original_short = op("original_short", "ReduceMin", hw, keepdims=0)
        short_blocks = op("focal_short_blocks", "Div", original_short, multiple)
        short_floor = op("focal_short_floor", "Mul", short_blocks, multiple)
        max_short = c("focal_max_short", max_short_side, np.int64)
        capped = op("focal_short_capped", "Min", short_floor, max_short)
        short = op("focal_short", "Max", capped, multiple)
        two = c("two", 2, np.int64)
        numer = op("focal_scaled_hw", "Mul", hw, short)
        denom = op("focal_scale_divisor", "Mul", original_short, multiple)
        blocks = self.round_focal_blocks(numer, denom, two)
        aligned = op("focal_aligned_hw", "Mul", blocks, multiple)
        resized_hw = op("focal_resized_hw", "Max", aligned, multiple)

        sizes = op(
            "focal_resize_sizes",
            "Concat",
            c("batch_channels", [1, 3], np.int64),
            resized_hw,
            axis=0,
        )
        resized = op(
            "focal_resized",
            "Resize",
            image,
            "",
            "",
            sizes,
            mode="linear",
            antialias=1,
            exclude_outside=1,
            coordinate_transformation_mode="half_pixel",
        )

        # Clamp the long axis by center cropping after the resize, as FOVEstimator does.
        resized_short = op("focal_resized_short", "ReduceMin", resized_hw, keepdims=0)
        aspect = Fraction(str(fov.MAX_ASPECT))
        aspect_numer = c("focal_aspect_numerator", aspect.numerator, np.int64)
        aspect_denom = c("focal_aspect_denominator", aspect.denominator, np.int64)
        limit = op("focal_long_limit", "Mul", resized_short, aspect_numer)
        scaled = op("focal_scaled_resized_hw", "Mul", resized_hw, aspect_denom)
        outside = op("focal_exceeds_limit", "Greater", scaled, limit)
        block_denom = op("focal_block_denominator", "Mul", multiple, aspect_denom)
        limit_blocks = op("focal_limit_blocks", "Div", limit, block_denom)
        crop_limit = op("focal_crop_limit", "Mul", limit_blocks, multiple)
        cropped_hw = op("focal_cropped_hw", "Where", outside, crop_limit, resized_hw)
        excess = op("focal_excess", "Sub", resized_hw, cropped_hw)
        starts = op("focal_crop_start", "Div", excess, two)
        ends = op("focal_crop_end", "Add", starts, cropped_hw)
        op("focal_input", "Slice", resized, starts, ends, "spatial_axes")

    def outputs(self, hw: str) -> None:
        c = self.constant
        op = self.op
        zero = c("index_zero", 0, np.int64)
        one = c("index_one", 1, np.int64)
        batch_axes = c("batch_channel_axes", [0, 1], np.int64)

        crop = op(
            "cropped_inverse_depth", "Slice", "depth_output", "spatial_start", hw, "spatial_axes"
        )
        inverse = op("inverse_depth", "Squeeze", crop, batch_axes)

        height = op("height", "Gather", hw, zero, axis=0)
        width = op("width", "Gather", hw, one, axis=0)
        use_horizontal = op("use_horizontal_fov", "Less", width, height)
        hfov = op("horizontal_fov", "Gather", "focal_output", zero, axis=1)
        vfov = op("vertical_fov", "Gather", "focal_output", one, axis=1)
        # The FOV crop changes only the long axis. The short-axis angle is already the full angle.
        angle = op("short_angle", "Where", use_horizontal, hfov, vfov)
        angle_scalar = op("short_angle_scalar", "Squeeze", angle, c("batch_axis", [0], np.int64))
        half_angle = op(
            "half_angle_radians",
            "Mul",
            angle_scalar,
            c("deg_to_half_rad", math.pi / 360, np.float32),
        )
        sine = op("half_angle_sine", "Sin", half_angle)
        cosine = op("half_angle_cosine", "Cos", half_angle)
        tangent = op("half_angle_tangent", "Div", sine, cosine)
        short_side = op("short_side", "Min", height, width)
        short_float = op("short_side_float", "Cast", short_side, to=TensorProto.FLOAT)
        half_side = op("half_short_side", "Mul", short_float, c("one_half", 0.5, np.float32))
        focal = op("focallength_px", "Div", half_side, tangent)
        width_float = op("width_float", "Cast", width, to=TensorProto.FLOAT)
        denom = op("metric_depth_denominator", "Mul", width_float, inverse)
        op("depth", "Div", focal, denom)


def export_model(model: DepthPro2) -> onnx.ModelProto:
    """Export a single uint8 RGB input and the three outputs of DepthPro2.infer."""
    focal = model.fov
    if focal is None:
        raise ValueError("The photo graph requires the field-of-view estimator.")
    depth_rope, focal_rope = model.encoder.rope, focal.trunk.rope
    model.encoder.rope = DynamicRotaryEmbedding(depth_rope)
    focal.trunk.rope = DynamicRotaryEmbedding(focal_rope)
    try:
        depth_core = export_core(model, "depth_")
        # Only the tracer needs tensor-based grid normalization. Verify against stock PyTorch.
        with patch.object(fov, "sincos_2d", dynamic_sincos_2d):
            focal_core = export_core(FocalAngles(focal), "focal_")
    finally:
        model.encoder.rope = depth_rope
        focal.trunk.rope = focal_rope

    photo = PhotoGraph()
    multiple = photo.constant("input_multiple", INPUT_MULTIPLE, np.int64)
    photo.constant("spatial_start", [0, 0], np.int64)
    photo.constant("spatial_axes", [2, 3], np.int64)
    image, hw = photo.prepare_image()
    photo.prepare_depth(image, hw, multiple)
    photo.prepare_focal(image, hw, multiple, focal.max_short_side)
    photo.nodes.extend(depth_core.node)
    photo.nodes.extend(focal_core.node)
    photo.outputs(hw)

    shape = ["height", "width"]
    graph = helper.make_graph(
        photo.nodes,
        "Depth Pro 2 Small single photo",
        [helper.make_tensor_value_info(IMAGE_INPUT, TensorProto.UINT8, [1, 3, *shape])],
        [helper.make_tensor_value_info(name, TensorProto.FLOAT, shape) for name in OUTPUTS[:2]]
        + [helper.make_tensor_value_info(OUTPUTS[2], TensorProto.FLOAT, [])],
        list(depth_core.initializer) + list(focal_core.initializer) + photo.initializers,
    )
    exported = helper.make_model(
        graph, opset_imports=[helper.make_opsetid("", OPSET)], ir_version=10
    )
    helper.set_model_props(
        exported, {"model": PRESET, "precision": "float32", "license": "apple-amlr"}
    )
    return exported


def store_weights_as_float16(model: onnx.ModelProto) -> None:
    """Pack linear and convolution weights while leaving the model's arithmetic in FP32."""
    graph = model.graph
    weights = {node.input[1] for node in graph.node if node.op_type in WEIGHT_OPERATORS}
    for index, tensor in enumerate(graph.initializer):
        if tensor.name not in weights or tensor.data_type != TensorProto.FLOAT:
            continue
        with np.errstate(over="ignore"):
            packed = numpy_helper.to_array(tensor).astype(np.float16)
        if not np.isfinite(packed).all():
            continue

        original_name = tensor.name
        packed_name = f"fp16_weight_{index}"
        tensor.CopyFrom(numpy_helper.from_array(packed, packed_name))
        # The cast takes a constant input, so runtimes can fold it at session creation.
        graph.node.insert(
            0,
            helper.make_node(
                "Cast",
                [packed_name],
                [original_name],
                name=f"decode_{packed_name}",
                to=TensorProto.FLOAT,
            ),
        )


def quantize_weights_to_int8(model: onnx.ModelProto) -> onnx.ModelProto:
    """Use symmetric INT8 weights for MatMul nodes with constant weights."""
    from onnxruntime.quantization.matmul_nbits_quantizer import (
        DefaultWeightOnlyQuantConfig,
        MatMulNBitsQuantizer,
    )

    config = DefaultWeightOnlyQuantConfig(
        bits=8, block_size=32, is_symmetric=True, op_types_to_quantize=("MatMul",)
    )
    quantizer = MatMulNBitsQuantizer(model, algo_config=config)
    quantizer.process()
    return quantizer.model.model


def verify_export(path: Path, model: DepthPro2, transform, *, weights: str) -> None:
    """Check the same graph at square, portrait, and wide image sizes against PyTorch."""
    options = ort.SessionOptions()
    options.intra_op_num_threads = min(4, torch.get_num_threads())
    session = ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
    rng = np.random.default_rng(0)
    # These tolerances apply to the small synthetic inputs below.
    inverse_rtol, focal_rtol, depth_rtol = {
        "fp32": (5e-4, 5e-4, 2e-3),
        "fp16": (6e-3, 2e-3, 1e-2),
        "int8": (1e-1, 5e-2, 1e-1),
    }[weights]
    for height, width in [(128, 128), (221, 147), (107, 257)]:
        rgb = rng.integers(0, 256, (height, width, 3), dtype=np.uint8)
        expected = model.infer(transform(rgb))
        image = np.ascontiguousarray(rgb.transpose(2, 0, 1)[None])
        depth, inverse_depth, focal = session.run(None, {IMAGE_INPUT: image})
        ref_inverse = expected["inverse_depth"].numpy()
        np.testing.assert_allclose(inverse_depth, ref_inverse, rtol=inverse_rtol, atol=2e-5)
        np.testing.assert_allclose(focal, expected["focallength_px"].numpy(), rtol=focal_rtol)
        # Differences near zero inverse depth amplify towards infinity.
        finite = ref_inverse > 1e-3
        np.testing.assert_allclose(
            depth[finite], expected["depth"].numpy()[finite], rtol=depth_rtol
        )
        np.testing.assert_array_equal(np.isposinf(depth), inverse_depth == 0)
        click.echo(f"Verified {width} × {height} against PyTorch.")


@click.command()
@click.option(
    "-o",
    "--output",
    type=click.Path(path_type=Path, dir_okay=False),
    help="Destination. Defaults to out/depthpro2-s-dynamic.onnx or its -fp16 or -int8 variant.",
)
@click.option(
    "--weights",
    type=click.Choice(["fp32", "fp16", "int8"]),
    default="fp32",
    show_default=True,
    help="Weight storage precision. INT8 quantizes eligible matrix multiplication weights.",
)
@torch.inference_mode()
def main(output: Path | None, weights: str) -> None:
    """Export and verify a dynamic single-photo Depth Pro 2 Small model."""
    if output is None:
        suffix = "" if weights == "fp32" else f"-{weights}"
        output = Path("out") / f"depthpro2-s-dynamic{suffix}.onnx"

    torch.set_num_threads(min(4, torch.get_num_threads()))
    model, transform = create_model_and_transforms(PRESET, device="cpu", precision=torch.float32)
    graph = export_model(model)
    if weights == "fp16":
        store_weights_as_float16(graph)
    elif weights == "int8":
        logging.getLogger("onnxruntime.quantization.matmul_nbits_quantizer").setLevel(
            logging.WARNING
        )
        graph = quantize_weights_to_int8(graph)
    graph.metadata_props.add(key="weight_storage", value=weights)
    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=output.parent, suffix=".onnx", delete=False) as temporary:
        path = Path(temporary.name)
    try:
        onnx.save_model(graph, path)
        onnx.checker.check_model(path)
        verify_export(path, model, transform, weights=weights)
        path.replace(output)
    finally:
        path.unlink(missing_ok=True)
    click.echo(f"Wrote {output}.")


if __name__ == "__main__":
    main()

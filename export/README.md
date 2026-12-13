# RGB-D and ONNX exports

Run these commands from the repository root with [uv](https://docs.astral.sh/uv/).
Only the Python tools need the [Apple submodule](https://github.com/apple-aiml-research/ml-depth-pro-2).

```sh
git submodule update --init
```

## Create an RGB-D photo

```sh
uv run python -m export.rgbd_export -i upstream/ml-depth-pro-2/assets/example.jpg
```

Open `out/example.rgbd` in the viewer. Each [RGB-D file](../docs/rgbd-format.md) includes the
original photo with its metadata, upright pixels, metric depth and camera intrinsics.
The exporter uses the EXIF focal length when available and estimates it otherwise.

Pass a folder of photos or repeat `-i` for a batch. Use `-o` to change the output folder and
`-m` to choose a Depth Pro 2 preset (default `depthpro2-s`). The first run downloads the
weights. Add `--save-npz` for float32 depth or `--save-png16` for grayscale inverse depth.

## Export Depth Pro 2 Small to ONNX

The viewer already fetches the [published ONNX model](https://huggingface.co/cansik/depthpro2-onnx).
Use this command to create a local export for research.

```sh
uv run --extra onnx python -m export.onnx_export --weights fp16
```

The exporter checks the graph and compares three input sizes with PyTorch before writing
`out/depthpro2-s-dynamic-fp16.onnx`. Use `--weights fp32` for the reference export or
`--weights int8` for quantized matrix multiplications. See the [model card](../models/README.md)
for inputs, outputs, precision and license terms.

The exported graph includes focal length estimation. The exporter adapts the positional
embeddings during tracing so both image dimensions can vary. Upstream files stay unchanged.
ONNX Runtime Web runs the antialiased resize node `focal_resized` on the CPU even with WebGPU.

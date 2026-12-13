# Depth Pro 2 Web

[**Try the viewer in your browser →**](https://cansik.github.io/depth-pro-2-web/)

Turn a photo into a 3D point cloud with [Depth Pro 2](https://github.com/apple-aiml-research/ml-depth-pro-2).
Drag to orbit, switch to a mesh, or measure the distance between two points.

[![A Lisbon tram and street rendered as a 3D point cloud with the viewer’s adjustments open](docs/viewer.jpg)](https://cansik.github.io/depth-pro-2-web/)

Drop a photo into the viewer and choose **Generate depth**. The first conversion downloads
a [97 MB model](https://huggingface.co/cansik/depthpro2-onnx). Your photo stays on your device.

Choose **Download** to save the original photo and its depth together in a `.rgbd` file.
You can reopen it without downloading the model.

## Run locally

With Node.js 24 and pnpm installed, run these commands from the repository root.

```sh
cd viewer
pnpm install
pnpm dev
```

[Viewer guide](viewer/README.md) · [Python and ONNX exports](export/README.md) · [RGB-D format](docs/rgbd-format.md)

## Credits

This is an independent project. [Apple’s model license](https://github.com/apple-aiml-research/ml-depth-pro-2/blob/main/LICENSE_MODEL)
limits use of the model to non-commercial scientific research and academic development.

Screenshot based on [Tram in Lisbon](https://commons.wikimedia.org/wiki/File:Tram_in_Lisbon_%28Unsplash%29.jpg) by Robert Kalinagil/Gunnarson ([CC0](https://creativecommons.org/publicdomain/zero/1.0/)).

# Depth Pro 2 Web

Depth Pro 2 Web uses [Apple’s Depth Pro 2](https://github.com/apple-aiml-research/ml-depth-pro-2)
to estimate depth from a single photo in the browser. The viewer renders the result as a
point cloud or mesh and can read and write `.rgbd` files. Photos stay on the device.

[![Point cloud of a Lisbon tram in the web viewer](docs/viewer.jpg)](https://cansik.github.io/depth-pro-2-web/)

*[Web viewer](https://cansik.github.io/depth-pro-2-web/)*

## Documentation

### [Viewer development](viewer/README.md)

Local setup, tests, production builds and deployment to GitHub Pages.

### [RGB-D and ONNX exports](export/README.md)

Command-line examples for creating `.rgbd` files from photos and exporting Depth Pro 2 Small to ONNX.

### [RGB-D file format](docs/rgbd-format.md)

Archive contents, camera metadata, depth encoding and the equations for reconstructing 3D points.

## Credits and license

The viewer and export scripts are licensed under the [MIT License](LICENSE).

Depth Pro 2 Small and its [community ONNX export](https://huggingface.co/cansik/depthpro2-onnx)
are subject to [Apple’s separate model license](https://github.com/apple-aiml-research/ml-depth-pro-2/blob/main/LICENSE_MODEL),
which limits their use to non-commercial scientific research and academic development.

Example and screenshot based on [Tram in Lisbon](https://commons.wikimedia.org/wiki/File:Tram_in_Lisbon_%28Unsplash%29.jpg) by Robert Kalinagil/Gunnarson ([CC0](https://creativecommons.org/publicdomain/zero/1.0/)).

# RGB-D photo format v1

A `.rgbd` file is a ZIP archive with four entries at the root. Entries can use ZIP Store or Deflate.

| Entry | Contents |
|---|---|
| `manifest.json` | UTF-8 JSON with the format version, dimensions, camera, and depth encoding. |
| `original` | Source file bytes, including its original metadata. `source_filename` gives its basename. |
| `image.png` | Lossless, upright 8-bit RGB pixels used as model input before normalization. This is the viewer texture, with orientation already applied. |
| `depth.bin` | Two bytes per pixel after ZIP decompression. Depth samples align with `image.png`. |

## Manifest

```json
{
  "format": "depth-pro-rgbd",
  "version": 1,
  "width": 1920,
  "height": 1440,
  "camera": {
    "fx": 1610.0,
    "fy": 1610.0,
    "cx": 959.5,
    "cy": 719.5,
    "focal_length_source": "estimated"
  },
  "depth": { "encoding": "log16", "log2_min": -2.0, "log2_step": 0.0002 },
  "source_filename": "example.jpg",
  "model": "depthpro2-s"
}
```

`width` and `height` are the positive integer dimensions shared by the PNG and depth grid. The
camera uses a pinhole projection with `fx`, `fy`, `cx`, and `cy` in the upright image's pixels.
Depth Pro 2 uses the same focal length on both axes and assumes the principal point is at the
image center. `focal_length_source` is `exif` for a focal length derived from the source photo's
35 mm equivalent EXIF tag, or `estimated` for a focal length predicted by the model.

## Depth decoding

`depth.bin` holds unsigned 16-bit codes split into two byte planes for compression. The first
`width * height` bytes are the low bytes, and the second plane contains the high bytes. Each
plane is in row-major order, left to right and top to bottom. With `bytes` as the decompressed
`Uint8Array`, a point at integer pixel coordinates `(u, v)` is decoded as follows.

```js
const { width, height, depth, camera } = manifest;
const i = v * width + u;
const code = bytes[i] | (bytes[width * height + i] << 8);
const z = code === 0 ? NaN : code === 65535 ? Infinity
  : 2 ** (depth.log2_min + (code - 1) * depth.log2_step);
```

`0` means unavailable, including NaN or nonpositive input depths. `65535` means positive infinity.
Codes `1` through `65534` describe depths in meters. For finite positive depths the writer maps
the smallest and largest base-2 logarithms to the endpoints and rounds intermediate samples to
the nearest code. A constant finite depth uses code `1` with a step of zero. If there are no
finite positive samples, both scale fields are zero. The maximum relative quantization error is
approximately `2 ** (log2_step / 2) - 1`.

An importer should check the format and version, the depth encoding, the decoded PNG dimensions,
and the depth payload length of `2 * width * height` before using the data.

## 3D reconstruction

For a finite positive `z`, use the camera intrinsics to reconstruct the point in meters.

```js
const x = (u - camera.cx) * z / camera.fx;
const y = (v - camera.cy) * z / camera.fy;
```

Integer coordinates refer to pixel centers, with `(0, 0)` at the upper left. The camera origin
is `(0, 0, 0)`, with X right, Y down, and Z forward. Sample colors from the same `(u, v)` in
`image.png`. Skip unavailable and infinite samples when creating geometry. Measurements between
reconstructed points inherit the uncertainty of the model's depth and the focal length used.

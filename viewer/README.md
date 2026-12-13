# Depth Pro 2 Web viewer

Use the file picker or drop a photo or Depth Pro 2 `.rgbd` file directly onto the viewport. Photos
are converted to RGB-D in the browser and open in the 3D view when ready. **Download RGB-D** saves
the current scene’s source package, including when it was opened from an existing `.rgbd` file.
On iPhone, tap **Open file** and choose the archive from Files. A Depth Pro RGB-D package saved
with a `.zip` or `.rgb` extension also opens directly.
Apple HEIC and HEIF still photos are supported. The viewer loads its HEIC decoder on demand when
the browser cannot decode the photo directly. Photo data stays on the device.

## Run locally

Use Node 24 and pnpm. From this folder, run:

```sh
pnpm install
pnpm dev
```

Run `pnpm check`, `pnpm test`, and `pnpm build` to verify the project and produce `dist/`. Serve that
folder with a static HTTP server, or use `pnpm preview` for a local preview. The viewer needs a
current browser with WebGL 2.

Upload the entire build, including `assets/`. Serve `.js` as `text/javascript`
and `.wasm` as `application/wasm`. The ONNX Runtime and HEIC loaders ship as `.js` so hosts
that treat `.mjs` as a generic download can serve them. For an older build, serve `.mjs` as
`text/javascript` or upload a fresh build.

### GitHub Pages

In the repository settings, select **Pages → Build and deployment → Source → GitHub Actions**.
The [workflow](../.github/workflows/pages.yml) tests pull requests and publishes `viewer/dist/`
from `main`. The web build needs neither Python nor the Apple submodule.

### Test on an iPhone over the LAN

From the `viewer` folder on macOS, use [mkcert](https://github.com/FiloSottile/mkcert) to create a
development certificate. Set `lan_ip` to the Mac's Wi-Fi IP address.

```sh
brew install mkcert
lan_ip=192.168.1.117
mkdir -p ../.viewer-certs
mkcert -cert-file ../.viewer-certs/cert.pem -key-file ../.viewer-certs/key.pem \
  localhost 127.0.0.1 ::1 "$lan_ip"
pnpm dev:https
```

AirDrop only `rootCA.pem` from the folder printed by `mkcert -CAROOT` to the iPhone. Install the
downloaded profile in Settings, then enable full trust for that CA in **Settings → General → About
→ Certificate Trust Settings**. See [Apple's certificate trust instructions](https://support.apple.com/102390).
The Mac also needs to trust the CA if you want to open this server in its browser. For mkcert's CA,
run `mkcert -install` on the Mac.

With both devices on the same network, open `https://<Mac LAN IP>:5174/` in iPhone Safari and try a
photo. If the Mac's IP changes, regenerate the server certificate with the new IP.

## Photo conversion

The viewer downloads the 97 MB FP16 model from Hugging Face and stores it in the site's browser
cache when storage is available. Later conversions and reloads can reuse the downloaded model.
Before building the 3D view, the viewer releases the model session and terminates the inference
worker. Opening existing `.rgbd` files skips model loading.
[Depth Pro 2 ONNX model and license](https://huggingface.co/cansik/depthpro2-onnx)

The viewer uses WebAssembly on Safari and on browsers without a WebGPU adapter. Other browsers
use WebGPU when an adapter is available. Each conversion attempts inference once. Choose
**Fast**, **Normal**, or **Quality** when opening a photo. The presets cap the long edge at
768, 1,152, or 1,536 pixels and the total pixel count at 0.45, 1.0, or 1.8 megapixels, respectively.
Touch devices default to Fast. The desktop default is Normal.
Photos retain their aspect ratio and smaller originals stay at their original resolution. The
downloaded archive contains the original full-resolution file. Use **Adjust → Reprocess photo…** to
run a different preset from that original, including when you have reopened a saved RGB-D file.

## Import and explore

To create a package with Python, see the [export guide](../export/README.md).

Drag to orbit, scroll to zoom, and right-drag to pan. On touch screens, drag with one finger to
orbit or use two to zoom and pan. **Reset view** in **Adjust** returns to the photo's viewpoint.

Open **Adjust** to change point size, color, and depth strength. The **Camera** section contains
projection and perspective field of view. Depth coloring uses the original estimated depth in
meters, with a logarithmic legend.
Depth strength maps points along their original camera rays. At `0×` the visible geometry is
flat, at `1×` it uses the predicted depth, and at `2×` it doubles the distance behind the nearest
visible depth. Reset a setting individually, or use **Reset all** to restore the original settings
and camera framing.

**Source camera** at the bottom of **Adjust** shows the archive’s focal lengths and principal
point in aligned-image pixels, the horizontal and vertical field of view, and the focal length source.

Open **Measure** to estimate straight-line distances. **From camera** measures from the original
photo’s camera to a picked point. **Between points** measures from A to B. Click or tap the scene
to pick, or focus the canvas and press Enter to pick at its center. Drag to orbit while measuring.
Measurements use the source depth in meters, even when **Depth strength** changes the display.

The viewer supports [RGB-D v1](../docs/rgbd-format.md) packages up to 128 MiB and images up to
32 megapixels, with a maximum side length of 8,192 pixels. Both views sample the depth grid with
a budget of up to 500,000 samples on desktop and 100,000 on touch devices.
Points at infinite or unavailable depths are skipped, and the farthest 1% of sampled finite depths
are clipped for display. The mesh covers the visible side of the scene and leaves gaps at sharp
depth changes.

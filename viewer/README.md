# Viewer development

The viewer is a static site built with Vite. It loads the [ONNX model](https://huggingface.co/cansik/depthpro2-onnx)
from Hugging Face when processing a photo. Opening an existing `.rgbd` file skips model loading.

## Local setup

The viewer requires Node.js 24 and pnpm. From the repository root, run

```sh
cd viewer
pnpm install
pnpm dev
```

## Tests and production build

Run these commands from the `viewer` directory.

```sh
pnpm check
pnpm test
pnpm build
pnpm preview
```

## Deployment

The [GitHub Actions workflow](../.github/workflows/pages.yml) checks pull requests and
publishes `viewer/dist/` on pushes to `main`. Set the Pages source to **GitHub Actions**
in the repository settings.

For other static hosts, serve the entire `dist/` directory, including `assets/`.
Serve JavaScript as `text/javascript` and WebAssembly as `application/wasm`.

## Privacy contact

Set the GitHub Actions repository variable `VITE_PRIVACY_EMAIL` to show a public email
address in **Privacy & About** on the next deployment. Leave it unset to hide the contact
section. For local development, set the same variable in `viewer/.env.local` and restart Vite.

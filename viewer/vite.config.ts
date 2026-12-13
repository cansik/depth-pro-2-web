import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { defineConfig } from 'vite';

function readHttpsOptions() {
  try {
    return {
      cert: readFileSync(new URL('../.viewer-certs/cert.pem', import.meta.url)),
      key: readFileSync(new URL('../.viewer-certs/key.pem', import.meta.url)),
    };
  } catch (cause) {
    throw new Error('Could not read the HTTPS certificate and key from .viewer-certs/. See viewer/README.md.', { cause });
  }
}

// Some static hosts only associate .js with a JavaScript MIME type.
function assetFileNames({ names }: { names: string[] }) {
  return names.some((name) => name.endsWith('.mjs'))
    ? 'assets/[name]-[hash].js'
    : 'assets/[name]-[hash][extname]';
}

export default defineConfig(({ command, mode, isPreview }) => ({
  base: './',
  server: command === 'serve' && mode === 'https' && !isPreview ? { https: readHttpsOptions() } : undefined,
  build: { license: true, rolldownOptions: { output: { assetFileNames } } },
  optimizeDeps: { include: ['@zip.js/zip.js', 'onnxruntime-web/webgpu'] },
  plugins: [{
    name: 'libheif-license',
    async generateBundle() {
      const license = await readFile(new URL(import.meta.resolve('libheif-js/libheif-wasm/LICENSE')), 'utf8');
      this.emitFile({
        type: 'asset',
        fileName: 'libheif-LICENSE.txt',
        source: 'HEIC fallback uses the unmodified libheif-js 1.23.5 module.\n'
          + 'Source and build scripts: https://github.com/catdad-experiments/libheif-js\n'
          + 'libheif source: https://github.com/strukturag/libheif/tree/v1.23.5\n\n'
          + license,
      });
    },
  }],
  worker: { format: 'es', rolldownOptions: { output: { assetFileNames } } },
}));

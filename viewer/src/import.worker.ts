import { configure } from '@zip.js/zip.js';
import wasmURI from '@zip.js/zip.js/dist/zip-module.wasm?url';
import { makeGeometry } from './geometry.ts';
import { ImportError, readRgbd, type RgbdManifest } from './rgbd.ts';
import type { RgbdExport } from './rgbd-write.ts';

export interface ImportRequest {
  source: File | RgbdExport;
  sampleBudget: number;
  maxTextureSize: number;
}

export interface Dataset {
  manifest: RgbdManifest;
  positions: Float32Array<ArrayBuffer>;
  colors: Float32Array<ArrayBuffer>;
  uvs: Float32Array<ArrayBuffer>;
  points: Uint32Array<ArrayBuffer>;
  triangles: Uint32Array<ArrayBuffer>;
  texture: ImageBitmap | null;
  minDepth: number;
  medianDepth: number;
  maxDepth: number;
  columns: number;
  rows: number;
}

export type ImportStatus = { error: string; retryable?: boolean }
  | { progress: { message: string; fraction?: number } };
export type ImportResult = { dataset: Dataset; file: File } | ImportStatus;

const worker = self as unknown as DedicatedWorkerGlobalScope;
configure({ wasmURI });

function report(message: string, fraction?: number) {
  worker.postMessage({ progress: { message, fraction } } satisfies ImportResult);
}

const linearColors = Float32Array.from({ length: 256 }, (_, value) => {
  const s = value / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});

function sampleColors(image: ImageBitmap, grid: ReturnType<typeof makeGeometry>) {
  const stripHeight = Math.min(128, image.height);
  const canvas = new OffscreenCanvas(image.width, stripHeight);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new ImportError('This browser could not read the photo pixels. Try another browser.');

  const { xs, ys, points } = grid;
  const colors = new Float32Array(grid.positions.length);
  let next = 0;
  for (let top = 0; top < image.height && next < points.length; top += stripHeight) {
    const height = Math.min(stripHeight, image.height - top);
    const bottom = top + height;
    if (ys[Math.floor(points[next] / xs.length)] >= bottom) continue;
    context.drawImage(image, 0, top, image.width, height, 0, 0, image.width, height);
    const pixels = context.getImageData(0, 0, image.width, height).data;
    for (; next < points.length; next += 1) {
      const index = points[next];
      const y = ys[Math.floor(index / xs.length)];
      if (y >= bottom) break;
      const x = xs[index % xs.length];
      const pixel = ((y - top) * image.width + x) * 4;
      colors[index * 3] = linearColors[pixels[pixel]];
      colors[index * 3 + 1] = linearColors[pixels[pixel + 1]];
      colors[index * 3 + 2] = linearColors[pixels[pixel + 2]];
    }
  }
  return colors;
}

async function openBitmap(png: Blob, manifest: RgbdManifest) {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(png);
  } catch {
    throw new ImportError('The aligned PNG could not be decoded. Re-export the photo.');
  }
  if (bitmap.width !== manifest.width || bitmap.height !== manifest.height) {
    bitmap.close();
    throw new ImportError('The decoded photo dimensions do not match the depth grid. Re-export the photo.');
  }
  return bitmap;
}

worker.addEventListener('message', async ({ data }: MessageEvent<ImportRequest>) => {
  let image: ImageBitmap | undefined;
  let texture: ImageBitmap | null = null;
  try {
    const source = data.source instanceof File
      ? { ...await readRgbd(data.source), file: data.source }
      : data.source;
    report('Building 3D view…');
    const { manifest, png, depth, file } = source;
    const { xs, ys, ...grid } = makeGeometry(manifest, depth, data.sampleBudget);
    image = await openBitmap(png, manifest);
    const colors = sampleColors(image, { xs, ys, ...grid });
    if (grid.triangles.length) {
      const scale = Math.min(1, data.maxTextureSize / Math.max(image.width, image.height));
      texture = scale === 1 ? image : await createImageBitmap(image, {
        resizeWidth: Math.max(1, Math.round(image.width * scale)),
        resizeHeight: Math.max(1, Math.round(image.height * scale)),
        resizeQuality: 'high',
      });
    }
    const dataset: Dataset = { ...grid, manifest, colors, texture, columns: xs.length, rows: ys.length };
    const buffers: Transferable[] = [
      grid.positions.buffer, grid.uvs.buffer, grid.points.buffer, grid.triangles.buffer, colors.buffer,
    ];
    if (texture) buffers.push(texture);
    worker.postMessage({ dataset, file } satisfies ImportResult, buffers);
  } catch (error) {
    if (!(error instanceof ImportError)) console.error('RGB-D import failed.', error);
    worker.postMessage({
      error: error instanceof ImportError
        ? error.message
        : 'The view could not be built from this file. Try a smaller RGB-D export or another browser.',
    } satisfies ImportResult);
  } finally {
    image?.close();
    if (texture !== image) texture?.close();
  }
});

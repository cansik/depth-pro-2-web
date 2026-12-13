import { env, InferenceSession, Tensor } from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import wasmModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import { loadDepthModel, PhotoModelError, type ReportProgress } from './model-cache.ts';
import { getWebGpuAdapter } from './photo-backend.ts';
import { fitPhoto, type PhotoQuality } from './photo-quality.ts';
import { encodeRgbPng } from './rgb-png.ts';
import { ImportError, MAX_PHOTO_SIZE } from './rgbd.ts';
import { writeRgbd } from './rgbd-write.ts';

env.wasm.numThreads = 1;
env.wasm.wasmPaths = {
  mjs: new URL(wasmModuleUrl, import.meta.url).href,
  wasm: new URL(wasmUrl, import.meta.url).href,
};

let session: InferenceSession | undefined;

export async function releasePhotoSession() {
  const completed = session;
  session = undefined;
  await completed?.release();
}

async function createPhotoSession(useWebGpu: boolean, report: ReportProgress) {
  const weights = await loadDepthModel(report);
  report(useWebGpu ? 'Initializing depth model on WebGPU…' : 'Initializing depth model on CPU (WASM)…');
  return InferenceSession.create(weights, {
    executionProviders: useWebGpu
      ? [{ name: 'webgpu', forceCpuNodeNames: ['focal_resized'] }]
      : ['wasm'],
  });
}

async function inferPhoto(image: Tensor, report: ReportProgress) {
  const adapter = await getWebGpuAdapter(navigator);
  if (adapter) env.webgpu.adapter = adapter;
  try {
    session = await createPhotoSession(Boolean(adapter), report);
    report(adapter ? 'Estimating depth on WebGPU…' : 'Estimating depth on CPU (WASM)…');
    return await session.run({ image_rgb: image }, ['depth', 'focallength_px']);
  } catch (error) {
    if (error instanceof ImportError) throw error;
    console.error('Depth inference failed.', error);
    throw new PhotoModelError(adapter
      ? 'WebGPU inference failed. Try a lower depth quality.'
      : 'Depth estimation failed. Try a smaller photo or a lower depth quality.');
  }
}

async function isHeifPhoto(file: File) {
  if (/\.hei[cf]$/i.test(file.name) || /^image\/hei[cf](?:-sequence)?$/.test(file.type)) return true;

  // Files supplied by a drop or share action can lack a meaningful name or MIME type.
  const header = new Uint8Array(await file.slice(0, 256).arrayBuffer());
  const text = new TextDecoder();
  if (header.length < 16 || text.decode(header.subarray(4, 8)) !== 'ftyp') return false;
  const size = Math.min(new DataView(header.buffer).getUint32(0), header.length);
  for (let offset = 8; offset + 4 <= size; offset += 4) {
    if (offset === 12) continue; // The minor version between the major and compatible brands.
    if (/^(hei[cxms]|hev[cxms]|mif1|msf1)$/.test(text.decode(header.subarray(offset, offset + 4)))) return true;
  }
  return false;
}

async function decodePhoto(file: File, report: ReportProgress) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    if (!await isHeifPhoto(file)) {
      throw new ImportError('This file could not be decoded as a photo. Try a JPEG, PNG, WebP, HEIC, or RGB-D file.');
    }
  }
  report('Decoding HEIC photo…');
  try {
    const { decodeHeif } = await import('./heif.ts');
    return await decodeHeif(file);
  } catch (error) {
    if (error instanceof ImportError) throw error;
    console.error('HEIF decoding failed.', error);
    throw new ImportError('This HEIC or HEIF photo could not be decoded. Try exporting it as a JPEG or PNG.');
  }
}

export async function convertPhoto(file: File, quality: PhotoQuality, report: ReportProgress) {
  if (file.size > MAX_PHOTO_SIZE) {
    throw new ImportError('This photo exceeds 120 MiB. Choose a smaller photo.');
  }
  report('Preparing photo…');
  const bitmap = await decodePhoto(file, report);

  const { width, height } = fitPhoto(bitmap.width, bitmap.height, quality);
  const canvas = new OffscreenCanvas(width, height);
  let rgba: Uint8ClampedArray;
  try {
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!context) throw new ImportError('This browser could not read the photo pixels. Try another browser.');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    rgba = context.getImageData(0, 0, width, height).data;
  } finally {
    bitmap.close();
  }
  const planeSize = width * height;
  const rgb = new Uint8Array(planeSize * 3);
  for (let i = 0; i < planeSize; i += 1) {
    rgb[i] = rgba[i * 4];
    rgb[i + planeSize] = rgba[i * 4 + 1];
    rgb[i + planeSize * 2] = rgba[i * 4 + 2];
  }

  const image = new Tensor('uint8', rgb, [1, 3, height, width]);
  const outputs = await inferPhoto(image, report).finally(() => image.dispose());
  try {
    const { depth, focallength_px: focal } = outputs;
    if (depth?.type !== 'float32' || focal?.type !== 'float32'
        || depth.dims.length !== 2 || depth.dims[0] !== height || depth.dims[1] !== width
        || !(depth.data instanceof Float32Array) || !(focal.data instanceof Float32Array)) {
      throw new ImportError('The depth model returned invalid data. Try a different photo.');
    }
    report('Packaging RGB-D…');
    const png = await encodeRgbPng(width, height, rgba);
    return await writeRgbd(file, png, depth.data, width, height, focal.data[0]);
  } finally {
    for (const tensor of Object.values(outputs)) tensor.dispose();
  }
}

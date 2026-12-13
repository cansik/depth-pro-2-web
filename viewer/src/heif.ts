import decoderAsset from 'libheif-js/libheif-wasm/libheif-bundle.mjs?url';
import type { MainModule, heif_error, heif_image, heif_image_handle } from 'libheif-js/libheif-wasm/libheif.js';
import { ImportError } from './rgbd.ts';

interface DecodedImage {
  image: heif_image;
  width: number;
  height: number;
  channels: { data: Uint8Array; stride: number }[];
}

let library: MainModule | undefined;

function checkSize(width: number, height: number) {
  if (width <= 0 || height <= 0 || width * height > 64_000_000) {
    throw new ImportError('This HEIC photo has an unsupported size. Choose a photo under 64 megapixels.');
  }
}

export async function decodeHeif(file: Blob) {
  if (!library) {
    const url = new URL(decoderAsset, import.meta.url).href;
    const module = await import(/* @vite-ignore */ url) as { default: () => Promise<MainModule> };
    library = await module.default();
  }
  const heif = library;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const context = heif.heif_context_alloc();
  if (!context) throw new Error('Could not allocate a HEIF context.');
  let handle: heif_image_handle | undefined;
  let image: heif_image | undefined;
  try {
    const result = heif.heif_context_read_from_memory(context, bytes);
    if (result.code !== heif.heif_error_code.heif_error_Ok) throw new Error(String(result.message));

    const primary: heif_image_handle | heif_error = heif.heif_js_context_get_primary_image_handle(context);
    if (!primary || 'code' in primary) throw new Error('No primary HEIF image.');
    handle = primary;
    checkSize(heif.heif_image_handle_get_width(handle), heif.heif_image_handle_get_height(handle));

    const decoded: DecodedImage | heif_error = await heif.heif_js_decode_image2(handle,
      heif.heif_colorspace.heif_colorspace_RGB, heif.heif_chroma.heif_chroma_interleaved_RGBA);
    if (!decoded || 'code' in decoded) throw new Error('Could not decode the primary HEIF image.');
    image = decoded.image;
    const { width, height, channels: [rgba] } = decoded;
    checkSize(width, height);
    const rowBytes = width * 4;
    if (!rgba || rgba.stride < rowBytes || rgba.data.length < rgba.stride * (height - 1) + rowBytes) {
      throw new Error('Invalid HEIF pixel data.');
    }
    const pixels = new Uint8ClampedArray(rowBytes * height);
    for (let row = 0; row < height; row += 1) {
      const start = row * rgba.stride;
      pixels.set(rgba.data.subarray(start, start + rowBytes), row * rowBytes);
    }
    return createImageBitmap(new ImageData(pixels, width, height));
  } finally {
    if (image) heif.heif_image_release(image);
    if (handle) heif.heif_image_handle_release(handle);
    heif.heif_context_free(context);
  }
}

import { BlobReader, ZipReader, type FileEntry } from '@zip.js/zip.js';
import { archiveExtension } from './archive-file.ts';

const MiB = 1024 * 1024;
export const MAX_ARCHIVE_SIZE = 128 * MiB;
const MAX_IMAGE_SIZE = 64 * MiB;
export const MAX_PHOTO_SIZE = 120 * MiB;
const MAX_PIXELS = 32_000_000;
const REQUIRED_ENTRIES = ['manifest.json', 'image.png', 'depth.bin', 'original'];

export interface RgbdManifest {
  width: number;
  height: number;
  sourceFilename?: string;
  camera: { fx: number; fy: number; cx: number; cy: number; focalLengthSource?: 'exif' | 'estimated' };
  depth: { log2Min: number; log2Step: number };
}

export class ImportError extends Error {}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parseManifest(data: unknown): RgbdManifest {
  if (!object(data) || data.format !== 'depth-pro-rgbd') {
    throw new ImportError('This file is missing a valid RGB-D manifest. Choose a Depth Pro 2 .rgbd export.');
  }
  if (data.version !== 1 || !object(data.depth) || data.depth.encoding !== 'log16') {
    throw new ImportError('This viewer supports Depth Pro .rgbd version 1 with log16 depth. Re-export the photo in that format.');
  }

  const { width, height, camera, depth } = data;
  if (!finite(width) || !finite(height) || !Number.isInteger(width) || !Number.isInteger(height)
      || width < 1 || height < 1) {
    throw new ImportError('The RGB-D manifest has invalid image dimensions. Re-export the photo.');
  }
  if (width > 8192 || height > 8192 || width * height > MAX_PIXELS) {
    throw new ImportError('The image is too large for this viewer. Choose an export under 32 megapixels and 8,192 pixels per side.');
  }
  if (!object(camera)) {
    throw new ImportError('The RGB-D manifest is missing camera data. Re-export the photo.');
  }
  const { fx, fy, cx, cy } = camera;
  if (!finite(fx) || !finite(fy) || !finite(cx) || !finite(cy) || fx <= 0 || fy <= 0
      || cx < -0.5 || cx > width - 0.5 || cy < -0.5 || cy > height - 0.5) {
    throw new ImportError('The RGB-D manifest has invalid camera intrinsics. Re-export the photo.');
  }
  const { log2_min: log2Min, log2_step: log2Step } = depth;
  if (!finite(log2Min) || !finite(log2Step) || log2Step < 0
      || log2Min < -149 || log2Min + 65_533 * log2Step > 128) {
    throw new ImportError('The RGB-D manifest has an invalid depth scale. Re-export the photo.');
  }
  const source = camera.focal_length_source;
  const intrinsics: RgbdManifest['camera'] = { fx, fy, cx, cy };
  if (source === 'exif' || source === 'estimated') intrinsics.focalLengthSource = source;
  const sourceFilename = typeof data.source_filename === 'string' ? data.source_filename : undefined;
  return { width, height, camera: intrinsics, depth: { log2Min, log2Step }, sourceFilename };
}

async function readEntry(entry: FileEntry, maxSize: number) {
  if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0
      || entry.uncompressedSize > maxSize) {
    throw new ImportError(`The ${entry.filename} entry is too large. Try a smaller RGB-D export.`);
  }
  const bytes = new Uint8Array(entry.uncompressedSize);
  let offset = 0;
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      if (offset + chunk.length > bytes.length) {
        throw new ImportError(`The ${entry.filename} entry is damaged. Re-export the photo.`);
      }
      bytes.set(chunk, offset);
      offset += chunk.length;
    },
  });
  await entry.getData(output, { checkSignature: true });
  if (offset !== bytes.length) {
    throw new ImportError(`The ${entry.filename} entry is incomplete. Re-export the photo.`);
  }
  return bytes;
}

function readManifest(bytes: Uint8Array): RgbdManifest {
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ImportError('The RGB-D manifest is unreadable. Re-export the photo.');
  }
  return parseManifest(data);
}

function checkPng(bytes: Uint8Array, { width, height }: RgbdManifest) {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 24 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a
      || header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) {
    throw new ImportError('The aligned PNG is unreadable. Re-export the photo.');
  }
  if (header.getUint32(16) !== width || header.getUint32(20) !== height) {
    throw new ImportError('The aligned PNG dimensions do not match the RGB-D manifest. Re-export the photo.');
  }
}

async function withRgbdEntries<T>(file: Blob, read: (entries: Map<string, FileEntry>) => Promise<T>) {
  if (file.size > MAX_ARCHIVE_SIZE) {
    throw new ImportError('This file exceeds 128 MiB. Choose a smaller RGB-D export.');
  }
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const entries = new Map<string, FileEntry>();
    for await (const entry of reader.getEntriesGenerator()) {
      if (entry.directory || !REQUIRED_ENTRIES.includes(entry.filename) || entries.has(entry.filename)) {
        throw new ImportError('This archive has unexpected RGB-D entries. Choose a Depth Pro 2 .rgbd export.');
      }
      entries.set(entry.filename, entry);
    }
    if (entries.size !== REQUIRED_ENTRIES.length) {
      throw new ImportError('This archive is missing RGB-D entries. Choose a complete Depth Pro 2 .rgbd export.');
    }
    return await read(entries);
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError('This RGB-D archive is unreadable. Choose another file or re-export the photo.');
  } finally {
    await reader.close();
  }
}

export function readRgbd(file: Blob) {
  return withRgbdEntries(file, async (entries) => {
    const manifest = readManifest(await readEntry(entries.get('manifest.json')!, 64 * 1024));
    const depthEntry = entries.get('depth.bin')!;
    const expectedDepthBytes = 2 * manifest.width * manifest.height;
    if (depthEntry.uncompressedSize !== expectedDepthBytes) {
      throw new ImportError('The depth payload does not match the image dimensions. Re-export the photo.');
    }
    const png = await readEntry(entries.get('image.png')!, MAX_IMAGE_SIZE);
    checkPng(png, manifest);
    const depth = await readEntry(depthEntry, expectedDepthBytes);
    return { manifest, png: new Blob([png], { type: 'image/png' }), depth };
  });
}

export function readOriginalPhoto(file: File) {
  return withRgbdEntries(file, async (entries) => {
    const manifest = readManifest(await readEntry(entries.get('manifest.json')!, 64 * 1024));
    const original = await readEntry(entries.get('original')!, MAX_PHOTO_SIZE);
    const name = manifest.sourceFilename?.split(/[\\/]/).pop() || file.name.replace(archiveExtension, '');
    return new File([original], name || 'photo');
  });
}

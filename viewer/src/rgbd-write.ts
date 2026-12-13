import { BlobReader, BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { ImportError, MAX_ARCHIVE_SIZE, parseManifest } from './rgbd.ts';

export function encodeDepth(samples: Float32Array) {
  let min = Infinity;
  let max = 0;
  for (const z of samples) {
    if (z > 0 && Number.isFinite(z)) {
      min = Math.min(min, z);
      max = Math.max(max, z);
    }
  }
  const log2Min = max > 0 ? Math.log2(min) : 0;
  const log2Step = max > min ? (Math.log2(max) - log2Min) / 65_533 : 0;
  const depth = new Uint8Array(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const z = samples[i];
    let code = 0;
    if (z === Infinity) code = 65_535;
    else if (z > 0) code = log2Step ? 1 + Math.round((Math.log2(z) - log2Min) / log2Step) : 1;
    depth[i] = code & 255;
    depth[samples.length + i] = code >>> 8;
  }
  return { depth, log2Min, log2Step };
}

export interface RgbdExport {
  file: File;
  manifest: ReturnType<typeof parseManifest>;
  png: Blob;
  depth: Uint8Array<ArrayBuffer>;
}

export async function writeRgbd(original: File, png: Blob, samples: Float32Array,
  width: number, height: number, focal: number): Promise<RgbdExport> {
  if (samples.length !== width * height || !Number.isFinite(focal) || focal <= 0) {
    throw new ImportError('The depth model returned invalid data. Try a different photo.');
  }
  const { depth, log2Min, log2Step } = encodeDepth(samples);
  const metadata = {
    format: 'depth-pro-rgbd',
    version: 1,
    width,
    height,
    camera: { fx: focal, fy: focal, cx: (width - 1) / 2, cy: (height - 1) / 2, focal_length_source: 'estimated' },
    depth: { encoding: 'log16', log2_min: log2Min, log2_step: log2Step },
    source_filename: original.name,
    model: 'depthpro2-s',
  };
  const manifest = parseManifest(metadata);
  const zip = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  await zip.add('manifest.json', new TextReader(JSON.stringify(metadata)), { level: 0 });
  await zip.add('original', new BlobReader(original), { level: 0 });
  await zip.add('image.png', new BlobReader(png), { level: 0 });
  await zip.add('depth.bin', new Uint8ArrayReader(depth), { level: 1 });
  const name = original.name.replace(/\.[^.]+$/, '') || 'photo';
  const archive = await zip.close();
  if (archive.size > MAX_ARCHIVE_SIZE) {
    throw new ImportError('The RGB-D export exceeds 128 MiB. Choose a lower depth quality or a smaller source photo.');
  }
  const file = new File([archive], `${name}.rgbd`, { type: 'application/zip' });
  return { manifest, png, depth, file };
}

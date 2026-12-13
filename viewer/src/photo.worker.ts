import { configure } from '@zip.js/zip.js';
import wasmURI from '@zip.js/zip.js/dist/zip-module.wasm?url';
import { isRgbdArchive } from './archive-file.ts';
import type { ImportStatus } from './import.worker.ts';
import { PhotoModelError } from './model-cache.ts';
import type { PhotoQuality } from './photo-quality.ts';
import { ImportError, readOriginalPhoto } from './rgbd.ts';
import type { RgbdExport } from './rgbd-write.ts';

export interface PhotoRequest {
  file: File;
  quality: PhotoQuality;
}

export type PhotoResult = { converted: RgbdExport } | ImportStatus;

const worker = self as unknown as DedicatedWorkerGlobalScope;
configure({ wasmURI });

function report(message: string, fraction?: number) {
  worker.postMessage({ progress: { message, fraction } } satisfies PhotoResult);
}

worker.addEventListener('message', async ({ data }: MessageEvent<PhotoRequest>) => {
  try {
    let photo = data.file;
    if (isRgbdArchive(photo)) {
      report('Extracting original photo…');
      photo = await readOriginalPhoto(photo);
    }
    const { convertPhoto, releasePhotoSession } = await import('./photo-conversion.ts');
    const converted = await convertPhoto(photo, data.quality, report).finally(() =>
      releasePhotoSession().catch((error) => console.warn('Could not release the depth session.', error)),
    );
    worker.postMessage({ converted } satisfies PhotoResult, [converted.depth.buffer]);
  } catch (error) {
    if (!(error instanceof ImportError)) console.error('Photo conversion failed.', error);
    worker.postMessage({
      retryable: error instanceof PhotoModelError,
      error: error instanceof ImportError
        ? error.message
        : 'The photo could not be converted to RGB-D. Try a smaller photo or another browser.',
    } satisfies PhotoResult);
  }
});

import { ImportError } from './rgbd.ts';

export class PhotoModelError extends ImportError {}

export type ReportProgress = (message: string, fraction?: number) => void;

const modelUrl = 'https://huggingface.co/cansik/depthpro2-onnx/resolve/f51b2dad607af3fdd51a2df0a3995fe693a7659c/depthpro2-s-dynamic-fp16.onnx';
const modelSize = 97_129_287;
const cacheName = 'depth-pro-2-models';

async function downloadModel(report: ReportProgress) {
  const message = 'Downloading depth model…';
  report(message);
  try {
    const response = await fetch(modelUrl);
    if (response.status === 404 || response.headers.get('Content-Type')?.includes('text/html')) {
      throw new ImportError('The depth model file is unavailable on Hugging Face.');
    }
    if (response.status !== 200 || !response.body) throw new Error(`Model request returned ${response.status}`);
    let loaded = 0;
    let lastPercent = -1;
    const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        loaded += chunk.byteLength;
        if (loaded > modelSize) throw new Error('Unexpected depth model size.');
        const percent = Math.floor(100 * loaded / modelSize);
        if (percent !== lastPercent) {
          report(message, percent / 100);
          lastPercent = percent;
        }
        controller.enqueue(chunk);
      },
    }));
    const model = await new Response(stream).blob();
    if (model.size !== modelSize) throw new Error('Incomplete depth model download.');
    return model;
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new PhotoModelError('The depth model could not be downloaded from Hugging Face. Check the connection and try again.');
  }
}

export async function loadDepthModel(report: ReportProgress) {
  let cache: Cache | undefined;
  try {
    cache = await globalThis.caches?.open(cacheName);
    const cached = await cache?.match(modelUrl);
    if (cached) {
      report('Loading cached depth model…');
      const model = await cached.arrayBuffer();
      if (model.byteLength === modelSize) return new Uint8Array(model);
    }
  } catch (error) {
    console.warn('Could not read the depth model cache.', error);
  }

  const model = await downloadModel(report);
  if (cache) {
    report('Saving depth model to browser cache…');
    // Finish the cache write before inference can trigger worker or page teardown.
    await cache.put(modelUrl, new Response(model)).catch((error) => {
      console.warn('Could not cache the depth model.', error);
    });
  }
  return new Uint8Array(await model.arrayBuffer());
}

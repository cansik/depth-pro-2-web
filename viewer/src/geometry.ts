import { ImportError, type RgbdManifest } from './rgbd.ts';

const MAX_DEPTH_RATIO = 1.1;

function sampleAxis(length: number, count: number) {
  return Uint32Array.from({ length: count }, (_, index) => Math.floor((index + 0.5) * length / count));
}

export function makeGeometry(manifest: RgbdManifest, depth: Uint8Array, budget: number) {
  const { width, height, camera } = manifest;
  const pixels = width * height;
  const scale = Math.min(1, Math.sqrt(budget / pixels));
  const columns = Math.min(budget, Math.max(1, Math.floor(width * scale)));
  const rows = Math.min(Math.floor(budget / columns), Math.max(1, Math.floor(height * scale)));
  const xs = sampleAxis(width, columns);
  const ys = sampleAxis(height, rows);
  const count = xs.length * ys.length;
  const samples = new Float64Array(count);
  const finiteDepths: number[] = [];
  const { log2Min, log2Step } = manifest.depth;

  for (let row = 0; row < ys.length; row += 1) {
    for (let col = 0; col < xs.length; col += 1) {
      const pixel = ys[row] * width + xs[col];
      const code = depth[pixel] | (depth[pixels + pixel] << 8);
      if (code === 0 || code === 65_535) continue;
      const z = 2 ** (log2Min + (code - 1) * log2Step);
      samples[row * xs.length + col] = z;
      finiteDepths.push(z);
    }
  }
  if (!finiteDepths.length) {
    throw new ImportError('No finite depth samples were found in the view. Try another RGB-D photo.');
  }
  finiteDepths.sort((a, b) => a - b);
  const kept = Math.ceil(finiteDepths.length * 0.99);
  const maxDepth = finiteDepths[kept - 1];
  const medianDepth = finiteDepths[Math.floor((kept - 1) / 2)];
  const minDepth = finiteDepths[0];

  const positions = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const points = new Uint32Array(count);
  let pointCount = 0;
  for (let row = 0; row < ys.length; row += 1) {
    for (let col = 0; col < xs.length; col += 1) {
      const index = row * xs.length + col;
      const z = samples[index];
      if (z === 0 || z > maxDepth) {
        samples[index] = 0;
        continue;
      }
      const u = xs[col];
      const v = ys[row];
      // Convert the source camera's right/down/forward axes to Three.js right/up/backward.
      const x = Math.fround(((u - camera.cx) / camera.fx) * z);
      const y = Math.fround(((camera.cy - v) / camera.fy) * z);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(Math.fround(z))) {
        throw new ImportError('The camera or depth values produce coordinates outside the supported range. Re-export the photo.');
      }
      positions[index * 3] = x;
      positions[index * 3 + 1] = y;
      positions[index * 3 + 2] = -z;
      // The ImageBitmap is uploaded upright, so the first texture row is v = 0.
      uvs[index * 2] = (u + 0.5) / width;
      uvs[index * 2 + 1] = (v + 0.5) / height;
      points[pointCount] = index;
      pointCount += 1;
    }
  }

  const triangles = new Uint32Array((xs.length - 1) * (ys.length - 1) * 6);
  let triangleOffset = 0;
  function addTriangle(a: number, b: number, c: number) {
    const min = Math.min(samples[a], samples[b], samples[c]);
    const max = Math.max(samples[a], samples[b], samples[c]);
    if (min === 0 || max > MAX_DEPTH_RATIO * min) return;
    triangles[triangleOffset] = a;
    triangles[triangleOffset + 1] = b;
    triangles[triangleOffset + 2] = c;
    triangleOffset += 3;
  }
  for (let row = 0; row < ys.length - 1; row += 1) {
    for (let col = 0; col < xs.length - 1; col += 1) {
      const a = row * xs.length + col;
      const b = a + 1;
      const c = a + xs.length;
      const d = c + 1;
      addTriangle(a, c, b);
      addTriangle(b, c, d);
    }
  }
  return {
    xs, ys, positions, uvs, minDepth, medianDepth, maxDepth,
    points: points.subarray(0, pointCount), triangles: triangles.subarray(0, triangleOffset),
  };
}

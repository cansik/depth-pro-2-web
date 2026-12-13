import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { BlobReader, BlobWriter, TextReader, Uint8ArrayReader, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { encodeRgbPng } from '../src/rgb-png.ts';
import { isRgbdArchive } from '../src/archive-file.ts';
import { readOriginalPhoto, readRgbd } from '../src/rgbd.ts';
import { encodeDepth, writeRgbd } from '../src/rgbd-write.ts';

const manifest = {
  format: 'depth-pro-rgbd', version: 1, width: 1, height: 1,
  camera: { fx: 2, fy: 2, cx: 0, cy: 0 },
  depth: { encoding: 'log16', log2_min: 1, log2_step: 0 },
};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVwAAAABJRU5ErkJggg==', 'base64');

async function makeArchive(data = manifest, depth = Uint8Array.of(1, 0)) {
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await zip.add('manifest.json', new TextReader(JSON.stringify(data)), { level: 0 });
  await zip.add('image.png', new Uint8ArrayReader(png), { level: 0 });
  await zip.add('depth.bin', new Uint8ArrayReader(depth), { level: 1 });
  await zip.add('original', new TextReader('original photo'), { level: 0 });
  return zip.close();
}

test('loads a v1 archive with stored PNG and deflated byte planes', async () => {
  const { manifest: parsed, png: image, depth } = await readRgbd(await makeArchive());
  assert.equal(parsed.width, 1);
  assert.deepEqual(parsed.depth, { log2Min: 1, log2Step: 0 });
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.deepEqual(depth, Uint8Array.of(1, 0));
});

test('recognizes archive aliases from Files and recovers the original for reprocessing', async () => {
  const archive = await makeArchive();
  for (const name of ['scene.rgbd', 'scene.RGB', 'scene.ZIP']) {
    const file = new File([archive], name);
    assert.ok(isRgbdArchive(file));
    assert.equal((await readRgbd(file)).manifest.width, 1);
    const original = await readOriginalPhoto(file);
    assert.equal(original.name, 'scene');
    assert.equal(await original.text(), 'original photo');
  }
  assert.ok(isRgbdArchive(new File([archive], 'scene', { type: 'application/zip' })));
  assert.equal(isRgbdArchive(new File([], 'photo.heic')), false);
});

test('rejects an unreadable archive, unknown version, and mismatched depth or PNG', async () => {
  await assert.rejects(readRgbd(new Blob(['broken ZIP'])), /archive is unreadable/);
  await assert.rejects(readRgbd(await makeArchive({ ...manifest, version: 2 })), /version 1/);
  await assert.rejects(readRgbd(await makeArchive(manifest, Uint8Array.of(1))), /depth payload/);
  await assert.rejects(
    readRgbd(await makeArchive({ ...manifest, width: 2 }, Uint8Array.of(1, 1, 0, 0))),
    /PNG dimensions/,
  );
});

test('encodes log16 depth endpoints and reserved values in separate byte planes', () => {
  const samples = Float32Array.of(1, 2, 4, NaN, 0, -1, Infinity);
  const { depth, log2Min, log2Step } = encodeDepth(samples);
  const codes = Array.from(samples, (_, i) => depth[i] | (depth[samples.length + i] << 8));
  assert.deepEqual(codes, [1, 32_768, 65_534, 0, 0, 0, 65_535]);
  assert.equal(log2Min, 0);
  assert.equal(log2Step, 2 / 65_533);
  assert.deepEqual(encodeDepth(Float32Array.of(2, 2)), {
    depth: Uint8Array.of(1, 1, 0, 0), log2Min: 1, log2Step: 0,
  });
});

test('writes a downloadable archive containing the original bytes and aligned inputs', async () => {
  const original = new File(['original photo'], 'photo.JPG');
  const { file } = await writeRgbd(original, new Blob([png]), Float32Array.of(2), 1, 1, 2);
  assert.equal(file.name, 'photo.rgbd');
  const decoded = await readRgbd(file);
  assert.deepEqual(decoded.manifest.camera, { fx: 2, fy: 2, cx: 0, cy: 0, focalLengthSource: 'estimated' });
  assert.deepEqual(Buffer.from(await decoded.png.arrayBuffer()), png);
  assert.deepEqual(decoded.depth, Uint8Array.of(1, 0));
  const extracted = await readOriginalPhoto(file);
  assert.equal(extracted.name, original.name);
  assert.equal(await extracted.text(), await original.text());
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    for (const entry of await zip.getEntries()) {
      if (entry.filename === 'original' && !entry.directory) {
        const stored = await entry.getData(new BlobWriter());
        assert.equal(await stored.text(), await original.text());
        return;
      }
    }
    assert.fail('Missing original photo');
  } finally {
    await zip.close();
  }
});

test('encodes the model input as an 8-bit RGB PNG without an alpha channel', async () => {
  const pixels = Uint8ClampedArray.of(10, 20, 30, 255, 9, 25, 40, 255);
  const image = await encodeRgbPng(2, 1, pixels);
  const data = Buffer.from(await image.arrayBuffer());
  assert.equal(data[24], 8);
  assert.equal(data[25], 2);
  assert.equal(data.toString('ascii', 37, 41), 'IDAT');
  const compressed = data.subarray(41, 41 + data.readUInt32BE(33));
  assert.deepEqual(inflateSync(compressed), Buffer.of(1, 10, 20, 30, 255, 5, 10));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitPhoto } from '../src/photo-quality.ts';

test('photo quality changes the long-edge and total-pixel limits without upscaling', () => {
  assert.deepEqual(fitPhoto(4000, 3000, 'fast'), { width: 768, height: 576 });
  assert.deepEqual(fitPhoto(4000, 3000, 'normal'), { width: 1152, height: 864 });
  assert.deepEqual(fitPhoto(3000, 4000, 'quality'), { width: 1152, height: 1536 });
  assert.deepEqual(fitPhoto(280, 420, 'quality'), { width: 280, height: 420 });
  const { width, height } = fitPhoto(4000, 4000, 'quality');
  assert.equal(width, height);
  assert.ok(width > 1152 && width * height <= 1_800_000);
});

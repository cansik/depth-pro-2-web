import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adjustedDepth, DEFAULT_ADJUSTMENTS, perspectiveDistance, perspectiveHeight } from '../src/adjustments.ts';

test('depth strength keeps the nearest surface fixed and scales the relief behind it', () => {
  const nearest = 4;
  const depth = 18;
  assert.equal(adjustedDepth(depth, nearest, 0), nearest);
  assert.equal(adjustedDepth(depth, nearest, DEFAULT_ADJUSTMENTS.depthStrength), depth);
  assert.equal(adjustedDepth(depth, nearest, 2) - nearest, 2 * (depth - nearest));
  assert.equal(adjustedDepth(nearest, nearest, 2), nearest);
});

test('projection changes match the vertical span at the orbit target', () => {
  for (const fov of [12, 45, 90, 140]) {
    const distance = 38.5;
    const span = perspectiveHeight(distance, fov);
    assert.ok(Math.abs(perspectiveDistance(span, fov) - distance) < 1e-12);
    assert.ok(Math.abs(perspectiveDistance(span / 2, fov) - distance / 2) < 1e-12);
  }
});

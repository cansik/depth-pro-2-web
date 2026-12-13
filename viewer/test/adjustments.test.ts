import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adjustedDepth, DEFAULT_ADJUSTMENTS, depthAt, depthFraction, introDollyOffset, perspectiveDistance, perspectiveHeight } from '../src/adjustments.ts';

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

test('the intro dolly moves forward to the source camera and stops there', () => {
  const offset = (ms: number) => introDollyOffset(2, 3, ms);
  assert.ok(offset(0) > 0);
  for (let ms = 20; ms <= 700; ms += 20) {
    assert.ok(offset(ms) < offset(ms - 20));
  }
  assert.equal(offset(700), 0);
  assert.equal(offset(1000), 0);
});

test('the intro scales with scene depth and limits movement near the camera', () => {
  assert.equal(introDollyOffset(20, 30, 0), 10 * introDollyOffset(2, 3, 0));
  assert.equal(introDollyOffset(1, 100, 0), 0.2);
});

test('depth handles cover the source range and retain precision in the foreground', () => {
  const min = 0.37, max = 3700;
  assert.equal(depthAt(0, min, max), Math.fround(min));
  assert.equal(depthAt(1, min, max), Math.fround(max));
  assert.equal(depthAt(0.5, min, max), 37);
  for (let step = 0; step <= 1000; step++) {
    const meters = depthAt(step / 1000, min, max);
    assert.equal(Math.round(depthFraction(meters, min, max) * 1000), step);
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeGeometry } from '../src/geometry.ts';

function bytePlanes(codes: number[]) {
  return Uint8Array.from([...codes.map((code) => code & 255), ...codes.map((code) => code >> 8)]);
}

test('projects pixel centers and builds triangles on each side of a depth step', () => {
  const width = 6;
  const height = 3;
  const geometry = makeGeometry({
    width, height,
    camera: { fx: 2, fy: 2, cx: 2.5, cy: 1 },
    depth: { log2Min: 1, log2Step: 0.001 },
  }, bytePlanes([
    1, 1, 1, 1001, 1001, 1001,
    1, 0, 1, 1001, 1001, 1001,
    1, 1, 1, 1001, 1001, 65535,
  ]), 18);

  assert.deepEqual([...geometry.positions.slice(0, 3)], [-2.5, 1, -2]);
  assert.deepEqual([...geometry.uvs.slice(0, 2)], [Math.fround(0.5 / 6), Math.fround(0.5 / 3)]);
  assert.equal(geometry.points.length, 16);
  assert.ok(geometry.triangles.length > 0);
  const indices = [...geometry.triangles];
  for (let i = 0; i < indices.length; i += 3) {
    const vertices = indices.slice(i, i + 3);
    assert.ok(!vertices.includes(7) && !vertices.includes(17));
    assert.equal(new Set(vertices.map((index) => geometry.positions[index * 3 + 2])).size, 1);
  }
  assert.ok(indices.some((index) => index % width < 3));
  assert.ok(indices.some((index) => index % width >= 3));
});

test('keeps finite points in a sparse scene with no triangles', () => {
  const geometry = makeGeometry({
    width: 2, height: 2,
    camera: { fx: 1, fy: 1, cx: 0.5, cy: 0.5 },
    depth: { log2Min: 0, log2Step: 0 },
  }, bytePlanes([0, 1, 65535, 0]), 4);
  assert.deepEqual([...geometry.points], [1]);
  assert.equal(geometry.triangles.length, 0);
});

test('uses a grid close to the sample budget without an integer stride jump', () => {
  const { xs, ys, points, triangles } = makeGeometry({
    width: 4, height: 4,
    camera: { fx: 2, fy: 2, cx: 1.5, cy: 1.5 },
    depth: { log2Min: 0, log2Step: 0 },
  }, bytePlanes(Array(16).fill(1)), 9);
  assert.deepEqual([...xs], [0, 2, 3]);
  assert.deepEqual([...ys], [0, 2, 3]);
  assert.equal(points.length, 9);
  assert.equal(triangles.length, 24);
});

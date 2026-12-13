import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PerspectiveCamera } from 'three';
import { markPosition, pickCloud, pickMesh, transformSurface } from '../src/surface-picking.ts';

const camera = new PerspectiveCamera(90, 1, 0.1, 100);
camera.updateMatrixWorld();
const view = { camera, x: 50, y: 50, width: 100, height: 100 };

test('a point pick favors the front sample when two points project to the same pixel', () => {
  const positions = Float32Array.of(0, 0, -4, 0, 0, -2);
  const points = Uint32Array.of(0, 1);
  const hit = pickCloud(positions, points, view, 6);
  assert.deepEqual(hit, { indices: [1], weights: [1] });
  assert.equal(pickCloud(positions, points, { ...view, x: 60 }, 6), null);
});

test('a mesh hit maps from the adjusted triangle back to source depth', () => {
  const positions = Float32Array.of(-1, -1, -2, 2, -2, -4, 0, 2, -4);
  const points = Uint32Array.of(0, 1, 2);
  const displayed = transformSurface(positions, points, 2, 0);
  const hit = pickMesh(displayed, points, view);
  assert.ok(hit);
  assert.ok(Math.abs(markPosition(displayed, hit).z + 2) < 1e-6);
  assert.ok(markPosition(positions, hit).z < -3);
  assert.equal(pickMesh(displayed, points, { ...view, x: 2, y: 2 }), null);
});

test('point picking skips hidden samples and includes both source depth limits', () => {
  const source = Float32Array.of(0, 0, -2, 0, 0, -4, 0, 0, -8);
  const points = Uint32Array.of(0, 1, 2);
  const flat = transformSurface(source, points, 2, 0);
  const pick = (near: number, far: number) => pickCloud(flat, points, { ...view, slice: { source, near, far } }, 6);
  assert.deepEqual(pick(4, 7)?.indices, [1]);
  assert.deepEqual(pick(5, 8)?.indices, [2]);
  assert.equal(pick(5, 7), null);
});

test('mesh clipping uses interpolated original depth and allows picks behind a clipped face', () => {
  const source = Float32Array.of(-1, -1, -2, 2, -2, -4, 0, 2, -4, -3, -3, -6, 3, -3, -6, 0, 3, -6);
  const triangles = Uint32Array.of(0, 1, 2, 3, 4, 5);
  const flat = transformSurface(source, triangles, 2, 0);
  const pick = (near: number, far: number) => pickMesh(flat, triangles, { ...view, slice: { source, near, far } });
  assert.deepEqual(pick(3.4, 3.6)?.indices, [0, 1, 2]);
  assert.deepEqual(pick(5, 7)?.indices, [3, 4, 5]);
  assert.equal(pick(2, 3), null);
});

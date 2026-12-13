import { OrthographicCamera, PerspectiveCamera, Raycaster, Triangle, Vector2, Vector3 } from 'three';
import { adjustedDepth, type DepthSlice } from './adjustments.ts';

export type ViewCamera = PerspectiveCamera | OrthographicCamera;
export type SurfaceHit = { indices: number[]; weights: number[] };
interface CanvasPick {
  x: number;
  y: number;
  width: number;
  height: number;
  camera: ViewCamera;
  slice?: DepthSlice & { source: Float32Array };
}

export function transformSurface(positions: Float32Array, points: Uint32Array,
  nearest: number, strength: number) {
  if (strength === 1) return positions;
  const displayed = new Float32Array(positions.length);
  for (const index of points) {
    const offset = index * 3;
    const depth = -positions[offset + 2];
    const adjusted = adjustedDepth(depth, nearest, strength);
    displayed[offset] = positions[offset] * adjusted / depth;
    displayed[offset + 1] = positions[offset + 1] * adjusted / depth;
    displayed[offset + 2] = -adjusted;
  }
  return displayed;
}

export function markPosition(positions: Float32Array, hit: SurfaceHit) {
  const result = new Vector3();
  const vertex = new Vector3();
  for (let i = 0; i < hit.indices.length; i += 1) {
    result.addScaledVector(vertex.fromArray(positions, hit.indices[i] * 3), hit.weights[i]);
  }
  return result;
}

export function pickCloud(positions: Float32Array, points: Uint32Array, view: CanvasPick, radius: number) {
  const { camera, width, height, x, y } = view;
  const projected = new Vector3();
  let closest = radius * radius;
  let depth = Infinity;
  let chosen: number | undefined;
  for (const index of points) {
    if (view.slice) {
      const sourceDepth = -view.slice.source[index * 3 + 2];
      if (sourceDepth < view.slice.near || sourceDepth > view.slice.far) continue;
    }
    projected.fromArray(positions, index * 3).project(camera);
    if (projected.z < -1 || projected.z > 1) continue;
    const dx = (projected.x + 1) * width / 2 - x;
    const dy = (1 - projected.y) * height / 2 - y;
    const distance = dx * dx + dy * dy;
    if (distance < closest || (distance === closest && projected.z < depth)) {
      closest = distance;
      depth = projected.z;
      chosen = index;
    }
  }
  return chosen === undefined ? null : { indices: [chosen], weights: [1] };
}

export function pickMesh(positions: Float32Array, triangles: Uint32Array, view: CanvasPick): SurfaceHit | null {
  const { camera, width, height, x, y } = view;
  const picker = new Raycaster();
  picker.setFromCamera(new Vector2(x * 2 / width - 1, 1 - y * 2 / height), camera);
  const ray = picker.ray;
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  const point = new Vector3(), weights = new Vector3(), cameraPoint = new Vector3();
  let distance = Infinity;
  let hit: SurfaceHit | null = null;
  for (let i = 0; i < triangles.length; i += 3) {
    a.fromArray(positions, triangles[i] * 3);
    b.fromArray(positions, triangles[i + 1] * 3);
    c.fromArray(positions, triangles[i + 2] * 3);
    if (!ray.intersectTriangle(a, b, c, false, point)) continue;
    const depth = -cameraPoint.copy(point).applyMatrix4(camera.matrixWorldInverse).z;
    if (depth < camera.near || depth > camera.far) continue;
    const candidate = point.distanceToSquared(ray.origin);
    if (candidate >= distance || !Triangle.getBarycoord(point, a, b, c, weights)) continue;
    const indices = triangles.subarray(i, i + 3);
    if (view.slice) {
      // Match the shader's interpolated source depth, even on a flattened mesh.
      const sourceDepth = -(weights.x * view.slice.source[indices[0] * 3 + 2]
        + weights.y * view.slice.source[indices[1] * 3 + 2] + weights.z * view.slice.source[indices[2] * 3 + 2]);
      if (sourceDepth < view.slice.near || sourceDepth > view.slice.far) continue;
    }
    distance = candidate;
    hit = { indices: Array.from(indices), weights: weights.toArray() };
  }
  return hit;
}

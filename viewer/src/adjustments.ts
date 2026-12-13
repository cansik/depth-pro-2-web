export type Projection = 'perspective' | 'orthographic';
export type Colormap = 'viridis' | 'turbo' | 'grayscale';

export interface Adjustments {
  pointSize: number | null;
  projection: Projection;
  fov: number | null;
  color: 'rgb' | 'depth';
  colormap: Colormap;
  depthStrength: number;
}

export const DEFAULT_ADJUSTMENTS: Readonly<Adjustments> = {
  pointSize: null,
  projection: 'perspective',
  fov: null,
  color: 'rgb',
  colormap: 'viridis',
  depthStrength: 1,
};

export function adjustedDepth(depth: number, nearest: number, strength: number) {
  if (strength === 1) return depth;
  return nearest + strength * (depth - nearest);
}

export function perspectiveHeight(distance: number, fov: number) {
  return 2 * distance * Math.tan(fov * Math.PI / 360);
}

export function perspectiveDistance(height: number, fov: number) {
  return height / perspectiveHeight(1, fov);
}

export function introDollyOffset(nearest: number, median: number, elapsedMs: number) {
  // Move along the optical axis, limiting the shift of close foreground points.
  const distance = Math.min(median * 0.12, nearest * 0.2);
  const t = Math.min(1, Math.max(0, elapsedMs / 700));
  // Ease out of rest and settle gently at the original camera position.
  return distance * (1 - t) ** 3 * (1 + 3 * t);
}

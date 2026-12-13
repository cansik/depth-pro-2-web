export const PHOTO_QUALITY = {
  fast: { maxEdge: 768, maxPixels: 450_000 },
  normal: { maxEdge: 1152, maxPixels: 1_000_000 },
  quality: { maxEdge: 1536, maxPixels: 1_800_000 },
};

export type PhotoQuality = keyof typeof PHOTO_QUALITY;

export function fitPhoto(width: number, height: number, quality: PhotoQuality) {
  const { maxEdge, maxPixels } = PHOTO_QUALITY[quality];
  const scale = Math.min(1, maxEdge / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
  const scaledWidth = Math.max(1, Math.round(width * scale));
  const scaledHeight = Math.max(1, Math.round(height * scale));
  if (scaledWidth * scaledHeight <= maxPixels) return { width: scaledWidth, height: scaledHeight };
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}

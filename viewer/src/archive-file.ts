export const archiveExtension = /\.(?:rgbd|rgb|zip)$/i;

export function isRgbdArchive(file: File) {
  return archiveExtension.test(file.name)
    || file.type === 'application/zip' || file.type === 'application/x-zip-compressed';
}

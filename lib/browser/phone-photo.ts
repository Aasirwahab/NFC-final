import { readQrFromPhoto } from './qr-photo';
import { shrinkToJpeg } from './image';
export async function phonePhoto(file: File) {
  const qr = await readQrFromPhoto(file).catch(() => ({ kind: 'unknown' as const }));
  const blob = await shrinkToJpeg(file, 1400).catch(() => file);
  return { qr, blob };
}

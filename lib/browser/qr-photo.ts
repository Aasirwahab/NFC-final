import type { QrResult } from '@/lib/capture/qr';

/**
 * Look for a QR code in a photo before it is uploaded. Works in iPhone Safari (no
 * BarcodeDetector). The decoder is loaded only when a photo is taken. Browser only; never
 * throws: no code, or any failure, is just null.
 */

const WIDE = 1400;
const CLOSE = 2200;

/** Draw `source` (optionally just its centre) so the longest side is `side`, and return the pixels. */
function pixels(source: HTMLImageElement, side: number, centre: boolean) {
  const sw = centre ? source.naturalWidth / 2 : source.naturalWidth;
  const sh = centre ? source.naturalHeight / 2 : source.naturalHeight;
  const sx = centre ? sw / 2 : 0;
  const sy = centre ? sh / 2 : 0;
  const scale = Math.min(1, side / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const data = context.getImageData(0, 0, canvas.width, canvas.height);
  // Hand the canvas's memory back at once: iOS Safari caps the total, and a big one lingers.
  canvas.width = canvas.height = 0;
  return data;
}

export async function readQrFromPhoto(file: File): Promise<QrResult> {
  const url = URL.createObjectURL(file);
  try {
    const { decodeQr, classifyQr } = await import('@/lib/capture/qr');
    const image = new Image();
    image.decoding = 'async';
    image.src = url;
    await image.decode();
    for (const [side, centre] of [
      [WIDE, false],
      [CLOSE, true],
    ] as const) {
      const data = pixels(image, side, centre);
      const text = data ? decodeQr(data) : null;
      if (text) return classifyQr(text);
    }
  } catch {
    // A photo that cannot be scanned is simply scanned by the card reader instead.
  } finally {
    URL.revokeObjectURL(url);
  }
  return { kind: 'unknown' };
}

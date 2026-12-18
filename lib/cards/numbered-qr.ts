import QRCode from 'qrcode';

/** Preserve the four-module border. Use vector shapes so the badge survives
 * printing even when the browser disables CSS backgrounds. */
export async function numberedQr(url: string, number: string) {
  if (!/^[A-Z]?\d{2,4}$/.test(number)) throw new Error('Invalid printed number');
  const svg = await QRCode.toString(url, {
    type: 'svg',
    margin: 4,
    errorCorrectionLevel: 'H',
    color: { dark: '#000000', light: '#ffffff' },
  });
  const extent = Number(svg.match(/viewBox="0 0 (\d+) /)?.[1]);
  if (!extent || extent < 41) throw new Error('Unexpected label size');
  const size = number.length > 3 ? 15 / number.length : 5.68;
  const badge = `<g transform="translate(${extent / 2} ${extent / 2})" shape-rendering="geometricPrecision"><rect x="-6.5" y="-3.5" width="13" height="7" fill="#fff"/><rect x="-6" y="-3" width="12" height="6" rx="1" fill="#000"/><text x="0" y="${size * 0.35}" fill="#fff" font-family="Helvetica,Arial,sans-serif" font-size="${size}" font-weight="700" text-anchor="middle">${number}</text></g>`;
  return svg.replace('</svg>', badge + '</svg>');
}

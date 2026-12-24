import type { Offer } from '@/lib/landing/offer';
const escape = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export function offerEmail(offer: Offer, rep: string) {
  const { headline, price, steps, example } = offer;
  return {
    subject: 'Your requested details',
    text: [
      headline,
      price,
      ...steps.map((step, i) => `${i + 1}. ${step}`),
      example && `Try the example: ${example}`,
      rep,
    ]
      .filter(Boolean)
      .join('\n\n'),
    html: `<h1>${escape(headline)}</h1>${price ? `<p>${escape(price)}</p>` : ''}${steps.length ? `<ol>${steps.map((step) => `<li>${escape(step)}</li>`).join('')}</ol>` : ''}${example ? `<p><a href="${escape(example)}">Try the example</a></p>` : ''}<p>${escape(rep)}</p>`,
  };
}

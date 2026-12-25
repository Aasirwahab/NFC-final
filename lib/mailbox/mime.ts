import type { MailMessage } from './types';

/** One RFC 5322 message with a plain and an HTML part. PURE. */

/** Header text on one line: a name or subject can never start a second header. */
const oneLine = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

/** RFC 2047, in pieces of whole characters that fit a line. */
function encodedWords(value: string): string {
  const clean = oneLine(value);
  if (/^[\x20-\x7e]*$/.test(clean) && !clean.includes('=?')) return clean;
  const chunks: string[] = [];
  let chunk = '';
  for (const char of clean) {
    if (Buffer.byteLength(chunk + char) > 42) {
      chunks.push(chunk);
      chunk = '';
    }
    chunk += char;
  }
  chunks.push(chunk);
  return chunks.map((c) => `=?UTF-8?B?${Buffer.from(c).toString('base64')}?=`).join('\r\n ');
}

function displayName(name: string): string {
  const clean = oneLine(name);
  if (!clean) return '';
  const encoded = encodedWords(clean);
  return encoded === clean ? `"${clean.replace(/(["\\])/g, '\\$1')}" ` : `${encoded} `;
}

/** An address goes into a header as it is, so anything but a plain one is refused. */
function address(value: string): string {
  if (!/^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+$/.test(value))
    throw new Error('not a plain email address');
  return value;
}

const part = (type: string, text: string) =>
  [
    `Content-Type: ${type}; charset=utf-8`,
    'Content-Transfer-Encoding: base64',
    '',
    (
      Buffer.from(text.replace(/\r?\n/g, '\r\n'))
        .toString('base64')
        .match(/.{1,76}/g) ?? []
    ).join('\r\n'),
  ].join('\r\n');

export function buildMime(message: MailMessage, date: Date): string {
  const boundary = `insignar-${oneLine(message.messageId).replace(/[^\w-]/g, '')}`.slice(0, 60);
  const headers = [
    `From: ${displayName(message.from.name)}<${address(message.from.address)}>`,
    `To: <${address(message.to)}>`,
    `Subject: ${encodedWords(message.subject)}`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${oneLine(message.messageId)}`,
    ...(message.inReplyTo
      ? [`In-Reply-To: ${oneLine(message.inReplyTo)}`, `References: ${oneLine(message.inReplyTo)}`]
      : []),
    ...Object.entries(message.headers).map(([name, value]) => `${name}: ${oneLine(value)}`),
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  return [
    ...headers,
    '',
    `--${boundary}`,
    part('text/plain', message.text),
    `--${boundary}`,
    part('text/html', message.html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

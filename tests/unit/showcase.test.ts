import { describe, expect, it } from 'vitest';
import {
  checkShowcaseFile,
  cleanTitle,
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
  ownShowcasePath,
  parseShowcaseUrl,
  pdfDownloadUrl,
} from '@/lib/profile/showcase';
import { linkBodySchema, patchBodySchema, quoteBodySchema } from '@/lib/profile/showcase-schemas';

const bytes = (head: number[], length = 64) => {
  const out = new Uint8Array(length);
  out.set(head);
  return out;
};
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37];

describe('checkShowcaseFile', () => {
  it.each(['JavaScript', 'JS', 'OpenAction', 'Launch'])('rejects PDFs with /%s names', (name) => {
    const bytes = new TextEncoder().encode(`%PDF-1.7\n<< /${name} null >>\n%%EOF`);
    expect(checkShowcaseFile(bytes)).toEqual({ ok: false, error: 'unsupported_file' });
  });

  const pdf = (text: string) => new TextEncoder().encode(text);

  it('accepts a clean PDF whose stream bytes happen to contain /JS', () => {
    const body = '\x00\x01/JS /OpenAction /Launch \xff\xfe';
    const file = pdf(
      `%PDF-1.7\n1 0 obj\n<< /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj\n%%EOF`,
    );
    expect(checkShowcaseFile(file)).toMatchObject({ ok: true, file: { ext: 'pdf' } });
  });

  it('rejects hex-escaped action names', () => {
    expect(checkShowcaseFile(pdf('%PDF-1.7\n<< /S /#4Aava#53cript >>\n%%EOF'))).toEqual({
      ok: false,
      error: 'unsupported_file',
    });
  });

  it.each(['AA', 'EmbeddedFile', 'SubmitForm', 'GoToR', 'Encrypt'])('rejects /%s', (name) => {
    expect(checkShowcaseFile(pdf(`%PDF-1.7\n<< /${name} 1 0 R >>\n%%EOF`))).toEqual({
      ok: false,
      error: 'unsupported_file',
    });
  });

  it('does not reject names that merely start with an action name', () => {
    expect(checkShowcaseFile(pdf('%PDF-1.7\n<< /JSON 1 /AAPL 2 /ObjStm >>\n%%EOF'))).toMatchObject({
      ok: true,
    });
  });

  it('builds a download URL for stored PDFs', () => {
    expect(pdfDownloadUrl('https://s.example/showcase/u/a.pdf')).toBe(
      'https://s.example/showcase/u/a.pdf?download=document.pdf',
    );
  });

  it('accepts JPEG, PNG, WebP and PDF by their first bytes', () => {
    expect(checkShowcaseFile(bytes(JPEG))).toMatchObject({ ok: true, file: { ext: 'jpg' } });
    expect(checkShowcaseFile(bytes(PNG))).toMatchObject({ ok: true, file: { ext: 'png' } });
    expect(checkShowcaseFile(bytes(WEBP))).toMatchObject({ ok: true, file: { ext: 'webp' } });
    expect(checkShowcaseFile(bytes(PDF))).toMatchObject({
      ok: true,
      file: { kind: 'document', contentType: 'application/pdf' },
    });
  });

  it('refuses everything else, including HTML, SVG, GIF and executables', () => {
    for (const text of [
      '<html><script>alert(1)</script>',
      '<svg xmlns="x"></svg>',
      'GIF89a......',
      'MZ\u0090\u0000',
    ]) {
      const data = new TextEncoder().encode(text.padEnd(32, ' '));
      expect(checkShowcaseFile(data)).toEqual({ ok: false, error: 'unsupported_file' });
    }
  });

  it('refuses empty input and RIFF that is not WebP', () => {
    expect(checkShowcaseFile(new Uint8Array())).toEqual({ ok: false, error: 'empty' });
    const wav = bytes([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
    expect(checkShowcaseFile(wav)).toEqual({ ok: false, error: 'unsupported_file' });
  });

  it('caps photos and PDFs under the 4.5 MB Vercel body limit', () => {
    expect(Math.max(MAX_IMAGE_BYTES, MAX_PDF_BYTES)).toBeLessThan(4_500_000);
    expect(checkShowcaseFile(bytes(JPEG, MAX_IMAGE_BYTES))).toMatchObject({ ok: true });
    expect(checkShowcaseFile(bytes(JPEG, MAX_IMAGE_BYTES + 1))).toEqual({
      ok: false,
      error: 'too_large',
    });
    expect(checkShowcaseFile(bytes(PDF, MAX_PDF_BYTES))).toMatchObject({ ok: true });
    expect(checkShowcaseFile(bytes(PDF, MAX_PDF_BYTES + 1))).toEqual({
      ok: false,
      error: 'too_large',
    });
  });
});

describe('parseShowcaseUrl', () => {
  it('accepts https for video and https/http for link', () => {
    expect(parseShowcaseUrl('https://youtu.be/abc', 'video')).toBe('https://youtu.be/abc');
    expect(parseShowcaseUrl('https://cdn.example.com/a.mp4', 'video')).toContain('a.mp4');
    expect(parseShowcaseUrl('http://example.com/x', 'link')).toBe('http://example.com/x');
  });

  it('refuses plain http for video, and non-web schemes everywhere', () => {
    expect(parseShowcaseUrl('http://example.com/v', 'video')).toBeNull();
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,<b>x</b>',
      'file:///etc/passwd',
      'ftp://example.com/x',
      '//example.com',
      'not a url',
      '',
      'https://user:pw@example.com/',
      'https://localhost/',
      42,
      null,
    ]) {
      expect(parseShowcaseUrl(bad, 'link')).toBeNull();
    }
  });

  it('refuses an address longer than 2048 characters', () => {
    expect(parseShowcaseUrl(`https://example.com/${'a'.repeat(2040)}`)).toBeNull();
  });
});

describe('ownShowcasePath', () => {
  const prefix = 'https://x.supabase.co/storage/v1/object/public/showcase/';
  it('only returns paths inside the rep folder', () => {
    expect(ownShowcasePath(`${prefix}u1/a.pdf`, prefix, 'u1')).toBe('u1/a.pdf');
    expect(ownShowcasePath(`${prefix}u2/a.pdf`, prefix, 'u1')).toBeNull();
    expect(ownShowcasePath(`${prefix}u1/../u2/a.pdf`, prefix, 'u1')).toBeNull();
    expect(ownShowcasePath('https://evil.example/u1/a.pdf', prefix, 'u1')).toBeNull();
  });
});

describe('schemas', () => {
  it('link body needs a title and a kind', () => {
    expect(
      linkBodySchema.safeParse({ kind: 'video', url: 'https://a.co', title: 'Demo' }).success,
    ).toBe(true);
    expect(
      linkBodySchema.safeParse({ kind: 'photo', url: 'https://a.co', title: 'x' }).success,
    ).toBe(false);
    expect(
      linkBodySchema.safeParse({ kind: 'link', url: 'https://a.co', title: '  ' }).success,
    ).toBe(false);
    expect(
      linkBodySchema.safeParse({
        kind: 'link',
        url: 'https://a.co',
        title: 'x',
        takeaway: 'y'.repeat(161),
      }).success,
    ).toBe(false);
  });

  it('blank takeaway becomes null', () => {
    const parsed = linkBodySchema.parse({
      kind: 'link',
      url: 'https://a.co',
      title: 'x',
      takeaway: '  ',
    });
    expect(parsed.takeaway).toBeNull();
  });

  it('patch needs at least one change; quote is capped at 400', () => {
    expect(patchBodySchema.safeParse({}).success).toBe(false);
    expect(patchBodySchema.safeParse({ move: 'up' }).success).toBe(true);
    expect(patchBodySchema.safeParse({ move: 'sideways' }).success).toBe(false);
    expect(quoteBodySchema.safeParse({ quote: 'x'.repeat(401) }).success).toBe(false);
    expect(
      quoteBodySchema.safeParse({ quote: 'Great', name: 'A', role: '', company: '' }).success,
    ).toBe(true);
  });

  it('cleanTitle trims and bounds', () => {
    expect(cleanTitle('  a   b ')).toBe('a b');
    expect(cleanTitle(null)).toBeNull();
    expect(cleanTitle('x'.repeat(300))).toHaveLength(120);
  });
});

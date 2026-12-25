import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import { classifyQr, decodeQr } from '@/lib/capture/qr';
import { reconcileCard, type FormValues } from '@/lib/capture/reconcile';
import { NO_CARD } from '@/lib/capture/card-fields';

const li = (url: string) => ({ kind: 'linkedin', url });

describe('classifyQr: LinkedIn', () => {
  it.each([
    ['https://www.linkedin.com/in/tom-hughes', 'https://www.linkedin.com/in/tom-hughes'],
    ['https://uk.linkedin.com/in/tom-hughes/', 'https://www.linkedin.com/in/tom-hughes'],
    ['https://www.linkedin.com/in/tom-hughes/de', 'https://www.linkedin.com/in/tom-hughes'],
    [
      'https://linkedin.com/in/tom-hughes?utm_source=share&trk=qr',
      'https://www.linkedin.com/in/tom-hughes',
    ],
    [
      'http://www.linkedin.com/in/jos%C3%A9-garc%C3%ADa-12',
      'https://www.linkedin.com/in/jos%C3%A9-garc%C3%ADa-12',
    ],
    [
      'https://www.linkedin.com/in/josé-garcía',
      'https://www.linkedin.com/in/jos%C3%A9-garc%C3%ADa',
    ],
  ])('%s', (raw, url) => {
    expect(classifyQr(raw)).toEqual(li(url));
  });

  it('rejects company pages and other LinkedIn paths', () => {
    expect(classifyQr('https://www.linkedin.com/company/acme')).toEqual({ kind: 'unknown' });
    expect(classifyQr('https://www.linkedin.com/feed/')).toEqual({ kind: 'unknown' });
  });

  it('keeps lnkd.in as a plain link and never resolves it', () => {
    expect(classifyQr('https://lnkd.in/eAbc123')).toEqual({
      kind: 'link',
      url: 'https://lnkd.in/eAbc123',
    });
  });
});

describe('classifyQr: contacts', () => {
  it('reads a vCard 3', () => {
    const r = classifyQr(
      [
        'BEGIN:VCARD',
        'VERSION:3.0',
        'N:Hughes;Tom;;;',
        'FN:Tom Hughes',
        'ORG:Hughes Legal;',
        'TITLE:Partner',
        'TEL;TYPE=CELL:+44 7700 900123',
        'EMAIL;TYPE=INTERNET:Tom@Hughes.co.uk',
        'URL:https://www.hugheslegal.co.uk/',
        'END:VCARD',
      ].join('\r\n'),
    );
    expect(r).toEqual({
      kind: 'vcard',
      linkedin: null,
      card: {
        name: 'Tom Hughes',
        name_latin: null,
        title: 'Partner',
        company: 'Hughes Legal',
        email: 'tom@hughes.co.uk',
        phone: '+44 7700 900123',
        website: 'www.hugheslegal.co.uk',
      },
    });
  });

  it('reads a vCard 4 with a LinkedIn URL, folded lines and no FN', () => {
    const r = classifyQr(
      'BEGIN:VCARD\nVERSION:4.0\nN:Hughes;Tom\nEMAIL:tom@hughes.co.uk\nTEL;VALUE=uri:tel:+447700900123\nURL:https://www.linkedin.com/in/tom-\n hughes\nEND:VCARD',
    );
    expect(r).toMatchObject({
      kind: 'vcard',
      linkedin: 'https://www.linkedin.com/in/tom-hughes',
      card: {
        name: 'Tom Hughes',
        email: 'tom@hughes.co.uk',
        phone: '+447700900123',
        website: null,
      },
    });
  });

  it('reads a MECARD', () => {
    const r = classifyQr(
      'MECARD:N:Hughes,Tom;ORG:Hughes Legal;TEL:+447700900123;EMAIL:tom@hughes.co.uk;URL:https://hugheslegal.co.uk;;',
    );
    expect(r).toMatchObject({
      kind: 'vcard',
      card: {
        name: 'Tom Hughes',
        company: 'Hughes Legal',
        email: 'tom@hughes.co.uk',
        website: 'hugheslegal.co.uk',
      },
    });
  });

  it.each([true, false])('keeps both vCard links (profile first: %s)', (profileFirst) => {
    const urls = [
      'item1.URL:https://linkedin.com/in/ada-example?trk=qr#about',
      'URL:https://ada.example/team',
      'URL:https://other.example/',
    ];
    if (!profileFirst) [urls[0], urls[1]] = [urls[1]!, urls[0]!];
    expect(classifyQr(['BEGIN:VCARD', ...urls, 'END:VCARD'].join('\n'))).toMatchObject({
      linkedin: 'https://www.linkedin.com/in/ada-example',
      card: { website: 'ada.example' },
    });
  });

  it('reads a social profile and keeps a short link only for checking', () => {
    expect(
      classifyQr(
        [
          'BEGIN:VCARD',
          'URL:https://lnkd.in/fictional',
          'URL:https://www.linkedin.com/company/fictional',
          'X-SOCIALPROFILE;TYPE=linkedin:https://linkedin.com/in/ada-example?trk=qr',
          'URL:https://ada.example',
          'END:VCARD',
        ].join('\n'),
      ),
    ).toMatchObject({
      linkedin: 'https://www.linkedin.com/in/ada-example',
      checkLink: 'https://lnkd.in/fictional',
      card: { website: 'ada.example' },
    });
  });

  it.each([true, false])('keeps both MECARD links (profile first: %s)', (profileFirst) => {
    const urls = ['URL:https://linkedin.com/in/ada-example?trk=qr', 'URL:https://ada.example'];
    if (!profileFirst) urls.reverse();
    expect(classifyQr('MECARD:N:Example,Ada;' + urls.join(';') + ';;')).toMatchObject({
      linkedin: 'https://www.linkedin.com/in/ada-example',
      card: { website: 'ada.example' },
    });
  });

  it('drops contact values that fail the card cleaning', () => {
    const r = classifyQr(
      'BEGIN:VCARD\nFN:Tom\nEMAIL:not-an-email\nTEL:12\nURL:javascript:alert(1)\nEND:VCARD',
    );
    expect(r).toMatchObject({
      kind: 'vcard',
      card: { name: 'Tom', email: null, phone: null, website: null },
    });
  });
});

describe('classifyQr: links and junk', () => {
  it('offers an https link as a website candidate', () => {
    expect(classifyQr('https://hugheslegal.co.uk/team?x=1')).toEqual({
      kind: 'link',
      url: 'https://hugheslegal.co.uk/team?x=1',
    });
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'file:///etc/passwd',
    'intent://x#Intent;scheme=http;end',
    'ftp://example.com/a',
    'https://localhost/a',
    'WIFI:T:WPA;S:cafe;P:secret;;',
    'just some words',
    '',
  ])('rejects %j', (raw) => {
    expect(classifyQr(raw)).toEqual({ kind: 'unknown' });
  });
});

describe('decodeQr', () => {
  async function image(text: string, invert = false) {
    const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
    const n = qr.modules.size;
    const scale = 6;
    const margin = 4;
    const side = (n + margin * 2) * scale;
    const data = new Uint8ClampedArray(side * side * 4);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const mx = Math.floor(x / scale) - margin;
        const my = Math.floor(y / scale) - margin;
        const dark = mx >= 0 && my >= 0 && mx < n && my < n && qr.modules.get(mx, my) === 1;
        const v = dark !== invert ? 0 : 255;
        data.set([v, v, v, 255], (y * side + x) * 4);
      }
    }
    return { data, width: side, height: side };
  }

  it('reads a generated QR code', async () => {
    const text = 'https://www.linkedin.com/in/tom-hughes';
    expect(decodeQr(await image(text))).toBe(text);
  });

  it('reads a light-on-dark QR code', async () => {
    expect(decodeQr(await image('hello', true))).toBe('hello');
  });

  it('returns null for a blank image', () => {
    expect(
      decodeQr({ data: new Uint8ClampedArray(50 * 50 * 4).fill(255), width: 50, height: 50 }),
    ).toBeNull();
  });
});

describe('a LinkedIn QR through reconcile', () => {
  const empty: FormValues = {
    name: '',
    company: '',
    email: '',
    phone: '',
    website: '',
    linkedin: '',
  };
  const scanned = { ...NO_CARD, linkedin: 'https://www.linkedin.com/in/tom-hughes' };

  it('fills an empty LinkedIn field', () => {
    expect(reconcileCard(empty, scanned).fill).toEqual({ linkedin: scanned.linkedin });
  });

  it('ticks the same profile written differently', () => {
    const r = reconcileCard({ ...empty, linkedin: 'linkedin.com/in/Tom-Hughes/' }, scanned);
    expect(r.matched).toEqual(['linkedin']);
    expect(r.conflicts).toEqual([]);
  });

  it('asks when a different profile is already there', () => {
    const r = reconcileCard(
      { ...empty, linkedin: 'https://www.linkedin.com/in/someone-else' },
      scanned,
    );
    expect(r.fill).toEqual({});
    expect(r.conflicts).toEqual([
      {
        field: 'linkedin',
        typed: 'https://www.linkedin.com/in/someone-else',
        card: scanned.linkedin,
      },
    ]);
  });
});

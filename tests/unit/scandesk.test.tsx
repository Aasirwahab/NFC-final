import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LinkedInScanDesk,
  PASTE_INVALID_TEXT,
  SCAN_DESK_TEXT,
  shortProfile,
  type ScanDeskStatus,
} from '@/components/scan-desk';
import { linkedinFromPaste } from '@/lib/capture/qr';

const useState = vi.hoisted(() => vi.fn());
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  useState.mockImplementation(react.useState);
  return { ...react, useState };
});

beforeEach(async () => {
  const react = await vi.importActual<typeof import('react')>('react');
  useState.mockReset();
  useState.mockImplementation(react.useState);
});

const noop = () => {};
const desk = (
  status: ScanDeskStatus,
  value = '',
  extra: { retry?: boolean; saved?: boolean } = {},
) =>
  renderToStaticMarkup(
    <LinkedInScanDesk
      status={status}
      value={value}
      saved={extra.saved}
      onConfirm={noop}
      onRetryScan={extra.retry ? noop : undefined}
      onChange={noop}
    />,
  );

describe('linkedinFromPaste', () => {
  it('accepts full and scheme-less profile links and canonicalises them', () => {
    const want = 'https://www.linkedin.com/in/sam-lee';
    expect(linkedinFromPaste('https://www.linkedin.com/in/sam-lee/?trk=x')).toBe(want);
    expect(linkedinFromPaste('linkedin.com/in/sam-lee')).toBe(want);
    expect(linkedinFromPaste('  www.linkedin.com/in/sam-lee  ')).toBe(want);
    expect(linkedinFromPaste('uk.linkedin.com/in/sam-lee')).toBe(want);
  });

  it('rejects anything that is not a person profile', () => {
    expect(linkedinFromPaste('')).toBeNull();
    expect(linkedinFromPaste('Sam Lee')).toBeNull();
    expect(linkedinFromPaste('linkedin.com/company/acme')).toBeNull();
    expect(linkedinFromPaste('https://evil.example/in/sam')).toBeNull();
    expect(linkedinFromPaste('javascript:alert(1)')).toBeNull();
    expect(linkedinFromPaste('ftp://linkedin.com/in/sam')).toBeNull();
  });
});

describe('LinkedInScanDesk', () => {
  it('shows nothing while idle with no confirmed profile', () => {
    expect(desk('idle')).toBe('');
  });

  it.each(['scan_failed', 'no_results', 'search_failed'] as const)(
    'shows a visible paste fallback for %s',
    (status) => {
      const html = desk(status);
      expect(html).toContain('role="alert"');
      expect(html).toContain(SCAN_DESK_TEXT[status]);
      expect(html).toContain('Paste their LinkedIn link');
      expect(html).toContain('Use link');
    },
  );

  it('keeps what the rep already typed after a failure', () => {
    const html = desk('no_results', 'sam lee acme');
    expect(html).toContain('value="sam lee acme"');
  });

  it('offers a rescan only after a failed scan and only when the parent can', () => {
    expect(desk('scan_failed', '', { retry: true })).toContain('Scan again');
    expect(desk('scan_failed')).not.toContain('Scan again');
    expect(desk('no_results', '', { retry: true })).not.toContain('Scan again');
  });

  it.each([false, true])(
    'shows the storage status of a link the rep can check (saved: %s)',
    (saved) => {
      const html = desk('scan_failed', 'linkedin.com/in/sam-lee', { saved });
      expect(html).toContain(saved ? 'LinkedIn saved' : 'LinkedIn on this phone');
      expect(html).not.toMatch(/confirmed/i);
      expect(html).toContain(shortProfile('https://www.linkedin.com/in/sam-lee'));
      expect(html).toContain('href="https://www.linkedin.com/in/sam-lee"');
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).not.toContain('role="alert"');
      // No connect action and no photo kept.
      expect(html).not.toMatch(/connect/i);
      expect(html).not.toMatch(/<img|type="file"/);
    },
  );

  it('keeps an invalid paste with an inline explanation', () => {
    const react = useState.getMockImplementation()!;
    useState
      .mockImplementationOnce(() => ['not a link', noop])
      .mockImplementationOnce(() => [true, noop])
      .mockImplementation(react);
    const html = desk('no_results');
    expect(html).toContain('value="not a link"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain(PASTE_INVALID_TEXT.replace(/'/g, '&#x27;'));
  });

  it('never takes a photo itself', () => {
    expect(desk('scan_failed', '', { retry: true })).not.toMatch(/type="file"|capture=/);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ generateText: vi.fn() }));
vi.mock('ai', () => ({
  generateText: mocks.generateText,
  Output: { object: (o: unknown) => o },
}));

import {
  CardReaderUnavailableError,
  cleanProfileScan,
  NO_CARD,
  NO_PROFILE,
  readCard,
  readProfileScan,
} from '@/lib/capture/card';
import { isLinkedInWebsite } from '@/lib/capture/card-fields';

const base = { ...NO_CARD, linkedin: null as string | null };
const jpeg = new Uint8Array([0xff, 0xd8, 0xff]);

beforeEach(() => {
  mocks.generateText.mockReset();
});

describe('cleanProfileScan', () => {
  it('keeps a visible profile URL, canonicalised by linkedinFromPaste', () => {
    const r = cleanProfileScan({
      ...base,
      name: 'Sam Lee',
      linkedin: 'www.linkedin.com/in/sam-lee/?trk=x',
    });
    expect(r.linkedin).toBe('https://www.linkedin.com/in/sam-lee');
    expect(r.name).toBe('Sam Lee');
  });

  it('drops anything that is not a person profile URL', () => {
    for (const bad of [
      'Sam Lee',
      'linkedin.com/company/acme',
      'https://evil.example/in/sam',
      'javascript:alert(1)',
      'lnkd.in/abc',
    ]) {
      expect(cleanProfileScan({ ...base, linkedin: bad }).linkedin).toBeNull();
    }
  });

  it('never keeps a linkedin.com link as the website', () => {
    expect(cleanProfileScan({ ...base, website: 'linkedin.com/in/sam-lee' }).website).toBeNull();
    expect(
      cleanProfileScan({ ...base, website: 'https://uk.linkedin.com/in/x' }).website,
    ).toBeNull();
    expect(cleanProfileScan({ ...base, website: 'acme.com' }).website).toBe('acme.com');
    expect(isLinkedInWebsite('notlinkedin.com')).toBe(false);
  });

  it('cleans contact details the same way as a card', () => {
    const r = cleanProfileScan({ ...base, email: 'not an email', phone: '12' });
    expect(r.email).toBeNull();
    expect(r.phone).toBeNull();
  });

  it('returns NO_PROFILE for an empty read', () => {
    expect(cleanProfileScan(base)).toEqual(NO_PROFILE);
  });
});

describe('readProfileScan', () => {
  it('asks for visible fields only and the linkedin field', async () => {
    mocks.generateText.mockResolvedValue({
      output: { ...base, name: 'Sam Lee', linkedin: 'linkedin.com/in/sam-lee' },
    });
    const r = await readProfileScan({ model: {} as never, jpeg });
    expect(r.linkedin).toBe('https://www.linkedin.com/in/sam-lee');
    const arg = mocks.generateText.mock.calls[0]![0];
    expect(arg.instructions).toMatch(/LinkedIn profile/);
    expect(arg.instructions).toMatch(/Never build one from the name/);
    expect(arg.instructions).toMatch(/Never guess/);
    expect(Object.keys(arg.output.schema.shape)).toContain('linkedin');
  });

  it('reports a broken reader as unavailable', async () => {
    mocks.generateText.mockRejectedValue(new Error('down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(readProfileScan({ model: {} as never, jpeg })).rejects.toBeInstanceOf(
      CardReaderUnavailableError,
    );
    expect(warn.mock.calls[0]![0]).toContain('profile_scan_failed');
    warn.mockRestore();
  });
});

describe('readCard keeps its old output shape', () => {
  it('returns CardFields with no linkedin key', async () => {
    mocks.generateText.mockResolvedValue({ output: { ...NO_CARD, name: 'Tom Hughes' } });
    const r = await readCard({ model: {} as never, jpeg });
    expect(Object.keys(r).sort()).toEqual(Object.keys(NO_CARD).sort());
    const arg = mocks.generateText.mock.calls[0]![0];
    expect(Object.keys(arg.output.schema.shape)).not.toContain('linkedin');
  });
});

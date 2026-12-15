import { afterEach, expect, it, vi } from 'vitest';
import { hasProspectProof } from '@/lib/browser/prospect-seen';
import { setProspectCookie } from '@/lib/landing/cookies';

afterEach(() => vi.unstubAllGlobals());

it('issues a readable flag at the page path beside the HttpOnly proof', () => {
  const set = vi.fn();
  setProspectCookie({ set }, 'prospect_visit', 'tok', 'ABCDEFGH');
  expect(set).toHaveBeenCalledWith(
    'prospect_visit',
    'tok',
    expect.objectContaining({ httpOnly: true, path: '/api/landing/ABCDEFGH' }),
  );
  const [name, value, options] = set.mock.calls[1]!;
  expect(name).toBe('prospect_visit_seen');
  expect(value).toBe('1');
  expect(options).toMatchObject({ path: '/c/ABCDEFGH' });
  expect(options.httpOnly).toBeUndefined();
});

it('reads only the flags asked for', () => {
  vi.stubGlobal('document', { cookie: 'a=1; prospect_answers_seen=1' });
  expect(hasProspectProof('prospect_answers')).toBe(true);
  expect(hasProspectProof('prospect_requests', 'prospect_answers')).toBe(true);
  expect(hasProspectProof('prospect_visit')).toBe(false);
  vi.stubGlobal('document', { cookie: '' });
  expect(hasProspectProof('prospect_visit')).toBe(false);
});

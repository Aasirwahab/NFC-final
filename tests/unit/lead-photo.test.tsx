import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/app/(app)/sessions/[id]/edit/remove-about-them', () => ({
  RemoveAboutThem: () => null,
}));
vi.mock('@/app/(app)/sessions/[id]/edit/confirm-about-them', () => ({
  ConfirmAboutThem: () => null,
}));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: vi.fn(actual.useState) };
});

import * as React from 'react';
import { parseApifyItem } from '@/lib/enrich/person/apify';
import { factsSchema } from '@/lib/enrich/person/types';
import { LeadPhoto } from '@/app/(app)/sessions/[id]/edit/lead-photo';

const PHOTO = 'https://media.licdn.com/dms/image/v2/abc/profile-displayphoto-shrink_800_800/x?e=1';
const base = { firstName: 'Sam', lastName: 'Example', headline: 'Head of Operations' };
const OLD_FACTS = { title: null, company: null, headline: 'h', roles: [], country: null };

afterEach(() => vi.unstubAllGlobals());

describe('parseApifyItem photo', () => {
  it.each(['photo', 'profilePicture', 'profilePic', 'pictureUrl', 'avatar'])(
    'keeps an https URL from `%s`',
    (key) => {
      expect(parseApifyItem({ ...base, [key]: PHOTO })?.photoUrl).toBe(PHOTO);
    },
  );

  it('drops http, other schemes, unknown shapes, blanks and anything over 2,000 characters', () => {
    for (const bad of [
      'http://media.licdn.com/a.jpg',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      { unsupported: PHOTO },
      '',
      'https://x.test/' + 'a'.repeat(2000),
      'https://x.test/a b.jpg',
    ]) {
      expect(parseApifyItem({ ...base, photo: bad })).not.toHaveProperty('photoUrl');
    }
  });

  it('leaves the key out when the actor sends no photo', () => {
    expect(parseApifyItem(base)).not.toHaveProperty('photoUrl');
  });
});

describe('factsSchema photoUrl', () => {
  it('accepts old rows without it and rows with an https URL', () => {
    expect(factsSchema.safeParse(OLD_FACTS).success).toBe(true);
    expect(factsSchema.safeParse({ ...OLD_FACTS, photoUrl: PHOTO }).success).toBe(true);
  });

  it('rejects a stored http URL', () => {
    expect(factsSchema.safeParse({ ...OLD_FACTS, photoUrl: 'http://x.test/a.jpg' }).success).toBe(
      false,
    );
  });
});

describe('LeadPhoto', () => {
  it('renders a 48px lazy round no-referrer image with the person in the alt text', () => {
    const html = renderToStaticMarkup(<LeadPhoto url={PHOTO} name="Sam Example" />);
    expect(html).toContain('alt="LinkedIn photo of Sam Example"');
    expect(html).toContain('width="48"');
    expect(html).toContain('height="48"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('rounded-full');
  });

  it('replaces a failed photo with initials', () => {
    const setFailed = vi.fn();
    vi.mocked(React.useState).mockReturnValueOnce([false, setFailed] as never);
    const img = LeadPhoto({ url: PHOTO, name: 'Sam' }) as React.ReactElement<{
      onError: () => void;
    }>;
    img.props.onError();
    expect(setFailed).toHaveBeenCalledWith(true);

    vi.mocked(React.useState).mockReturnValueOnce([true, setFailed] as never);
    expect(renderToStaticMarkup(LeadPhoto({ url: PHOTO, name: 'Sam' }))).toContain(
      'No photo available for Sam',
    );
  });
});

describe('About them shows the photo', () => {
  async function panel(photoUrl: string | undefined) {
    vi.resetModules();
    vi.doMock('@/lib/env', () => ({ env: { PERSON_ENRICH_ENABLED: true, APIFY_TOKEN: 'x' } }));
    vi.doMock('@/lib/db/service', () => ({
      serviceClient: () => ({
        from: (table: string) => {
          const query = {
            select: () => query,
            eq: () => query,
            maybeSingle: async () => ({
              error: null,
              data:
                table === 'lead_profile'
                  ? {
                      url: 'https://www.linkedin.com/in/sam-example',
                      status: 'done',
                      profile_name: 'Sam Example',
                      fetched_at: null,
                      facts: { ...OLD_FACTS, headline: 'Head of Operations', photoUrl },
                    }
                  : {
                      status: 'active',
                      erasure_requested_at: null,
                      linkedin_url: 'https://www.linkedin.com/in/sam-example',
                      prospect_name: 'Sam Example',
                    },
            }),
          };
          return query;
        },
      }),
    }));
    try {
      const { AboutThem } = await import('@/app/(app)/sessions/[id]/edit/about-them');
      return renderToStaticMarkup(await AboutThem({ sessionId: 's' }));
    } finally {
      vi.doUnmock('@/lib/env');
      vi.doUnmock('@/lib/db/service');
    }
  }

  it('renders the photo in the card when stored, and nothing extra when not', async () => {
    const withPhoto = await panel(PHOTO);
    expect(withPhoto).toContain(PHOTO.replace('&', '&amp;'));
    expect(withPhoto).toContain('LinkedIn photo of Sam Example');
    expect(await panel(undefined)).not.toContain('<img');
  });
});

/** Photos are restricted to rep-only lead details and People. Anything else touching it is a leak. */
describe('the photo never reaches a public surface', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
    });
  const root = join(__dirname, '..', '..');
  const files = ['app', 'lib'].flatMap((d) => walk(join(root, d)));
  const rel = (p: string) => p.slice(root.length + 1).replaceAll('\\', '/');

  it('only rep People and details, the profile routes and the job import the person module', () => {
    const importers = files
      .filter((f) => !rel(f).startsWith('lib/enrich/person/'))
      .filter((f) => readFileSync(f, 'utf8').includes('enrich/person'))
      .map(rel)
      .sort();
    expect(importers).toEqual([
      'app/(app)/people/page.tsx',
      'app/(app)/sessions/[id]/edit/about-them.tsx',
      'app/(app)/sessions/[id]/edit/page.tsx',
      'app/api/sessions/[id]/profile/retry/route.ts',
      'app/api/sessions/[id]/profile/route.ts',
      'app/api/sessions/[id]/route.ts',
      'lib/env.schema.ts',
      'lib/followup/context.ts',
      'lib/jobs/handlers.ts',
    ]);
  });

  it('no route or helper outside the rep card puts photoUrl in a response', () => {
    const routes = ['app/api/sessions/[id]/profile/route.ts', 'app/api/sessions/[id]/route.ts'];
    for (const r of routes) expect(readFileSync(join(root, r), 'utf8')).not.toContain('photoUrl');
  });

  it('only the profile store, job deps and rep card read the facts table; none is a public page, export or email', () => {
    const readers = files
      .filter((f) => /\blead_profile\b|loadLeadFacts/.test(readFileSync(f, 'utf8')))
      .map(rel)
      .filter((f) => !f.startsWith('lib/db/types') && !f.startsWith('lib/enrich/person/'));
    // The follow-up composer reads only the confirmed profile's URL, for the rep's own hand-off.
    expect(readers).toEqual([
      'app/(app)/sessions/[id]/edit/about-them.tsx',
      'app/(app)/sessions/[id]/edit/page.tsx',
      'lib/followup/context.ts',
    ]);
  });

  it('the CSV export has no profile column', () => {
    const src = readFileSync(join(root, 'lib/domain/leads-csv.ts'), 'utf8');
    expect(src).not.toMatch(/photo|facts|lead_profile/i);
  });
});

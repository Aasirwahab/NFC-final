import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: vi.fn(actual.useState) };
});

import * as React from 'react';
import {
  createApifyProvider,
  keepPhotoFor,
  parseApifyItem,
  profileSlug,
  trustedPhotoUrl,
} from '@/lib/enrich/person/apify';
import type { FetchedProfile } from '@/lib/enrich/person/types';
import { LeadPhoto, initialsOf, isTrustedPhoto } from '@/app/(app)/sessions/[id]/edit/lead-photo';

// Fictional person and made-up image paths.
const PHOTO = 'https://media.licdn.com/dms/image/v2/abc/profile-displayphoto-shrink_800_800/x?e=1';
const SMALL = 'https://media.licdn.com/dms/image/v2/abc/profile-displayphoto-shrink_100_100/x?e=1';
const URL_A = 'https://www.linkedin.com/in/sam-example';
const base = { firstName: 'Sam', lastName: 'Example', headline: 'Head of Operations' };

afterEach(() => vi.unstubAllGlobals());

describe('trustedPhotoUrl', () => {
  it('accepts the LinkedIn media CDN, including media-exp hosts', () => {
    expect(trustedPhotoUrl(PHOTO)).toBe(PHOTO);
    expect(trustedPhotoUrl(`  ${PHOTO}  `)).toBe(PHOTO);
    const exp =
      'https://media-exp1.licdn.com/dms/image/C4E03/profile-displayphoto-shrink_200_200/x';
    expect(trustedPhotoUrl(exp)).toBe(exp);
  });

  it('rejects other hosts, look-alikes, credentials, ports and non-https', () => {
    for (const bad of [
      'https://img.example/sam.jpg',
      'https://static.licdn.com/aero-v1/sc/h/default-avatar.svg',
      'https://media.licdn.com.evil.test/x.jpg',
      'https://evilmedia.licdn.com/x.jpg',
      'https://user:pw@media.licdn.com/x.jpg',
      'https://media.licdn.com:8443/x.jpg',
      'http://media.licdn.com/x.jpg',
      'javascript:alert(1)',
      'https://media.licdn.com/' + 'a'.repeat(2000),
      42,
      null,
    ]) {
      expect(trustedPhotoUrl(bad)).toBeNull();
    }
  });

  it('rejects images on the CDN that are not the member face', () => {
    for (const path of [
      'profile-displaybackgroundimage-shrink_350_1400/x',
      'company-logo_200_200/x',
      'school-logo_100_100/x',
    ]) {
      expect(trustedPhotoUrl(`https://media.licdn.com/dms/image/v2/abc/${path}`)).toBeNull();
    }
  });
});

describe('parseApifyItem photo shapes', () => {
  it('reads `{ url }` and `{ displayImageUrl }` objects from the fallback keys', () => {
    expect(parseApifyItem({ ...base, profilePicture: { url: PHOTO } })?.photoUrl).toBe(PHOTO);
    expect(parseApifyItem({ ...base, avatar: { displayImageUrl: PHOTO } })?.photoUrl).toBe(PHOTO);
    expect(parseApifyItem({ ...base, profilePictureUrl: PHOTO })?.photoUrl).toBe(PHOTO);
  });

  it('picks the widest trusted size from a sizes list or a bare array', () => {
    const sizes = [
      { url: SMALL, width: 100 },
      { url: PHOTO, width: 800 },
      { url: 'https://img.example/huge.jpg', width: 4000 },
    ];
    expect(parseApifyItem({ ...base, profilePicture: { sizes } })?.photoUrl).toBe(PHOTO);
    expect(parseApifyItem({ ...base, profilePicHighQuality: sizes })?.photoUrl).toBe(PHOTO);
    expect(parseApifyItem({ ...base, avatar: [SMALL] })?.photoUrl).toBe(SMALL);
  });

  it('also recognises a trusted nested photo', () => {
    expect(parseApifyItem({ ...base, photo: { url: PHOTO } })?.photoUrl).toBe(PHOTO);
    expect(
      parseApifyItem({
        ...base,
        photo: { url: 'https://example.org/photo' },
        profilePicture: SMALL,
      })?.photoUrl,
    ).toBe(SMALL);
  });

  it('drops an untrusted host, a banner, and garbage shapes', () => {
    for (const bad of [
      'https://img.example/sam.jpg',
      { url: 'https://img.example/sam.jpg' },
      [{ url: 'http://media.licdn.com/a.jpg' }],
      { sizes: 'nope' },
      { nested: { deeper: { url: PHOTO } } },
      'https://media.licdn.com/dms/image/v2/abc/profile-displaybackgroundimage-shrink/x',
    ]) {
      expect(parseApifyItem({ ...base, profilePicture: bad })).not.toHaveProperty('photoUrl');
    }
  });
});

describe('photo identity check', () => {
  const SAM: FetchedProfile = {
    name: 'Sam Example',
    title: null,
    company: null,
    headline: 'h',
    roles: [],
    country: null,
    photoUrl: PHOTO,
  };

  it('reads the /in/ slug case-insensitively and only from linkedin.com', () => {
    expect(profileSlug('https://uk.linkedin.com/in/Sam-Example/')).toBe('sam-example');
    expect(profileSlug('https://linkedin.evil.test/in/sam-example')).toBeNull();
    expect(profileSlug('not a url')).toBeNull();
  });

  it('keeps the photo when the scraped profile is the one asked for, or is not reported', () => {
    expect(
      keepPhotoFor({ ...SAM, profileUrl: 'https://www.linkedin.com/in/SAM-example' }, URL_A),
    ).toHaveProperty('photoUrl', PHOTO);
    expect(keepPhotoFor(SAM, URL_A)).toHaveProperty('photoUrl', PHOTO);
  });

  it('drops only the photo when the actor scraped a different profile, or there is no name', () => {
    const other = keepPhotoFor(
      { ...SAM, profileUrl: 'https://www.linkedin.com/in/someone-else' },
      URL_A,
    );
    expect(other).not.toHaveProperty('photoUrl');
    expect(other.name).toBe('Sam Example');
    expect(keepPhotoFor({ ...SAM, name: null }, URL_A)).not.toHaveProperty('photoUrl');
  });

  it('the provider applies the check to its answer (fetch mocked)', async () => {
    const item = { ...base, photo: PHOTO, linkedinUrl: 'https://www.linkedin.com/in/someone-else' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify([item]), { status: 201 })),
    );
    const result = await createApifyProvider({ token: 't' }).fetchProfile(URL_A);
    expect(result.profile?.name).toBe('Sam Example');
    expect(result.profile).not.toHaveProperty('photoUrl');

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify([{ ...item, linkedinUrl: URL_A }]), { status: 201 }),
      ),
    );
    const same = await createApifyProvider({ token: 't' }).fetchProfile(URL_A);
    expect(same.profile?.photoUrl).toBe(PHOTO);
  });
});

describe('LeadPhoto fallback', () => {
  it('shows initials, not an image, when the load fails', () => {
    const setFailed = vi.fn();
    vi.mocked(React.useState).mockReturnValueOnce([false, setFailed] as never);
    const img = LeadPhoto({ url: PHOTO, name: 'Sam Example' }) as React.ReactElement<{
      onError: () => void;
    }>;
    img.props.onError();
    expect(setFailed).toHaveBeenCalledWith(true);

    vi.mocked(React.useState).mockReturnValueOnce([true, setFailed] as never);
    const html = renderToStaticMarkup(<LeadPhoto url={PHOTO} name="Sam Example" />);
    expect(html).not.toContain('<img');
    expect(html).toContain('>SE<');
    expect(html).toContain('aria-label="No photo available for Sam Example"');
    expect(html).toContain('title="Photo unavailable"');
    expect(html).toContain('size-12');
  });

  it('shows the fallback for an untrusted or non-https link without loading it', () => {
    for (const url of ['https://img.example/sam.jpg', 'http://media.licdn.com/a.jpg', 'nope']) {
      const html = renderToStaticMarkup(<LeadPhoto url={url} name="Sam Example" />);
      expect(html).not.toContain('<img');
      expect(html).not.toContain(url);
      expect(html).toContain('data-photo-fallback');
    }
  });

  it('renders the image for a trusted link', () => {
    const html = renderToStaticMarkup(<LeadPhoto url={PHOTO} name="Sam Example" />);
    expect(html).toContain('<img');
    expect(html).toContain('alt="LinkedIn photo of Sam Example"');
    expect(isTrustedPhoto(PHOTO)).toBe(true);
    expect(isTrustedPhoto('https://media.licdn.com.evil.test/x')).toBe(false);
  });

  it('builds initials from the first and last name, and a neutral mark otherwise', () => {
    expect(initialsOf('Sam Example')).toBe('SE');
    expect(initialsOf('  ana maria li ')).toBe('AL');
    expect(initialsOf('Sam')).toBe('S');
    expect(initialsOf('this person')).toBe('TP');
    expect(initialsOf('')).toBe('?');
    expect(initialsOf('123 !!')).toBe('?');
  });
});

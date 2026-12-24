import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ typed: '', confirmed: false }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (initial: string | boolean) => {
    if (typeof initial === 'boolean') {
      return [state.confirmed, (next: boolean) => (state.confirmed = next)];
    }
    return [state.typed, (next: string) => (state.typed = next)];
  },
}));

import { DeletionRequest } from '@/app/(app)/settings/privacy/delete-account/deletion-request';

beforeEach(() => {
  state.typed = '';
  state.confirmed = false;
});

afterEach(() => vi.unstubAllGlobals());

function submit(formData: FormData = new FormData()) {
  const form = DeletionRequest() as ReactElement<{
    onSubmit: (event: { preventDefault: () => void; currentTarget: FormData }) => void;
  }>;
  const preventDefault = vi.fn();
  form.props.onSubmit({ preventDefault, currentTarget: formData });
  expect(preventDefault).toHaveBeenCalledOnce();
}

it.each(['', 'delete', 'DELETE ', 'DELET'])(
  'requires the exact typed confirmation before offering a draft (%j)',
  (typed) => {
    state.typed = typed;
    submit();
    const html = renderToStaticMarkup(<DeletionRequest />);
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('mailto:');
  },
);

it('offers an unsent email without making a network request, persisting data, or including an account selector', () => {
  const fetch = vi.fn();
  const setItem = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('localStorage', { setItem });
  vi.stubGlobal('sessionStorage', { setItem });
  const data = new FormData();
  data.set('userId', 'another-made-up-account');
  data.set('email', 'another-account@example.test');
  state.typed = 'DELETE';

  submit(data);

  const html = renderToStaticMarkup(<DeletionRequest />);
  expect(html).toContain('Open email draft');
  expect(html).toContain(
    'mailto:hello@insignar.com?subject=INSIGNAR%20account%20deletion%20request',
  );
  expect(html).not.toMatch(/another-|<form|password/);
  expect(fetch).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();
});

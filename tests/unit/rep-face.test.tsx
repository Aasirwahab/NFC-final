import { isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ failed: null as string | null, set: vi.fn() }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: () => [state.failed, state.set],
}));

const { RepFace } = await import('@/app/(app)/rep-face');

const url = 'http://127.0.0.1:54321/storage/v1/object/public/avatars/rep/photo.jpg';
const html = (props: Parameters<typeof RepFace>[0]) => renderToStaticMarkup(<RepFace {...props} />);

describe('the rep’s own photo', () => {
  it('shows the photo as decoration, without sending a referrer', () => {
    state.failed = null;
    const out = html({ name: 'Sam Fictional', photoUrl: url });
    expect(out).toContain(`src="${url}"`);
    expect(out).toContain('alt=""');
    expect(out).toContain('referrerPolicy="no-referrer"');
    expect(out).not.toContain('SF');
  });

  it('shows initials without a photo', () => {
    state.failed = null;
    const out = html({ name: 'Sam Fictional', photoUrl: null });
    expect(out).toContain('>SF</span>');
    expect(out).not.toContain('<img');
  });

  it('shows the fallback with neither a photo nor a name', () => {
    state.failed = null;
    expect(html({ name: '  ', photoUrl: null, fallback: <i>icon</i> })).toBe('<i>icon</i>');
  });

  it('records a broken image and then shows initials', () => {
    state.failed = null;
    const face = RepFace({ name: 'Sam Fictional', photoUrl: url }) as ReactElement<{
      children: unknown;
    }>;
    const image = face.props.children;
    if (!isValidElement<{ onError: () => void }>(image)) throw new Error('no image');
    image.props.onError();
    expect(state.set).toHaveBeenCalledWith(url);

    state.failed = url;
    expect(html({ name: 'Sam Fictional', photoUrl: url })).toContain('>SF</span>');
  });
});

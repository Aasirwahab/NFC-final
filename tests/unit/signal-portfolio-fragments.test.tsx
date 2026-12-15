import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { PortfolioFragments } from '@/app/(app)/settings/portfolio/portfolio-fragments';

const useEffect = vi.hoisted(() => vi.fn());
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect,
  useRef: (initial: unknown) => ({ current: initial }),
}));

afterEach(() => vi.unstubAllGlobals());

it('updates a fragment URL and reveals its panel once per click, even at the current hash', () => {
  const location = { hash: '' };
  const replaceState = vi.fn((_state: unknown, _title: string, hash: string) => {
    location.hash = hash;
  });
  const panel = { open: false };
  const target = {
    closest: vi.fn(() => panel),
    focus: vi.fn(() => {
      expect(location.hash).toBe('#showcase');
      expect(panel.open).toBe(true);
    }),
    scrollIntoView: vi.fn(),
  };
  const root = { contains: vi.fn(() => true) };
  class Link {
    closest() {
      return this;
    }
    getAttribute() {
      return '#showcase';
    }
  }
  vi.stubGlobal('Element', Link);
  vi.stubGlobal('document', { getElementById: vi.fn(() => target) });
  vi.stubGlobal('window', { location, history: { replaceState } });
  const view = PortfolioFragments({ className: 'portfolio', children: null });
  view.props.ref.current = root;
  const onClick = view.props.onClick as NonNullable<ComponentProps<'div'>['onClick']>;
  const event = { target: new Link(), preventDefault: vi.fn() };
  const click = (options = {}) =>
    onClick({ ...event, ...options } as unknown as React.MouseEvent<HTMLDivElement>);

  click({ ctrlKey: true });
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(target.focus).not.toHaveBeenCalled();
  root.contains.mockReturnValueOnce(false);
  click();
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(target.focus).not.toHaveBeenCalled();

  click();
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '#showcase');
  expect(target.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  expect(target.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'start' });

  panel.open = false;
  click();
  expect(event.preventDefault).toHaveBeenCalledTimes(2);
  expect(replaceState).toHaveBeenCalledOnce();
  expect(panel.open).toBe(true);
  expect(target.focus).toHaveBeenCalledTimes(2);
  expect(target.scrollIntoView).toHaveBeenCalledTimes(2);
});

import { beforeEach, expect, it, vi } from 'vitest';
import { withCache } from '@/lib/search/cache';

const m = vi.hoisted(() => ({ send: vi.fn(), refresh: vi.fn() }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (initial: unknown) => [initial, vi.fn()],
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: m.refresh }) }));
vi.mock('@/lib/http/client', () => ({ apiSend: m.send }));
import { ResearchCard, pitchBadge } from '@/app/(app)/sessions/[id]/edit/research-card';

type Node = {
  type?: unknown;
  props?: { children?: unknown; onClick?: () => Promise<void>; href?: string };
};
function find(node: unknown, predicate: (item: Node) => boolean): Node | undefined {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, predicate);
      if (found) return found;
    }
    return;
  }
  const item = node as Node;
  return predicate(item) ? item : find(item.props?.children, predicate);
}
beforeEach(() => {
  m.send.mockReset().mockResolvedValue({});
  m.refresh.mockReset();
});

it('confirms the selected site through the existing endpoint', async () => {
  const view = ResearchCard({
    sessionId: 'lead',
    company: 'Example',
    website: null,
    writing: false,
    edited: false,
    research: {
      websiteCandidates: [
        {
          domain: 'example.com',
          url: 'https://example.com/',
          title: 'Example',
          snippet: '',
          score: null,
        },
      ],
    },
  });
  const button = find(view, (item) => item.type === 'button' && !!item.props?.onClick);
  await button?.props?.onClick?.();
  expect(m.send).toHaveBeenCalledWith('/api/sessions/lead/website', 'POST', {
    website: 'example.com',
  });
  expect(m.refresh).toHaveBeenCalled();
  expect(
    find(view, (item) => item.props?.href === '/sessions/lead/edit?tab=details#website'),
  ).toBeDefined();
});

it('shows the correct pitch badge and hides edited or unknown pitches', () => {
  expect(pitchBadge(2, false)).toBe('Personalised pitch, 2 facts from their site');
  expect(pitchBadge(1, false)).toBe('Personalised pitch, 1 fact from their site');
  expect(pitchBadge(0, false)).toBe('Pitch from your note only');
  expect(pitchBadge(2, true)).toBeNull();
  expect(pitchBadge(undefined, false)).toBeNull();
});

it('bypasses and refreshes a positive search cache on retry', async () => {
  const search = vi
    .fn()
    .mockResolvedValueOnce([{ url: 'https://one.example', title: '', snippet: '' }])
    .mockResolvedValueOnce([{ url: 'https://two.example', title: '', snippet: '' }]);
  const cached = withCache(search);
  await cached('query', { count: 10 });
  await cached('query', { count: 10 });
  expect(search).toHaveBeenCalledTimes(1);
  const fresh = await cached('query', { count: 10, bypassCache: true });
  expect(search).toHaveBeenCalledTimes(2);
  expect(fresh[0]?.url).toBe('https://two.example');
  expect((await cached('query', { count: 10 }))[0]?.url).toBe('https://two.example');
});

import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { example } from '@/app/sample-follow-up/example';
import { ProspectView } from '@/app/c/[code]/prospect-view';
import PreviewPage from '@/app/(app)/sessions/[id]/preview/page';
import { hasContact } from '@/lib/landing/capture';

vi.mock('@/lib/db/server', () => ({ requireRep: async () => ({ userId: 'rep' }) }));
vi.mock('@/lib/db/rep', () => ({
  getSessionForRep: async () => ({
    ...example.session,
    status: 'active',
    generated_pitch: null,
    card_id: null,
  }),
}));
vi.mock('@/lib/db/lead-page', () => ({ ensureLeadPage: async () => 'ABCDEFGH' }));
vi.mock('@/lib/db/landing', () => ({
  previewForRep: async () => ({ ...example, leadPage: true }),
  shownPitch: () => '',
}));
vi.mock('@/lib/landing/capture', () => ({ hasContact: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://example.test' } }));
vi.mock('@/lib/email/mailer', () => ({ emailConfigured: () => true }));
vi.mock('@/app/c/[code]/fonts', () => ({ prospectFonts: '' }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/preview' }));
vi.mock('@/app/(app)/sessions/[id]/connect-card', () => ({ ConnectCard: () => null }));

it.each([true, false])(
  'matches the visitor contact prompt when contactKnown is %s',
  async (known) => {
    const id = crypto.randomUUID();
    vi.mocked(hasContact).mockResolvedValue(known);
    const preview = renderToStaticMarkup(
      await PreviewPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }),
    );
    expect(hasContact).toHaveBeenCalledWith(id);
    const visitor = renderToStaticMarkup(
      <ProspectView resolved={{ ...example, leadPage: true }} contactKnown={known} />,
    );
    const prompt = 'Keep the price and example';
    expect(visitor.includes(prompt)).toBe(!known);
    expect(preview.includes(prompt)).toBe(visitor.includes(prompt));
  },
);

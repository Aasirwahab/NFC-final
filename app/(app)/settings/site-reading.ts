import 'server-only';
import { after } from 'next/server';
import { chatUsesMock, modelFor } from '@/lib/ai/models';
import { isOwnHost } from '@/lib/booking/link';
import { safeFetch, SafeFetchError, validateUrl } from '@/lib/http/safe-fetch';
import { getSetup, saveReading, saveSetup } from '@/lib/rep/onboarding-store';
import { readCompanySite } from '@/lib/rep/site-draft';
import { spendDailyBudget } from '@/lib/security/budget';
import { checkRateLimit } from '@/lib/security/rate-limit';

/**
 * Reads the rep's own company website after the response has gone, so a slow or dead website
 * never holds up the screen they are on. Uses the same guarded reader as company research
 * (public https pages only, never LinkedIn) and the playbook-draft budget.
 */
export async function startReading(
  userId: string,
  website: string,
  { again = false }: { again?: boolean } = {},
): Promise<'reading' | { error: string }> {
  let url: string;
  try {
    const target = validateUrl(website.replace(/^http:/i, 'https:'));
    if (isOwnHost(target.hostname) || target.href.length > 300) throw new Error('not theirs');
    url = target.href;
  } catch (error) {
    return {
      error:
        error instanceof SafeFetchError && error.reason === 'blocked_site'
          ? 'LinkedIn pages are never read. Paste your company website.'
          : 'Paste your company website, like acme.com.',
    };
  }

  const setup = await getSetup(userId);
  const same = setup?.site?.url === url;
  if (same && (setup.site!.status === 'reading' || !again)) return 'reading';

  const limit = await checkRateLimit('lookup', userId);
  if (!limit.allowed) return { error: 'Too many tries. Wait a few minutes.' };

  const startedAt = new Date().toISOString();
  const saved = await saveSetup(userId, {
    site_url: url,
    site_status: 'reading',
    site_started_at: startedAt,
    site_drafts: null,
    // A rep who was never in setup must not be sent there for reading a website.
    ...(setup ? {} : { step: 3, finished_at: startedAt, practice: 'removed' as const }),
  });
  if (!saved) return { error: 'Could not start. Try again.' };

  after(async () => {
    const result = await readCompanySite({
      url,
      fetchPage: (page) => safeFetch(page, { refuseHost: isOwnHost }),
      model: async () => {
        if (chatUsesMock() || (await spendDailyBudget(userId, 'playbookDraft'))) return null;
        return modelFor('chat').model;
      },
    }).catch(() => ({ status: 'failed' as const, drafts: null }));
    await saveReading(userId, { url, startedAt }, result).catch((error: unknown) =>
      console.error(
        JSON.stringify({
          event: 'site_draft_save_failed',
          error: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
  });
  return 'reading';
}

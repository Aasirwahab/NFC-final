'use server';

import { contactFormSchema } from '@/lib/domain/contact-form';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireRep } from '@/lib/db/server';
import { blank, profileSchema } from '@/lib/schemas/profile';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { buildFollowupPrefs } from '@/lib/domain/followup-prefs';
import {
  PITCH_SAMPLE_MAX,
  PITCH_SAMPLE_MIN_WORDS,
  PITCH_STYLE_IDS,
  sampleIsLongEnough,
} from '@/lib/domain/pitch-style';
import { publicWebsiteHref } from '@/lib/domain/public-profile';
import { withHttps } from '@/lib/rep/onboarding';
import { getSetup, saveReading } from '@/lib/rep/onboarding-store';
import { readOfferForm } from '@/lib/rep/offer-fields';
import { removeOfferTopic, writeOffers } from '@/lib/rep/offer-store';
import { bookingChange, writeBusiness, writeKnowledge } from './profile-write';
import { startReading } from './site-reading';

/**
 * Business setup (spec §5.2, §6).
 *
 * Real niche knowledge enforced at business-profile setup is second on the
 * defensibility list: it prevents generic-sounding output, and a UX clone cannot
 * copy proprietary domain content.
 *
 * The knowledge base is a PLAIN TEXT BOX, deliberately. "Asking a salesperson to
 * hand-write a knowledge base in markdown will kill adoption before first use"
 * (§6). Auto-build from a website URL or a PDF is the first fast-follow after
 * v1 ships, not a launch blocker — hence the `source` column already carrying
 * 'url_import' and 'pdf_import' as valid values.
 */

export type SettingsState = {
  error?: string;
  saved?: boolean;
  warning?: string;
  /** What the rep typed, handed back on an error so the form keeps it (client-added). */
  values?: Record<string, string>;
};

const pitchVoiceSchema = z.object({
  pitch_tone: z.enum(PITCH_STYLE_IDS).default('warm'),
  // Only posted by the form with every style (PITCH_V14_ENABLED). Left alone when absent.
  pitch_sample: blank(PITCH_SAMPLE_MAX).optional(),
  pitch_hook: blank(140),
  pitch_avoid: blank(200),
  // A checkbox posts 'on' when ticked and nothing when not.
  review_before_live: z
    .literal('on')
    .optional()
    .transform((v) => v === 'on'),
});

/** The rep's standing pitch voice: tone, one sentence of their own, and words to avoid. */
export async function savePitchVoiceAction(
  _previous: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const rep = await requireRep();

  const parsed = pitchVoiceSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: firstIssue(parsed.error) };
  // Without the new styles the form has no sample box, so what is saved stays as it is.
  const withSample = env.PITCH_V14_ENABLED && formData.has('pitch_sample');
  if (!withSample) delete parsed.data.pitch_sample;
  if (
    withSample &&
    parsed.data.pitch_tone === 'mine' &&
    !sampleIsLongEnough(parsed.data.pitch_sample)
  ) {
    return {
      error: `Paste at least ${PITCH_SAMPLE_MIN_WORDS} words you wrote, or pick another style.`,
    };
  }

  const db = serviceClient();
  const { data: before } = await db
    .from('profiles')
    .select('review_before_live')
    .eq('id', rep.userId)
    .maybeSingle();

  // Turning review ON must not pull pages that are already live back to the holding page,
  // so the switch happens inside enable_review_before_live (approve what is live and set
  // the flag in one transaction). Here only the voice is saved.
  const { review_before_live, ...voice } = parsed.data;
  const turningOn = review_before_live && !!before && !before.review_before_live;
  const row = turningOn ? voice : parsed.data;

  // Update, not upsert: a rep with no profile yet has nothing to attach a voice to.
  const { data, error } = await db.from('profiles').update(row).eq('id', rep.userId).select('id');

  if (error) return { error: 'Could not save your pitch voice.' };
  if (!data?.length) return { error: 'Save your name first, then set your voice.' };

  if (turningOn) {
    const { error: enableError } = await db.rpc('enable_review_before_live', {
      p_user_id: rep.userId,
    });
    if (enableError) return { error: 'Could not turn review on. Nothing changed; try again.' };
  }

  revalidatePath('/settings');
  revalidatePath('/settings/page-writing');
  revalidatePath('/settings/portfolio');
  return { saved: true };
}

function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? 'Check the form and try again.';
}

const settingsProfileSchema = profileSchema.omit({ booking_url: true });

const COMPANY_NEEDED = 'Add your company name.';

/** My profile: the person, and the company name and website beside them. One Save for all of it. */
export async function saveProfileAction(
  _previous: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const rep = await requireRep();

  const parsed = settingsProfileSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: firstIssue(parsed.error) };
  const company = formData.has('company_name')
    ? companySchema.safeParse(Object.fromEntries(formData))
    : null;
  if (company && !company.success) return { error: firstIssue(company.error) };

  const db = serviceClient();
  const booking = await bookingChange(db, rep.userId, formData.get('booking_url'));
  if ('error' in booking) return { error: booking.error };
  const bookingUrl = booking.bookingUrl;

  // The company first: if its name is missing, nothing is half saved.
  if (company) {
    const { company_name, website } = company.data;
    // The box is prefilled with the website given in setup. Untouched, it asks for nothing.
    const waiting =
      !company_name && website && env.ONBOARDING_ENABLED
        ? await getSetup(rep.userId).catch(() => null)
        : null;
    const result = await writeBusiness(db, rep.userId, {
      company_name,
      website: waiting?.site?.url === website ? null : website,
    });
    if (result === 'company_needed') return { error: COMPANY_NEEDED };
    if (result === 'failed') return { error: 'Could not save your profile.' };
  }

  const { error } = await db.from('profiles').upsert(
    {
      id: rep.userId,
      ...parsed.data,
      ...(bookingUrl !== undefined ? { booking_url: bookingUrl } : {}),
    },
    { onConflict: 'id' },
  );

  if (error) return { error: 'Could not save your profile.' };

  revalidatePath('/settings');
  revalidatePath('/settings/card');
  revalidatePath('/settings/portfolio');
  return { saved: true };
}

const companySchema = z.object({
  company_name: z.string().trim().max(160).default(''),
  website: blank(300),
});

const PORTFOLIO_TOPICS = [
  'services',
  'pricing',
  'faq',
  'about',
  'niche',
  'timeline',
  'proof',
] as const;

const portfolioSchema = z.object({
  company_name: z.string().trim().max(160),
  tagline: blank(200),
  /** One service per line. A list, entered the way people actually type lists. */
  services: z.string().transform((value) =>
    value
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 20),
  ),
  ...Object.fromEntries(
    PORTFOLIO_TOPICS.map((topic) => [`kb_${topic}`, z.string().trim().max(20_000).optional()]),
  ),
});

/**
 * Portfolio: every box on the page in one Save. It is also what turns website drafts into the
 * rep's own words, so until this runs a draft has been shown to nobody but them.
 */
export async function savePortfolioAction(
  _previous: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const rep = await requireRep();
  const parsed = portfolioSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: firstIssue(parsed.error) };
  const offers = readOfferForm(formData);
  if (!offers) return { error: 'Check your offer fields and HTTPS example links.' };
  const { company_name, tagline, services } = parsed.data;

  const db = serviceClient();
  const setup = env.ONBOARDING_ENABLED ? await getSetup(rep.userId).catch(() => null) : null;
  const { data: business, error: readError } = await db
    .from('business_profiles')
    .select('website')
    .eq('user_id', rep.userId)
    .maybeSingle();
  if (readError) return { error: 'Could not load your portfolio.' };
  const result = await writeBusiness(db, rep.userId, {
    company_name,
    tagline,
    services,
    // Given in setup before there was a company to hang it on.
    ...(company_name && setup?.site && !business?.website ? { website: setup.site.url } : {}),
  });
  if (result === 'company_needed') return { error: COMPANY_NEEDED };
  if (result === 'failed') return { error: 'Could not save your portfolio.' };

  const topics = await Promise.all(
    PORTFOLIO_TOPICS.map((topic) => {
      const content = (parsed.data as Record<string, unknown>)[`kb_${topic}`];
      return typeof content === 'string' ? writeKnowledge(db, rep.userId, topic, content) : true;
    }),
  );
  if (topics.includes(false)) return { error: 'Some of that did not save. Try again.' };
  if ((await writeOffers(rep.userId, offers)) !== 'saved')
    return { error: 'Could not save your offers. Try again.' };

  // Kept, edited or cleared: the rep has decided, so the drafts are finished with.
  const site = setup?.site;
  let dismissed = true;
  if (site?.drafts && site.startedAt && formData.get('drafts_shown') === site.startedAt) {
    dismissed = await saveReading(
      rep.userId,
      { url: site.url, startedAt: site.startedAt },
      {
        status: 'kept',
        drafts: null,
      },
    ).catch(() => {
      console.error(JSON.stringify({ event: 'portfolio_drafts_mark_kept_failed' }));
      return false;
    });
  }

  revalidatePath('/settings');
  revalidatePath('/settings/card');
  revalidatePath('/settings/portfolio');
  return dismissed ? { saved: true } : { saved: true, warning: 'Drafts were not dismissed.' };
}

/** Portfolio: read the rep's own company website once more. Drafts only, nothing is published. */
export async function readWebsiteAction(
  _previous: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const rep = await requireRep();
  if (!env.ONBOARDING_ENABLED) return { error: 'This is not switched on yet.' };
  const url = publicWebsiteHref(withHttps(String(formData.get('site') ?? '')));
  if (!url) return { error: 'Paste your company website.' };
  const started = await startReading(rep.userId, url, { again: true });
  if (started !== 'reading') return { error: started.error };
  revalidatePath('/settings/portfolio');
  return {};
}

const unansweredId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const knowledgeSchema = z
  .object({
    topic: z.enum(['services', 'pricing', 'faq', 'about', 'niche', 'timeline', 'proof']),
    content: z.string().trim().max(20_000),
    unanswered_id: unansweredId.optional(),
    /** The rep's general rewording of a prospect's question; the original never leaves chat_unanswered. */
    public_question: z.string().trim().max(300).optional(),
  })
  .refine((value) => !value.unanswered_id || value.content.length > 0, 'Enter an answer.')
  .refine(
    (value) => !value.unanswered_id || Boolean(value.public_question),
    'Rewrite the question in general terms.',
  );

export async function saveKnowledgeAction(
  _previous: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const rep = await requireRep();

  const parsed = knowledgeSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: firstIssue(parsed.error) };

  const db = serviceClient();
  const { topic, content } = parsed.data;

  if (parsed.data.unanswered_id) {
    const { error } = await db.rpc('answer_chat_question', {
      p_id: parsed.data.unanswered_id,
      p_user_id: rep.userId,
      p_public_question: parsed.data.public_question!,
      p_answer: content,
      p_topic: topic,
    });
    if (error) {
      return {
        error: error.message.includes('knowledge_too_long')
          ? 'That topic is full. Shorten it in your knowledge base, then try again.'
          : 'Could not save that answer. The question may already be resolved.',
      };
    }
    revalidatePath('/settings');
    revalidatePath('/settings/portfolio');
    return { saved: true };
  }

  if (!(await writeKnowledge(db, rep.userId, topic, content)))
    return { error: 'Could not save that.' };

  revalidatePath('/settings');
  revalidatePath('/settings/portfolio');
  return { saved: true };
}

export async function dismissUnansweredAction(
  _previous: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const rep = await requireRep();
  const id = unansweredId.safeParse(formData.get('unanswered_id'));
  if (!id.success) return { error: 'Invalid question.' };

  // Locks the parent session and refuses one that is pending removal or gone.
  const { data, error } = await serviceClient().rpc('dismiss_chat_question', {
    p_id: id.data,
    p_user_id: rep.userId,
  });
  if (error || !data) return { error: 'Could not dismiss that question. Try refreshing.' };

  revalidatePath('/settings');
  revalidatePath('/settings/portfolio');
  return { saved: true };
}

const playbookSchema = z.object({
  id: z
    .string()
    .uuid()
    .optional()
    .or(z.literal('').transform(() => undefined)),
  problem: z.string().trim().min(2, 'Name the problem.').max(200),
  why: blank(300),
  check1: blank(200),
  check2: blank(200),
  check3: blank(200),
  resource_url: blank(300).refine(
    (v) => v === null || (v.startsWith('https://') && URL.canParse(v)),
    'The link must start with https://',
  ),
});

/** One playbook entry: what the rep tells a client about a problem. Shown to the prospect exactly as written. */
export async function savePlaybookAction(
  _previous: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const rep = await requireRep();
  const parsed = playbookSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: firstIssue(parsed.error) };

  const { id, problem, why, resource_url } = parsed.data;
  const checks = [parsed.data.check1, parsed.data.check2, parsed.data.check3].filter(
    (c): c is string => Boolean(c),
  );
  const row = { user_id: rep.userId, problem, why, checks, resource_url };

  const db = serviceClient();
  const { data: mine } = await db
    .from('playbook_entries')
    .select('id, problem')
    .eq('user_id', rep.userId);
  const sameProblem = (mine ?? []).find(
    (e) => e.problem.trim().toLowerCase() === problem.toLowerCase(),
  );

  // Editing an entry, or saving a problem that already has one, updates it.
  const targetId = id ?? sameProblem?.id;
  if (id && sameProblem && sameProblem.id !== id) {
    return { error: 'You already have an entry for that problem.' };
  }

  const { error } = targetId
    ? await db.from('playbook_entries').update(row).eq('id', targetId).eq('user_id', rep.userId)
    : await db.from('playbook_entries').insert(row);
  if (error) return { error: 'Could not save that.' };

  revalidatePath('/settings');
  revalidatePath('/settings/portfolio');
  revalidatePath('/settings/topics');
  return { saved: true };
}

export async function deletePlaybookAction(formData: FormData): Promise<void> {
  const rep = await requireRep();
  const id = z.string().uuid().safeParse(formData.get('id'));
  if (!id.success) return;
  if (!(await removeOfferTopic(rep.userId, id.data)))
    throw new Error('Could not delete that topic.');
  revalidatePath('/settings');
  revalidatePath('/settings/portfolio');
  revalidatePath('/settings/topics');
}

/** Each rep owns the optional form shown on their prospect note page. */
export async function saveContactFormAction(
  _previous: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const rep = await requireRep();
  let config: unknown;
  try {
    config = JSON.parse(String(formData.get('contact_form') ?? ''));
  } catch {
    return { error: 'Check your contact form and try again.' };
  }
  const parsed = contactFormSchema.safeParse(config);
  if (!parsed.success) return { error: firstIssue(parsed.error) };
  const { data, error } = await serviceClient()
    .from('profiles')
    .update({ contact_form: parsed.data })
    .eq('id', rep.userId)
    .select('id');
  if (error) return { error: 'Could not save your contact form.' };
  if (!data?.length) return { error: 'Save your name first, then set your contact form.' };
  revalidatePath('/settings');
  revalidatePath('/settings/page-writing');
  return { saved: true };
}

/** "How I follow up": the booking link (same checks as the profile) and up to 3 ordered channels. */
export async function saveFollowupAction(
  _previous: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const rep = await requireRep();
  const picked = String(formData.get('channels') ?? '')
    .split(',')
    .filter(Boolean);
  const prefs = buildFollowupPrefs(picked);
  if (!prefs) return { error: 'Pick between 1 and 3 ways for people to reach you.' };

  const db = serviceClient();
  const booking = await bookingChange(db, rep.userId, formData.get('booking_url'));
  if ('error' in booking) return { error: booking.error };

  const { data, error } = await db
    .from('profiles')
    .update({
      followup_prefs: prefs,
      ...(booking.bookingUrl !== undefined ? { booking_url: booking.bookingUrl } : {}),
    })
    .eq('id', rep.userId)
    .select('id');
  if (error) return { error: 'Could not save how you follow up.' };
  if (!data?.length) return { error: 'Save your name first, then set how you follow up.' };
  revalidatePath('/settings');
  revalidatePath('/settings/follow-up');
  revalidatePath('/settings/card');
  return { saved: true };
}

export async function setBookingAlertAction(enabled: boolean): Promise<SettingsState> {
  const { userId } = await requireRep();
  if (!env.RIGHT_MOMENT_ENABLED || typeof enabled !== 'boolean') {
    return { error: 'Could not save your notification setting.' };
  }
  const { data, error } = await serviceClient()
    .from('profiles')
    .update({ notify_booking_enabled: enabled })
    .eq('id', userId)
    .select('id')
    .maybeSingle();
  if (error || !data) return { error: 'Could not save your notification setting.' };
  revalidatePath('/settings/privacy');
  return { saved: true };
}

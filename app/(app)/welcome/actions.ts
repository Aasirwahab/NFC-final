'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requireRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { linkedinProfileHref } from '@/lib/domain/linkedin';
import { publicWebsiteHref } from '@/lib/domain/public-profile';
import { env } from '@/lib/env';
import { parseShowcaseUrl } from '@/lib/profile/showcase';
import { LAST_STEP, splitContact, withHttps } from '@/lib/rep/onboarding';
import { saveSetup } from '@/lib/rep/onboarding-store';
import { profileSchema } from '@/lib/schemas/profile';
import {
  bookingChange,
  writeBusiness,
  writeTopics,
  writeWorkLink,
} from '../settings/profile-write';
import { startReading } from '../settings/site-reading';

/**
 * First-time setup. Each screen saves into the same tables Settings edits, then moves the
 * saved step on, so closing the phone halfway loses at most the screen being typed on.
 * Every box may be left blank.
 */

export type StepResult = {
  ok: boolean;
  /** Under the box it belongs to; `form` is for the whole screen. */
  errors?: Partial<Record<string, string>>;
};

/** A slow booking site is not worth waiting for here: Settings checks again on the next edit. */
const BOOKING_PATIENCE_MS = 2_500;
const NOT_SAVED: StepResult = { ok: false, errors: { form: 'Could not save. Try again.' } };

const text = (form: FormData, name: string, max = 300) =>
  String(form.get(name) ?? '')
    .trim()
    .slice(0, max);

async function saveAbout(userId: string, form: FormData): Promise<StepResult> {
  const name = text(form, 'name', 120);
  const role = profileSchema.shape.title.safeParse(text(form, 'role', 120));
  const fullName = profileSchema.shape.full_name.safeParse(name);
  if (name && !fullName.success)
    return { ok: false, errors: { name: fullName.error.issues[0]!.message } };
  if (!role.success) return { ok: false, errors: { role: role.error.issues[0]!.message } };

  const db = serviceClient();
  // Sign-up already saved a name; a blank box means "leave it", never "erase it".
  const { data, error } = fullName.success
    ? await db
        .from('profiles')
        .upsert({ id: userId, full_name: fullName.data, title: role.data }, { onConflict: 'id' })
        .select('id')
    : await db.from('profiles').update({ title: role.data }).eq('id', userId).select('id');
  if (error) return NOT_SAVED;
  if (!data?.length && role.data) return { ok: false, errors: { name: 'Add your name.' } };

  const company = text(form, 'company', 160);
  if (company && (await writeBusiness(db, userId, { company_name: company })) !== 'saved')
    return NOT_SAVED;
  return { ok: true };
}

async function saveReach(userId: string, form: FormData): Promise<StepResult> {
  const errors: NonNullable<StepResult['errors']> = {};
  const linkedinText = text(form, 'linkedin');
  const linkedin = linkedinText ? linkedinProfileHref(withHttps(linkedinText)) : null;
  if (linkedinText && !linkedin)
    errors.linkedin = 'Paste your own profile, like linkedin.com/in/you.';

  const websiteText = text(form, 'website');
  const website = websiteText ? publicWebsiteHref(withHttps(websiteText)) : null;
  if (websiteText && (!website || !new URL(website).hostname.includes('.')))
    errors.website = 'Check this link.';
  else if (website && /(^|\.)(linkedin\.com|lnkd\.in)$/i.test(new URL(website).hostname))
    errors.website = 'Use your company website here.';

  const workText = text(form, 'work');
  const work = workText ? parseShowcaseUrl(withHttps(workText)) : null;
  if (workText && !work) errors.work = 'Check this link.';

  const contactText = text(form, 'contact');
  const contact = splitContact(contactText);
  if (contactText && !contact) errors.contact = 'Enter a phone number or an email.';

  const db = serviceClient();
  const booking = await bookingChange(
    db,
    userId,
    withHttps(text(form, 'booking')).replace(/^http:/i, 'https:'),
    BOOKING_PATIENCE_MS,
  );
  if ('error' in booking) errors.booking = booking.error;
  if (Object.keys(errors).length || 'error' in booking) return { ok: false, errors };

  // The box shows the email, or the phone when there is none: only that one is replaced.
  const { data: before, error: readError } = await db
    .from('profiles')
    .select('contact_email, phone')
    .eq('id', userId)
    .maybeSingle();
  if (readError) return NOT_SAVED;
  const shown = before?.contact_email ? 'contact_email' : 'phone';
  const contactPatch =
    contactText === (before?.[shown] ?? '')
      ? {}
      : {
          [shown]: null,
          ...(contact?.contact_email ? { contact_email: contact.contact_email } : {}),
          ...(contact?.phone ? { phone: contact.phone } : {}),
        };

  const { data, error } = await db
    .from('profiles')
    .update({
      linkedin_url: linkedin,
      ...(booking.bookingUrl !== undefined ? { booking_url: booking.bookingUrl } : {}),
      ...contactPatch,
    })
    .eq('id', userId)
    .select('id');
  if (error) return NOT_SAVED;
  if (!data?.length) return { ok: false, errors: { form: 'Go back and add your name first.' } };

  if (!(await writeWorkLink(db, userId, work))) return NOT_SAVED;
  // Without a company there is nowhere to put the website yet: it waits with the drafts.
  if ((await writeBusiness(db, userId, { website })) === 'failed') return NOT_SAVED;
  if (!website) {
    if (!(await saveSetup(userId, { site_url: null, site_status: null, site_drafts: null })))
      return NOT_SAVED;
  } else {
    const started = await startReading(userId, website);
    if (started !== 'reading')
      console.error(JSON.stringify({ event: 'site_reading_not_started', error: started.error }));
  }
  return { ok: true };
}

const topicsSchema = z.array(z.string().trim().min(2).max(200)).max(20);

async function saveTopicsStep(userId: string, form: FormData): Promise<StepResult> {
  const topics = topicsSchema.safeParse(form.getAll('topic'));
  if (!topics.success) return { ok: false, errors: { form: 'Pick up to 20 short topics.' } };
  return (await writeTopics(serviceClient(), userId, topics.data)) ? { ok: true } : NOT_SAVED;
}

const SAVERS = [saveAbout, saveReach, saveTopicsStep];

/** Next: saves this screen and remembers the one after it. */
export async function saveStepAction(step: number, form: FormData): Promise<StepResult> {
  const rep = await requireRep();
  const save = SAVERS[step];
  if (!env.ONBOARDING_ENABLED || !save) return NOT_SAVED;
  try {
    // The row comes first: reading a website looks for it.
    if (!(await saveSetup(rep.userId, { step }))) return NOT_SAVED;
    const result = await save(rep.userId, form);
    if (!result.ok) return result;
    const next = step + 1;
    if (
      !(await saveSetup(rep.userId, {
        step: next,
        ...(next === LAST_STEP ? { finished_at: new Date().toISOString() } : {}),
      }))
    )
      return NOT_SAVED;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'setup_step_failed',
        step,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return NOT_SAVED;
  }
  refreshScreens();
  return { ok: true };
}

/** Skip setup: keeps whatever on this screen is usable, and never comes back by itself. */
export async function skipSetupAction(step: number, form: FormData): Promise<StepResult> {
  const rep = await requireRep();
  if (!env.ONBOARDING_ENABLED) return NOT_SAVED;
  await SAVERS[step]?.(rep.userId, form).catch(() => NOT_SAVED);
  const saved = await saveSetup(rep.userId, {
    step: LAST_STEP,
    finished_at: new Date().toISOString(),
  }).catch(() => false);
  if (!saved) return NOT_SAVED;
  refreshScreens();
  return { ok: true };
}

function refreshScreens() {
  revalidatePath('/welcome');
  revalidatePath('/settings');
  revalidatePath('/settings/card');
  revalidatePath('/settings/portfolio');
  revalidatePath('/settings/topics');
}

/** Done with the practice person, or never wanted them. One word changes; there is no one to delete. */
export async function closePracticeAction(form: FormData): Promise<void> {
  const rep = await requireRep();
  const practice = form.get('practice') === 'done' ? 'done' : 'removed';
  const { error } = await serviceClient()
    .from('rep_setup')
    .update({ practice })
    .eq('user_id', rep.userId);
  if (error) throw new Error(`practice update failed: ${error.message}`);
  revalidatePath('/dashboard');
  redirect('/dashboard');
}

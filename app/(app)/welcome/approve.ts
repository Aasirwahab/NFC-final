'use server';
import { revalidatePath } from 'next/cache';
import { requireRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { getProfile } from '@/lib/db/rep';
import { env } from '@/lib/env';
import { checkFacts, slots, topicSlots, type Facts } from '@/lib/rep/setup-ai';
import { setupContact } from '@/lib/rep/setup-contact';
import { checkPhoto, ownPhotoPath } from '@/lib/profile/photo';
import { hasOffer, readOfferForm, type OfferFields } from '@/lib/rep/offer-fields';
import { loadOffers, writeOffers } from '@/lib/rep/offer-store';
import { checkRateLimit } from '@/lib/security/rate-limit';
import {
  bookingChange,
  writeBusiness,
  writeTopics,
  type BusinessPatch,
} from '../settings/profile-write';

const retry = 'Could not save. Your edits are here. Try again.';
type Batch = {
  business?: BusinessPatch;
  cards?: OfferFields[];
  topics?: string[];
  proof?: string;
  faq?: string;
  reading?: string;
  reviewedSite?: string;
};

export async function approveSetup(
  owner: string,
  changes: Facts | null,
  displayed: string,
  photo?: string,
  reading?: string,
) {
  const { userId } = await requireRep();
  if (owner !== userId) return 'Account changed. Reopen setup.';
  if (!env.ONBOARDING_ENABLED || !(await checkRateLimit('profile', userId)).allowed) return retry;
  const db = serviceClient();
  if (!changes) {
    const { error } = await db.rpc('approve_setup', { p_user_id: userId, p_data: { skip: true } });
    if (error) return retry;
    revalidatePath('/dashboard');
    return null;
  }
  const { accepted: v, refused } = checkFacts(changes, true);
  const bad = Object.keys(refused)[0];
  if (bad) return bad.replaceAll('_', ' ') + ' — ' + refused[bad];
  const before = await getProfile(userId);
  const profile: Record<string, string | null> = {};
  if ('name' in v) {
    if (!v.name) return 'Add your name.';
    profile.full_name = v.name;
  } else if (!before) return 'Add your name.';
  if ('role' in v) profile.title = v.role || null;
  if ('contact' in v) {
    const change = setupContact(before, displayed, v.contact);
    if (!change.ok) return change.errors.contact;
    Object.assign(profile, change.patch);
  }
  if ('linkedin' in v) profile.linkedin_url = v.linkedin || null;
  if ('booking_link' in v) {
    const booking = await bookingChange(db, userId, v.booking_link!, 2500);
    if ('error' in booking) return booking.error;
    if (booking.bookingUrl !== undefined) profile.booking_url = booking.bookingUrl;
  }
  const batch: Batch = {};
  if (reading) {
    batch.reading = reading;
    if ('website' in v) batch.reviewedSite = v.website;
  }
  if ('company' in v || 'website' in v || 'one_line' in v) {
    const result = await writeBusiness(
      db,
      userId,
      {
        ...('company' in v ? { company_name: v.company } : {}),
        ...('website' in v ? { website: v.website || null } : {}),
        ...('one_line' in v ? { tagline: v.one_line || null } : {}),
      },
      batch,
    );
    if (result === 'failed') return retry;
    if (result === 'company_needed')
      return 'Keep your saved company name or change it in Portfolio.';
  }
  if ('proof' in v) batch.proof = v.proof;
  const pairs = slots
    .map((i) => [v['question' + i], v['answer' + i]].filter(Boolean).join('\n'))
    .filter(Boolean);
  if (pairs.length) batch.faq = pairs.join('\n\n');
  const cards: OfferFields[] = [];
  for (const i of topicSlots) {
    const card = {
      topic: v['topic' + i] || '',
      headline: v['headline' + i] || '',
      price: v['price' + i] || '',
      example: v['example_link' + i] || '',
      steps: slots.map((j) => v['step' + i + '_' + j] || ''),
    };
    if (!card.topic && hasOffer(card)) return 'Add a topic for offer ' + i + '.';
    if (card.topic) cards.push(card);
  }
  if (cards.length) {
    const form = new FormData();
    form.set('offers', JSON.stringify({ cards }));
    const parsed = readOfferForm(form);
    if (!parsed) return 'Check for repeated topics.';
    const previous = await loadOffers(userId);
    if (
      cards.some((c) =>
        previous.cards.some(
          (old) => old.topic.toLowerCase() === c.topic.toLowerCase() && hasOffer(old),
        ),
      )
    )
      return 'That offer exists. Edit it in My topics.';
    await writeTopics(
      db,
      userId,
      cards.map((c) => c.topic),
      batch,
    );
    await writeOffers(userId, { cards: parsed.cards.filter(hasOffer) }, undefined, batch);
  }
  const bucket = db.storage.from('avatars');
  let path = '';
  if (photo) {
    if (!photo.startsWith('data:image/jpeg;base64,')) return 'Choose another photo.';
    const bytes = Buffer.from(photo.slice(23), 'base64');
    if (!checkPhoto(bytes).ok) return 'Choose another photo.';
    path = userId + '/' + crypto.randomUUID() + '.jpg';
    if ((await bucket.upload(path, bytes, { contentType: 'image/jpeg' })).error) return retry;
    profile.photo_url = bucket.getPublicUrl(path).data.publicUrl;
  }
  const { error } = await db.rpc('approve_setup', {
    p_user_id: userId,
    p_data: {
      ...batch,
      profile,
      old_email: before?.contact_email ?? null,
      old_phone: before?.phone ?? null,
    },
  });
  if (path) {
    const old = ownPhotoPath(before?.photo_url ?? null, bucket.getPublicUrl('').data.publicUrl);
    const remove = error ? path : old;
    if (remove?.startsWith(userId + '/')) await bucket.remove([remove]).catch(() => null);
  }
  if (error) return retry;
  for (const url of [
    '/settings',
    '/settings/card',
    '/settings/portfolio',
    '/settings/topics',
    '/dashboard',
  ])
    revalidatePath(url);
  return null;
}

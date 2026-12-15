import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { generateCode } from '@/lib/domain/codes';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { tagUrl } from '@/lib/cards/urls';
import { checkRateLimit } from '@/lib/security/rate-limit';
import { screenQrExpiresAt, type ScreenQr } from '@/lib/cards/screen';
import { parseBookingUrl } from '@/lib/booking/link';
import { parseFollowupPrefs } from '@/lib/domain/followup-prefs';
import { emailHref, phoneHref } from '@/lib/landing/contact-links';

const requestSchema = z.strictObject({});

export const POST = withRep(async (rep, request) => {
  const limit = await checkRateLimit('screenIssue', rep.userId);
  if (!limit.allowed) {
    return json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'retry-after': String(Math.max(1, limit.retryAfter)) } },
    );
  }
  if (!requestSchema.safeParse(await readJson(request)).success)
    return fail('invalid_request', 400);
  const db = serviceClient();
  const { data: profile, error: profileError } = await db
    .from('profiles')
    .select('full_name, title, photo_url, phone, contact_email, booking_url, followup_prefs')
    .eq('id', rep.userId)
    .maybeSingle();
  if (profileError) return fail('temporarily_unavailable', 503);
  // The prospect page only needs a profile with a name (lib/db/landing.ts repFace); a photo is optional.
  if (!profile?.full_name?.trim()) return fail('profile_incomplete', 409);

  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: card, error } = await db
      .rpc('issue_screen_card', { p_user_id: rep.userId, p_code: generateCode(randomBytes) })
      .maybeSingle();
    if (error?.code === '23505') continue;
    if (error) return fail('temporarily_unavailable', 503);
    if (!card)
      return json({ error: 'rate_limited' }, { status: 429, headers: { 'retry-after': '600' } });
    if (!card.screen_issued_at) throw new Error('screen_qr_issue_failed');

    const url = tagUrl(env.NEXT_PUBLIC_APP_URL, card.code) + '/scan';
    const svg = await QRCode.toString(url, {
      type: 'svg',
      margin: 4,
      width: 512,
      color: { dark: '#000000', light: '#ffffff' },
    });
    return json<ScreenQr>(
      {
        code: card.code,
        url,
        svg,
        expiresAt: new Date(screenQrExpiresAt(card.screen_issued_at)).toISOString(),
        gaps: {
          photo: !profile.photo_url,
          title: !profile.title?.trim(),
          // What a visitor can actually use, with the same rules as the public page.
          contact:
            !(parseFollowupPrefs(profile.followup_prefs).phone_off
              ? null
              : phoneHref(profile.phone)) &&
            !emailHref(profile.contact_email) &&
            !parseBookingUrl(profile.booking_url),
        },
      },
      { headers: { 'cache-control': 'no-store' } },
    );
  }
  throw new Error('screen_qr_code_collision');
});

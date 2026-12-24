import type { CardLead } from '@/lib/domain/card-lead';
import type { cookies } from 'next/headers';
import type { serviceClient } from '@/lib/db/service';
import { contactToken, contactTokenHash, prospectAnswerHash, queueContactAlert } from './contact';
import { setProspectCookie } from './cookies';
import { emailConfigured } from '@/lib/email/mailer';
import { after } from 'next/server';
import { kickWorkers } from '@/lib/jobs/kick';

export async function pageContact(
  db: ReturnType<typeof serviceClient>,
  jar: Awaited<ReturnType<typeof cookies>>,
  target: {
    code: string;
    userId: string;
    sessionId: string | null;
    screen: boolean;
  },
  details: {
    contact: string;
    consentVersion: string;
    kind?: string;
    channel?: string;
    bestTime?: string | null;
    requestHash?: string;
    separate?: CardLead;
    deferAlert?: boolean;
  },
) {
  const { code, userId, sessionId, screen } = target;
  const held = prospectAnswerHash(code, screen && sessionId ? sessionId : undefined, jar);
  const token = held ? null : contactToken();
  const notify = !details.deferAlert && emailConfigured();
  const result = await db.rpc('save_page_contact', {
    p_code: code,
    p_user_id: userId,
    p_session_id: sessionId,
    p_screen: screen,
    p_answer_token_hash: held ?? contactTokenHash(token!)!,
    p_visit_token_hash: contactTokenHash(jar.get('prospect_visit')?.value),
    p_requester_token_hash:
      details.requestHash ?? contactTokenHash(jar.get('prospect_requests')?.value),
    p_consent_version: details.consentVersion,
    p_notify: notify,
    p_contact_value: details.contact,
    p_separate: details.separate ?? null,
    p_kind: details.kind ?? null,
    p_channel: details.channel ?? 'email',
    p_best_time: details.bestTime ?? null,
  });
  if (!result.error && result.data && ['saved', 'separate'].includes(result.data.status)) {
    if (token) setProspectCookie(jar, 'prospect_answers', token, code);
    if (details.deferAlert) return result;
    if (result.data.status === 'saved' && sessionId) await queueContactAlert(sessionId, userId);
    else if (notify) startCardAlert();
  }
  return result;
}

export function startCardAlert() {
  after(async () => {
    await kickWorkers().catch(() => console.error('card lead alert deferred'));
  });
}

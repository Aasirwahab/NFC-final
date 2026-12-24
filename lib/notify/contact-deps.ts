import 'server-only';
import { LEAD_IDENTITY_COLUMNS, leadLabel } from '@/lib/domain/lead-label';
import { serviceClient } from '@/lib/db/service';
import type { RequestChannel, RequestKind } from '@/lib/domain/prospect-requests-view';
import { parseContactFormAnswers } from '@/lib/domain/contact-form';
import { sendEmail } from '@/lib/email/mailer';
import { env } from '@/lib/env';
import type { AlertKind, NotifyContactDeps } from './contact';

const alertEvent: Record<AlertKind, string> = {
  contact: 'contact_alert_sent',
  request: 'request_alert_sent',
};

export function productionNotifyContactDeps(): NotifyContactDeps {
  const db = serviceClient();
  return {
    async load(sessionId, kind) {
      const { data: session, error } = await db
        .from('sessions')
        .select(
          `status, erasure_requested_at, user_id, prospect_name, prospect_company, prospect_submitted_email, prospect_submitted_phone, prospect_consent_at, ${LEAD_IDENTITY_COLUMNS}`,
        )
        .eq('id', sessionId)
        .maybeSingle();
      if (error) throw new Error(`contact alert session load failed: ${error.code}`);
      // A pending removal: nothing about this prospect goes to anyone until it is restored.
      if (!session || session.erasure_requested_at) return null;

      const [
        { data: profile, error: profileError },
        { data: user, error: userError },
        { data: request, error: requestError },
      ] = await Promise.all([
        db.from('profiles').select('full_name').eq('id', session.user_id).maybeSingle(),
        db.auth.admin.getUserById(session.user_id),
        kind === 'request'
          ? db
              .from('prospect_requests')
              .select('id, kind, channel, contact_value, consent_at, status')
              .eq('session_id', sessionId)
              .eq('status', 'open')
              // Not yet alerted: the durable record that makes the cron sweep safe.
              .is('alert_sent_at', null)
              .order('created_at', { ascending: false })
              .order('id', { ascending: false })
              .limit(1)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ]);
      if (profileError || userError || requestError) throw new Error('contact alert lookup failed');
      // A withdrawn or completed request no longer needs an alert; the contact form's
      // alert is independent of any request.
      const openRequest = request;
      if (kind === 'request' && !openRequest) return null;
      let copyFailed = false;
      if (!openRequest && session.prospect_consent_at) {
        const failure = await db
          .from('session_events')
          .select('id')
          .eq('session_id', sessionId)
          .eq('type', 'page_email_failed')
          .eq('meta->>consent_at', session.prospect_consent_at)
          .limit(1)
          .maybeSingle();
        if (failure.error) throw new Error('Copy outcome lookup failed');
        copyFailed = Boolean(failure.data);
      }
      const answers = parseContactFormAnswers(session.prospect_form_answers);
      const fullName = profile?.full_name?.trim() || 'there';
      return {
        status: session.status,
        to: user?.user?.email ?? null,
        repFirstName: fullName.split(/\s+/)[0] ?? fullName,
        prospectName: leadLabel(session),
        email: openRequest
          ? openRequest.channel === 'email'
            ? openRequest.contact_value
            : null
          : session.prospect_submitted_email,
        phone: openRequest
          ? openRequest.channel !== 'email' && openRequest.channel !== 'linkedin'
            ? openRequest.contact_value
            : null
          : session.prospect_submitted_phone,
        linkedin: openRequest?.channel === 'linkedin' ? openRequest.contact_value : null,
        copyFailed,
        answers: openRequest ? [] : answers,
        consentAt: openRequest?.consent_at ?? session.prospect_consent_at,
        requestId: openRequest?.id,
        request: openRequest
          ? {
              kind: openRequest.kind as RequestKind,
              channel: openRequest.channel as RequestChannel,
            }
          : undefined,
      };
    },
    async lastAlertAt(sessionId, kind) {
      const { data, error } = await db
        .from('session_events')
        .select('occurred_at')
        .eq('session_id', sessionId)
        .eq('type', alertEvent[kind])
        .order('occurred_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`contact alert history load failed: ${error.code}`);
      return data?.occurred_at ?? null;
    },
    async alreadyAlerted(sessionId, kind, consentAt) {
      const { data, error } = await db
        .from('session_events')
        .select('id')
        .eq('session_id', sessionId)
        .eq('type', alertEvent[kind])
        .eq('meta->>consent_at', consentAt)
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`contact alert history load failed: ${error.code}`);
      return Boolean(data);
    },
    async recordAlert(sessionId, kind, consentAt, requestId) {
      // Stamp the request first: that is what stops a re-send, whatever happens next.
      if (kind === 'request' && requestId) {
        const { error: stampError } = await db
          .from('prospect_requests')
          .update({ alert_sent_at: new Date().toISOString() })
          .eq('id', requestId)
          .is('alert_sent_at', null);
        if (stampError) throw new Error(`contact alert stamp failed: ${stampError.code}`);
      }
      const { error } = await db
        .from('session_events')
        .insert({ session_id: sessionId, type: alertEvent[kind], meta: { consent_at: consentAt } });
      if (error) throw new Error(`contact alert record failed: ${error.code}`);
    },
    send: sendEmail,
    appUrl: env.NEXT_PUBLIC_APP_URL,
    log(event, details) {
      console.log(JSON.stringify({ event, ...details }));
    },
  };
}

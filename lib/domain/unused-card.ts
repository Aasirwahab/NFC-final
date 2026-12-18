import type { Row } from '@/lib/db/types';
export function unusedCard(session: Row<'sessions'>) {
  return Boolean(
    session.status === 'active' &&
    session.card_id &&
    !session.erasure_requested_at &&
    !session.view_count &&
    !session.first_viewed_at &&
    !session.last_viewed_at &&
    !session.prospect_visit_token_hash &&
    !session.prospect_answer_token_hash &&
    !session.prospect_consent_at &&
    !session.details_completed_at &&
    !session.problems?.length &&
    !session.prospect_form_answers &&
    !session.prospect_picked_problems?.length &&
    !session.chat_response_count &&
    !session.followup_sent_at &&
    !session.followup_outcome &&
    ![
      session.prospect_name,
      session.prospect_company,
      session.prospect_email,
      session.prospect_phone,
      session.linkedin_url,
      session.prospect_website,
      session.prospect_submitted_email,
      session.prospect_submitted_phone,
      session.memorable_info,
      session.custom_problems,
      session.rep_pitch,
      session.pitch_guidance,
    ].some((v) => v?.trim()),
  );
}

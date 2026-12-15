/**
 * `jobs.last_error` values that mark a job cancelled on purpose (status 'dead', no failure).
 * They are written by SQL: removal_requested by prospect_remove_session and by the job functions
 * when the session is pending removal, session_voided by void_session, card_released by
 * release_card, daily_budget by the budget refusal, and no_conversation when a rep clears a
 * card-free lead's conversation. The health check and the alerts must not count them as dead jobs.
 */
export const INTENTIONAL_CANCEL_REASONS = [
  'removal_requested',
  'session_voided',
  'card_released',
  'daily_budget',
  'no_conversation',
] as const;

/** PostgREST `or` filter: a dead job that was NOT an intentional cancel (null error counts). */
export const NOT_CANCELLED_FILTER = `last_error.is.null,last_error.not.in.(${INTENTIONAL_CANCEL_REASONS.join(',')})`;

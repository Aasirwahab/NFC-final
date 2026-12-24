export type FinderSuggestion =
  | { status: 'looking' | 'none' | 'unavailable' }
  | { status: 'found' | 'accepted'; email: string; jobId: string };

/** Opens a draft for the rep to send, including the source and a way to object. */
export function foundEmailDraft(email: string) {
  const subject = 'Following up after we met';
  const body =
    'Good to meet you.\n\nI found your work email through Anymail Finder for this follow-up. ' +
    'If you would rather not hear from me, reply and let me know. ' +
    'Privacy notice: https://insignar.com/privacy';
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

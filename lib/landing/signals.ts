export const copyFailure = 'Copy not sent. Please email the visitor.';

export const feedbackSignals = [
  ['useful', 'page_useful', 'Found the page useful'],
  ['unclear', 'page_unclear', 'Found the page unclear'],
  ['booking-help', 'page_booking_help', 'Reported trouble booking'],
  ['visible-30', 'page_visible_30', 'Page visible for at least 30 seconds'],
  ['visible-120', 'page_visible_120', 'Page visible for at least 2 minutes'],
] as const;

export const tapSignals = [
  ['booking_opened', 'Opened booking link'],
  ['linkedin_opened', 'Opened LinkedIn link'],
  ['example_opened', 'Opened example'],
] as const;

export const signalLabels = new Map<string, string>([
  ...feedbackSignals.map(([, type, label]) => [type, label] as const),
  ['page_email_failed', copyFailure],
  ...tapSignals,
]);

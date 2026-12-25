/** The three tabs of one lead. PURE: safe to import from browser components. */
export const leadTabs = ['follow', 'details', 'page'] as const;
export type LeadTab = (typeof leadTabs)[number];

export const leadTabLabels: Record<LeadTab, string> = {
  follow: 'Follow up',
  details: 'Details',
  page: 'Their page',
};

/**
 * The tab to show on the edit screen. `?tab=` wins when it names Follow up or Details; otherwise
 * Follow up opens when the lead has a saved conversation (the follow-up dock exists), and
 * Details when it does not (there is nothing to follow up yet).
 */
export function resolveTab(
  param: string | null | undefined,
  hasFollowUp: boolean,
): 'follow' | 'details' {
  if (param === 'follow' || param === 'details') return param;
  return hasFollowUp ? 'follow' : 'details';
}

/** The edit screen's address for a tab; the preview is its own page. */
export function tabHref(sessionId: string, tab: LeadTab): string {
  const base = `/sessions/${encodeURIComponent(sessionId)}`;
  return tab === 'page' ? `${base}/preview` : `${base}/edit?tab=${tab}`;
}

/**
 * The Details shortcut for a missing email address. `return=follow` asks the Details form to
 * come back to Follow up after the rep saves (the form must honour it; it is ignored otherwise).
 */
export function emailEntryHref(sessionId: string): string {
  return `${tabHref(sessionId, 'details')}&return=follow#email`;
}

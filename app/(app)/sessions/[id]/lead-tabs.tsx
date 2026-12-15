'use client';

import { createContext, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import signal from '../../signal.module.css';
import { leadTabLabels, leadTabs, resolveTab, tabHref, type LeadTab } from '@/lib/domain/lead-tabs';

/** The tab on show, for anything inside a tab that must act only while it is visible. */
export const ActiveTab = createContext<LeadTab>('follow');

/**
 * Follow up · Details · Their page. Follow up and Details are two views of the same edit screen
 * (they switch in place, so nothing typed is lost); Their page is its own screen. Each tab is a
 * real link, so it opens, copies and goes Back like one.
 */
export function LeadTabs({
  id,
  current,
  onSelect,
  onPreview,
}: {
  id: string;
  current: LeadTab;
  /** Switch between the edit screen's own tabs without leaving it. */
  onSelect?: (tab: 'follow' | 'details') => void;
  onPreview?: () => boolean;
}) {
  return (
    <nav className={signal.leadTabs} aria-label="Lead">
      {leadTabs.map((tab) => (
        <Link
          key={tab}
          href={tabHref(id, tab)}
          aria-current={current === tab ? 'page' : undefined}
          onNavigate={(event) => {
            if (tab === 'page') {
              if (onPreview?.()) event.preventDefault();
            } else if (onSelect) {
              event.preventDefault();
              onSelect(tab);
            }
          }}
        >
          {leadTabLabels[tab]}
        </Link>
      ))}
    </nav>
  );
}

/**
 * The edit screen's tab, kept in the address (?tab=) so Back returns to the tab before. Switching
 * pushes a history entry; Back and Forward read it again. The server's answer is the first render.
 */
export function useLeadTab(initial: 'follow' | 'details', hasFollowUp: boolean) {
  const [tab, setTab] = useState(initial);
  useEffect(() => {
    const sync = () =>
      setTab(resolveTab(new URLSearchParams(window.location.search).get('tab'), hasFollowUp));
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, [hasFollowUp]);
  const select = useCallback((next: 'follow' | 'details') => {
    setTab(next);
    const url = new URL(window.location.href);
    if (url.searchParams.get('tab') === next) return;
    url.searchParams.set('tab', next);
    window.history.pushState(null, '', url.search);
  }, []);
  return [tab, select] as const;
}

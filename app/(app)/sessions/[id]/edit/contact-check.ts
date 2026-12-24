'use client';

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';

export const CONTACT_CHECK_MS = 15_000;
export const ASK_CHANGED = 'This request has changed or was cancelled. Refreshing.';
export const CHECK_FAILED = 'Could not check this request. Please try again in a moment.';

type Check = {
  key: string;
  until: number;
  pending: boolean;
  offerLink: boolean;
};

/** A confirmation belongs to one action and is invalidated before its next check starts. */
export function useContactCheck({
  key,
  initialUntil = 0,
  checkOnShow = true,
  check,
  confirmed,
  rejected,
}: {
  key: string | null;
  initialUntil?: number;
  checkOnShow?: boolean;
  check: () => Promise<string | null>;
  confirmed?: () => void;
  rejected: (message: string, refresh: boolean) => void;
}) {
  const current = useRef<Check | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [offeredFor, setOfferedFor] = useState<string | null>(null);

  useLayoutEffect(
    () => () => {
      current.current = null;
      clearTimeout(timer.current);
    },
    [key],
  );

  function fresh() {
    if (!key) return false;
    const last = current.current;
    return Date.now() < (last?.key === key ? last.until : initialUntil);
  }

  function invalidate() {
    current.current = key ? { key, until: 0, pending: false, offerLink: false } : null;
    clearTimeout(timer.current);
    setOfferedFor(null);
  }

  function offerUntil(key: string, until: number) {
    setOfferedFor(key);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOfferedFor(null), until - Date.now());
  }

  function showLink() {
    if (!key || !fresh()) return;
    const last = current.current;
    const until = last?.key === key ? last.until : initialUntil;
    offerUntil(key, until);
  }

  async function verify(offerLink: boolean, force = false) {
    if (!key) return;
    if (!force && current.current?.key === key && current.current.pending) {
      if (offerLink) current.current.offerLink = true;
      return;
    }
    const started = Date.now();
    const attempt = { key, until: 0, pending: true, offerLink };
    current.current = attempt;
    clearTimeout(timer.current);
    setOfferedFor(null);
    try {
      const reason = await check();
      if (current.current !== attempt) return;
      if (reason) {
        rejected(reason, true);
        return;
      }
      const until = started + CONTACT_CHECK_MS;
      if (Date.now() >= until) {
        if (attempt.offerLink) rejected(CHECK_FAILED, false);
        return;
      }
      attempt.until = until;
      confirmed?.();
      if (attempt.offerLink) offerUntil(key, until);
    } catch {
      if (current.current === attempt) rejected(CHECK_FAILED, false);
    } finally {
      attempt.pending = false;
    }
  }

  const checkInBackground = useEffectEvent((force: boolean) => {
    void verify(false, force);
  });
  useEffect(() => {
    if (!key) return;
    let active = true;
    const visible = () => {
      if (document.visibilityState === 'visible') checkInBackground(true);
    };
    if (checkOnShow)
      queueMicrotask(() => {
        if (active && document.visibilityState === 'visible') checkInBackground(false);
      });
    document.addEventListener('visibilitychange', visible);
    const pageShown = (event: PageTransitionEvent) => {
      if (event.persisted) checkInBackground(true);
    };
    window.addEventListener('pageshow', pageShown);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pageshow', pageShown);
    };
  }, [key, checkOnShow]);

  return {
    fresh,
    verify,
    invalidate,
    showLink,
    hideLink: () => setOfferedFor(null),
    offerLink: key !== null && offeredFor === key,
  };
}

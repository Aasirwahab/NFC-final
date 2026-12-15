'use client';

import { createContext, useCallback, useContext, useMemo, useState } from 'react';

/**
 * Chains the page's actions: once the contact is saved, the calendar is one tap away.
 * Outside a provider (the portfolio and holding pages) it does nothing and costs nothing.
 */
type Chain = {
  saved: boolean;
  markSaved(): void;
  /** Counts up each time something asks for the calendar; the booking opens on the first. */
  bookRequests: number;
  requestBook(): void;
};

const Ctx = createContext<Chain>({
  saved: false,
  markSaved() {},
  bookRequests: 0,
  requestBook() {},
});

export function CtaChainProvider({ children }: { children: React.ReactNode }) {
  const [saved, setSaved] = useState(false);
  const [bookRequests, setBookRequests] = useState(0);
  const markSaved = useCallback(() => setSaved(true), []);
  const requestBook = useCallback(() => setBookRequests((n) => n + 1), []);
  const value = useMemo(
    () => ({ saved, markSaved, bookRequests, requestBook }),
    [saved, markSaved, bookRequests, requestBook],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useCtaChain = () => useContext(Ctx);

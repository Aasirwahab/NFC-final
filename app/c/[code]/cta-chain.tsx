'use client';

import { createContext, useCallback, useContext, useMemo, useState } from 'react';

/**
 * Chains the page's actions: once the contact is saved, the calendar is one tap away.
 * Outside a provider (the portfolio and holding pages) it does nothing and costs nothing.
 */
type Chain = {
  rightMoment: boolean;
  saved: boolean;
  markSaved(): void;
  /** Counts up each time something asks for the calendar; the booking opens on the first. */
  bookRequests: number;
  requestBook(): void;
  closeBook(): void;
};

const Ctx = createContext<Chain>({
  rightMoment: false,
  saved: false,
  markSaved() {},
  bookRequests: 0,
  requestBook() {},
  closeBook() {},
});

export function CtaChainProvider({
  children,
  rightMoment = false,
}: {
  children: React.ReactNode;
  rightMoment?: boolean;
}) {
  const [saved, setSaved] = useState(false);
  const [bookRequests, setBookRequests] = useState(0);
  const markSaved = useCallback(() => setSaved(true), []);
  const requestBook = useCallback(() => setBookRequests((n) => n + 1), []);
  const closeBook = useCallback(() => setBookRequests(0), []);
  const value = useMemo(
    () => ({ rightMoment, saved, markSaved, bookRequests, requestBook, closeBook }),
    [rightMoment, saved, markSaved, bookRequests, requestBook, closeBook],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useCtaChain = () => useContext(Ctx);

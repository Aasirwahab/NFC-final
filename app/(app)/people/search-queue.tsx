'use client';

import { useSyncExternalStore, type ComponentProps } from 'react';
import { NextContact, peopleQuery, type PeopleNav } from './next-contact';

// Only in the current document. Never put a person's name or note in a route or storage.
type Queue = { owner: string; scope: string; search: string; ids: string[] };
let queue: Queue | null = null;
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function rememberSearch(owner: string, nav: PeopleNav, search: string, ids: string[]) {
  queue = search.trim() && ids.length ? { owner, scope: peopleQuery(nav), search, ids } : null;
  listeners.forEach((fn) => fn());
}
export function searchPosition(owner: string, nav: PeopleNav, currentId: string) {
  if (!queue || queue.owner !== owner || queue.scope !== peopleQuery(nav)) return null;
  const i = queue.ids.indexOf(currentId);
  if (i < 0) return null;
  return {
    search: queue.search,
    state: { position: i + 1, total: queue.ids.length, next: queue.ids[i + 1] ?? null },
  };
}
export function SearchNextContact({
  owner,
  ...props
}: ComponentProps<typeof NextContact> & { owner: string }) {
  const current = useSyncExternalStore(
    subscribe,
    () => queue,
    () => null,
  );
  const match = current && searchPosition(owner, props.nav, props.currentId);
  return match ? (
    <NextContact {...props} state={match.state} listName="search results" />
  ) : (
    <NextContact {...props} />
  );
}

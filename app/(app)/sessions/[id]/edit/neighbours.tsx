'use client';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useSyncExternalStore } from 'react';
import { searchPosition } from '../../../people/search-queue';
import { leadHref, peopleHref, type PeopleNav } from '../../../people/next-contact';
import s from './session.module.css';

const subscribe = () => () => {};
export function Neighbours({
  owner,
  id,
  nav,
  order,
}: {
  owner: string;
  id: string;
  nav: PeopleNav;
  order: string[];
}) {
  // Search text and its queue never travel in a link. Only consult the in-memory queue after hydration.
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const search = ready ? searchPosition(owner, nav, id) : null;
  const index = order.indexOf(id);
  const previous = search
    ? search.state.position > 1
      ? order.find((other) => searchPosition(owner, nav, other)?.state.next === id)
      : null
    : order[index - 1];
  const next = search ? search.state.next : order[index + 1];
  return (
    <nav className={s.row} aria-label="People list">
      <Link
        className={s.back}
        aria-label="Back to People"
        href={peopleHref(nav, id)}
        transitionTypes={['nav-back']}
      >
        <ChevronLeft size={20} aria-hidden="true" /> People
      </Link>
      <span className={s.grow} />
      {previous && (
        <Link
          prefetch={false}
          className={s.pill}
          aria-label="Previous contact"
          href={leadHref(previous, nav)}
        >
          <ChevronLeft size={20} aria-hidden="true" />
        </Link>
      )}
      {next && (
        <Link
          prefetch={false}
          className={s.pill}
          aria-label="Next contact"
          href={leadHref(next, nav)}
        >
          <ChevronRight size={20} aria-hidden="true" />
        </Link>
      )}
    </nav>
  );
}

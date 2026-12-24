'use client';

import { Lock, X, ListFilter } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { rememberSearch, searchPosition } from './search-queue';
import { CrmTable } from './crm-table';
import { PersonFace } from './person-face';
import {
  leadAnchor,
  leadHref,
  matchesPeopleList,
  peopleHref,
  sortPeople,
  peopleChipMatches,
  peopleNeedsAction,
  type PeopleListChip,
  type PeopleNav,
  type PeopleSort,
} from './next-contact';
import {
  RESULT_PAGE,
  filterLeads,
  groupChips,
  highlightParts,
  newestEventsFirst,
  type PeopleEvent,
  type PeopleLead,
} from '@/lib/rep/people';
import styles from '../signal.module.css';

const chips = ['all', 'to-do', 'no-contact', 'hot', 'waiting', 'card-free'] as const;

function Marked({ text, search }: { text: string; search: string }) {
  return highlightParts(text, search).map((part, index) =>
    part.match ? (
      <mark key={index} className={styles.mark}>
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}

/** One thing to do per row: what is missing first, then where the lead stands. */
function rowStatus(lead: PeopleLead) {
  if (lead.status === 'Reply now')
    return lead.nextAction === 'Reply via phone' ? 'Call now' : 'Reply';
  if (lead.scheduled) return lead.status;
  if (lead.openedBooking) return 'Opened booking';
  if (lead.stage === 'Closed' || lead.stage === 'Sent' || lead.stage === 'Replied')
    return lead.stage;
  if (lead.stage === 'Booked' || lead.status.startsWith('Booked')) return 'Booked';
  if (lead.autopilotAction) return lead.autopilotAction;
  if (lead.stage === 'Ready' && !['Check draft', 'Review note'].includes(lead.status)) {
    return lead.group === 'hot' ? 'Viewed' : 'Ready to send';
  }
  if (lead.stage === 'Unidentified') return 'Add name';
  if (lead.stage === 'Contact needed') return 'Add contact';
  return lead.status;
}

type View = 'list' | 'crm' | 'company';

const sortLabels: Record<PeopleSort, string> = {
  next: 'Next action first',
  latest: 'Latest',
  name: 'Name',
};

function subscribeView(refresh: () => void) {
  window.addEventListener('storage', refresh);
  return () => window.removeEventListener('storage', refresh);
}

function savedView(): View {
  try {
    const view = sessionStorage.getItem('insignar:people-view');
    if (view === 'crm' || view === 'company') return view;
  } catch {}
  return 'list';
}

function PersonRow({
  lead,
  nav,
  search,
  event,
}: {
  lead: PeopleLead;
  nav: PeopleNav;
  search: string;
  event: string | null;
}) {
  const query = search.trim().toLowerCase();
  const privateMatch = query && lead.note?.toLowerCase().includes(query);
  const topic =
    [...lead.problems, lead.customProblems].find(
      (text) => text?.trim() && query && text.toLowerCase().includes(query),
    ) ??
    lead.problems.find((text) => text.trim()) ??
    lead.customProblems;
  const shortLine = privateMatch
    ? lead.note
    : lead.meeting
      ? `Meeting · ${lead.meeting}`
      : topic || (lead.opens ? `Opened ${lead.opens}×` : '');
  const status = rowStatus(lead);
  const subtitle = lead.subtitle || lead.company || event;
  const due = peopleNeedsAction(lead);
  return (
    <li id={leadAnchor(lead.id)}>
      <Link
        className={styles.peopleWorkRow}
        href={leadHref(lead.id, nav)}
        transitionTypes={['nav-forward']}
      >
        <PersonFace lead={lead} />
        <span className={styles.workText}>
          <strong>
            <bdi>
              <Marked text={lead.name} search={search} />
            </bdi>
          </strong>
          {subtitle && subtitle !== shortLine && subtitle !== lead.name ? (
            <small>
              <bdi>
                <Marked text={subtitle} search={search} />
              </bdi>
            </small>
          ) : null}
          {shortLine ? (
            <small>
              {privateMatch ? (
                <>
                  <Lock size={16} aria-hidden="true" />
                  <span className="sr-only">Private note: </span>
                </>
              ) : null}
              <bdi>
                <Marked text={shortLine} search={search} />
              </bdi>
            </small>
          ) : null}
        </span>
        <span className={styles.workStatus} data-alert={due}>
          {status}
        </span>
      </Link>
    </li>
  );
}

export type PeopleViewState = PeopleNav & { search: string; limit?: number };

export function PeopleView({
  leads,
  events,
  state,
  onChange,
  tools,
}: {
  leads: PeopleLead[];
  events: PeopleEvent[];
  state: PeopleViewState;
  onChange: (patch: Partial<PeopleViewState>) => void;
  tools?: ReactNode;
}) {
  const stored = useSyncExternalStore(subscribeView, savedView, () => 'list' as const);
  const [choice, setChoice] = useState<View>();
  const view = choice ?? stored;
  function chooseView(next: View) {
    setChoice(next);
    try {
      sessionStorage.setItem('insignar:people-view', next);
    } catch {}
  }
  const input = useRef<HTMLInputElement>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  const { search, chip, scope, noContact, sort = 'next' } = state;
  const eventId = chip.startsWith('event:') ? chip.slice(6) : (scope ?? '');
  const active = noContact ? 'no-contact' : chip.startsWith('event:') ? 'all' : chip;
  const limit = state.limit ?? RESULT_PAGE;
  const eventRows = filterLeads(
    leads.filter((lead) => !eventId || lead.eventId === eventId),
    search,
  );
  const rows = sortPeople(
    eventRows.filter((lead) => matchesPeopleList(lead, state)),
    sort,
  );
  const review = rows.filter((lead) => lead.profileIssue);
  const mixedEvents = !eventId && new Set(rows.map((lead) => lead.eventName)).size > 1;
  const nav: PeopleNav = { chip, scope, noContact, sort };

  function setFilters(group: PeopleListChip, event: string, onlyNoContact: boolean) {
    onChange({
      chip: group === 'all' && event ? `event:${event}` : group,
      scope: group === 'all' ? undefined : event || undefined,
      noContact: onlyNoContact,
      limit: RESULT_PAGE,
    });
  }

  return (
    <>
      <div className={styles.peopleFind}>
        <input
          ref={input}
          type="search"
          enterKeyHint="search"
          aria-label="Search people, companies or what you talked about"
          placeholder="Search people or notes"
          value={search}
          onChange={(event) => onChange({ search: event.target.value, limit: RESULT_PAGE })}
        />
        {search ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              onChange({ search: '', limit: RESULT_PAGE });
              input.current?.focus();
            }}
          >
            <X size={20} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className={styles.peopleChips} role="group" aria-label="Filter people">
        {chips.map((key) => {
          const label =
            key === 'no-contact'
              ? 'No contact'
              : key === 'to-do'
                ? 'Needs you'
                : groupChips.find((group) => group.key === key)?.label;
          const count = eventRows.filter((lead) =>
            key === 'no-contact'
              ? lead.noContact
              : peopleChipMatches(lead, key === 'to-do' && chip === 'needs-you' ? chip : key),
          ).length;
          return (
            <button
              key={key}
              className={styles.chip}
              type="button"
              aria-pressed={active === key || (active === 'needs-you' && key === 'to-do')}
              onClick={() =>
                setFilters(key === 'no-contact' ? 'all' : key, eventId, key === 'no-contact')
              }
            >
              {label} {count}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        className={styles.filterButton}
        aria-haspopup="dialog"
        onClick={() => sheet.current?.showModal()}
      >
        <ListFilter size={16} aria-hidden="true" />
        <strong>Filter</strong>
        <span>
          <bdi>{events.find(({ id }) => id === eventId)?.name ?? 'All events'}</bdi> ·{' '}
          {sortLabels[sort]}
        </span>
      </button>
      <dialog
        ref={sheet}
        className={styles.eventSheet}
        aria-label="Filter"
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className={styles.eventSheetBody}>
          <h2>Filter</h2>
          <label className={styles.filterField}>
            Event
            <select
              aria-label="Event"
              value={eventId}
              onChange={(e) =>
                setFilters(
                  chip.startsWith('event:') ? 'all' : chip,
                  e.target.value,
                  Boolean(noContact),
                )
              }
            >
              <option value="">All events</option>
              {newestEventsFirst(events, leads).map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.filterField}>
            Sort
            <select
              aria-label="Sort"
              value={sort}
              onChange={(e) => onChange({ sort: e.target.value as PeopleSort, limit: RESULT_PAGE })}
            >
              {Object.entries(sortLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className={styles.primary} onClick={() => sheet.current?.close()}>
            Done
          </button>
        </div>
      </dialog>

      <p className="sr-only" aria-live="polite">
        {rows.length} {rows.length === 1 ? 'match' : 'matches'}
      </p>
      {view === 'list' ? (
        <div className={styles.workCard}>
          {rows.length ? (
            <ul>
              {rows.slice(0, limit).map((lead) => (
                <PersonRow
                  key={lead.id}
                  lead={lead}
                  nav={nav}
                  search={search}
                  event={mixedEvents ? lead.eventName : null}
                />
              ))}
            </ul>
          ) : (
            <p className={styles.emptyWork}>{leads.length ? 'No matches.' : 'No people yet.'}</p>
          )}
          {rows.length > limit ? (
            <button
              className={styles.showMore}
              type="button"
              onClick={() => onChange({ limit: limit + RESULT_PAGE })}
            >
              Show more ({rows.length - limit} left)
            </button>
          ) : null}
        </div>
      ) : (
        <div data-crm-view="">
          <CrmTable
            key={view}
            leads={rows}
            nav={nav}
            groupByCompanyInitially={view === 'company'}
          />
        </div>
      )}

      <details className={styles.folded}>
        <summary>View{review.length ? ` · ${review.length} to review` : ''}</summary>
        <div className={styles.foldedBody}>
          <div className={styles.viewOptions} role="group" aria-label="People layout">
            {(
              [
                ['list', 'List'],
                ['crm', 'CRM table'],
                ['company', 'Group by company'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={styles.chip}
                aria-pressed={key === view}
                onClick={() => chooseView(key)}
              >
                {label}
              </button>
            ))}
          </div>
          {review.length ? (
            <details className={styles.folded}>
              <summary>LinkedIn · {review.length} to review</summary>
              {review.some((lead) => lead.profileIssue === 'Lookups off') ? (
                <p className={styles.foldedBody}>
                  Automatic lookups are off. Your links are saved.
                </p>
              ) : null}
              <ul className={styles.foldedBody}>
                {review.map((lead) => (
                  <li key={lead.id}>
                    <Link className={styles.workRow} href={leadHref(lead.id, nav) + '&tab=details'}>
                      <span>
                        <bdi>{lead.name}</bdi>
                        <small>{lead.profileIssue}</small>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {tools}
        </div>
      </details>
    </>
  );
}

export function LeadList({
  owner,
  leads,
  events,
  chip,
  scope,
  noContact,
  sort = 'next',
  tools,
}: {
  leads: PeopleLead[];
  events: PeopleEvent[];
  owner?: string;
  chip: PeopleListChip;
  scope?: string;
  noContact?: boolean;
  sort?: PeopleSort;
  tools?: ReactNode;
}) {
  const [state, setState] = useState<PeopleViewState>({ search: '', chip, scope, noContact, sort });
  const returning = useRef<string | null>(null);

  useEffect(() => {
    const id = /^#lead-([0-9a-f-]{36})$/i.exec(window.location.hash)?.[1];
    if (!id) return;
    const nav = { chip, scope, noContact, sort };
    const stored = owner ? searchPosition(owner, nav, id) : null;
    const search = stored?.search ?? '';
    const rows = sortPeople(
      filterLeads(
        leads.filter((lead) => matchesPeopleList(lead, nav)),
        search,
      ),
      sort,
    );
    const index = rows.findIndex((lead) => lead.id === id);
    if (index < 0) return;
    returning.current = id;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState((current) => ({ ...current, search, limit: Math.max(RESULT_PAGE, index + 1) }));
    // The fragment is read on arrival. Subsequent changes are local filter choices.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const id = returning.current;
    if (!id) return;
    const anchor = leadAnchor(id);
    const row =
      document.getElementById(anchor) ??
      Array.from(document.querySelectorAll<HTMLElement>(`[data-lead-anchor="${anchor}"]`)).find(
        (element) => element.getClientRects().length,
      );

    if (!row) return;
    returning.current = null;
    row.scrollIntoView({ block: 'center' });
    row.querySelector<HTMLElement>('a')?.focus({ preventScroll: true });
  }, [state]);

  useEffect(() => {
    const href = peopleHref({
      chip: state.chip,
      scope: state.scope,
      noContact: state.noContact,
      sort: state.sort,
    });
    if (window.location.pathname + window.location.search !== href) {
      window.history.replaceState(window.history.state, '', href + window.location.hash);
    }
  }, [state.chip, state.scope, state.noContact, state.sort]);

  return (
    <div
      className="contents"
      onClickCapture={(event) => {
        if (
          !owner ||
          !(event.target instanceof Element) ||
          !event.target.closest('a[href^="/sessions/"]')
        )
          return;
        const crm = event.target.closest('[data-crm-view]');
        const ids = crm
          ? [
              ...new Set(
                Array.from(crm.querySelectorAll<HTMLElement>('[data-lead-anchor]'), (row) =>
                  row.dataset.leadAnchor!.slice('lead-'.length),
                ),
              ),
            ]
          : sortPeople(
              filterLeads(
                leads.filter((lead) => matchesPeopleList(lead, state)),
                state.search,
              ),
              state.sort ?? 'next',
            ).map((lead) => lead.id);
        rememberSearch(owner, state, state.search, ids);
      }}
    >
      <PeopleView
        leads={leads}
        events={events}
        state={state}
        tools={tools}
        onChange={(patch) => setState((current) => ({ ...current, ...patch }))}
      />
    </div>
  );
}

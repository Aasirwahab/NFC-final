'use client';

import { ChevronDown, ChevronRight, ChevronUp, Lock, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { rememberSearch, searchPosition } from './search-queue';
import { CrmTable } from './crm-table';
import { PersonFace } from './person-face';
import {
  leadAnchor,
  leadHref,
  matchesPeopleList,
  peopleHref,
  type PeopleNav,
} from './next-contact';
import {
  NO_EVENT,
  PREVIEW_ROWS,
  RESULT_PAGE,
  chipMatches,
  eventSections,
  filterLeads,
  groupChips,
  highlightParts,
  newestEventsFirst,
  type EventSection,
  type PeopleChip,
  type PeopleEvent,
  type PeopleLead,
} from '@/lib/rep/people';
import styles from '../signal.module.css';

export type PeopleViewState = PeopleNav & {
  search: string;
  /** How many search results are drawn; the count above them is always the full count. */
  limit?: number;
  /** Section open or closed by the rep; unset sections follow the default (only the first is open). */
  open: Record<string, boolean>;
  expanded: Record<string, boolean>;
};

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

function ResultCard({ lead, search, nav }: { lead: PeopleLead; search: string; nav: PeopleNav }) {
  const query = search.trim().toLowerCase();
  const custom =
    lead.customProblems && query && lead.customProblems.toLowerCase().includes(query)
      ? lead.customProblems
      : null;
  const problems = custom ? [...lead.problems, custom] : lead.problems;
  // No company: the event, not the first problem (the chips below already show it).
  const subtitle = lead.company ?? lead.eventName;
  return (
    <article id={leadAnchor(lead.id)} className={`${styles.tile} ${styles.lead}`}>
      <div className={styles.leadTop}>
        <PersonFace lead={lead} />
        <div className="min-w-0">
          <h3 className="font-semibold wrap-anywhere">
            <Link className={styles.openLead} href={leadHref(lead.id, nav)}>
              <bdi>
                <Marked text={lead.name} search={search} />
              </bdi>
            </Link>
          </h3>
          {subtitle ? (
            <p className="wrap-anywhere">
              <bdi>
                <Marked text={subtitle} search={search} />
              </bdi>
            </p>
          ) : null}
          <p className={styles.label}>
            {lead.status} · {lead.age}
          </p>
          {lead.meeting ? <p className={styles.label}>Meeting · {lead.meeting}</p> : null}
        </div>
      </div>
      {lead.note ? (
        <p className={styles.privateNote}>
          <Lock size={16} aria-hidden="true" />
          <span className="wrap-anywhere">
            <span className="sr-only">Private note: </span>
            <Marked text={lead.note} search={search} />
          </span>
        </p>
      ) : null}
      {problems.length ? (
        <ul className={styles.problems} aria-label="Problems">
          {problems.map((problem, index) => (
            <li key={`${index}-${problem}`}>
              <Marked text={problem} search={search} />
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

function PersonRow({ lead, nav }: { lead: PeopleLead; nav: PeopleNav }) {
  return (
    <li id={leadAnchor(lead.id)} className={styles.personRow}>
      <PersonFace lead={lead} />
      <div className="min-w-0">
        <p className={`font-semibold ${styles.personName}`}>
          <Link className={styles.openLead} href={leadHref(lead.id, nav)}>
            <bdi>{lead.name}</bdi>
          </Link>
        </p>
        {lead.company ? (
          <p className={styles.personCompany}>
            <bdi>{lead.company}</bdi>
          </p>
        ) : null}
      </div>
      <div className={styles.personStatus}>
        <p className={styles.label}>
          {lead.meeting ? `Meeting · ${lead.meeting}` : lead.status}
          {lead.meeting ? <span className="sr-only"> · {lead.status}</span> : null}
        </p>
      </div>
    </li>
  );
}

function EventBlock({
  section,
  open,
  expanded,
  onOpen,
  onExpand,
  nav,
}: {
  section: EventSection;
  open: boolean;
  expanded: boolean;
  onOpen: () => void;
  onExpand: () => void;
  nav: PeopleNav;
}) {
  const bodyId = useId();
  const rest = section.leads.length - PREVIEW_ROWS;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section className={styles.eventBlock} aria-label={section.name}>
      <h3>
        <button
          type="button"
          className={styles.eventHead}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onOpen}
        >
          <span className={`${styles.label} ${styles.eventHeadName}`}>
            <bdi>{section.name}</bdi>
            {section.date ? <span className={styles.eventDate}> · {section.date}</span> : null}
          </span>
          <span className={styles.label}>{section.leads.length}</span>
          <Chevron size={16} aria-hidden="true" />
        </button>
      </h3>
      <div id={bodyId}>
        {open ? (
          <>
            <ul className={styles.flatRows}>
              {(expanded ? section.leads : section.leads.slice(0, PREVIEW_ROWS)).map((lead) => (
                <PersonRow key={lead.id} lead={lead} nav={nav} />
              ))}
            </ul>
            {rest > 0 ? (
              <button
                type="button"
                className={`${styles.rowLink} ${styles.rowButton}`}
                aria-expanded={expanded}
                onClick={onExpand}
              >
                <span>
                  {expanded ? 'Show fewer' : `Show ${rest} more`}
                  <span className="sr-only"> in {section.name}</span>
                </span>
                {expanded ? (
                  <ChevronUp size={16} aria-hidden="true" />
                ) : (
                  <ChevronDown size={16} aria-hidden="true" />
                )}
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

/** The People tab as a function of its state: search, one chip, and which sections are open. */
function subscribeView(refresh: () => void) {
  window.addEventListener('storage', refresh);
  return () => window.removeEventListener('storage', refresh);
}
function readView() {
  try {
    return sessionStorage.getItem('insignar:people-view') === 'crm';
  } catch {
    return false;
  }
}

export function PeopleView({
  leads,
  events,
  state,
  onChange,
}: {
  leads: PeopleLead[];
  events: PeopleEvent[];
  state: PeopleViewState;
  onChange: (patch: Partial<PeopleViewState>) => void;
}) {
  const storedView = useSyncExternalStore(subscribeView, readView, () => false);
  const [choice, setCrm] = useState<boolean>();
  const crm = choice ?? storedView;
  function chooseView(next: boolean) {
    setCrm(next);
    try {
      sessionStorage.setItem('insignar:people-view', next ? 'crm' : 'list');
    } catch {}
  }
  const input = useRef<HTMLInputElement>(null);
  const chipRow = useRef<HTMLDivElement>(null);
  const { search, chip, scope, noContact } = state;
  const nav = useMemo<PeopleNav>(() => ({ chip, scope, noContact }), [chip, scope, noContact]);
  const limit = state.limit ?? RESULT_PAGE;
  const searching = search.trim() !== '';
  const byGroup = useMemo(
    () => leads.filter((lead) => chipMatches(lead, chip) && (!scope || lead.eventId === scope)),
    [leads, chip, scope],
  );
  const scoped = useMemo(
    () => (noContact ? byGroup.filter((lead) => lead.noContact) : byGroup),
    [byGroup, noContact],
  );
  const matches = useMemo(
    () => (searching ? filterLeads(scoped, search) : []),
    [scoped, search, searching],
  );
  const noContactCount = (searching ? filterLeads(byGroup, search) : byGroup).filter(
    (lead) => lead.noContact,
  ).length;
  // The sections depend on the lead set and chip, not on what is typed.
  const sections = useMemo(() => eventSections(scoped, events), [scoped, events]);
  const chips = useMemo(
    () => [
      ...groupChips,
      ...newestEventsFirst(events, leads).map(({ id, name }) => ({
        key: `event:${id}` as const,
        label: name,
      })),
    ],
    [events, leads],
  );

  const pending = (searching ? matches : scoped).filter((l) => l.profileIssue);
  const activeEvent = chip.startsWith('event:') ? chip.slice(6) : (scope ?? '');
  const activeGroup = chip.startsWith('event:') ? 'all' : chip;
  function setFilters(group: PeopleChip, eventId: string) {
    onChange(
      group === 'all' && eventId
        ? { chip: `event:${eventId}`, scope: undefined }
        : { chip: group, scope: eventId || undefined },
    );
  }

  // A chip chosen by the link may start off-screen in the scrolling row; fade the edge while
  // more chips are scrollable.
  useEffect(() => {
    const row = chipRow.current;
    if (!row) return;
    const pressed = row.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (pressed) row.scrollLeft = pressed.offsetLeft - 16;
    const update = () => {
      row.dataset.more = String(row.scrollWidth - row.clientWidth - row.scrollLeft > 4);
    };
    update();
    row.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      row.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  return (
    <>
      {leads.length > 0 || searching ? (
        <div className={styles.peopleSearch}>
          <Search size={20} aria-hidden="true" />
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
      ) : null}

      {leads.length > 0 ? (
        <>
          <div className={styles.mobileFilters}>
            <select
              aria-label="Event"
              value={activeEvent}
              onChange={(e) => setFilters(activeGroup, e.target.value)}
            >
              <option value="">All events</option>
              {newestEventsFirst(events, leads).map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Lead status"
              value={activeGroup}
              onChange={(e) => setFilters(e.target.value as PeopleChip, activeEvent)}
            >
              {groupChips.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.key === 'all' ? 'All leads' : g.label}
                </option>
              ))}
            </select>
          </div>
          <div ref={chipRow} className={styles.chipRow} role="group" aria-label="Filter people">
            {chips.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                className={styles.chip}
                aria-pressed={key === chip}
                onClick={() => onChange({ chip: key, scope: undefined })}
              >
                <bdi>{label}</bdi>
              </button>
            ))}
          </div>
        </>
      ) : null}
      {leads.length > 0 ? (
        <div className={styles.peopleViewTools}>
          <button
            type="button"
            className={styles.chip}
            aria-pressed={Boolean(noContact)}
            onClick={() => onChange({ noContact: !noContact, limit: RESULT_PAGE })}
          >
            No contact · {noContactCount}
          </button>
          <div role="group" aria-label="People layout" className={styles.crmSwitcher}>
            <button type="button" aria-pressed={!crm} onClick={() => chooseView(false)}>
              Event list
            </button>
            <button type="button" aria-pressed={crm} onClick={() => chooseView(true)}>
              CRM table
            </button>
          </div>
        </div>
      ) : null}
      {pending.length > 0 && (
        <details className={styles.profileReview}>
          <summary>LinkedIn · {pending.length} to review</summary>
          {pending.some((l) => l.profileIssue === 'Lookups off') && (
            <p>
              Automatic lookups are off. Your links are saved. Open a lead to check the link
              manually.
            </p>
          )}
          <ul>
            {pending.map((l) => (
              <li key={l.id}>
                <Link href={leadHref(l.id, nav) + '&tab=details'}>
                  <bdi>{l.name}</bdi>
                  <span>{l.profileIssue}</span>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
      {crm && leads.length > 0 ? (
        <div data-crm-view="">
          <CrmTable leads={searching ? matches : scoped} nav={nav} />
        </div>
      ) : searching ? (
        <>
          <div className={styles.sectionHead}>
            <h2 className={styles.label} aria-live="polite">
              {matches.length} {matches.length === 1 ? 'match' : 'matches'}
            </h2>
            <p className={styles.label}>Name, note, problem</p>
          </div>
          {matches.slice(0, limit).map((lead) => (
            <ResultCard key={lead.id} lead={lead} search={search} nav={nav} />
          ))}
          {matches.length > limit ? (
            <button
              type="button"
              className={styles.showMore}
              onClick={() => onChange({ limit: limit + RESULT_PAGE })}
            >
              Show more ({matches.length - limit} left)
            </button>
          ) : null}
          <p className={styles.peopleNote}>
            {matches.length ? 'No other matches.' : 'No matches.'} Browse everyone by event.
          </p>
        </>
      ) : null}

      {crm && leads.length > 0 ? null : leads.length === 0 ? (
        <p className={styles.peopleNote}>No people yet.</p>
      ) : (
        <>
          {sections.length ? (
            <div className={styles.eventBlocks}>
              {sections.map((section, index) => (
                <EventBlock
                  key={section.id}
                  section={section}
                  open={state.open[section.id] ?? index === 0}
                  expanded={state.expanded[section.id] ?? false}
                  onOpen={() =>
                    onChange({
                      open: {
                        ...state.open,
                        [section.id]: !(state.open[section.id] ?? index === 0),
                      },
                    })
                  }
                  onExpand={() =>
                    onChange({
                      expanded: { ...state.expanded, [section.id]: !state.expanded[section.id] },
                    })
                  }
                  nav={nav}
                />
              ))}
            </div>
          ) : (
            <p className={styles.peopleNote}>Nobody here yet.</p>
          )}
        </>
      )}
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
}: {
  leads: PeopleLead[];
  events: PeopleEvent[];
  owner?: string;
  chip: PeopleChip;
  scope?: string;
  noContact?: boolean;
}) {
  const [state, setState] = useState<PeopleViewState>({
    search: '',
    chip,
    scope,
    noContact,
    open: {},
    expanded: {},
  });
  const returning = useRef<string | null>(null);

  // Back from a lead (#lead-<id>): open and expand its section so the row exists, then bring it
  // into view and focus its link. The fragment never reaches the server.
  useEffect(() => {
    const id = /^#lead-([0-9a-f-]{36})$/i.exec(window.location.hash)?.[1];
    const nav = { chip, scope, noContact };
    const match = owner && id ? searchPosition(owner, nav, id) : null;
    if (match) {
      const index = filterLeads(
        leads.filter((l) => matchesPeopleList(l, nav)),
        match.search,
      ).findIndex((l) => l.id === id);
      returning.current = index < 0 ? null : (id ?? null);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setState((current) => ({
        ...current,
        search: match.search,
        limit: Math.max(RESULT_PAGE, index + 1),
      }));
      return;
    }
    const lead = id ? leads.find((l) => l.id === id) : undefined;
    if (!lead || !matchesPeopleList(lead, nav)) return;
    const section = events.some((e) => e.id === lead.eventId) ? lead.eventId : NO_EVENT;
    returning.current = lead.id;
    setState((current) => ({
      ...current,
      open: { ...current.open, [section]: true },
      expanded: { ...current.expanded, [section]: true },
    }));
    // Mount only: the fragment is read once on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const id = returning.current;
    if (!id) return;
    const row =
      document.getElementById(leadAnchor(id)) ??
      Array.from(
        document.querySelectorAll<HTMLElement>(`[data-lead-anchor="${leadAnchor(id)}"]`),
      ).find((el) => el.getClientRects().length);
    if (!row) return;
    returning.current = null;
    row.scrollIntoView({ block: 'center' });
    row.querySelector<HTMLElement>('a')?.focus({ preventScroll: true });
  }, [state]);

  // Keep the address on the chosen list (no search text) so browser Back lands on it too.
  useEffect(() => {
    const href = peopleHref({ chip: state.chip, scope: state.scope, noContact: state.noContact });
    if (window.location.pathname + window.location.search !== href) {
      window.history.replaceState(window.history.state, '', href);
    }
  }, [state.chip, state.scope, state.noContact]);

  return (
    <div
      className="contents"
      onClickCapture={(e) => {
        if (!owner || !(e.target instanceof Element) || !e.target.closest('a[href^="/sessions/"]'))
          return;
        const nav = { chip: state.chip, scope: state.scope, noContact: state.noContact };
        const rows = leads.filter((l) => matchesPeopleList(l, nav));
        const crm = e.target.closest('[data-crm-view]');
        const ids = crm
          ? Array.from(
              new Set(
                Array.from(crm.querySelectorAll<HTMLElement>('[data-lead-anchor]'), (row) =>
                  row.dataset.leadAnchor!.slice('lead-'.length),
                ),
              ),
            )
          : filterLeads(rows, state.search).map((l) => l.id);
        rememberSearch(owner, nav, state.search, ids);
      }}
    >
      <PeopleView
        leads={leads}
        events={events}
        state={state}
        onChange={(patch) => setState((current) => ({ ...current, ...patch }))}
      />
    </div>
  );
}

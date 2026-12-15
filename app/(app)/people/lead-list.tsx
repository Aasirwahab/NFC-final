'use client';

import { ChevronDown, ChevronRight, ChevronUp, Lock, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Avatar } from '../lead-card';
import {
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

export type PeopleViewState = {
  search: string;
  chip: PeopleChip;
  /** Keeps a "Needs you" link scoped to its event until another chip is chosen. */
  scope?: string;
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

function ResultCard({ lead, search }: { lead: PeopleLead; search: string }) {
  const query = search.trim().toLowerCase();
  const custom =
    lead.customProblems && query && lead.customProblems.toLowerCase().includes(query)
      ? lead.customProblems
      : null;
  const problems = custom ? [...lead.problems, custom] : lead.problems;
  // No company: the event, not the first problem (the chips below already show it).
  const subtitle = lead.company ?? lead.eventName;
  return (
    <article className={`${styles.tile} ${styles.lead}`}>
      <div className={styles.leadTop}>
        <Avatar initials={lead.initials} />
        <div className="min-w-0">
          <h3 className="font-semibold wrap-anywhere">
            <Link className={styles.openLead} href={`/sessions/${lead.id}/edit`}>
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

function PersonRow({ lead }: { lead: PeopleLead }) {
  return (
    <li className={styles.personRow}>
      <Avatar initials={lead.initials} />
      <div className="min-w-0">
        <p className={`font-semibold ${styles.personName}`}>
          <Link className={styles.openLead} href={`/sessions/${lead.id}/edit`}>
            <bdi>{lead.name}</bdi>
          </Link>
        </p>
        {lead.subtitle ? (
          <p className={styles.personCompany}>
            <bdi>{lead.subtitle}</bdi>
          </p>
        ) : null}
      </div>
      <div className={styles.personStatus}>
        <p className={styles.label}>{lead.status}</p>
        {lead.meeting ? <p className={styles.label}>Meeting · {lead.meeting}</p> : null}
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
}: {
  section: EventSection;
  open: boolean;
  expanded: boolean;
  onOpen: () => void;
  onExpand: () => void;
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
                <PersonRow key={lead.id} lead={lead} />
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
  const input = useRef<HTMLInputElement>(null);
  const chipRow = useRef<HTMLDivElement>(null);
  const { search, chip, scope } = state;
  const limit = state.limit ?? RESULT_PAGE;
  const searching = search.trim() !== '';
  const scoped = useMemo(
    () => leads.filter((lead) => chipMatches(lead, chip) && (!scope || lead.eventId === scope)),
    [leads, chip, scope],
  );
  const matches = useMemo(
    () => (searching ? filterLeads(scoped, search) : []),
    [scoped, search, searching],
  );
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
      ) : null}

      {searching ? (
        <>
          <div className={styles.sectionHead}>
            <h2 className={styles.label} aria-live="polite">
              {matches.length} {matches.length === 1 ? 'match' : 'matches'}
            </h2>
            <p className={styles.label}>Name, note, problem</p>
          </div>
          {matches.slice(0, limit).map((lead) => (
            <ResultCard key={lead.id} lead={lead} search={search} />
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

      {leads.length === 0 ? (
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
  leads,
  events,
  chip,
  scope,
}: {
  leads: PeopleLead[];
  events: PeopleEvent[];
  chip: PeopleChip;
  scope?: string;
}) {
  const [state, setState] = useState<PeopleViewState>({
    search: '',
    chip,
    scope,
    open: {},
    expanded: {},
  });
  return (
    <PeopleView
      leads={leads}
      events={events}
      state={state}
      onChange={(patch) => setState((current) => ({ ...current, ...patch }))}
    />
  );
}

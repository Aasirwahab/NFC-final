'use client';

import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import type { PeopleLead } from '@/lib/rep/people';
import { leadAnchor, leadHref, type PeopleNav } from './next-contact';
import { PersonFace } from './person-face';
import styles from './crm-table.module.css';

/**
 * The People list as a company CRM table. Wide screens get a sortable table; narrow screens get
 * one card per lead. Only CRM fields are drawn: never the private note, problems or search text.
 */

export type CrmLead = PeopleLead;

export type CrmSortKey = 'name' | 'company' | 'stage' | 'event' | 'latest';
export type CrmSort = { key: CrmSortKey; dir: 'asc' | 'desc' };
export type CrmGroup = { company: string | null; leads: CrmLead[] };

export const NO_COMPANY = 'No company';

const columns: { key: CrmSortKey; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'company', label: 'Company' },
  { key: 'stage', label: 'Stage' },
  { key: 'event', label: 'Event' },
  { key: 'latest', label: 'Latest' },
];

export function crmStage(lead: CrmLead) {
  return lead.stage?.trim() || lead.status;
}

function latestAt(lead: CrmLead) {
  return lead.lastActivity ?? lead.registeredAt;
}

function text(value: string | null | undefined) {
  return value?.trim() || null;
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Sort a copy. Blank text values always sink to the bottom, whichever way the column runs. */
export function sortCrmLeads(leads: CrmLead[], { key, dir }: CrmSort): CrmLead[] {
  const sign = dir === 'asc' ? 1 : -1;
  const value = (lead: CrmLead): string | null =>
    key === 'name'
      ? text(lead.name)
      : key === 'company'
        ? text(lead.company)
        : key === 'stage'
          ? text(crmStage(lead))
          : text(lead.eventName);
  return [...leads].sort((a, b) => {
    if (key === 'latest')
      return sign * (latestAt(a) - latestAt(b)) || collator.compare(a.name, b.name);
    const va = value(a);
    const vb = value(b);
    if (va === null || vb === null) {
      if (va === vb) return latestAt(b) - latestAt(a);
      return va === null ? 1 : -1;
    }
    return sign * collator.compare(va, vb) || latestAt(b) - latestAt(a);
  });
}

/** Group already-sorted leads by company (case-insensitive), companies A–Z, "No company" last. */
export function groupByCompany(leads: CrmLead[]): CrmGroup[] {
  const groups = new Map<string, CrmGroup>();
  for (const lead of leads) {
    const company = text(lead.company);
    const key = company ? company.toLowerCase() : '';
    const group = groups.get(key) ?? { company, leads: [] };
    group.leads.push(lead);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => {
    if (a.company === null || b.company === null) return a.company === null ? 1 : -1;
    return collator.compare(a.company, b.company);
  });
}

/** "just now", "5m", "3h", "6d", "4w", "2y"; falls back to the row's own age when unknown. */
export function latestLabel(lead: CrmLead, now: number = Date.now()) {
  if (lead.lastActivity === undefined) return lead.age;
  const minutes = Math.max(0, Math.floor((now - lead.lastActivity) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 365) return `${Math.floor(days / 7)}w`;
  return `${Math.floor(days / 365)}y`;
}

function Latest({ lead }: { lead: CrmLead }) {
  const label = latestLabel(lead);
  if (lead.lastActivity === undefined) return <>{label}</>;
  return (
    // Relative to the viewer's clock, so server and browser may differ by a tick.
    <time dateTime={new Date(lead.lastActivity).toISOString()} suppressHydrationWarning>
      {label}
    </time>
  );
}

function NextAction({ lead }: { lead: CrmLead }) {
  const action = text(lead.nextAction);
  const channels = (lead.channels ?? []).map((c) => c.trim()).filter(Boolean);
  if (!action && !channels.length) return <span className={styles.muted}>—</span>;
  return (
    <>
      {action ? <bdi className={styles.action}>{action}</bdi> : null}
      {channels.length ? (
        <span className={styles.channels}>
          <span className="sr-only">Channels: </span>
          {channels.join(' · ')}
        </span>
      ) : null}
    </>
  );
}

function SortHeader({
  column,
  sort,
  onSort,
}: {
  column: (typeof columns)[number];
  sort: CrmSort;
  onSort: (key: CrmSortKey) => void;
}) {
  const active = sort.key === column.key;
  const Icon = !active ? ArrowUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      <button
        type="button"
        className={styles.sortButton}
        data-active={active}
        onClick={() => onSort(column.key)}
      >
        {column.label}
        <Icon size={14} aria-hidden="true" />
      </button>
    </th>
  );
}

function Row({ lead, nav, grouped }: { lead: CrmLead; nav: PeopleNav; grouped: boolean }) {
  return (
    <tr data-lead-anchor={leadAnchor(lead.id)}>
      <th scope="row" className={styles.nameCell}>
        <Link className={styles.nameLink} href={leadHref(lead.id, nav)}>
          <PersonFace lead={lead} compact />
          <bdi>{lead.name}</bdi>
        </Link>
      </th>
      <td className={grouped ? styles.muted : undefined}>
        {text(lead.company) ? <bdi>{lead.company}</bdi> : <span className={styles.muted}>—</span>}
      </td>
      <td>
        <span className={styles.stage} data-stage={crmStage(lead)}>
          {crmStage(lead)}
        </span>
      </td>
      <td>
        {text(lead.eventName) ? (
          <bdi>{lead.eventName}</bdi>
        ) : (
          <span className={styles.muted}>—</span>
        )}
      </td>
      <td className={styles.nextCell}>
        <NextAction lead={lead} />
      </td>
      <td className={styles.latestCell}>
        <Latest lead={lead} />
        {lead.opens ? (
          <div className={styles.channels}>
            {lead.opens} {lead.opens === 1 ? 'open' : 'opens'}
          </div>
        ) : null}
      </td>
    </tr>
  );
}

function Card({ lead, nav }: { lead: CrmLead; nav: PeopleNav }) {
  const company = text(lead.company);
  const event = text(lead.eventName);
  return (
    <li data-lead-anchor={leadAnchor(lead.id)} className={styles.card}>
      <div className={styles.cardHead}>
        <h3 className={styles.cardName}>
          <Link className={styles.nameLink} href={leadHref(lead.id, nav)}>
            <PersonFace lead={lead} compact />
            <bdi>{lead.name}</bdi>
          </Link>
        </h3>
        <span className={styles.stage} data-stage={crmStage(lead)}>
          {crmStage(lead)}
        </span>
      </div>
      <dl className={styles.cardFields}>
        {company ? (
          <div>
            <dt>Company</dt>
            <dd>
              <bdi>{company}</bdi>
            </dd>
          </div>
        ) : null}
        {event ? (
          <div>
            <dt>Event</dt>
            <dd>
              <bdi>{event}</bdi>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Next action</dt>
          <dd className={styles.nextCell}>
            <NextAction lead={lead} />
          </dd>
        </div>
        <div>
          <dt>Latest</dt>
          <dd>
            <Latest lead={lead} />
            {lead.opens ? (
              <div className={styles.channels}>
                {lead.opens} {lead.opens === 1 ? 'open' : 'opens'}
              </div>
            ) : null}
          </dd>
        </div>
      </dl>
    </li>
  );
}

function groupLabel(group: CrmGroup) {
  return group.company ?? NO_COMPANY;
}

function groupKey(group: CrmGroup) {
  return group.company === null ? '\u0000none' : group.company.toLowerCase();
}

function countLabel(n: number) {
  return `${n} ${n === 1 ? 'person' : 'people'}`;
}

export function CrmTable({
  leads,
  nav,
  groupByCompanyInitially,
}: {
  leads: PeopleLead[];
  nav: PeopleNav;
  groupByCompanyInitially?: boolean;
}) {
  const [sort, setSort] = useState<CrmSort>({ key: 'latest', dir: 'desc' });
  const [grouped, setGrouped] = useState(groupByCompanyInitially ?? false);

  const sorted = useMemo(() => sortCrmLeads(leads as CrmLead[], sort), [leads, sort]);
  const groups = useMemo<CrmGroup[]>(
    () => (grouped ? groupByCompany(sorted) : [{ company: null, leads: sorted }]),
    [grouped, sorted],
  );
  const companyCount = useMemo(
    () => new Set(leads.map((l) => text(l.company)?.toLowerCase()).filter(Boolean)).size,
    [leads],
  );

  const onSort = (key: CrmSortKey) =>
    setSort((current) =>
      current.key === key
        ? { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'latest' ? 'desc' : 'asc' },
    );

  if (leads.length === 0) return <p className={styles.empty}>Nobody here yet.</p>;

  const sortLabel = columns.find((c) => c.key === sort.key)?.label ?? '';

  return (
    <section className={styles.crm} aria-label="People as a CRM table">
      <div className={styles.toolbar}>
        <p className={styles.counts} aria-live="polite">
          {countLabel(leads.length)} · {companyCount} {companyCount === 1 ? 'company' : 'companies'}
        </p>
        <div className={styles.controls}>
          <label className={styles.mobileSort}>
            <span>Sort</span>
            <select
              value={`${sort.key}:${sort.dir}`}
              onChange={(event) => {
                const [key, dir] = event.target.value.split(':') as [CrmSortKey, CrmSort['dir']];
                setSort({ key, dir });
              }}
            >
              {columns.flatMap((c) => [
                <option key={`${c.key}:asc`} value={`${c.key}:asc`}>
                  {c.label} {c.key === 'latest' ? '(oldest)' : '(A–Z)'}
                </option>,
                <option key={`${c.key}:desc`} value={`${c.key}:desc`}>
                  {c.label} {c.key === 'latest' ? '(newest)' : '(Z–A)'}
                </option>,
              ])}
            </select>
          </label>
          {groupByCompanyInitially === undefined ? (
            <button
              type="button"
              className={styles.toggle}
              aria-pressed={grouped}
              onClick={() => setGrouped((g) => !g)}
            >
              Group by company
            </button>
          ) : null}
        </div>
      </div>

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <caption className="sr-only">
            People, sorted by {sortLabel} {sort.dir === 'asc' ? 'ascending' : 'descending'}
            {grouped ? ', grouped by company' : ''}
          </caption>
          <thead>
            <tr>
              {columns.slice(0, 4).map((column) => (
                <SortHeader key={column.key} column={column} sort={sort} onSort={onSort} />
              ))}
              <th scope="col">Next action</th>
              <SortHeader column={columns[4]!} sort={sort} onSort={onSort} />
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={groupKey(group)}>
              {grouped ? (
                <tr className={styles.groupRow}>
                  <th scope="rowgroup" colSpan={6}>
                    <bdi>{groupLabel(group)}</bdi>
                    <span className={styles.groupCount}>{countLabel(group.leads.length)}</span>
                  </th>
                </tr>
              ) : null}
              {group.leads.map((lead) => (
                <Row key={lead.id} lead={lead} nav={nav} grouped={grouped} />
              ))}
            </tbody>
          ))}
        </table>
      </div>

      <div className={styles.cards}>
        {groups.map((group) => (
          <section
            key={groupKey(group)}
            className={styles.cardGroup}
            aria-label={grouped ? groupLabel(group) : undefined}
          >
            {grouped ? (
              <h2 className={styles.cardGroupHead}>
                <bdi>{groupLabel(group)}</bdi>
                <span className={styles.groupCount}>{countLabel(group.leads.length)}</span>
              </h2>
            ) : null}
            <ul className={styles.cardList}>
              {group.leads.map((lead) => (
                <Card key={lead.id} lead={lead} nav={nav} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}

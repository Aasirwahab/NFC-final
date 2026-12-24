'use client';

import { useId, useState, type ReactNode } from 'react';
import { Input, Label, Textarea } from '@/components/ui/field';
import { siteHost, type SiteStatus } from '@/lib/rep/onboarding';
import type { OfferCard } from '@/lib/rep/offer-fields';
import type { Site } from '@/lib/rep/onboarding-store';
import type { DraftField, SiteDrafts } from '@/lib/rep/site-draft';
import { useSiteWatch } from '../../welcome/setup-flow';
import signal from '../../signal.module.css';
import { readWebsiteAction, savePortfolioAction } from '../actions';
import { SaveButton, Status, useSettingsAction } from '../settings-forms';
import { OfferEditor } from './offer-editor';
import styles from './portfolio.module.css';

type BoxName =
  | 'company_name'
  | 'tagline'
  | 'services'
  | `kb_${'proof' | 'faq' | 'pricing' | 'timeline' | 'about' | 'services' | 'niche'}`;
type Box = {
  name: BoxName;
  label: string;
  hint?: string;
  draft?: DraftField;
  max: number;
  /** Lines to show at first; every box grows with its text. One row takes no line breaks. */
  rows: number;
};

const ON_PAGE: Box[] = [
  { name: 'company_name', label: 'Company', draft: 'company', max: 160, rows: 1 },
  { name: 'tagline', label: 'What you do', hint: 'One line.', draft: 'tagline', max: 200, rows: 1 },
  {
    name: 'services',
    label: 'Services',
    hint: 'One per line.',
    draft: 'services',
    max: 4_000,
    rows: 3,
  },
];
const ASSISTANT: Box[] = [
  {
    name: 'kb_proof',
    label: 'Proof',
    hint: 'Real results only.',
    draft: 'proof',
    max: 20_000,
    rows: 2,
  },
  {
    name: 'kb_faq',
    label: 'Common questions',
    hint: 'Question, then answer.',
    draft: 'faq',
    max: 20_000,
    rows: 3,
  },
];
const MORE: Box[] = [
  {
    name: 'kb_pricing',
    label: 'Pricing',
    hint: 'Only what a chatbot may repeat.',
    max: 20_000,
    rows: 2,
  },
  {
    name: 'kb_timeline',
    label: 'Timeline',
    hint: 'How long setup and delivery take.',
    max: 20_000,
    rows: 2,
  },
  {
    name: 'kb_about',
    label: 'About',
    hint: 'Who you are and who you work with.',
    max: 20_000,
    rows: 2,
  },
  {
    name: 'kb_services',
    label: 'How it works',
    hint: 'Your services in your own words.',
    max: 20_000,
    rows: 2,
  },
  {
    name: 'kb_niche',
    label: 'Niche knowledge',
    hint: 'Detail a generic tool would not know.',
    max: 20_000,
    rows: 2,
  },
];

export type PortfolioValues = Record<BoxName, string>;

/**
 * Portfolio in one form with one Save. Boxes the website filled in are drafts: they are marked,
 * nobody else can see them, and the button says Keep until the rep has kept them.
 */
export function PortfolioForm({
  saved,
  site,
  website,
  proof,
  offers,
  more,
  moreLabel,
  moreAlert,
}: {
  saved: PortfolioValues;
  /** Null while website reading is switched off. */
  site: Site | 'none' | null;
  website: string;
  /** Adding one link or PDF. It saves by itself. */
  proof: ReactNode;
  offers: { available: boolean; cards: OfferCard[] };
  more: ReactNode;
  moreLabel: string;
  moreAlert: boolean;
}) {
  const [state, action] = useSettingsAction(savePortfolioAction);
  // Only what the rep touched. Everything else follows the server, so drafts that arrive while
  // they type fill the empty boxes and never the one they are in.
  const [touched, setTouched] = useState<Partial<PortfolioValues>>({});
  const form = useId();
  const drafts = site && site !== 'none' ? site.drafts : null;

  const draftFor = ({ draft }: Box) => (draft && drafts?.[draft]) || '';
  const isDraft = (box: Box) =>
    touched[box.name] === undefined && !saved[box.name].trim() && Boolean(draftFor(box));
  const [edited, setEdited] = useState(false);
  const set = (name: BoxName, value: string) => {
    setEdited(true);
    setTouched((current) => ({ ...current, [name]: value }));
  };

  const field = (box: Box) => {
    const { name, label, hint, rows, max } = box;
    const id = name.startsWith('kb_') ? name.replace('_', '-') : name;
    const draft = draftFor(box);
    const marked = isDraft(box);
    const value = touched[name] ?? (saved[name].trim() ? saved[name] : draft);
    const props = {
      id,
      name,
      form,
      value,
      maxLength: max,
      'aria-describedby': hint ? `${id}-hint` : undefined,
      'data-draft': marked || undefined,
    };
    return (
      <div key={name} className={styles.box}>
        <div className={styles.boxHead}>
          <Label htmlFor={id}>
            {label}
            {marked ? <span className={styles.draft}>Draft</span> : null}
          </Label>
          {marked ? (
            <button type="button" onClick={() => set(name, '')} aria-label={`Clear ${label}`}>
              Clear
            </button>
          ) : draft && value.trim() !== draft ? (
            <button type="button" onClick={() => set(name, draft)}>
              Use website text
            </button>
          ) : null}
        </div>
        <Textarea
          {...props}
          rows={rows}
          onChange={(e) =>
            set(name, rows === 1 ? e.target.value.replace(/\s*\n\s*/g, ' ') : e.target.value)
          }
        />
        {hint ? (
          <small id={`${id}-hint`} className={styles.hint}>
            {hint}
          </small>
        ) : null}
      </div>
    );
  };

  return (
    <>
      {site ? <WebsiteBox site={site === 'none' ? null : site} website={website} /> : null}

      <section className={styles.group} aria-labelledby="on-page">
        <h2 id="on-page">On their page</h2>
        <p>Anyone you meet can see this.</p>
        <div className={signal.settingsFormCard}>
          <div className={styles.boxes}>{ON_PAGE.map(field)}</div>
          {proof}
        </div>
      </section>

      {offers.available ? (
        <section className={styles.group} aria-labelledby="offers">
          <h2 id="offers">Offers</h2>
          <p>People you meet can see these.</p>
          <OfferEditor cards={offers.cards} drafts={drafts?.offers} form={form} />
        </section>
      ) : null}

      <section className={styles.group} aria-labelledby="for-assistant">
        <h2 id="for-assistant">Only for the assistant</h2>
        <p>The assistant can use this in notes and answers.</p>
        <div className={signal.settingsFormCard}>
          <div className={styles.boxes}>{ASSISTANT.map(field)}</div>
        </div>
      </section>

      <details className={signal.folded} data-alert={moreAlert || undefined}>
        <summary>{moreLabel}</summary>
        <div className={signal.foldedBody}>
          <p className={styles.moreNote}>Also only for the assistant</p>
          <div className={styles.boxes}>{MORE.map(field)}</div>
          {more}
        </div>
      </details>

      <form id={form} action={action} onSubmit={() => setEdited(false)} className={styles.save}>
        {/* Only drafts that were on screen are settled by this Save. */}
        {drafts && site && site !== 'none' && site.startedAt ? (
          <input type="hidden" name="drafts_shown" value={site.startedAt} />
        ) : null}
        {/* "Saved." goes away as soon as something is not. */}
        {edited ? null : <Status state={state} />}
        <SaveButton label={drafts ? 'Keep' : 'Save'} full />
      </form>
    </>
  );
}

function WebsiteBox({
  site,
  website,
}: {
  site: { url: string; status: SiteStatus; drafts: SiteDrafts | null } | null;
  website: string;
}) {
  const [state, action, pending] = useSettingsAction(readWebsiteAction);
  const id = useId();
  useSiteWatch(site?.status);
  const host = <bdi>{siteHost(site?.url)}</bdi>;

  if (site?.status === 'reading')
    return (
      <p className={styles.siteNote} role="status">
        Reading {host}. You can fill things in meanwhile.
      </p>
    );
  if (site?.status === 'ready')
    return (
      <p className={styles.siteNote} role="status">
        Drafts from {host}. Only you see them until you tap Keep.
      </p>
    );

  const box = (
    <form action={action} className={styles.site}>
      <Label htmlFor={id}>Fill this in from your website</Label>
      <div>
        <Input
          id={id}
          name="site"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={300}
          placeholder="acme.com"
          defaultValue={state.values?.site ?? website}
        />
        <button type="submit" disabled={pending}>
          {pending ? 'Reading…' : 'Read it'}
        </button>
      </div>
      {site && site.status !== 'kept' && !state.error ? (
        <small className={styles.hint} role="status">
          {site.status === 'failed' ? 'Could not read' : 'Nothing found on'} {host}. Try another
          address, or type it in below.
        </small>
      ) : null}
      <Status state={state} />
    </form>
  );
  return site?.status === 'kept' ? (
    <details className={signal.folded}>
      <summary>Read your website again</summary>
      <div className={signal.foldedBody}>{box}</div>
    </details>
  ) : (
    <div className={signal.settingsFormCard}>{box}</div>
  );
}

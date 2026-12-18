'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';
import { apiSend } from '@/lib/http/client';
import type { Niche } from '@/lib/db/rep';
import { peopleHref } from '@/lib/rep/board';
import styles from '../../signal.module.css';

export type EventDraft = {
  name: string;
  date: string;
  location: string;
  target: string;
  niches: Niche[];
};

export type EventReadiness = {
  ready: boolean;
  missing: string[];
  blankOptional: string[];
  pastDate: boolean;
};

/** Local calendar day as YYYY-MM-DD, matching what `<input type="date">` returns. */
export function localDay(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** What still blocks creation, and which optional details are being left blank. */
export function eventReadiness(draft: EventDraft, today: string = localDay()): EventReadiness {
  const missing: string[] = [];
  if (draft.name.trim() === '') missing.push('event name');
  if (draft.date === '') missing.push('date');

  const blankOptional: string[] = [];
  if (draft.location.trim() === '') blankOptional.push('location');
  if (draft.target.trim() === '') blankOptional.push('card goal');
  if (!draft.niches.some((n) => n.name.trim() !== '')) blankOptional.push('niches');

  return {
    ready: missing.length === 0,
    missing,
    blankOptional,
    pastDate: draft.date !== '' && draft.date < today,
  };
}

/**
 * Runs `task` unless one is already in flight. A ref, not state, so two taps
 * landing before React re-renders cannot both POST. The lock stays held after
 * success (we are navigating away) and is released only on failure.
 */
export async function runOnce(
  lock: { current: boolean },
  task: () => Promise<void>,
): Promise<boolean> {
  if (lock.current) return false;
  lock.current = true;
  try {
    await task();
    return true;
  } catch (caught) {
    lock.current = false;
    throw caught;
  }
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * Creating an event, including its niches and quick-select problem sets.
 *
 * The problem sets are NOT a UI convenience — they are proprietary domain
 * knowledge that a generic personalisation tool cannot replicate without doing
 * the same work (§3), and they are second on the defensibility list (§5.2).
 *
 * So this is a real editor rather than a textarea: nobody builds a good problem
 * set by typing pipe-separated strings, and the spec is explicit that asking a
 * salesperson to hand-write structured text kills adoption before first use (§6).
 */
export function EventForm() {
  const router = useRouter();

  const [name, setName] = useState('');
  const [date, setDate] = useState('');
  const [location, setLocation] = useState('');
  const [target, setTarget] = useState('');
  const [niches, setNiches] = useState<Niche[]>([{ name: '', problems: [''] }]);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function updateNiche(index: number, next: Partial<Niche>) {
    setNiches((current) =>
      current.map((niche, i) => (i === index ? { ...niche, ...next } : niche)),
    );
  }

  function updateProblem(nicheIndex: number, problemIndex: number, value: string) {
    setNiches((current) =>
      current.map((niche, i) =>
        i === nicheIndex
          ? { ...niche, problems: niche.problems.map((p, j) => (j === problemIndex ? value : p)) }
          : niche,
      ),
    );
  }

  const submitLock = useRef(false);
  const readiness = eventReadiness({ name, date, location, target, niches });

  async function save() {
    if (!readiness.ready) return;
    try {
      await runOnce(submitLock, create);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the event.');
      setSaving(false);
    }
  }

  async function create() {
    setSaving(true);
    setError(null);

    const { event } = await apiSend<{ event: { id: string } }>('/api/events', 'POST', {
      name,
      event_date: date,
      location: location || undefined,
      target_cards: target ? Number(target) : undefined,
      // Drop the empty rows the editor leaves behind rather than storing them.
      niches: niches
        .map((niche) => ({
          name: niche.name.trim(),
          problems: niche.problems.map((p) => p.trim()).filter(Boolean),
        }))
        .filter((niche) => niche.name !== ''),
    });

    router.push(peopleHref(event.id));
  }

  return (
    <form
      className={styles.signalScreen}
      onSubmit={(event) => {
        event.preventDefault();
        if (!saving) void save();
      }}
    >
      <Field label="Event name" hint="Shown to the people you meet." htmlFor="name">
        <Input
          id="name"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Plant Hire Expo"
        />
      </Field>

      <Field label="Date" hint="The day you will be at the stand." htmlFor="date">
        <Input
          id="date"
          type="date"
          required
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </Field>
      <Field label="Location" htmlFor="location">
        <Input
          id="location"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          placeholder="NEC Birmingham"
        />
      </Field>
      <Field
        label="Cards you aim to hand out (optional)"
        hint="A goal, not a limit. Give out more or fewer."
        htmlFor="target"
      >
        <Input
          id="target"
          type="number"
          inputMode="numeric"
          min={1}
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder="20"
        />
      </Field>

      <div className="border-line-soft border-t pt-4">
        <h2 className="text-ink-2 text-sm font-medium">Niches and the problems they raise</h2>
        <p className="text-ink-3 mt-0.5 text-[13px] leading-snug">
          What you tap at the event instead of typing. Be specific — &ldquo;idle machine
          tracking&rdquo; writes a better page than &ldquo;efficiency&rdquo;.
        </p>

        <div className="mt-3 flex flex-col gap-3">
          {niches.map((niche, nicheIndex) => (
            <div key={nicheIndex} className="border-line bg-surface rounded-xl border p-3">
              <div className="flex items-center gap-2">
                <Input
                  value={niche.name}
                  onChange={(e) => updateNiche(nicheIndex, { name: e.target.value })}
                  placeholder="Niche, e.g. plant hire"
                  className="h-11"
                  aria-label={`Niche ${nicheIndex + 1} name`}
                />
                {niches.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => setNiches((c) => c.filter((_, i) => i !== nicheIndex))}
                    className="text-ink-3 hover:text-crit grid min-w-12 shrink-0 place-items-center"
                    aria-label={`Remove niche ${nicheIndex + 1}`}
                  >
                    <X className="h-4 w-4" />
                  </button>
                ) : null}
              </div>

              <div className="mt-2 flex flex-col gap-2 pl-1">
                {niche.problems.map((problem, problemIndex) => (
                  <div key={problemIndex} className="flex items-center gap-2">
                    <span aria-hidden="true" className="bg-accent/40 h-1 w-1 rounded-full" />
                    <Input
                      value={problem}
                      onChange={(e) => updateProblem(nicheIndex, problemIndex, e.target.value)}
                      placeholder="A problem they actually describe"
                      className="h-12"
                      aria-label={`Problem ${problemIndex + 1} for niche ${nicheIndex + 1}`}
                    />
                  </div>
                ))}

                <button
                  type="button"
                  onClick={() => updateNiche(nicheIndex, { problems: [...niche.problems, ''] })}
                  className="text-accent flex items-center gap-1 self-start pl-3 text-[13px] font-medium"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add problem
                </button>
              </div>
            </div>
          ))}

          <button
            type="button"
            onClick={() => setNiches((c) => [...c, { name: '', problems: [''] }])}
            className="text-accent flex items-center gap-1 self-start text-[13px] font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            Add niche
          </button>
        </div>
      </div>

      {error ? (
        <p className="bg-crit-bg text-crit rounded-lg px-3 py-2.5 text-sm font-medium" role="alert">
          {error}
        </p>
      ) : null}

      <p
        className="text-ink-3 text-[13px] leading-snug"
        aria-live="polite"
        data-testid="event-readiness"
      >
        {readiness.ready
          ? 'Ready to create.'
          : `Add the ${joinList(readiness.missing)} to create this event.`}
        {readiness.pastDate ? ' That date has already passed — check it.' : ''}
        {readiness.blankOptional.length > 0
          ? ` Optional, left blank: ${joinList(readiness.blankOptional)}.`
          : ''}
      </p>

      <Button type="submit" size="block" disabled={saving || !readiness.ready}>
        {saving ? 'Creating…' : 'Create event'}
      </Button>
    </form>
  );
}

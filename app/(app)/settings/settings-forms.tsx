'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { ProspectContactForm } from '@/components/prospect-contact-form';
import {
  CONTACT_FORM_PRESETS,
  CONTACT_BUILT_INS,
  parseContactForm,
  type ContactForm,
} from '@/lib/domain/contact-form';
import { Button } from '@/components/ui/button';
import signal from '../signal.module.css';
import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react';
import { parseBookingUrl } from '@/lib/booking/link';
import {
  DEFAULT_FOLLOWUP_PREFS,
  FOLLOWUP_CHANNELS,
  MAX_FOLLOWUP_CHANNELS,
  moveChannel,
  parseFollowupPrefs,
  toggleChannel,
  type FollowupChannel,
} from '@/lib/domain/followup-prefs';
import { channelLabels } from '@/lib/domain/prospect-requests-view';
import { apiSend, dailyLimitMessage } from '@/lib/http/client';
import { Field, Input, Textarea } from '@/components/ui/field';
import { PhotoUpload } from './photo-upload';
import {
  saveBusinessAction,
  saveContactFormAction,
  deletePlaybookAction,
  dismissUnansweredAction,
  saveKnowledgeAction,
  savePlaybookAction,
  saveFollowupAction,
  saveProfileAction,
  savePitchVoiceAction,
  type SettingsState,
} from './actions';

/**
 * Runs a settings action and, when it fails, hands back what the rep typed. React
 * resets a form once its action finishes, so without this a failed save wiped the
 * fields. Each form reads `kept(state, name, fallback)` for its defaults.
 */
function useSettingsAction(
  action: (previous: SettingsState, formData: FormData) => Promise<SettingsState>,
) {
  return useActionState(async (previous: SettingsState, formData: FormData) => {
    const next = await action(previous, formData);
    if (!next.error) return next;
    const values: Record<string, string> = {};
    for (const [key, value] of formData.entries())
      if (typeof value === 'string') values[key] = value;
    return { ...next, values };
  }, {} as SettingsState);
}

function kept(state: SettingsState, name: string, fallback: string): string {
  return state.values?.[name] ?? fallback;
}

function SaveButton({
  label = 'Save',
  full = false,
  className,
}: {
  label?: string;
  full?: boolean;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      size={full ? 'block' : undefined}
      disabled={pending}
      className={className ?? (full ? 'h-12' : 'self-start')}
    >
      {pending ? 'Saving…' : label}
    </Button>
  );
}

function Status({ state }: { state: SettingsState }) {
  if (state.error) {
    return (
      <p className="bg-crit-bg text-crit rounded-lg px-3 py-2.5 text-sm font-medium" role="alert">
        {state.error}
      </p>
    );
  }
  if (state.saved) {
    return (
      <p className="bg-ok-bg text-ok rounded-lg px-3 py-2.5 text-sm font-medium" role="status">
        Saved.
      </p>
    );
  }
  return null;
}

function Panel({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-line bg-surface shadow-card rounded-xl border p-4">
      <h2 className="font-display text-ink font-semibold tracking-tight">{title}</h2>
      {hint ? <p className="text-ink-2 mt-1 text-[13px] leading-snug">{hint}</p> : null}
      <div className="mt-4 flex flex-col gap-4">{children}</div>
    </section>
  );
}

/**
 * The rep's time zone comes from the phone, so "today" is right wherever they are
 * (which event a first tap belongs to depends on it). Sent with the profile save.
 */
function DeviceTimezone({ current }: { current: string }) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    try {
      const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (device && field.current) field.current.value = device;
    } catch {
      /* keep the stored zone */
    }
  }, []);
  return <input ref={field} type="hidden" name="timezone" defaultValue={current} />;
}

export function ProfileForm({
  profile,
}: {
  profile: {
    full_name: string;
    title: string | null;
    bio: string | null;
    photo_url: string | null;
    linkedin_url: string | null;
    phone: string | null;
    contact_email: string | null;
    booking_url: string | null;
    language: string;
    timezone: string;
  } | null;
}) {
  const [state, action] = useSettingsAction(saveProfileAction);

  return (
    <form action={action}>
      <Panel title="You" hint="This is the face and name on every page your cards open.">
        <Field label="Full name" htmlFor="full_name">
          <Input
            id="full_name"
            name="full_name"
            defaultValue={kept(state, 'full_name', profile?.full_name ?? '')}
            required
          />
        </Field>

        <Field label="Job title" htmlFor="title">
          <Input
            id="title"
            name="title"
            defaultValue={kept(state, 'title', profile?.title ?? '')}
          />
        </Field>

        <PhotoUpload name={profile?.full_name ?? ''} photoUrl={profile?.photo_url ?? null} />

        <Field label="LinkedIn" htmlFor="linkedin_url">
          <Input
            id="linkedin_url"
            name="linkedin_url"
            type="url"
            defaultValue={kept(state, 'linkedin_url', profile?.linkedin_url ?? '')}
          />
        </Field>

        <Field
          label="Phone"
          hint="Shown as a Call button on your prospect pages. It goes on your contact card only when Phone is on in How I follow up. Leave it blank to leave it off."
          htmlFor="phone"
        >
          <Input
            id="phone"
            name="phone"
            type="tel"
            defaultValue={kept(state, 'phone', profile?.phone ?? '')}
          />
        </Field>

        <Field
          label="Booking link"
          hint={
            profile?.booking_url && !parseBookingUrl(profile.booking_url)
              ? 'Your saved link is not a valid https link, so booking is off. Replace it to turn booking on.'
              : "Any https link where people can book time with you. Leave it empty if you don't use one."
          }
          htmlFor="booking_url"
        >
          <Input
            id="booking_url"
            name="booking_url"
            inputMode="url"
            placeholder="https://calendly.com/you/intro"
            defaultValue={kept(state, 'booking_url', profile?.booking_url ?? '')}
          />
        </Field>

        <Field
          label="Email for your contact card"
          hint="Shown as an Email button on your prospect pages and when a prospect saves your contact. Leave it blank to leave it off."
          htmlFor="contact_email"
        >
          <Input
            id="contact_email"
            name="contact_email"
            type="email"
            autoComplete="email"
            defaultValue={kept(state, 'contact_email', profile?.contact_email ?? '')}
          />
        </Field>

        <Field
          label="Page language"
          hint="Which English your pitches are written in."
          htmlFor="language"
        >
          <select
            id="language"
            name="language"
            defaultValue={kept(state, 'language', profile?.language ?? 'en-GB')}
            className="border-line bg-surface text-ink focus:border-accent focus:ring-accent/20 h-12 w-full rounded-lg border px-3 text-base focus:ring-2 focus:outline-none"
          >
            <option value="en-GB">English (UK)</option>
            <option value="en-US">English (US)</option>
          </select>
        </Field>
        <DeviceTimezone current={profile?.timezone ?? 'UTC'} />

        <Field label="Short bio" htmlFor="bio">
          <Textarea
            id="bio"
            name="bio"
            rows={3}
            defaultValue={kept(state, 'bio', profile?.bio ?? '')}
          />
        </Field>

        <Status state={state} />
        <SaveButton />
      </Panel>
    </form>
  );
}

const TONES: { value: 'warm' | 'direct' | 'formal'; label: string; hint: string }[] = [
  { value: 'warm', label: 'Warm', hint: 'Friendly and plain, like a good colleague.' },
  { value: 'direct', label: 'Direct', hint: 'Short and to the point.' },
  { value: 'formal', label: 'Formal', hint: 'Measured and professional.' },
];

export function PitchVoiceForm({
  profile,
}: {
  profile: {
    pitch_tone: string;
    pitch_hook: string | null;
    pitch_avoid: string | null;
    review_before_live?: boolean;
  } | null;
}) {
  const [state, action] = useSettingsAction(savePitchVoiceAction);
  const [tone, setTone] = useState(profile?.pitch_tone ?? 'warm');

  return (
    <form action={action}>
      <Panel title="When a page goes live">
        <p>
          Your AI note goes live automatically, but if the AI can’t verify a claim, your standard
          note goes live and the lead shows as “To check” on the board.
        </p>
        <label className="flex min-h-12 items-start gap-3">
          <input
            type="checkbox"
            name="review_before_live"
            defaultChecked={
              state.error
                ? 'review_before_live' in (state.values ?? {})
                : (profile?.review_before_live ?? false)
            }
            className="accent-accent mt-1 h-5 w-5 shrink-0"
          />
          <span>
            <span className="text-ink font-medium">Strict mode</span>
            <span className="text-ink-3 block">Hold every new page for your review.</span>
          </span>
        </label>

        <div className="border-line border-t pt-4">
          <h3 className="font-semibold">How your notes sound</h3>
          <p className="text-ink-3 mt-1">
            Applies to every prospect note the AI writes for you. You can still edit any note.
          </p>
        </div>
        <fieldset id="pitch-tone">
          <legend className="text-ink-2 text-sm font-medium">Tone</legend>
          <input type="hidden" name="pitch_tone" value={tone} />
          <div className="mt-2 flex flex-wrap gap-2">
            {TONES.map((t) => (
              <button
                key={t.value}
                type="button"
                aria-pressed={tone === t.value}
                onClick={() => setTone(t.value)}
                className={`min-h-11 rounded-full border px-3 py-2 text-left text-[13px] font-medium ${
                  tone === t.value
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-line bg-surface text-ink-2'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <p className="text-ink-3 mt-1.5 text-[13px]">
            {TONES.find((t) => t.value === tone)?.hint}
          </p>
        </fieldset>

        <Field
          label="Your one-line offer"
          htmlFor="pitch_hook"
          hint="In your own words, up to 140 characters. The note may use it once, as written."
        >
          <Input
            id="pitch_hook"
            name="pitch_hook"
            maxLength={140}
            defaultValue={kept(state, 'pitch_hook', profile?.pitch_hook ?? '')}
            placeholder="We turn missed enquiries into booked calls."
          />
        </Field>

        <Field
          label="Banned claims"
          htmlFor="pitch_avoid"
          hint="Separated by commas. A note that uses one is rewritten."
        >
          <Input
            id="pitch_avoid"
            name="pitch_avoid"
            maxLength={200}
            defaultValue={kept(state, 'pitch_avoid', profile?.pitch_avoid ?? '')}
            placeholder="cheap, jargon, synergy"
          />
        </Field>

        <Status state={state} />
        <SaveButton label="Save publishing and voice" />
      </Panel>
    </form>
  );
}

export function ContactFormEditor({ config, first }: { config: ContactForm; first: string }) {
  const [state, action] = useSettingsAction(saveContactFormAction);
  const [draft, setDraft] = useState(config);
  const [presetNotice, setPresetNotice] = useState('');
  const focusQuestion = useRef<string | null>(null);
  const configToSave = {
    ...draft,
    questions: draft.questions.map((q) => ({
      ...q,
      options: q.type === 'choice' ? q.options.map((option) => option.trim()).filter(Boolean) : [],
    })),
  };
  const labels = { name: 'Name', company: 'Company', jobTitle: 'Job title', message: 'Message' };
  function updateQuestion(index: number, patch: Partial<ContactForm['questions'][number]>) {
    setDraft((current) => ({
      ...current,
      questions: current.questions.map((q, i) => (i === index ? { ...q, ...patch } : q)),
    }));
  }
  return (
    <Panel
      title="Your contact form"
      hint="Choose what prospects can share on your prospect note page. Filling in the form is optional. Their email or mobile number is required if they submit it."
    >
      <form action={action} className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Contact form presets">
          {CONTACT_FORM_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="border-line text-ink min-h-11 rounded-lg border px-3 text-sm"
              onClick={() => {
                setDraft(structuredClone(preset.config));
                focusQuestion.current = null;
                setPresetNotice('Preset applied. Save to use it.');
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <p aria-live="polite" className="text-ink-3 text-sm">
          {presetNotice}
        </p>
        <input type="hidden" name="contact_form" value={JSON.stringify(configToSave)} />
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            role="switch"
            checked={draft.enabled}
            onChange={(e) => setDraft((c) => ({ ...c, enabled: e.target.checked }))}
            className="accent-accent h-5 w-5"
          />
          <span className="text-ink text-sm font-medium">Show the form</span>
        </label>
        <p className="text-ink-3 text-sm">Use {'{first}'} for your first name in the copy.</p>
        <Field label="Title" htmlFor="form-title">
          <Input
            id="form-title"
            value={draft.title}
            maxLength={80}
            required
            onChange={(e) => setDraft((c) => ({ ...c, title: e.target.value }))}
          />
        </Field>
        <Field label="Introduction" htmlFor="form-intro">
          <Textarea
            id="form-intro"
            value={draft.intro}
            rows={2}
            maxLength={200}
            onChange={(e) => setDraft((c) => ({ ...c, intro: e.target.value }))}
          />
        </Field>
        <Field label="Button text" htmlFor="form-button">
          <Input
            id="form-button"
            value={draft.button}
            maxLength={40}
            required
            onChange={(e) => setDraft((c) => ({ ...c, button: e.target.value }))}
          />
        </Field>
        <Field label="Contact field label" htmlFor="form-contact-label">
          <Input
            id="form-contact-label"
            value={draft.contactLabel}
            maxLength={60}
            required
            onChange={(e) => setDraft((c) => ({ ...c, contactLabel: e.target.value }))}
          />
        </Field>
        <fieldset className="min-w-0">
          <legend className="text-ink mb-2 text-sm font-semibold">Fields to ask</legend>
          {CONTACT_BUILT_INS.map((key) => (
            <div
              key={key}
              className="border-line flex flex-wrap items-center justify-between gap-x-4 border-b py-1"
            >
              <span className="text-ink text-sm">{labels[key]}</span>
              <div className="flex gap-4">
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    id={`form-${key}-ask`}
                    type="checkbox"
                    checked={draft.fields[key].ask}
                    aria-label={`Ask for ${labels[key].toLowerCase()}`}
                    onChange={(e) =>
                      setDraft((c) => ({
                        ...c,
                        fields: {
                          ...c.fields,
                          [key]: {
                            ask: e.target.checked,
                            required: e.target.checked && c.fields[key].required,
                          },
                        },
                      }))
                    }
                    className="accent-accent h-5 w-5"
                  />
                  Ask
                </label>
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    id={`form-${key}-required`}
                    type="checkbox"
                    checked={draft.fields[key].required}
                    disabled={!draft.fields[key].ask}
                    aria-label={`Require ${labels[key].toLowerCase()}`}
                    onChange={(e) =>
                      setDraft((c) => ({
                        ...c,
                        fields: {
                          ...c.fields,
                          [key]: { ...c.fields[key], required: e.target.checked },
                        },
                      }))
                    }
                    className="accent-accent h-5 w-5"
                  />
                  Required
                </label>
              </div>
            </div>
          ))}
        </fieldset>
        <fieldset className="min-w-0 space-y-4">
          <legend className="text-ink text-sm font-semibold">Custom questions</legend>
          {draft.questions.map((q, index) => (
            <fieldset key={q.id} className="border-line flex min-w-0 flex-col gap-3 border-t pt-4">
              <legend className="text-ink-2 px-1 text-sm">Question {index + 1}</legend>
              <Field label="Question label" htmlFor={`question-label-${index}`}>
                <Input
                  id={`question-label-${index}`}
                  ref={(node) => {
                    if (node && focusQuestion.current === q.id) {
                      node.focus();
                      focusQuestion.current = null;
                    }
                  }}
                  value={q.label}
                  maxLength={80}
                  required
                  onChange={(e) => updateQuestion(index, { label: e.target.value })}
                />
              </Field>
              <Field label="Type" htmlFor={`question-type-${index}`}>
                <select
                  id={`question-type-${index}`}
                  value={q.type}
                  onChange={(e) =>
                    updateQuestion(index, {
                      type: e.target.value as 'text' | 'choice',
                      options: e.target.value === 'text' ? [] : q.options,
                    })
                  }
                  className="border-line bg-surface text-ink h-12 w-full rounded-lg border px-3 text-base"
                >
                  <option value="text">Text</option>
                  <option value="choice">Choice</option>
                </select>
              </Field>
              {q.type === 'choice' ? (
                <Field
                  label="Options"
                  htmlFor={`question-options-${index}`}
                  hint="One per line. Add two to six different choices, up to 40 characters each."
                >
                  <Textarea
                    id={`question-options-${index}`}
                    rows={3}
                    value={q.options.join('\n')}
                    required
                    onChange={(e) => updateQuestion(index, { options: e.target.value.split('\n') })}
                  />
                </Field>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={q.required}
                    onChange={(e) => updateQuestion(index, { required: e.target.checked })}
                    className="accent-accent h-5 w-5"
                  />
                  Required
                </label>
                <button
                  type="button"
                  aria-label={`Remove question ${index + 1}`}
                  onClick={() => {
                    setDraft((c) => ({
                      ...c,
                      questions: c.questions.filter((_, i) => i !== index),
                    }));
                  }}
                  className="text-crit min-h-11 px-2 text-sm underline underline-offset-2"
                >
                  Remove
                </button>
              </div>
            </fieldset>
          ))}
          <button
            type="button"
            disabled={draft.questions.length >= 3}
            onClick={() => {
              if (draft.questions.length >= 3) return;
              const id = `q-${crypto.randomUUID().slice(0, 16)}`;
              focusQuestion.current = id;
              setDraft((c) => ({
                ...c,
                questions: [
                  ...c.questions,
                  { id, label: '', type: 'text', options: [], required: false },
                ],
              }));
            }}
            className="border-line text-ink min-h-11 rounded-lg border px-3 text-sm disabled:opacity-50"
          >
            Add a question
          </button>
        </fieldset>
        <Status state={state} />
        <div className="flex flex-wrap items-center gap-3">
          <SaveButton label="Save contact form" />
          <button
            type="button"
            onClick={() => setDraft(parseContactForm(null))}
            className="text-accent min-h-11 px-2 text-sm underline underline-offset-2"
          >
            Reset to default
          </button>
        </div>
      </form>
      <div className="border-line min-w-0 border-t pt-4">
        <h3 className="text-ink mb-3 text-sm font-semibold">Preview</h3>
        {draft.enabled ? (
          <ProspectContactForm config={configToSave} first={first} values={{}} preview />
        ) : (
          <p className="text-ink-3 text-sm">The contact form is hidden.</p>
        )}
      </div>
    </Panel>
  );
}

export function BusinessForm({
  business,
}: {
  business: {
    company_name: string;
    tagline: string | null;
    website: string | null;
    services: string[];
  } | null;
}) {
  const [state, action] = useSettingsAction(saveBusinessAction);

  return (
    <form action={action}>
      <Panel
        title="Your business"
        hint="What you actually do. The pitch is never allowed to invent anything that is not here."
      >
        <Field label="Company name" htmlFor="company_name">
          <Input
            id="company_name"
            name="company_name"
            defaultValue={kept(state, 'company_name', business?.company_name ?? '')}
            required
          />
        </Field>

        <Field label="Tagline" htmlFor="tagline">
          <Input
            id="tagline"
            name="tagline"
            defaultValue={kept(state, 'tagline', business?.tagline ?? '')}
          />
        </Field>

        <Field label="Website" htmlFor="website">
          <Input
            id="website"
            name="website"
            type="url"
            defaultValue={kept(state, 'website', business?.website ?? '')}
          />
        </Field>

        <Field
          label="What you do"
          hint="One per line. The first three show on the prospect's page."
          htmlFor="services"
        >
          <Textarea
            id="services"
            name="services"
            rows={4}
            defaultValue={kept(state, 'services', (business?.services ?? []).join('\n'))}
            placeholder={'Plant hire automation\nMaritime compliance reporting'}
          />
        </Field>

        <Status state={state} />
        <SaveButton />
      </Panel>
    </form>
  );
}

const TOPICS = [
  { value: 'services', label: 'Services', hint: 'What you sell, in your own words.' },
  { value: 'pricing', label: 'Pricing', hint: 'Only what you are happy for a chatbot to repeat.' },
  { value: 'faq', label: 'Common questions', hint: 'The five things everyone asks.' },
  { value: 'timeline', label: 'Timeline', hint: 'How long setup and delivery usually take.' },
  { value: 'proof', label: 'Proof or examples', hint: 'Real examples and results you can share.' },
  { value: 'about', label: 'About', hint: 'Who you are and who you work with.' },
  {
    value: 'niche',
    label: 'Niche knowledge',
    hint: 'The domain detail a generic tool cannot fake.',
  },
] as const;

export function KnowledgeForm({
  entries,
  topics,
}: {
  entries: Record<string, string>;
  topics: readonly (typeof TOPICS)[number]['value'][];
}) {
  return (
    <Panel
      title="Knowledge base"
      // §6: the spec is explicit that a markdown editor here kills adoption.
      hint="Plain text, no formatting. This is what the chatbot is allowed to answer from — and only this."
    >
      {TOPICS.filter((topic) => topics.includes(topic.value)).map((topic) => (
        <KnowledgeTopic
          key={topic.value}
          topic={topic.value}
          label={topic.label}
          hint={topic.hint}
          value={entries[topic.value] ?? ''}
        />
      ))}
    </Panel>
  );
}

function KnowledgeTopic({
  topic,
  label,
  hint,
  value,
}: {
  topic: string;
  label: string;
  hint: string;
  value: string;
}) {
  const [state, action] = useSettingsAction(saveKnowledgeAction);

  return (
    <form action={action} className="border-line-soft border-t pt-4 first:border-t-0 first:pt-0">
      <input type="hidden" name="topic" value={topic} />
      <Field label={label} hint={hint} htmlFor={`kb-${topic}`}>
        <Textarea
          key={value}
          id={`kb-${topic}`}
          name="content"
          rows={4}
          maxLength={20_000}
          defaultValue={kept(state, 'content', value)}
        />
      </Field>
      <div className="mt-2 flex items-center gap-3">
        <SaveButton />
        <Status state={state} />
      </div>
    </form>
  );
}

export function UnansweredQuestions({
  questions,
  loadError,
}: {
  questions: { id: number; question: string }[];
  loadError: boolean;
}) {
  return (
    <Panel
      title="Questions prospects asked that the assistant could not answer"
      hint="Add an answer to your knowledge base so the assistant can help next time. Showing up to 20 open questions, newest first."
    >
      {loadError ? (
        <p role="alert" className="text-crit text-sm">
          Could not load questions. Try refreshing.
        </p>
      ) : questions.length === 0 ? (
        <p className="text-ink-3 text-sm">No unanswered questions yet.</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {questions.map((question) => (
            <UnansweredQuestion key={question.id} question={question} />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function UnansweredQuestion({ question }: { question: { id: number; question: string } }) {
  const [answerState, answerAction] = useSettingsAction(saveKnowledgeAction);
  const [dismissState, dismissAction] = useSettingsAction(dismissUnansweredAction);
  return (
    <li className="border-line-soft border-t pt-4 first:border-t-0 first:pt-0">
      <p className="text-ink text-sm font-medium [overflow-wrap:anywhere]">{question.question}</p>
      <details className="mt-2">
        <summary className="text-accent min-h-11 cursor-pointer py-3 text-sm font-medium">
          Add an answer
        </summary>
        <form action={answerAction} className="flex flex-col gap-3">
          <input type="hidden" name="unanswered_id" value={question.id} />
          <Field
            label="Question, as other prospects may see it"
            htmlFor={`answer-question-${question.id}`}
            hint="Rewrite it in general terms, without names, companies or numbers."
          >
            <Input
              id={`answer-question-${question.id}`}
              name="public_question"
              required
              maxLength={300}
              placeholder="How long does setup take?"
            />
          </Field>
          <Field
            label="Save under"
            htmlFor={`answer-topic-${question.id}`}
            hint="Choose Pricing for answers that include prices."
          >
            <select
              id={`answer-topic-${question.id}`}
              name="topic"
              defaultValue="faq"
              className="border-line bg-surface text-ink focus:border-accent focus:ring-accent/20 h-12 w-full rounded-lg border px-3 text-base focus:ring-2 focus:outline-none"
            >
              {TOPICS.map((topic) => (
                <option key={topic.value} value={topic.value}>
                  {topic.label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Your answer"
            htmlFor={`answer-${question.id}`}
            hint="Saved with the question in your knowledge base."
          >
            <Textarea
              id={`answer-${question.id}`}
              name="content"
              rows={3}
              maxLength={20_000}
              required
            />
          </Field>
          <Status state={answerState} />
          <SaveButton label="Save answer" />
        </form>
      </details>
      <form action={dismissAction} className="mt-2 flex flex-wrap items-center gap-3">
        <input type="hidden" name="unanswered_id" value={question.id} />
        <SaveButton label="Dismiss" />
        <Status state={dismissState} />
      </form>
    </li>
  );
}

// ------------------------------------------------------------------ playbook

export type PlaybookRow = {
  id: string;
  problem: string;
  why: string | null;
  checks: string[];
  resource_url: string | null;
};

/**
 * The rep's playbook: for each problem they hear, why it usually happens, up to three
 * things worth checking, and one link. The prospect reads it as written, so it is the
 * useful part of the note and the AI never adds to it.
 */
export function PlaybookForm({
  entries,
  suggestions,
  draftEnabled,
}: {
  entries: PlaybookRow[];
  /** Problems from the rep's events that have no entry yet. */
  suggestions: string[];
  draftEnabled: boolean;
}) {
  const [starting, setStarting] = useState<string | null>(null);

  return (
    <Panel
      title="Problems you solve"
      hint="For each problem you hear: why it usually happens, three things worth checking, and one link. Your prospect reads it exactly as you write it, so keep it true and short."
    >
      {entries.map((entry) => (
        <details
          key={entry.id}
          className="border-line-soft border-t pt-3 first:border-t-0 first:pt-0"
        >
          <summary className="text-ink min-h-11 cursor-pointer py-3 text-[15px] font-medium">
            {entry.problem}
          </summary>
          <PlaybookEntry entry={entry} draftEnabled={draftEnabled} />
        </details>
      ))}

      {suggestions.length > 0 ? (
        <div>
          <p className="text-ink-3 text-[13px]">Problems from your events with no entry yet:</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {suggestions.slice(0, 8).map((problem) => (
              <button
                key={problem}
                type="button"
                onClick={() => setStarting(problem)}
                className="border-line bg-surface text-ink-2 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-2 rounded-full border px-3 py-2 text-left text-[13px] font-medium"
              >
                + {problem}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <details open={starting !== null} className="border-line-soft border-t pt-3">
        <summary className="text-accent min-h-11 cursor-pointer py-3 text-[15px] font-medium">
          Add an entry
        </summary>
        <PlaybookEntry
          key={starting ?? 'new'}
          entry={{ id: '', problem: starting ?? '', why: null, checks: [], resource_url: null }}
          draftEnabled={draftEnabled}
        />
      </details>
    </Panel>
  );
}

function PlaybookEntry({ entry, draftEnabled }: { entry: PlaybookRow; draftEnabled: boolean }) {
  const [state, action] = useSettingsAction(savePlaybookAction);
  const [problem, setProblem] = useState(entry.problem);
  const [why, setWhy] = useState(entry.why ?? '');
  const [checks, setChecks] = useState<string[]>([
    entry.checks[0] ?? '',
    entry.checks[1] ?? '',
    entry.checks[2] ?? '',
  ]);
  const [drafting, setDrafting] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function draft() {
    setDrafting(true);
    setNote(null);
    try {
      const result = await apiSend<{ why: string | null; checks: string[] }>(
        '/api/playbook/draft',
        'POST',
        {
          problem,
        },
      );
      if (!result.why && result.checks.length === 0) {
        setNote('Your notes do not say enough about this yet. Write it in your own words.');
      } else {
        if (result.why) setWhy(result.why);
        setChecks([result.checks[0] ?? '', result.checks[1] ?? '', result.checks[2] ?? '']);
        setNote('A first draft from your own notes. Check every line, then save.');
      }
    } catch (caught) {
      setNote(dailyLimitMessage(caught) ?? 'Could not draft that. Write it in your own words.');
    } finally {
      setDrafting(false);
    }
  }

  return (
    <div className="mt-3 flex flex-col gap-3">
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="id" value={entry.id} />
        <Field
          label="The problem"
          hint="In the wording you tap at events."
          htmlFor={`pb-problem-${entry.id}`}
        >
          <Input
            id={`pb-problem-${entry.id}`}
            name="problem"
            value={problem}
            onChange={(e) => setProblem(e.target.value)}
            required
          />
        </Field>
        {draftEnabled ? (
          <button
            type="button"
            onClick={() => void draft()}
            disabled={drafting || problem.trim().length < 2}
            className="border-line bg-surface text-ink [@media(hover:hover)_and_(pointer:fine)]:hover:border-ink-3 h-11 self-start rounded-lg border px-3 text-sm font-medium disabled:opacity-50"
          >
            {drafting ? 'Drafting…' : 'Draft it from my notes'}
          </button>
        ) : null}
        {note ? <p className="text-ink-2 text-[13px]">{note}</p> : null}
        <Field
          label="Why it usually happens"
          hint="One plain sentence."
          htmlFor={`pb-why-${entry.id}`}
        >
          <Textarea
            id={`pb-why-${entry.id}`}
            name="why"
            rows={2}
            maxLength={300}
            value={why}
            onChange={(e) => setWhy(e.target.value)}
          />
        </Field>
        {[0, 1, 2].map((i) => (
          <Field key={i} label={`Worth checking ${i + 1}`} htmlFor={`pb-check-${entry.id}-${i}`}>
            <Input
              id={`pb-check-${entry.id}-${i}`}
              name={`check${i + 1}`}
              maxLength={200}
              value={checks[i]}
              onChange={(e) => setChecks((c) => c.map((v, j) => (j === i ? e.target.value : v)))}
            />
          </Field>
        ))}
        <Field
          label="A useful link (optional)"
          hint="A guide, article or case study you would happily send. Must start with https://"
          htmlFor={`pb-link-${entry.id}`}
        >
          <Input
            id={`pb-link-${entry.id}`}
            name="resource_url"
            type="url"
            defaultValue={kept(state, 'resource_url', entry.resource_url ?? '')}
            placeholder="https://"
          />
        </Field>
        <Status state={state} />
        <SaveButton label={entry.id ? 'Save entry' : 'Add entry'} />
      </form>
      {entry.id ? (
        <form action={deletePlaybookAction}>
          <input type="hidden" name="id" value={entry.id} />
          <button
            type="submit"
            className="text-crit inline-flex min-h-11 items-center px-2 text-[13px] underline underline-offset-2"
          >
            Delete this entry
          </button>
        </form>
      ) : null}
    </div>
  );
}

const channelName = (channel: FollowupChannel) =>
  channel === 'call' ? 'Phone' : channelLabels[channel];
const ordinal = ['1st', '2nd', '3rd'];

function MoreApps() {
  return (
    <details className="border-line rounded-xl border">
      <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 px-3 py-2">
        <span className="text-ink font-medium">More apps</span>
        <ChevronRight size={18} aria-hidden="true" />
      </summary>
      <p className="text-ink-2 px-3 pb-3 text-sm">
        WeChat, LINE, Telegram, SMS or any other chat app. You don’t connect them here.
      </p>
    </details>
  );
}

// The button is the 44px tap target; the 44x26 track is drawn inside it.
const switchBase = 'relative h-11 w-11 shrink-0 disabled:opacity-40';
const switchTrack =
  'absolute inset-x-0 top-1/2 h-[26px] -translate-y-1/2 rounded-full border transition-colors ' +
  'after:absolute after:top-[2px] after:left-[2px] after:size-5 after:rounded-full after:bg-current ' +
  'after:transition-transform';

/** "How I follow up": the booking link, then up to 3 channels in order. Up/Down, no dragging. */
export function FollowupForm({
  profile,
}: {
  profile: { booking_url: string | null; followup_prefs: unknown } | null;
}) {
  const [state, action] = useSettingsAction(saveFollowupAction);
  const [channels, setChannels] = useState<FollowupChannel[]>(
    () => parseFollowupPrefs(profile?.followup_prefs).channels,
  );
  const full = channels.length >= MAX_FOLLOWUP_CHANNELS;
  const rows = [...channels, ...FOLLOWUP_CHANNELS.filter((c) => !channels.includes(c))];

  return (
    <form action={action} className="flex flex-col gap-4">
      <Panel title="01 Booking link">
        <div className="flex flex-col gap-1.5">
          <p id="booking-help" className="text-ink-3 text-[13px] leading-snug">
            Optional. Any https link where people can book time with you. Leave it empty if you
            don’t use one.
          </p>
          <Input
            id="booking_url"
            name="booking_url"
            aria-label="Booking link, optional"
            aria-describedby="booking-help"
            inputMode="url"
            placeholder="https://calendly.com/you/intro"
            defaultValue={kept(state, 'booking_url', profile?.booking_url ?? '')}
          />
        </div>
      </Panel>
      <input type="hidden" name="channels" value={channels.join(',')} />
      <Panel title="02 My channels">
        <fieldset>
          <legend className="sr-only">Channels people can reach you on, in order</legend>
          <p className="text-ink-2 py-2 text-sm" role="status">
            {channels.length} of {MAX_FOLLOWUP_CHANNELS} on
          </p>
          {rows.map((channel) => {
            const index = channels.indexOf(channel);
            const on = index >= 0;
            const name = channelName(channel);
            return (
              <div key={channel} className="border-line flex items-center gap-2 border-t py-2">
                <div role="group" aria-label={`Reorder ${name}`} className="flex gap-1">
                  {([-1, 1] as const).map((by) => (
                    <button
                      key={by}
                      type="button"
                      aria-label={`Move ${name} ${by < 0 ? 'up' : 'down'}`}
                      disabled={!on || index + by < 0 || index + by >= channels.length}
                      onClick={() => setChannels((current) => moveChannel(current, channel, by))}
                      className="border-line flex size-11 items-center justify-center rounded-lg border disabled:opacity-30"
                    >
                      {by < 0 ? (
                        <ChevronUp size={18} aria-hidden="true" />
                      ) : (
                        <ChevronDown size={18} aria-hidden="true" />
                      )}
                    </button>
                  ))}
                </div>
                <span className="min-w-0 grow">
                  <span
                    id={`ch-${channel}`}
                    className="text-ink block font-medium whitespace-nowrap"
                  >
                    {name}
                  </span>
                  <span className="text-ink-2 block text-xs tracking-wide whitespace-nowrap uppercase">
                    {on ? `${ordinal[index]} choice` : 'Off'}
                  </span>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-labelledby={`ch-${channel}`}
                  aria-describedby="ch-help"
                  disabled={!on && full}
                  onClick={() => setChannels((current) => toggleChannel(current, channel))}
                  className={switchBase}
                >
                  <span
                    aria-hidden="true"
                    className={`${switchTrack} ${
                      on
                        ? 'bg-ink text-surface border-ink after:translate-x-[18px]'
                        : 'border-line text-ink-3 bg-transparent'
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </fieldset>
        <p id="ch-help" className="text-ink-2 text-sm">
          Up to 3, in this order. Turn one off to add another. Phone off also hides your number from
          Save contact. You still see Call on anyone who asks for one.
        </p>
        <MoreApps />
      </Panel>
      <Status state={state} />
      <SaveButton full />
    </form>
  );
}

/**
 * The first card on Setup, until the rep answers or skips: the same two questions as
 * "How I follow up", shorter. Answering or skipping stores prefs, which is what dismisses it.
 */
export function FollowupFirstCard({ bookingUrl }: { bookingUrl: string | null }) {
  const [state, action] = useSettingsAction(saveFollowupAction);
  const [skipState, skipAction] = useSettingsAction(saveFollowupAction);
  const [channels, setChannels] = useState<FollowupChannel[]>(DEFAULT_FOLLOWUP_PREFS.channels);
  const full = channels.length >= MAX_FOLLOWUP_CHANNELS;

  return (
    <section className="border-line bg-surface rounded-xl border p-4" aria-labelledby="fu-title">
      <p className="text-ink-2 text-xs tracking-wide uppercase">Quick setup · 2 steps</p>
      <form action={action} className="mt-2 flex flex-col gap-4">
        <h2 id="fu-title" className="font-display text-ink text-xl font-semibold tracking-tight">
          How do people book time with you?
        </h2>
        <Field
          label="Booking link · optional"
          labelClassName={signal.label}
          htmlFor="fu_booking_url"
        >
          <Input
            id="fu_booking_url"
            name="booking_url"
            inputMode="url"
            placeholder="Paste any https booking link"
            defaultValue={kept(state, 'booking_url', bookingUrl ?? '')}
          />
        </Field>
        <input type="hidden" name="channels" value={channels.join(',')} />
        <fieldset className="flex flex-col gap-2">
          <legend className="font-display text-ink text-xl font-semibold tracking-tight">
            Where do you prefer to message?
          </legend>
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-ink-2 text-sm">Pick up to 3. People see only these.</p>
            <p
              id="fu-limit"
              className="text-ink-2 shrink-0 text-sm whitespace-nowrap"
              role="status"
            >
              {channels.length}/{MAX_FOLLOWUP_CHANNELS} picked
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {FOLLOWUP_CHANNELS.map((channel) => {
              const on = channels.includes(channel);
              return (
                <button
                  key={channel}
                  type="button"
                  aria-pressed={on}
                  aria-describedby="fu-limit"
                  disabled={!on && full}
                  onClick={() => setChannels((current) => toggleChannel(current, channel))}
                  className={`min-h-11 rounded-xl border px-3 text-left disabled:opacity-40 ${
                    on ? 'border-ink bg-surface-2 font-medium' : 'border-line'
                  }`}
                >
                  {on ? '✓ ' : ''}
                  {channelName(channel)}
                </button>
              );
            })}
          </div>
        </fieldset>
        <MoreApps />
        <Status state={state} />
        <div className="flex gap-2">
          <SaveButton label="Continue" className="flex-1 uppercase" />
          <Button type="submit" form="fu-skip" variant="ghost" className="flex-1 uppercase">
            Skip<span className="sr-only"> for now</span>
          </Button>
        </div>
      </form>
      <form id="fu-skip" action={skipAction}>
        <input type="hidden" name="channels" value={DEFAULT_FOLLOWUP_PREFS.channels.join(',')} />
        <Status state={skipState} />
      </form>
    </section>
  );
}

'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { startTransition, useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { apiUpload } from '@/lib/http/client';
import { type OfferCard, type OfferDraft } from '@/lib/rep/offer-fields';
import { LAST_STEP, siteHost, TOPICS, type SiteStatus } from '@/lib/rep/onboarding';
import { toSquareJpeg } from '../settings/photo-upload';
import { OfferEditor } from '../settings/portfolio/offer-editor';
import { saveStepAction, skipSetupAction, type StepResult } from './actions';
import styles from './welcome.module.css';

/**
 * First-time setup: About you, How they reach you, What do you usually talk about, You are ready.
 * One main button on each, every box optional, and each screen is saved before the next opens.
 */

type Field = 'name' | 'role' | 'company' | 'booking' | 'linkedin' | 'website' | 'work' | 'contact';
type Box = { name: Field; label: string } & InputHTMLAttributes<HTMLInputElement>;
type Site = { url: string; status: SiteStatus; count: number; offers?: OfferDraft[] };

const link = {
  inputMode: 'url',
  autoCapitalize: 'none',
  autoCorrect: 'off',
  spellCheck: false,
} as const;

const SCREENS: { title: string; hint: string; boxes: Box[] }[] = [
  {
    title: 'About you',
    hint: 'This goes on your card. Skip anything.',
    boxes: [
      { name: 'name', label: 'Your name', autoComplete: 'name', maxLength: 120 },
      { name: 'role', label: 'Your role', autoComplete: 'organization-title', maxLength: 120 },
      { name: 'company', label: 'Company', autoComplete: 'organization', maxLength: 160 },
    ],
  },
  {
    title: 'How they reach you',
    hint: 'Add what you have.',
    boxes: [
      { name: 'booking', label: 'Booking link', ...link },
      { name: 'linkedin', label: 'LinkedIn link', ...link },
      { name: 'website', label: 'Website', ...link },
      { name: 'work', label: 'Portfolio or work link', ...link },
      { name: 'contact', label: 'Phone or email', autoCapitalize: 'none', autoCorrect: 'off' },
    ],
  },
  {
    title: 'What do you usually talk about?',
    hint: 'These show up first when you save someone.',
    boxes: [],
  },
];

const sameTopic = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function SetupFlow({
  start,
  hasProfile,
  photoUrl,
  saved,
  offers,
  site,
}: {
  start: number;
  /** A photo needs a saved name to hang on; sign-up normally saved one already. */
  hasProfile: boolean;
  photoUrl: string | null;
  saved: Record<Field, string>;
  offers: { available: boolean; cards: OfferCard[] };
  site: Site | null;
}) {
  const [step, setStep] = useState(start);
  const [usedDraft, setUsedDraft] = useState(false);
  const topics = offers.cards.map(({ topic }) => topic);
  const [values, setValues] = useState(saved);
  const shownContact = useRef(saved.contact);
  const [picked, setPicked] = useState(topics);
  const [own, setOwn] = useState(topics.filter((t) => !TOPICS.some((x) => sameTopic(x, t))));
  const [typed, setTyped] = useState('');
  const [errors, setErrors] = useState<NonNullable<StepResult['errors']>>({});
  const [busy, setBusy] = useState(false);
  const [photo, setPhoto] = useState(photoUrl);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const waitingPhoto = useRef<Blob | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const formElement = useRef<HTMLFormElement>(null);
  const moved = useRef(false);
  useSiteWatch(step >= 2 ? site?.status : undefined);
  const chips = [...TOPICS, ...own];
  for (const { topic } of site?.offers ?? []) {
    if (!chips.some((current) => sameTopic(current, topic))) chips.push(topic);
  }

  useEffect(() => {
    // A new screen starts at its top, and a screen reader hears its name.
    if (!moved.current) return;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  const go = (next: number) => {
    moved.current = true;
    setErrors({});
    setStep(next);
  };

  const formData = () => {
    const form = new FormData();
    for (const { name } of SCREENS[step]?.boxes ?? []) form.set(name, values[name]);
    if (step === 1) form.set('contact_before', shownContact.current);
    if (step === 2) {
      for (const topic of withTyped()) form.append('topic', topic);
      const input = formElement.current?.elements.namedItem('offers');
      if (input instanceof HTMLInputElement) form.set('offers', input.value);
    }
    return form;
  };

  /** What is picked, counting a topic typed but not yet added: Finish must not drop it. */
  const withTyped = () => {
    const extra = typed.trim();
    return extra.length > 1 && !picked.some((t) => sameTopic(t, extra))
      ? [...picked, extra]
      : picked;
  };

  function send(blob: Blob) {
    waitingPhoto.current = null;
    // Not waited for: a slow upload never holds up the next screen.
    void apiUpload('/api/profile/photo', blob).catch(() =>
      setPhotoError('Your photo did not upload. Add it again in Settings.'),
    );
  }

  async function choosePhoto(file: File | undefined) {
    if (!file) return;
    setPhotoError(null);
    try {
      const blob = await toSquareJpeg(file);
      setPhoto(URL.createObjectURL(blob));
      if (hasProfile) send(blob);
      else waitingPhoto.current = blob;
    } catch {
      setPhotoError('Could not read that photo. Try another.');
    }
  }

  function run(next: number, skip = false) {
    setBusy(true);
    startTransition(async () => {
      let result: StepResult;
      try {
        result = skip ? await skipSetupAction() : await saveStepAction(step, formData());
      } catch {
        result = { ok: false, errors: { form: 'You seem to be offline. Try again.' } };
      }
      setBusy(false);
      if (!result.ok) {
        setErrors(result.errors ?? {});
        return;
      }
      if (skip) setValues(saved);
      if (!skip && step === 1) shownContact.current = values.contact;
      if (!skip && step === 0 && waitingPhoto.current && values.name.trim())
        send(waitingPhoto.current);
      if (!skip && step === 2) addTyped();
      go(next);
    });
  }

  function addTyped() {
    const topic = typed.trim();
    if (topic.length < 2) return;
    const known = chips.find((t) => sameTopic(t, topic));
    if (!known) setOwn((list) => [...list, topic]);
    if (!picked.some((t) => sameTopic(t, topic))) setPicked((list) => [...list, known ?? topic]);
    setTyped('');
  }

  const toggle = (topic: string) =>
    setPicked((list) =>
      list.some((t) => sameTopic(t, topic))
        ? list.filter((t) => !sameTopic(t, topic))
        : [...list, topic],
    );

  if (step >= LAST_STEP)
    return (
      <Ready
        values={values}
        photo={photo}
        photoError={photoError}
        site={site}
        heading={heading}
        onBack={() => go(LAST_STEP - 1)}
      />
    );

  const screen = SCREENS[step]!;
  return (
    <form
      ref={formElement}
      className={styles.screen}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) run(step + 1);
      }}
    >
      <div className={styles.top}>
        <div
          className={styles.bars}
          role="img"
          aria-label={`Step ${step + 1} of ${SCREENS.length}`}
        >
          {SCREENS.map((_, i) => (
            <i key={i} data-on={i <= step || undefined} />
          ))}
        </div>
        <button
          type="button"
          className={styles.skip}
          disabled={busy}
          onClick={() => run(LAST_STEP, true)}
        >
          Skip setup
        </button>
      </div>

      <div className={styles.body}>
        <h1 ref={heading} tabIndex={-1}>
          {screen.title}
        </h1>
        <p>{screen.hint}</p>
        {step === 0 ? (
          <>
            <label
              className={styles.photo}
              style={photo ? { backgroundImage: `url("${photo}")` } : undefined}
              data-filled={photo ? true : undefined}
            >
              {photo ? null : 'Your photo'}
              <input
                type="file"
                accept="image/*"
                aria-label={photo ? 'Change your photo' : 'Your photo'}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  void choosePhoto(file);
                }}
              />
            </label>
            {photoError ? <Problem id="photo-error">{photoError}</Problem> : null}
          </>
        ) : null}

        {screen.boxes.map(({ name, label, ...input }) => (
          <div key={name} className={styles.box}>
            <input
              {...input}
              name={name}
              value={values[name]}
              placeholder={label}
              aria-label={label}
              aria-invalid={errors[name] ? true : undefined}
              aria-describedby={errors[name] ? `${name}-error` : undefined}
              onChange={(event) => {
                const { value } = event.target;
                setValues((current) => ({ ...current, [name]: value }));
                if (errors[name]) setErrors((current) => ({ ...current, [name]: undefined }));
              }}
            />
            {errors[name] ? <Problem id={`${name}-error`}>{errors[name]}</Problem> : null}
          </div>
        ))}

        {step === 2 ? (
          <>
            <div className={styles.chips} role="group" aria-label="Topics">
              {chips.map((topic) => (
                <button
                  key={topic}
                  type="button"
                  aria-pressed={picked.some((t) => sameTopic(t, topic))}
                  onClick={() => toggle(topic)}
                >
                  <bdi>{topic}</bdi>
                </button>
              ))}
            </div>
            <div className={styles.add}>
              <input
                value={typed}
                maxLength={80}
                placeholder="Add your own"
                aria-label="Add your own"
                enterKeyHint="done"
                onChange={(event) => setTyped(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  addTyped();
                }}
              />
              <button type="button" className={styles.quiet} onClick={addTyped}>
                Add
              </button>
            </div>
          </>
        ) : null}
        {offers.available ? (
          <details className={styles.topicOffers} hidden={step !== 2 || picked.length === 0}>
            <summary>Offers for their page</summary>
            <OfferEditor
              cards={offers.cards}
              drafts={site?.offers}
              topics={picked}
              onUseDraft={() => setUsedDraft(true)}
            />
          </details>
        ) : null}
        {errors.form ? <Problem id="form-error">{errors.form}</Problem> : null}
      </div>

      <div className={styles.foot}>
        {step > 0 ? (
          <button
            type="button"
            className={styles.quiet}
            disabled={busy}
            onClick={() => go(step - 1)}
          >
            Back
          </button>
        ) : null}
        <button type="submit" className={styles.main} disabled={busy}>
          {busy ? 'Saving…' : step === 2 ? (usedDraft ? 'Keep & finish' : 'Finish') : 'Next'}
        </button>
      </div>
    </form>
  );
}

function Problem({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <p id={id} className={styles.problem} role="alert">
      {children}
    </p>
  );
}

function Ready({
  values,
  photo,
  photoError,
  site,
  heading,
  onBack,
}: {
  values: Record<Field, string>;
  photo: string | null;
  photoError: string | null;
  site: Site | null;
  heading: React.RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
}) {
  const links = (
    [
      ['booking', 'Booking'],
      ['linkedin', 'LinkedIn'],
      ['website', 'Website'],
      ['work', 'Portfolio'],
      ['contact', 'Contact'],
    ] as const
  )
    .filter(([name]) => values[name].trim())
    .map(([, label]) => label)
    .join(' · ');

  return (
    <div className={styles.screen}>
      <div className={styles.body}>
        <h1 ref={heading} tabIndex={-1}>
          You are ready
        </h1>
        <div className={styles.card}>
          <span
            className={styles.photo}
            data-filled
            style={photo ? { backgroundImage: `url("${photo}")` } : undefined}
          >
            {photo ? null : 'Photo'}
          </span>
          <strong>
            <bdi>{values.name.trim() || 'Name not added'}</bdi>
          </strong>
          <span>
            <bdi>
              {[values.role.trim(), values.company.trim()].filter(Boolean).join(' · ') ||
                'Role and company not added'}
            </bdi>
          </span>
          <span>{links || 'No links yet'}</span>
        </div>
        {photoError ? <Problem id="photo-error">{photoError}</Problem> : null}
        <WebsiteLine site={site} />
        <p>You can add the rest later.</p>
        <Link href="/welcome/practice" className={styles.main}>
          Open your app
        </Link>
      </div>
      <div className={styles.foot}>
        <button type="button" className={styles.quiet} onClick={onBack}>
          Back
        </button>
      </div>
    </div>
  );
}

/** What came of reading their website. Never in the way: the main button works whatever it says. */
function WebsiteLine({ site }: { site: Site | null }) {
  if (!site || site.status === 'kept') return null;
  const host = siteHost(site.url);
  if (site.status === 'ready')
    return (
      <Link href="/settings/portfolio" className={styles.site}>
        <bdi>
          {site.count} {site.count === 1 ? 'draft' : 'drafts'} from {host}
        </bdi>
        <b>Check</b>
      </Link>
    );
  return (
    <p className={styles.site} role="status">
      <bdi>
        {site.status === 'reading'
          ? `Reading ${host}. You can go on.`
          : `${site.status === 'failed' ? 'Could not read' : 'Nothing found on'} ${host}. Add it later in Portfolio.`}
      </bdi>
    </p>
  );
}

const LOOK_EVERY_MS = 3_000;
const LOOKS = 25;

/** While a website is being read, asks the server again every few seconds, then gives up. */
export function useSiteWatch(status: SiteStatus | undefined) {
  const router = useRouter();
  useEffect(() => {
    if (status !== 'reading') return;
    let looks = 0;
    const timer = setInterval(() => {
      if (++looks > LOOKS) clearInterval(timer);
      else if (!document.hidden) router.refresh();
    }, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [status, router]);
}

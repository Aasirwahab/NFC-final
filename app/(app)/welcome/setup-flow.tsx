'use client';

import Link from 'next/link';
import { useState, useEffect, useRef } from 'react';
import {
  resume,
  checkFacts,
  parseAnswer,
  mergeDrafts,
  workDomain,
  slots,
  promptText,
  limits,
  type Facts,
  type Progress,
} from '@/lib/rep/setup-ai';
import { toSquareJpeg } from '../settings/photo-upload';
import { beginReading, changeLink, readDraft } from './drafts';
import { approveSetup } from './approve';
import styles from './welcome.module.css';

type Draft = Awaited<ReturnType<typeof readDraft>>;
type Props = {
  owner: string;
  fill: boolean;
  agent: boolean;
  initial: Draft;
  suggestion: string;
  photoUrl?: string | null;
  saved: Facts;
};

export function SetupFlow({ owner, fill, agent, initial, suggestion, photoUrl, saved }: Props) {
  const key = 'insignar:draft:setup:' + owner + (fill ? ':fill' : '');
  const [draft, setDraft] = useState(initial);
  const [state, setState] = useState<Progress>({
    screen: fill ? 'ai' : initial.active ? 'building' : initial.step ? 'review' : 'start',
    typed: {},
    input: saved.website || suggestion,
    pasted: {},
    answer: '',
    site: fill ? undefined : initial.url,
    started: initial.startedAt ? Date.parse(initial.startedAt) : undefined,
  });
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [link, setLink] = useState('');
  const [carry, setCarry] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const { screen, typed, input, answer, site, started } = state;
  const website = site && draft.url === site ? draft.website : {};
  const reading = !!site && (draft.url !== site || draft.status === 'reading');
  const fromBox: Facts = state.boxUrl
    ? { website: state.boxUrl, ...(state.boxContact ? { contact: state.boxContact } : {}) }
    : {};
  const { values, source } = mergeDrafts(
    saved,
    website,
    { ...draft.ai, ...state.pasted },
    { ...fromBox, ...typed },
  );
  const photo = state.photo || photoUrl;
  function patch(update: Partial<Progress>) {
    setState((prev) => ({ ...prev, ...update }));
    setError('');
  }
  function go(screen: Progress['screen']) {
    patch({ screen });
    setHint('');
  }
  useEffect(() => {
    // Restore this rep's phone draft only after hydration.
    const timer = setTimeout(() => {
      try {
        const old = resume(localStorage.getItem(key));
        if (old) setState(old);
      } catch {}
      setReady(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [key]);
  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      /* private browsing may disable storage */
    }
  }, [state, key, ready]);
  useEffect(() => {
    const view = window.visualViewport;
    const resize = () => {
      if (view)
        container.current?.style.setProperty(
          '--keyboard',
          Math.max(0, window.innerHeight - view.height - view.offsetTop) + 'px',
        );
    };
    resize();
    view?.addEventListener('resize', resize);
    view?.addEventListener('scroll', resize);
    return () => {
      view?.removeEventListener('resize', resize);
      view?.removeEventListener('scroll', resize);
    };
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
    container.current?.querySelector('h1')?.focus({ preventScroll: true });
    if (screen !== 'building') return;
    const timer = setTimeout(
      () => setCarry(true),
      Math.max(0, 12000 - (Date.now() - (started ?? 0))),
    );
    return () => clearTimeout(timer);
  }, [screen, started]);
  useEffect(() => {
    if (!ready || (!reading && !draft.active && screen !== 'building')) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      try {
        const latest = await readDraft(owner);
        if (stopped) return;
        setDraft(latest);
        if (
          screen === 'building' &&
          (!site || latest.url === site) &&
          (!site || latest.status !== 'reading') &&
          !latest.active
        ) {
          // Give a successful reading one short beat on the card before editing.
          if (site && Object.keys(latest.website).length)
            await new Promise((resolve) => setTimeout(resolve, 850));
          if (!stopped)
            setState((old) => (old.screen === 'building' ? { ...old, screen: 'review' } : old));
        }
      } catch {
        if (!stopped) setError('Couldn’t refresh. Trying again.');
      }
      if (!stopped) timer = setTimeout(tick, 1800);
    }
    timer = setTimeout(tick, 1000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [ready, screen, site, reading, draft.active, owner]);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch {
      setError('Couldn’t finish. Try again.');
    } finally {
      setBusy(false);
    }
  }
  function build() {
    const text = input.trim();
    const email = text.includes('@');
    const domain = email ? workDomain(text) : text;
    const url = domain && checkFacts({ website: domain }).accepted.website;
    if (!url) {
      setError('Enter a company website or work email.');
      return;
    }
    setCarry(false);
    patch({
      screen: 'building',
      site: url,
      started: Date.now(),
      boxUrl: url,
      boxContact: email && !saved.contact ? text : undefined,
    });
    void run(async () => {
      const result = await beginReading(url, owner).catch(() => ({
        error: 'Couldn’t read the website. Try again.',
      }));
      if (result !== 'reading') {
        patch({ screen: 'start', site: undefined, boxUrl: undefined, boxContact: undefined });
        setError(result.error);
      }
    });
  }
  function finish(skip = false) {
    void run(async () => {
      const changes = Object.fromEntries(
        Object.entries(values).filter(
          ([k, v]) =>
            v !== (saved[k] ?? '') || (k === 'website' && !!site && Object.hasOwn(typed, k)),
        ),
      );
      const problem = await approveSetup(
        owner,
        skip ? null : changes,
        saved.contact ?? '',
        state.photo,
        !skip && site && site === draft.url && (draft.status === 'ready' || values.website !== site)
          ? (draft.startedAt ?? undefined)
          : undefined,
      );
      if (problem) {
        setError(problem);
        return;
      }
      try {
        localStorage.removeItem(key);
      } catch {}
      window.location.replace(fill ? '/settings/portfolio' : '/welcome');
    });
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setHint('Copied.');
      return true;
    } catch {
      setHint('Select and copy below.');
      return false;
    }
  }
  function connect(cancel = false) {
    void run(async () => {
      const url = await changeLink(owner, cancel ? null : { ...saved, ...fromBox, ...typed });
      if (url === null) {
        setError('Couldn’t change the link. Try again.');
        return;
      }
      setLink(url);
      setDraft((old) => ({ ...old, active: !!url }));
      if (!url) {
        setHint('Link cancelled.');
        return;
      }
      setCarry(false);
      patch({ screen: 'building', started: Date.now(), site: undefined });
      await copy(url);
    });
  }
  function photoChange(file: File) {
    void run(async () => {
      const blob = await toSquareJpeg(file);
      const reader = new FileReader();
      const data = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      patch({ photo: data });
    });
  }
  const review = screen === 'review';
  function field(k: string, label: string) {
    const value = values[k] ?? '';
    if (!review && !value) return null;
    return (
      <label className={styles.field} key={k}>
        <span>
          {label}
          {source[k] && <small>Draft · {source[k]}</small>}
        </span>
        {review ? (
          <input
            aria-label={label}
            value={value}
            placeholder={'Add ' + label.toLowerCase()}
            maxLength={limits[k] ?? 254}
            onChange={(e) => patch({ typed: { ...typed, [k]: e.target.value } })}
          />
        ) : (
          <b dir="auto">{value}</b>
        )}
      </label>
    );
  }
  const filled = (i: number) =>
    ['topic', 'headline', 'price', 'example_link'].some((k) => values[k + i]) ||
    slots.some((j) => values['step' + i + '_' + j]);
  const hasAi = Object.keys(draft.ai).length > 0;
  const progress = screen === 'start' || screen === 'ai' ? 1 : review ? 3 : 2;
  const cancel = (
    <button className={styles.skip} disabled={busy} onClick={() => connect(true)}>
      Cancel link
    </button>
  );
  return (
    <div ref={container} className={styles.screen}>
      <header className={styles.top}>
        <div className={styles.bars} aria-label={'Step ' + progress + ' of 3'}>
          {slots.map((n) => (
            <i key={n} data-on={n <= progress || undefined} />
          ))}
        </div>
        {fill ? (
          <Link className={styles.skip} href="/settings/portfolio">
            Close
          </Link>
        ) : (
          <button className={styles.skip} disabled={busy || !ready} onClick={() => finish(true)}>
            Skip
          </button>
        )}
      </header>
      <div key={screen} className={styles.body}>
        {screen === 'start' ? (
          <>
            <h1 tabIndex={-1}>Let’s set you up</h1>
            <p>We’ll make a private draft of your page.</p>
            <form
              id="build"
              className={styles.card}
              onSubmit={(e) => {
                e.preventDefault();
                build();
              }}
            >
              <label className={styles.field}>
                <span>Website or work email</span>
                <input
                  autoCapitalize="none"
                  autoCorrect="off"
                  enterKeyHint="go"
                  placeholder="company.com"
                  maxLength={300}
                  value={input}
                  onChange={(e) => patch({ input: e.target.value })}
                />
              </label>
            </form>
            <button className={styles.site} onClick={() => go('ai')}>
              Use my AI <span aria-hidden>↗</span>
            </button>
            <button
              className={styles.skip}
              onClick={() => patch({ screen: 'review', site: undefined })}
            >
              Type it myself
            </button>
          </>
        ) : screen === 'ai' ? (
          <>
            <h1 tabIndex={-1}>Use my AI</h1>
            <section className={styles.card}>
              {agent && (
                <>
                  {draft.active ? (
                    cancel
                  ) : (
                    <button className={styles.site} disabled={busy} onClick={() => connect()}>
                      Copy private agent link
                    </button>
                  )}
                  <p>
                    Add to your AI as an MCP connector. Say “set me up”. Drafts only for 30 minutes.
                  </p>
                </>
              )}
              {['ChatGPT', 'Claude'].map((name, i) => (
                <a
                  key={name}
                  className={styles.site}
                  href={
                    (i ? 'https://claude.ai/new?q=' : 'https://chatgpt.com/?q=') +
                    encodeURIComponent(promptText)
                  }
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => void copy(promptText)}
                >
                  Open {name}
                  <span aria-hidden>↗</span>
                </a>
              ))}
              <button className={styles.skip} onClick={() => void copy(promptText)}>
                Copy prompt
              </button>
              {hint && <p role="status">{hint}</p>}
              {hint.startsWith('Select') && (
                <textarea
                  readOnly
                  aria-label="Prompt"
                  value={promptText}
                  onFocus={(e) => e.target.select()}
                />
              )}
              <label className={styles.field}>
                <span>Paste answer</span>
                <textarea
                  maxLength={24000}
                  rows={4}
                  value={answer}
                  onChange={(e) => patch({ answer: e.target.value })}
                />
              </label>
              <button
                className={styles.quiet}
                onClick={async () => {
                  try {
                    patch({ answer: (await navigator.clipboard.readText()).slice(0, 24000) });
                  } catch {
                    setHint('Press and hold in the box to paste.');
                  }
                }}
              >
                Paste
              </button>
            </section>
          </>
        ) : (
          <>
            <h1 tabIndex={-1}>{review ? 'Is this right?' : 'Building your page'}</h1>
            {draft.active ? (
              <div className={styles.card}>
                <p>
                  {link
                    ? 'Add the private link to your AI. Say “set me up”.'
                    : 'Waiting for your AI.'}
                </p>
                {link && (
                  <>
                    <button className={styles.quiet} onClick={() => void copy(link)}>
                      Copy link again
                    </button>
                    {hint && <p role="status">{hint}</p>}
                    {hint.startsWith('Select') && (
                      <input
                        readOnly
                        aria-label="Private link"
                        value={link}
                        onFocus={(e) => e.target.select()}
                      />
                    )}
                  </>
                )}
                {cancel}
              </div>
            ) : reading ? (
              <p role="status">Reading your website…</p>
            ) : site && !Object.keys(website).length ? (
              <p>Nothing useful found. Add what you like.</p>
            ) : (
              <p>
                {review
                  ? 'Tap to edit. Only approve what you want to share.'
                  : 'Checking your draft…'}
              </p>
            )}
            <section className={styles.card} aria-live={review ? 'off' : 'polite'}>
              <label
                className={styles.photo}
                style={photo ? { backgroundImage: 'url("' + photo + '")' } : undefined}
              >
                {!photo && (review ? 'Add photo' : values.name?.slice(0, 1))}
                {review && (
                  <input
                    type="file"
                    accept="image/*"
                    aria-label="Change photo"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) photoChange(file);
                    }}
                  />
                )}
              </label>
              {field('name', 'Name')}
              {field('role', 'Role')}
              {field('company', 'Company')}
              {field('one_line', 'One-line pitch')}
              {field('website', 'Website')}
              {field('booking_link', 'Booking link')}
              {field('contact', 'Phone or email')}
            </section>
            {(review || slots.some(filled)) && (
              <section className={styles.card}>
                <strong>Topics and offers</strong>
                {slots.map((i) =>
                  review || filled(i) ? (
                    <details
                      key={i}
                      className={styles.topicOffers}
                      open={!review || filled(i) || i === 1}
                    >
                      <summary>{values['topic' + i] || 'Topic ' + i}</summary>
                      {field('topic' + i, 'Topic')}
                      {field('headline' + i, 'Result headline')}
                      {field('price' + i, 'Price')}
                      {field('example_link' + i, 'Example link')}
                      {slots.map((j) => field('step' + i + '_' + j, 'Step ' + j))}
                    </details>
                  ) : null,
                )}
              </section>
            )}
            {(review ||
              values.proof ||
              slots.some((i) => values['question' + i] || values['answer' + i])) && (
              <details
                className={styles.card + ' ' + styles.topicOffers}
                open={
                  !!values.proof ||
                  slots.some((i) => !!values['question' + i] || !!values['answer' + i])
                }
              >
                <summary>Questions and proof</summary>
                {slots.map((i) => (
                  <div key={i}>
                    {field('question' + i, 'Question ' + i)}
                    {field('answer' + i, 'Answer ' + i)}
                  </div>
                ))}
                {field('proof', 'Proof')}
              </details>
            )}
          </>
        )}
      </div>
      <footer className={styles.foot}>
        {error && (
          <p className={styles.problem} role="alert">
            {error}
          </p>
        )}
        <div className={styles.add}>
          {screen !== 'start' && (
            <button
              className={styles.quiet}
              disabled={busy}
              onClick={() => go(screen === 'ai' || !fill ? 'start' : 'ai')}
            >
              Back
            </button>
          )}
          {screen === 'start' ? (
            <button form="build" disabled={busy || !ready} className={styles.main}>
              Build it for me
            </button>
          ) : screen === 'ai' ? (
            <button
              className={styles.main}
              disabled={busy}
              onClick={() => {
                const facts = parseAnswer(answer);
                if (!Object.keys(facts).length && !hasAi) {
                  setError('Paste the full INSIGNAR_SETUP block.');
                  return;
                }
                patch({ pasted: facts, screen: 'review', site: undefined });
              }}
            >
              Check draft
            </button>
          ) : review ? (
            <button className={styles.main} disabled={busy || !ready} onClick={() => finish()}>
              {busy ? 'Saving…' : 'Looks right'}
            </button>
          ) : (
            <button
              className={styles.main}
              disabled={!carry && !hasAi}
              onClick={() => go('review')}
            >
              {carry ? 'Carry on' : hasAi ? 'Check draft' : 'Building…'}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}

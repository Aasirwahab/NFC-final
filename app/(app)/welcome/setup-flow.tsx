'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useEffect, useRef } from 'react';
import {
  resume,
  checkFacts,
  pasteAnswer,
  reviewFacts,
  workDomain,
  promptText,
  type Facts,
  type Progress,
} from '@/lib/rep/setup-ai';
import { toSquareJpeg } from '../settings/photo-upload';
import { beginReading, changeLink, readDraft } from './drafts';
import { approveSetup } from './approve';
import { siteHost } from '@/lib/rep/onboarding';
import { ProgressBar, Sheet } from './elements';
import { Card, offerKeys } from './card';
import { Review } from './review';
import { practiceStep } from './actions';
import s from './welcome.module.css';

type Draft = Awaited<ReturnType<typeof readDraft>>;
function snapshot(draft: Draft, site?: string) {
  return { ai: draft.ai, website: site && draft.url === site ? draft.website : {} };
}

// A poll can update the pending draft, never the facts being reviewed.
function freezeReview(state: Progress, draft: Draft): Progress {
  if (state.screen !== 'review' || state.shown) return state;
  return { ...state, shown: snapshot(draft, state.site) };
}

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
  const router = useRouter();
  const key = 'insignar:draft:setup:' + owner + (fill ? ':fill' : '');
  const [draft, setDraft] = useState(initial);
  const [state, setState] = useState<Progress>(() =>
    freezeReview(
      {
        screen: initial.active ? 'building' : fill ? 'ai' : initial.step ? 'review' : 'start',
        typed: {},
        input: saved.website || suggestion,
        pasted: {},
        answer: '',
        site: fill ? undefined : initial.url,
      },
      initial,
    ),
  );
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [link, setLink] = useState('');
  const [showLink, setShowLink] = useState(initial.active);
  const container = useRef<HTMLDivElement>(null);
  const { screen, typed, input, answer, site } = state;
  const latest = snapshot(draft, site);
  const website = state.shown?.website ?? latest.website;
  const reading = !!site && (draft.url !== site || draft.status === 'reading');
  const { values, source, changed } = reviewFacts(saved, latest, state);
  const photo = state.photo || photoUrl;
  function patch(update: Partial<Progress>) {
    setState((prev) => freezeReview({ ...prev, ...update }, draft));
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
        if (old) setState(freezeReview(old, initial));
      } catch {}
      setReady(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [key, initial]);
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
      if (view) {
        container.current?.style.setProperty(
          '--keyboard',
          Math.max(0, window.innerHeight - view.height - view.offsetTop) + 'px',
        );
        if (document.activeElement?.matches('#build input'))
          document.activeElement.scrollIntoView({ block: 'nearest' });
      }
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
    const heading = container.current?.querySelector('h1');
    if (heading?.parentElement) heading.parentElement.scrollTop = 0;
    if (screen !== 'ai') heading?.focus({ preventScroll: true });
  }, [screen]);
  useEffect(() => {
    if (!ready || busy || (!reading && !draft.active)) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      try {
        const latest = await readDraft(owner);
        if (stopped) return;
        setDraft(latest);
        setError((old) => (old === 'Couldn’t refresh. Trying again.' ? '' : old));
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
  }, [ready, busy, site, reading, draft.active, owner]);

  useEffect(() => {
    if (!ready || busy || screen !== 'building' || reading || draft.active) return;
    // Only leave time for the real results to animate in. Carry on is always available.
    const animate =
      Object.keys(draft.website).length > 0 &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = setTimeout(
      () =>
        setState((old) =>
          old.screen === 'building' ? freezeReview({ ...old, screen: 'review' }, draft) : old,
        ),
      animate ? 850 : 0,
    );
    return () => clearTimeout(timer);
  }, [ready, busy, screen, reading, draft]);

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
      container.current?.querySelector<HTMLInputElement>('#build input')?.focus();
      setError('Enter a company website or work email.');
      return;
    }

    patch({
      screen: 'building',
      site: url,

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
      const selected = { ...values };
      for (const i of state.off ?? [])
        for (const k of ['topic' + i, ...offerKeys(i)]) delete selected[k];
      const changes = Object.fromEntries(
        Object.entries(selected).filter(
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
      if (skip && !fill) {
        await practiceStep('practice');
        return;
      }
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
      const seed = Object.fromEntries(Object.entries(saved).filter(([, value]) => value));
      const url = await changeLink(
        owner,
        cancel
          ? null
          : {
              ...seed,
              ...state.pasted,
              ...(state.boxUrl ? { website: state.boxUrl } : {}),
              ...typed,
            },
      );
      if (url === null) {
        setError('Couldn’t change the link. Try again.');
        return;
      }
      setHint('');
      setLink(url);
      setDraft((old) => ({ ...old, active: !!url, until: null, ai: url ? {} : old.ai }));
      if (!url) {
        setShowLink(false);
        go('review');
        return;
      }

      // Keep what the website gave them when their AI adds to it.
      patch({
        screen: 'building',
        site: state.shown ? state.site : undefined,
        shown: undefined,
      });
      setShowLink(true);
      setDraft(await readDraft(owner));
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
  const review = screen === 'review',
    building = screen === 'building',
    ai = screen === 'ai';
  const host = siteHost(site);
  const hasAI = Object.values(source).includes('Your AI');
  const origin = [Object.values(source).includes('Website') && host, hasAI && 'your AI']
    .filter(Boolean)
    .join(' and ');
  const linkOpen = showLink && draft.active;
  const problem = error && (
    <p className={s.problem} role="alert">
      {error}
    </p>
  );
  function paste() {
    patch({ paste: true });
    void copy(promptText);
  }
  function closeAI() {
    if (fill) router.replace('/settings/portfolio');
    else go(state.shown ? 'review' : 'start');
  }
  return (
    <div ref={container} className={s.screen}>
      <ProgressBar step={review ? 2 : 1}>
        {fill ? (
          <Link className={s.link} href="/settings/portfolio">
            Close
          </Link>
        ) : (
          <button className={s.link} disabled={busy || !ready} onClick={() => finish(true)}>
            Skip
          </button>
        )}
      </ProgressBar>
      <div className={s.body} key={review ? 'review' : 'intro'}>
        <h1 tabIndex={-1}>
          {review ? 'Is this right?' : building ? 'Building your page' : 'Let’s set you up'}
        </h1>
        {review ? (
          <>
            <p className={origin ? s.src : undefined}>
              {origin ? (
                <>
                  <i />
                  From {origin}. Tap to change.
                </>
              ) : reading ? (
                'Reading your website…'
              ) : site && !Object.keys(website).length ? (
                'Nothing useful found. Add what you like.'
              ) : (
                'Add what you have.'
              )}
            </p>
            {changed && (
              <button className={s.link} disabled={busy} onClick={() => patch({ shown: latest })}>
                New details. Refresh
              </button>
            )}
            <Review
              values={values}
              source={source}
              state={state}
              patch={patch}
              photo={photo}
              onPhoto={photoChange}
            />
          </>
        ) : (
          <>
            {!building && <p>One link. We do the rest.</p>}
            <Card building={building} host={host} source={source} values={values} photo={photo} />
            {!building && (
              <form
                id="build"
                onSubmit={(e) => {
                  e.preventDefault();
                  build();
                }}
              >
                <input
                  className={s.box}
                  aria-label="Website or work email"
                  placeholder="Website or work email"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="go"
                  maxLength={300}
                  value={input}
                  onChange={(e) => patch({ input: e.target.value })}
                />
              </form>
            )}
          </>
        )}
      </div>
      <footer className={s.foot}>
        {!ai && !linkOpen && problem}
        {draft.active && !linkOpen && (
          <button className={s.link} onClick={() => setShowLink(true)}>
            Your AI link
          </button>
        )}
        {review && !fill && !draft.active && !hasAI && (
          <button className={s.link} disabled={busy} onClick={() => go('ai')}>
            Use my AI
          </button>
        )}
        {review ? (
          <button className={s.main} disabled={busy || !ready} onClick={() => finish()}>
            {busy ? 'Saving…' : 'Looks right'}
          </button>
        ) : building ? (
          <button className={s.quiet} disabled={busy} onClick={() => go('review')}>
            Carry on
          </button>
        ) : (
          <>
            <button form="build" disabled={busy || !ready} className={s.main}>
              Build it for me
            </button>
            <div className={s.pair}>
              <button className={s.quiet} onClick={() => go('ai')}>
                Use my AI
              </button>
              <button
                className={s.quiet}
                onClick={() => patch({ screen: 'review', site: undefined })}
              >
                Type it myself
              </button>
            </div>
          </>
        )}
      </footer>
      {ai && !linkOpen && (
        <Sheet
          key={String(state.paste)}
          title={state.paste ? 'Paste the answer' : 'Use my AI'}
          close={closeAI}
        >
          {state.paste ? (
            <>
              <p className={s.role}>Copy what your AI wrote, then come back here.</p>
              {hint && <p role="status">{hint}</p>}
              {hint.startsWith('Select') && (
                <textarea
                  readOnly
                  aria-label="Prompt"
                  value={promptText}
                  onFocus={(e) => e.target.select()}
                />
              )}
              <textarea
                rows={3}
                aria-label="Your AI’s answer"
                placeholder="INSIGNAR_SETUP…"
                maxLength={24000}
                value={answer}
                onChange={(e) => patch({ answer: e.target.value })}
              />
              <button
                className={s.main}
                onClick={async () => {
                  let text = answer;
                  if (!text.trim())
                    try {
                      text = (await navigator.clipboard.readText()).slice(0, 24000);
                    } catch {
                      setHint('Press and hold in the box to paste.');
                      return;
                    }
                  const result = pasteAnswer(text, state.pasted);
                  if (result.error) {
                    setError(result.error);
                    return;
                  }
                  patch({
                    pasted: result.pasted,
                    screen: 'review',
                    site: state.shown ? state.site : undefined,
                    paste: false,
                  });
                }}
              >
                Paste and fill
              </button>
              <button
                className={s.link}
                onClick={() => {
                  patch({ paste: false });
                  setHint('');
                }}
              >
                Back
              </button>
            </>
          ) : (
            <>
              <section className={s.card + ' ' + s.list}>
                {['ChatGPT', 'Claude'].map((name, i) => (
                  <a
                    key={name}
                    className={s.row}
                    href={
                      (i ? 'https://claude.ai/new?q=' : 'https://chatgpt.com/?q=') +
                      encodeURIComponent(promptText)
                    }
                    target="_blank"
                    rel="noreferrer"
                    onClick={paste}
                  >
                    <span>
                      <b>{name}</b>
                      <small>Opens with the question ready</small>
                    </span>
                  </a>
                ))}
                {agent && (
                  <button
                    className={s.row}
                    disabled={busy}
                    onClick={() => (draft.active ? setShowLink(true) : connect())}
                  >
                    <span>
                      <b>Let my AI fill it in</b>
                      <small>Private link for AI agents</small>
                    </span>
                  </button>
                )}
              </section>
              <button className={s.link} onClick={paste}>
                Copy the question for another AI
              </button>
            </>
          )}
          {problem}
        </Sheet>
      )}
      {linkOpen && (
        <Sheet title="Give this to your AI" close={() => setShowLink(false)}>
          {link && (
            <div className={s.card}>
              <div className={s.url}>
                {hint.startsWith('Select')
                  ? link
                  : link.replace(/^https?:\/\//, '').slice(0, -60) + '…' + link.slice(-2)}
              </div>
              <button className={s.quiet} onClick={() => void copy(link)}>
                {hint === 'Copied.' ? 'Copied' : 'Copy link'}
              </button>
            </div>
          )}
          <p className={s.role}>
            Add the private link as an MCP connector. Say “set me up”. It fills in drafts and can’t
            see your people.
          </p>
          {hint.startsWith('Select') && <p role="status">Select and copy the link above.</p>}
          <Waiting until={draft.until} arrived={hasAI} />
          {hasAI && (
            <button
              className={s.main}
              onClick={() => {
                setShowLink(false);
                go('review');
              }}
            >
              Check draft
            </button>
          )}
          {!link && (
            <button className={s.quiet} disabled={busy} onClick={() => connect()}>
              Replace link
            </button>
          )}
          <button className={s.link} disabled={busy} onClick={() => connect(true)}>
            Cancel link
          </button>
          {problem}
        </Sheet>
      )}
    </div>
  );
}

function Waiting({ until, arrived }: { until?: string | null; arrived: boolean }) {
  const [remaining, setRemaining] = useState('');
  useEffect(() => {
    if (!until) return;
    function tick() {
      const seconds = Math.max(0, Math.ceil((Date.parse(until!) - Date.now()) / 1000));
      setRemaining(Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'));
    }
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [until]);
  return (
    <p className={s.src}>
      <i />
      {arrived ? 'Details received' : 'Waiting'}
      {remaining && ' · ' + remaining}
    </p>
  );
}

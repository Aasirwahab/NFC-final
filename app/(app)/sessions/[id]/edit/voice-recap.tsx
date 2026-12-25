'use client';
import { Mic } from 'lucide-react';
import { CLOSED } from '@/lib/capture/phone-owner';
import s from './session.module.css';
import { useEffect, useRef, useState } from 'react';

type Dictation = {
  lang: string;
  onresult: (event: {
    results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }>;
  }) => void;
  onerror: () => void;
  onend: () => void;
  start: () => void;
  abort: () => void;
  stop: () => void;
};
type Engine = new () => Dictation;

export function VoiceRecap({
  note,
  append,
  visible = true,
}: {
  visible?: boolean;
  note: string;
  append: (v: string) => void;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!visible && panel.current) panel.current.open = false;
  }, [visible]);
  const active = useRef<Dictation | null>(null);
  const [live, setLive] = useState(false);
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    function cancel() {
      const engine = active.current;
      active.current = null;
      engine?.abort();
    }
    function hidden() {
      if (document.hidden) {
        cancel();
        setLive(false);
      }
    }
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener(CLOSED, cancel);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener(CLOSED, cancel);
      cancel();
    };
  }, []);
  function start() {
    const browser = window as Window & {
      SpeechRecognition?: Engine;
      webkitSpeechRecognition?: Engine;
    };
    const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Speech) {
      setMessage('Voice unavailable. Type or use the keyboard mic.');
      return;
    }
    if (active.current) return;
    setMessage('');
    try {
      const engine = new Speech();
      active.current = engine;
      engine.lang = navigator.language || 'en-GB';
      engine.onresult = (event) => {
        if (active.current !== engine) return;
        const words = Array.from(event.results)
          .filter((r) => r.isFinal)
          .map((r) => r[0].transcript)
          .join(' ')
          .trim();
        if (words) setDraft(words);
      };
      engine.onerror = () => {
        if (active.current === engine)
          setMessage('Could not transcribe. Check microphone access or type your recap.');
      };
      engine.onend = () => {
        if (active.current === engine) {
          active.current = null;
          setLive(false);
        }
      };
      setLive(true);
      engine.start();
    } catch {
      active.current = null;
      setLive(false);
      setMessage('Could not start. Type your recap instead.');
    }
  }
  const result = [note.trimEnd(), draft.trim()].filter(Boolean).join('\n');
  return (
    <details
      ref={panel}
      className="my-2 text-sm"
      onToggle={(e) => {
        if (!e.currentTarget.open && active.current) {
          const rec = active.current;
          active.current = null;
          rec.abort();
          setLive(false);
        }
      }}
    >
      <summary aria-label="Record a recap" className={s.mic}>
        <Mic size={20} aria-hidden="true" />
      </summary>
      <div className={s.dictate}>
        <p>
          After the conversation, speak alone. What did they ask for? What did you offer? What did
          you agree?
        </p>
        <p className="my-2">
          Your browser may send audio to its speech service. INSIGNAR does not save audio. Review
          the words before adding them to the discussion that shapes their page.
        </p>
        {live ? (
          <button
            className="min-h-11 underline"
            type="button"
            onClick={() => active.current?.stop()}
          >
            Listening… Stop
          </button>
        ) : !draft ? (
          <button className="min-h-11 underline" type="button" onClick={start}>
            Start dictation
          </button>
        ) : null}
        {message && <p role="status">{message}</p>}
        <textarea
          disabled={live}
          aria-label="Review your recap"
          placeholder="Type or review your recap"
          className="block w-full rounded-lg border p-2"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        {draft && !live ? (
          <>
            <button
              className="mr-4 min-h-11 underline"
              type="button"
              disabled={!draft.trim() || result.length > 1000}
              onClick={() => {
                append(result);
                setDraft('');
                setMessage('Added to discussion. Review and save the lead.');
              }}
            >
              Add to discussion
            </button>
            <button
              type="button"
              className="min-h-11 underline"
              onClick={() => {
                setDraft('');
                setMessage('');
              }}
            >
              Discard
            </button>
            {result.length > 1000 && (
              <p role="alert">Shorten by {result.length - 1000} characters before adding.</p>
            )}
          </>
        ) : null}
      </div>
    </details>
  );
}

'use client';

import { startTransition, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { ApiError, apiSend, apiUpload, dailyLimitMessage } from '@/lib/http/client';
import { keepScreenAwake } from '@/lib/browser/screen-qr';
import { CLOSED, OWNER } from '@/lib/capture/phone-owner';
import type { NoteFill, NoteNiche } from '@/lib/capture/note';
import { LevelMeter, listen, type Meter } from './level-meter';
import s from './session.module.css';

type Mode = 'recap' | 'both';
type Clip = { audio: Blob; mode: Mode; waiting?: boolean };
type Phase =
  | { kind: 'idle' }
  | { kind: 'asking' | 'writing'; mode: Mode }
  | { kind: 'recording'; mode: Mode; seconds: number }
  | { kind: 'retry'; mode: Mode }
  | { kind: 'message'; message: string }
  | { kind: 'result'; mode: Mode; text: string; applied: boolean };

type Recording = {
  mode: Mode;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  tick?: ReturnType<typeof setInterval>;
  limit?: ReturnType<typeof setTimeout>;
  sleep?: () => void;
  stopping?: boolean;
  meter?: Meter;
};

function release(recording: Recording, discard = false): boolean {
  clearInterval(recording.tick);
  clearTimeout(recording.limit);
  recording.meter?.close();
  recording.meter = undefined;
  recording.sleep?.();
  recording.sleep = undefined;
  if (recording.recorder && discard) {
    recording.recorder.ondataavailable = null;
    recording.recorder.onstop = null;
    recording.recorder.onerror = null;
  }
  try {
    if (recording.recorder?.state !== 'inactive') recording.recorder?.stop();
    return true;
  } catch {
    return false;
  } finally {
    recording.stream?.getTracks().forEach((track) => track.stop());
    recording.stream = undefined;
  }
}

export function speechKeyterms(name: string, company: string, topics: readonly string[]) {
  return [
    ...new Set([name, company, ...topics].map((term) => term.trim().slice(0, 60)).filter(Boolean)),
  ].slice(0, 40);
}

export function useSpeechRecorder({
  enabled,
  editing,
  online,
  blocked,
  keyterms,
  niches,
  onFill,
  onReset,
}: {
  enabled: boolean;
  editing: boolean;
  online: boolean;
  blocked: boolean;
  keyterms: string[];
  niches: NoteNiche[];
  onFill: (fill: NoteFill) => boolean;
  onReset: () => void;
}) {
  const [unsupported, setUnsupported] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const recording = useRef<Recording | null>(null);
  const clip = useRef<Clip | null>(null);
  const request = useRef<AbortController | null>(null);
  const resume = useRef<{ stop: () => void; write: (clip: Clip) => void }>({
    stop: () => {},
    write: () => {},
  });
  const active = enabled && !unsupported && editing && !blocked;
  const context = useRef({ active, online, keyterms, niches, onFill, onReset });
  useLayoutEffect(() => {
    context.current = { active, online, keyterms, niches, onFill, onReset };
  });

  const discard = useCallback(() => {
    if (recording.current) release(recording.current, true);
    recording.current = null;
    request.current?.abort();
    request.current = null;
    clip.current = null;
  }, []);

  const cancel = useCallback(() => {
    discard();
    setPhase({ kind: 'idle' });
    context.current.onReset();
  }, [discard]);

  useLayoutEffect(() => {
    if (!active) {
      startTransition(cancel);
      return;
    }
    function hidden() {
      const { recorder } = recording.current ?? {};
      // A locked screen or a call ends the recording but keeps what was said.
      if (document.hidden && recorder?.state === 'recording') resume.current.stop();
      else if (document.hidden && recording.current) cancel();
      else if (!document.hidden && clip.current?.waiting) resume.current.write(clip.current);
    }
    function accountChanged(event: StorageEvent) {
      if (!event.key || event.key === OWNER) cancel();
    }
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', cancel);
    window.addEventListener(CLOSED, cancel);
    window.addEventListener('storage', accountChanged);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', cancel);
      window.removeEventListener(CLOSED, cancel);
      window.removeEventListener('storage', accountChanged);
      discard();
    };
  }, [active, cancel, discard]);

  async function write(current: Clip) {
    if (request.current || !context.current.active) return;
    current.waiting = false;
    const controller = new AbortController();
    request.current = controller;
    const wanted = () => request.current === controller && context.current.active;
    const { signal } = controller;
    const { mode } = current;
    setPhase({ kind: 'writing', mode });
    let text: string;
    try {
      if (!navigator.onLine) throw new Error();
      const form = new FormData();
      form.set('audio', current.audio, 'recap');
      form.set('mode', mode);
      form.set('keyterms', JSON.stringify(context.current.keyterms));
      const answer = await apiUpload<{ text: string }>('/api/capture/speech', form, { signal });
      if (!wanted()) return;
      text = answer.text.trim();
      if (!text) throw new Error();
      clip.current = null;
    } catch (error) {
      if (!wanted()) return;
      if (error instanceof ApiError && error.status === 501) {
        cancel();
        setUnsupported(true);
      } else {
        const limit = dailyLimitMessage(error);
        const refused = error instanceof ApiError && [400, 413].includes(error.status);
        request.current = null;
        // Sending the same audio again cannot help here.
        if (limit || refused) {
          clip.current = null;
          setPhase({ kind: 'message', message: limit ?? 'Couldn’t read that recording. Type it.' });
        } else setPhase({ kind: 'retry', mode });
      }
      return;
    }
    let applied = false;
    try {
      const fill = await apiSend<NoteFill>(
        '/api/capture/note',
        'POST',
        { line: text.slice(0, 4000), niches: context.current.niches },
        { signal, timeoutMs: 25_000 },
      );
      if (wanted()) applied = context.current.onFill(fill);
    } catch {
      // Keep the heard words available for review even when extraction fails.
    }
    if (wanted()) {
      request.current = null;
      setPhase({ kind: 'result', mode, text, applied });
    }
  }

  function stop() {
    const current = recording.current;
    if (!current?.recorder || current.stopping) return;
    current.stopping = true;
    setPhase({ kind: 'writing', mode: current.mode });
    // A call can end the recorder without telling us.
    const dead = current.recorder.state === 'inactive';
    if (!release(current) || dead) {
      release(current, true);
      recording.current = null;
      setPhase({ kind: 'message', message: 'The microphone stopped recording.' });
    }
  }

  useLayoutEffect(() => {
    resume.current = { stop, write: (current) => void write(current) };
  });

  async function start(mode: Mode, consent = false) {
    if (
      !context.current.active ||
      !context.current.online ||
      !navigator.onLine ||
      document.hidden ||
      recording.current ||
      request.current ||
      clip.current ||
      (mode === 'both' && !consent)
    )
      return;
    const mimeType = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg'].find(
      (type) =>
        typeof MediaRecorder !== 'undefined' &&
        typeof MediaRecorder.isTypeSupported === 'function' &&
        MediaRecorder.isTypeSupported(type),
    );
    if (!navigator.mediaDevices?.getUserMedia || !mimeType) {
      setPhase({ kind: 'message', message: 'Recording is unavailable on this device.' });
      return;
    }
    const current: Recording = { mode };
    recording.current = current;
    context.current.onReset();
    setPhase({ kind: 'asking', mode });
    const fail = (message: string) => {
      if (recording.current !== current) return;
      release(current, true);
      recording.current = null;
      setPhase({ kind: 'message', message });
    };
    try {
      current.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      if (recording.current !== current || !context.current.active || document.hidden) {
        release(current, true);
        if (recording.current === current) cancel();
        return;
      }
      const recorder = new MediaRecorder(current.stream, { mimeType, audioBitsPerSecond: 32_000 });
      current.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = ({ data }) => {
        if (recording.current === current && data.size) chunks.push(data);
      };
      recorder.onerror = () => fail('The microphone stopped recording.');
      recorder.onstop = () => {
        release(current, true);
        if (recording.current !== current) return;
        recording.current = null;
        if (!chunks.length) {
          setPhase({ kind: 'message', message: 'No audio was recorded.' });
          return;
        }
        clip.current = {
          audio: new Blob(chunks, { type: mimeType.split(';')[0] }),
          mode,
          waiting: document.hidden,
        };
        // Uploads are frozen in the background: write it up when the rep is back.
        if (!document.hidden) void write(clip.current);
      };
      recorder.start();
      current.meter = listen(current.stream);
      current.sleep = keepScreenAwake();
      const started = Date.now();
      setPhase({ kind: 'recording', mode, seconds: 0 });
      current.tick = setInterval(
        () =>
          setPhase({ kind: 'recording', mode, seconds: Math.floor((Date.now() - started) / 1000) }),
        1000,
      );
      current.limit = setTimeout(
        () => {
          if (recording.current === current) stop();
        },
        mode === 'recap' ? 60_000 : 180_000,
      );
    } catch (error) {
      fail(
        error instanceof Error && ['NotAllowedError', 'PermissionDeniedError'].includes(error.name)
          ? 'Microphone access was denied.'
          : 'The microphone could not start.',
      );
    }
  }

  const level = useCallback(() => recording.current?.meter?.level() ?? null, []);

  return {
    level,
    phase,
    available: enabled && !unsupported,
    busy: phase.kind === 'asking' || phase.kind === 'recording' || phase.kind === 'writing',
    start,
    stop,
    cancel,
    retry() {
      if (clip.current) void write(clip.current);
    },
  };
}

type Recorder = ReturnType<typeof useSpeechRecorder>;

export function SpeechMic({ recorder }: { recorder: Recorder }) {
  return (
    <button
      type="button"
      aria-label="Record a recap"
      className={s.mic}
      disabled={recorder.busy || recorder.phase.kind === 'retry'}
      onClick={() => void recorder.start('recap')}
    >
      <Mic size={20} aria-hidden="true" />
    </button>
  );
}

export function SpeechRecordingBar({ recorder }: { recorder: Recorder }) {
  if (recorder.phase.kind !== 'recording') return null;
  return (
    <div className={s.recording}>
      <span className={s.recordingDot} aria-hidden="true" />
      <span aria-label="Recording time">{recorder.phase.seconds}s</span>
      <LevelMeter level={recorder.level} />
      {recorder.phase.mode === 'both' && <span>Recording both of you</span>}
      <button type="button" aria-label="Stop recording" onClick={recorder.stop}>
        <Square size={16} fill="currentColor" aria-hidden="true" />
      </button>
    </div>
  );
}

export function SpeechFeedback({
  recorder,
  undo,
  append,
  note,
}: {
  recorder: Recorder;
  undo?: () => void;
  append: (text: string) => void;
  note: string;
}) {
  const { phase } = recorder;
  const appended = phase.kind === 'result' ? appendSpeechText(note, phase.text) : '';
  return (
    <div className={s.speechFeedback}>
      <div aria-live="polite">
        {phase.kind === 'asking' && 'Opening microphone…'}
        {phase.kind === 'recording' && phase.mode === 'recap' && 'Only record yourself.'}
        {phase.kind === 'writing' && 'Writing it up…'}
        {phase.kind === 'message' && phase.message}
        {phase.kind === 'retry' && 'Couldn’t write it up.'}
        {phase.kind === 'result' && phase.applied && (
          <div className={s.speechActions}>
            <span>Check this, then save.</span>
            {undo && (
              <button type="button" onClick={undo}>
                Undo
              </button>
            )}
          </div>
        )}
      </div>
      {phase.kind === 'retry' && (
        <div className={s.speechActions}>
          <button type="button" onClick={recorder.retry}>
            Try again
          </button>
          <button type="button" onClick={recorder.cancel}>
            Delete
          </button>
        </div>
      )}
      {phase.kind === 'result' && (
        <>
          <details open={!phase.applied}>
            <summary>What I heard</summary>
            <p dir="auto" className={s.transcript}>
              {phase.text}
            </p>
            {phase.mode === 'recap' && (
              <button
                type="button"
                disabled={appended.length > 1000 || note.endsWith(phase.text)}
                onClick={() => append(appended)}
              >
                Use my words
              </button>
            )}
          </details>
        </>
      )}
    </div>
  );
}

export function appendSpeechText(note: string, words: string) {
  return note ? note + (note.endsWith('\n') ? '' : '\n') + words : words;
}

export function RecordBoth({ recorder, began }: { recorder: Recorder; began: () => void }) {
  const [consent, setConsent] = useState(false);
  return (
    <details>
      <summary className="cursor-pointer py-3">Record both of you</summary>
      <label className="flex min-h-11 items-center gap-2">
        <input
          type="checkbox"
          checked={consent}
          onChange={(event) => setConsent(event.target.checked)}
        />
        They said yes to recording
      </label>
      <button
        className={s.pill}
        type="button"
        disabled={!consent || recorder.busy || recorder.phase.kind === 'retry'}
        onClick={() => {
          if (!consent) return;
          void recorder.start('both', consent);
          setConsent(false);
          began();
        }}
      >
        Start
      </button>
    </details>
  );
}

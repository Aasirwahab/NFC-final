'use client';
import { useEffect, useRef, useState } from 'react';

export function AudioMemo({ visible = true }: { visible?: boolean }) {
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!visible && panel.current) panel.current.open = false;
  }, [visible]);
  const capture = useRef<MediaRecorder | null>(null);
  const generation = useRef(0);
  const [phase, setPhase] = useState<'idle' | 'asking' | 'live' | 'stopping'>('idle');
  const [clip, setClip] = useState<{ url: string; ext: string } | null>(null);
  const [error, setError] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [consent, setConsent] = useState(false);
  useEffect(
    () => () => {
      if (clip) URL.revokeObjectURL(clip.url);
    },
    [clip],
  );
  function stop() {
    generation.current++;
    const recorder = capture.current;
    if (!recorder) {
      setPhase('idle');
      return;
    }
    if (recorder.state === 'recording') {
      setPhase('stopping');
      recorder.stop();
    }
    recorder.stream.getTracks().forEach((track) => track.stop());
  }
  useEffect(() => {
    function hidden() {
      if (document.hidden) stop();
    }
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', stop);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', stop);
      generation.current = -1;
      const recorder = capture.current;
      capture.current = null;
      recorder?.stream.getTracks().forEach((t) => t.stop());
    };
  }, []);
  useEffect(() => {
    if (phase !== 'live') return;
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    const limit = setTimeout(stop, 60000);
    return () => {
      clearInterval(timer);
      clearTimeout(limit);
    };
  }, [phase]);
  async function record() {
    if (!consent || phase !== 'idle' || clip || capture.current) return;
    setError('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Audio recording is unavailable here. Type a note instead.');
      return;
    }
    const key = ++generation.current;
    setPhase('asking');
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (key !== generation.current || document.hidden || !panel.current?.open) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const r = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      capture.current = r;
      r.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      r.onerror = () => {
        if (capture.current === r) {
          setError('Recording interrupted. Check the audio or type a note.');
          stop();
        }
      };
      r.onstop = () => {
        r.stream.getTracks().forEach((t) => t.stop());
        if (capture.current !== r) return;
        capture.current = null;
        setPhase('idle');
        setConsent(false);
        if (!chunks.length) {
          setError('No audio captured. Try again or type a note.');
          return;
        }
        const type = r.mimeType || chunks[0]!.type;
        setClip({
          url: URL.createObjectURL(new Blob(chunks, { type })),
          ext: type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm',
        });
      };
      r.start();
      setSeconds(0);
      setPhase('live');
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      if (key !== generation.current) return;
      capture.current = null;
      setPhase('idle');
      setError(
        'Microphone unavailable. Save the lead, reload this page and check microphone permission, or type a note.',
      );
    }
  }
  return (
    <details
      ref={panel}
      className="my-2 text-sm"
      onToggle={(e) => {
        if (!e.currentTarget.open) {
          stop();
          setConsent(false);
        }
      }}
    >
      <summary className="cursor-pointer py-3">Record a voice memo · 60 seconds</summary>
      <p>
        Record your own recap in private. Audio stays in this tab until you leave or discard it. It
        is not transcribed or attached to the lead. Type the key point into the discussion before
        saving.
      </p>
      {clip ? (
        <div>
          <audio controls className="my-2 w-full" src={clip.url} aria-label="Review voice memo" />
          <a
            className="mr-4 inline-flex min-h-11 items-center underline"
            href={clip.url}
            download={'recap.' + clip.ext}
          >
            Download audio
          </a>
          <button
            type="button"
            className="min-h-11 underline"
            onClick={() => {
              setClip(null);
              setError('');
            }}
          >
            Discard memo
          </button>
          <p>Downloaded copies stay on your device until you delete them.</p>
        </div>
      ) : phase === 'idle' ? (
        <>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            Only my voice will be recorded.
          </label>
          <button
            type="button"
            disabled={!consent}
            className="min-h-11 underline disabled:opacity-50"
            onClick={() => void record()}
          >
            Start recording
          </button>
        </>
      ) : (
        <button
          type="button"
          className="min-h-11 underline"
          disabled={phase === 'stopping'}
          onClick={stop}
        >
          {phase === 'asking'
            ? 'Cancel microphone request'
            : phase === 'stopping'
              ? 'Finishing…'
              : 'Stop recording · ' + seconds + 's'}
        </button>
      )}
      {error && <p role="status">{error}</p>}
    </details>
  );
}

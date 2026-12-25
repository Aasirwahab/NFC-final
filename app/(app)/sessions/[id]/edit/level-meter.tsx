'use client';

import { useEffect, useRef } from 'react';
import s from './session.module.css';

export type Meter = { level: () => number | null; close: () => void };

const COLUMNS = 12;
const ROWS = 5;

/** Reads loudness off the stream already open for the recording. Any failure means no meter. */
export function listen(stream: MediaStream): Meter | undefined {
  let context: AudioContext | undefined;
  try {
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    void context.resume().catch(() => {});
    const samples = new Uint8Array(analyser.fftSize);
    const audio = context;
    return {
      level() {
        if (audio.state !== 'running') return null;
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += (sample - 128) ** 2;
        return Math.min(1, Math.sqrt(sum / samples.length) / 40);
      },
      close: () => void audio.close().catch(() => {}),
    };
  } catch {
    void context?.close().catch(() => {});
    return undefined;
  }
}

export function LevelMeter({ level }: { level: () => number | null }) {
  const meter = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const svg = meter.current;
    if (!svg) return;
    const history: number[] = Array(COLUMNS).fill(0);
    const timer = setInterval(() => {
      const now = level();
      if (now === null) return svg.removeAttribute('data-on');
      svg.setAttribute('data-on', '');
      history.push(now);
      history.shift();
      Array.from(svg.children).forEach((dot, i) => {
        const lit = ROWS - Math.floor(i / COLUMNS) <= Math.ceil(history[i % COLUMNS]! * ROWS);
        dot.toggleAttribute('data-lit', lit);
      });
    }, 90);
    return () => clearInterval(timer);
  }, [level]);
  return (
    <svg
      ref={meter}
      className={s.meter}
      viewBox={`0 0 ${COLUMNS * 4} ${ROWS * 4}`}
      aria-hidden="true"
    >
      {Array.from({ length: COLUMNS * ROWS }, (_, i) => (
        <circle key={i} cx={(i % COLUMNS) * 4 + 2} cy={Math.floor(i / COLUMNS) * 4 + 2} r="1.3" />
      ))}
    </svg>
  );
}

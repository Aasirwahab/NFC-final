'use client';
import { useEffect, useRef, useState } from 'react';
import type { QrResult } from '@/lib/capture/qr';
import { useRun } from './run';
import { steadyReader } from './camera-run';
import s from './session.module.css';
export function CameraView({
  small,
  active,
  id,
  paid,
  onRetake,
  onPhoto,
  onCode,
}: {
  small: boolean;
  active: boolean;
  id: string;
  paid: boolean;
  onRetake: () => void;
  onPhoto: (file: File, automatic: boolean) => void;
  onCode: (qr: QrResult) => void;
}) {
  const run = useRun(),
    picture = run?.picture;
  const video = useRef<HTMLVideoElement>(null),
    still = useRef<HTMLCanvasElement>(null);
  const [locked, lock] = useState(false),
    [expanded, expand] = useState(false);
  const live = typeof picture === 'object';
  const callbacks = useRef({ run, onPhoto, onCode });
  useEffect(() => {
    callbacks.current = { run, onPhoto, onCode };
  });
  useEffect(() => {
    const v = video.current;
    if (!v || !live || locked) return;
    if (v.srcObject !== picture) v.srcObject = picture;
    if (!active) {
      v.pause();
      return;
    }
    let stale = false;

    const fail = () => {
      if (!stale && !document.hidden) {
        stale = true;
        callbacks.current.run?.restart();
      }
    };
    const timer = setTimeout(() => {
      if (!v.videoWidth || v.readyState < 2) fail();
    }, 4500);
    void v.play().catch(fail);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [live, picture, active, locked]);
  useEffect(() => {
    const node = video.current;
    return () => {
      if (node) node.srcObject = null;
    };
  }, [picture, locked]);
  function take(qr?: QrResult, automatic = false) {
    const v = video.current,
      c = still.current;
    if (
      !active ||
      !v ||
      !c ||
      !v.videoWidth ||
      document.hidden ||
      document.querySelector('dialog[open]')
    )
      return;
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(v, 0, 0);
    if (automatic && !callbacks.current.run?.automatic(id)) return;
    lock(true);
    expand(false);
    if (qr) {
      callbacks.current.onCode(qr);
      return;
    }
    c.toBlob(
      (blob) => {
        if (
          !c.isConnected ||
          document.hidden ||
          document.querySelector('dialog[open]') ||
          c.closest('[hidden]') ||
          !blob
        ) {
          lock(false);
          return;
        }
        callbacks.current.onPhoto(
          new File([blob], 'capture.jpg', { type: 'image/jpeg' }),
          automatic,
        );
      },
      'image/jpeg',
      0.94,
    );
  }
  const capture = useRef(take);
  useEffect(() => {
    capture.current = take;
  });
  useEffect(() => {
    if (!active || !live || locked || (small && !expanded)) return;
    let stale = false,
      timer: ReturnType<typeof setInterval>;
    const c = document.createElement('canvas'),
      steady = steadyReader();
    void import('@/lib/capture/qr')
      .then(({ decodeQr, classifyQr, isShortLink }) => {
        if (stale) return;
        timer = setInterval(() => {
          const v = video.current;
          if (
            !v ||
            v.readyState < 2 ||
            !v.videoWidth ||
            document.hidden ||
            document.querySelector('dialog[open]')
          )
            return;
          const scale = Math.min(1, 640 / v.videoWidth);
          c.width = Math.round(v.videoWidth * scale);
          c.height = Math.round(v.videoHeight * scale);
          const ctx = c.getContext('2d', { willReadFrequently: true });
          if (!ctx) return;
          ctx.drawImage(v, 0, 0, c.width, c.height);
          const frame = ctx.getImageData(0, 0, c.width, c.height);
          const value = decodeQr(frame);
          if (value) {
            const qr = classifyQr(value);
            if (
              qr.kind === 'linkedin' ||
              qr.kind === 'vcard' ||
              (qr.kind === 'link' && isShortLink(new URL(qr.url)))
            )
              capture.current(qr);
            return;
          }
          if (paid && steady(frame.data, c.width)) capture.current(undefined, true);
        }, 330);
      })
      .catch(() => {
        /* Manual photo decoding still runs. */
      });
    return () => {
      stale = true;
      clearInterval(timer);
      c.width = c.height = 0;
    };
  }, [active, live, locked, small, expanded, paid, picture]);
  const slim = (small || locked) && !expanded;
  return (
    <div className={s.camera} data-small={slim}>
      <video
        aria-label={paid ? 'Scan card, badge or LinkedIn QR' : 'Scan LinkedIn or contact QR'}
        ref={video}
        muted
        playsInline
        autoPlay
        hidden={!live || locked}
      />
      <canvas ref={still} hidden={!locked} />
      {!locked && !slim && (
        <strong>
          {picture === 'failed'
            ? 'No camera here. Use Photos or Type it.'
            : live
              ? 'Point at anything with their details'
              : picture === 'paused'
                ? 'Camera paused'
                : 'Starting camera…'}
        </strong>
      )}
      {!locked && picture === 'failed' && !slim && (
        <span>On iPhone, allow Camera in Safari’s Website Settings.</span>
      )}
      {locked ? (
        <button
          className={s.pill}
          onClick={() => {
            onRetake();
            lock(false);
            expand(true);
          }}
        >
          Retake
        </button>
      ) : !live ? (
        <button className={s.pill} onClick={run?.resume}>
          {picture === 'failed'
            ? 'Turn on camera'
            : picture === 'paused'
              ? 'Tap to resume'
              : 'Start camera'}
        </button>
      ) : slim ? (
        <button className={s.pill} onClick={() => expand(true)}>
          Enlarge
        </button>
      ) : (
        <button aria-label="Take the picture" className={s.shutter} onClick={() => take()} />
      )}
    </div>
  );
}

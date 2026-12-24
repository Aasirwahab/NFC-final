'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import s from './welcome.module.css';

export function ProgressBar({ step, children }: { step: number; children?: ReactNode }) {
  return (
    <header className={s.top}>
      <div className={s.bars} role="img" aria-label={`Step ${step} of 4`}>
        {[1, 2, 3, 4].map((i) => (
          <i key={i} data-on={i <= step || undefined} />
        ))}
      </div>
      {children}
    </header>
  );
}

export function Face({
  name,
  photo,
  onPhoto,
}: {
  name?: string;
  photo?: string | null;
  onPhoto?: (file: File) => void;
}) {
  const initials = name
    ?.trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
    .toUpperCase();
  return (
    <label
      className={s.face}
      style={photo ? { backgroundImage: 'url("' + photo + '")' } : undefined}
    >
      {!photo && <span aria-hidden>{initials}</span>}
      {onPhoto && (
        <>
          <em aria-hidden>+</em>
          <input
            type="file"
            accept="image/*"
            aria-label="Add your photo"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onPhoto(file);
            }}
          />
        </>
      )}
    </label>
  );
}

export function Sheet({
  children,
  title,
  close,
}: {
  children: ReactNode;
  title: string;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const view = window.visualViewport;
    function resize() {
      if (!view) return;
      dialog.style.bottom = Math.max(0, window.innerHeight - view.height - view.offsetTop) + 'px';
      dialog.style.maxHeight = view.height * 0.92 + 'px';
      if (dialog.contains(document.activeElement))
        document.activeElement?.scrollIntoView({ block: 'nearest' });
    }
    resize();
    view?.addEventListener('resize', resize);
    view?.addEventListener('scroll', resize);
    return () => {
      view?.removeEventListener('resize', resize);
      view?.removeEventListener('scroll', resize);
      dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={s.sheet}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const { top, bottom, left, right } = e.currentTarget.getBoundingClientRect();
        if (e.clientY < top || e.clientY > bottom || e.clientX < left || e.clientX > right) close();
      }}
    >
      <div className={s.grab} />
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}

'use client';
import { useEffect, useRef, useState } from 'react';
import { CircleDot } from 'lucide-react';
import { MAX_TICKED_PROBLEMS } from '@/lib/capture/chips';
import styles from './quick-wheel.module.css';

const PAGE_SIZE = 8;
// Keep the first four positions stable. Extra topics occupy clockwise diagonals.
export function direction(dx: number, dy: number, count = 4) {
  if (count > 4) {
    if (Math.hypot(dx, dy) < 26) return -1;
    const angle = (Math.atan2(dx, -dy) * 4) / Math.PI;
    const nearest = Math.round(angle);
    if (Math.abs(angle - nearest) > 0.45) return -1;
    const slot = [0, 4, 1, 5, 2, 6, 3, 7][(nearest + 8) % 8]!;
    return slot < count ? slot : -1;
  }
  const x = Math.abs(dx),
    y = Math.abs(dy);
  if (Math.max(x, y) < 26 || Math.abs(x - y) < 8) return -1;
  return x > y ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0;
}
export function wheelChange(current: string[], topic: string) {
  if (current.includes(topic)) return current.filter((t) => t !== topic);
  return current.length >= MAX_TICKED_PROBLEMS ? current : [...current, topic];
}

export function QuickWheel({
  options,
  selected,
  onToggle,
  disabled = false,
  onJump,
}: {
  options: string[];
  selected: string[];
  disabled?: boolean;
  onJump?: (id: 'name' | 'linkedin' | 'email' | 'quick-note') => void;
  onToggle: (topic: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [offset, setOffset] = useState(0);
  const [history, setHistory] = useState<string[][]>([]);
  const [hover, setHover] = useState(-1);
  const origin = useRef<{ id: number; x: number; y: number } | null>(null);
  const draft = history.at(-1) ?? selected;
  const page = options.slice(offset, offset + PAGE_SIZE);
  const shortcuts = offset >= options.length && Boolean(onJump);
  const pages = Math.max(1, Math.ceil(options.length / PAGE_SIZE)) + Number(Boolean(onJump));
  const dragged = useRef(false);
  function advance(step: number) {
    setOffset((current) => ((current / PAGE_SIZE + step + pages) % pages) * PAGE_SIZE);
    setHover(-1);
    vibrate(12);
  }
  const holding = useRef<{
    id: number;
    x: number;
    y: number;
    timer: number;
    opened: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  function stopHold() {
    if (holding.current) window.clearTimeout(holding.current.timer);
    holding.current = null;
    setHover(-1);
  }
  useEffect(
    () => () => {
      if (holding.current) window.clearTimeout(holding.current.timer);
    },
    [],
  );
  function hit(x: number, y: number) {
    const button = document.elementFromPoint(x, y)?.closest('[data-wheel-index]');
    if (!button || !dialog.current?.contains(button)) return -1;
    return Number(button.getAttribute('data-wheel-index'));
  }
  function vibrate(ms: number) {
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* Optional hardware. */
    }
  }
  function choose(topic?: string) {
    if (!topic) return;
    const next = wheelChange(draft, topic);
    if (next === draft) return;
    setHistory([...history, next]);
    vibrate(12);
  }
  function apply(e: React.MouseEvent<HTMLButtonElement>) {
    // Remove before adding so a swap works at the limit.
    for (const topic of selected) if (!draft.includes(topic)) onToggle(topic);
    for (const topic of draft)
      if (!selected.includes(topic) && options.includes(topic)) onToggle(topic);
    e.currentTarget.closest('dialog')?.close();
  }
  function openField(
    e: React.MouseEvent<HTMLButtonElement>,
    id: Parameters<NonNullable<typeof onJump>>[0],
  ) {
    apply(e);
    onJump?.(id);
  }
  function reset() {
    stopHold();
    origin.current = null;
    setHover(-1);
    setHistory([]);
    setOffset(0);
  }
  return (
    <>
      <button
        type="button"
        className={styles.trigger}
        disabled={disabled}
        aria-label="Quick actions and topic wheel"
        aria-haspopup="dialog"
        title="Tap for topics or hold and slide"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || holding.current) return;
          reset();
          suppressClick.current = false;
          const el = e.currentTarget;
          el.setPointerCapture(e.pointerId);
          holding.current = {
            id: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            opened: false,
            timer: window.setTimeout(() => {
              if (!holding.current || el.disabled || !el.isConnected) return;
              holding.current.opened = true;
              suppressClick.current = true;

              dialog.current?.showModal();
              vibrate(24);
            }, 350),
          };
        }}
        onPointerMove={(e) => {
          const h = holding.current;
          if (!h || e.pointerId !== h.id) return;
          if (h.opened) setHover(hit(e.clientX, e.clientY));
          else if (Math.hypot(h.x - e.clientX, h.y - e.clientY) > 14) {
            suppressClick.current = true;
            stopHold();
          }
        }}
        onPointerUp={(e) => {
          const h = holding.current;
          if (!h || e.pointerId !== h.id) return;
          if (h.opened && Math.hypot(h.x - e.clientX, h.y - e.clientY) > 14)
            choose(page[hit(e.clientX, e.clientY)]);
          stopHold();
        }}
        onPointerCancel={stopHold}
        onLostPointerCapture={stopHold}
        onClick={(e) => {
          if (e.detail > 0 && suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          if (dialog.current?.open) return;
          reset();

          dialog.current?.showModal();
        }}
      >
        <CircleDot size={20} aria-hidden="true" /> Quick
      </button>
      <dialog ref={dialog} className={styles.sheet} aria-label="Topic wheel" onClose={reset}>
        <div className={styles.header}>
          <strong>{shortcuts ? 'Contact & notes' : 'Pick problems'}</strong>
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
        </div>
        <div className={styles.ring} data-expanded={options.length > 4}>
          {shortcuts &&
            (
              [
                ['name', 'Name'],
                ['linkedin', 'LinkedIn'],
                ['email', 'Email'],
                ['quick-note', 'Meeting note'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={styles.choice}
                onClick={(e) => openField(e, id)}
              >
                {label}
              </button>
            ))}
          {page.map((topic, i) => (
            <button
              type="button"
              key={topic}
              data-wheel-index={i}
              className={styles.choice}
              data-hover={hover === i}
              aria-pressed={draft.includes(topic)}
              disabled={!draft.includes(topic) && draft.length >= MAX_TICKED_PROBLEMS}
              onClick={() => choose(topic)}
            >
              <bdi>{topic}</bdi>
            </button>
          ))}
          <button
            type="button"
            className={styles.hub}
            aria-label="Cycle wheel"
            disabled={pages === 1 && shortcuts}
            onClick={(e) => {
              if (pages > 1 && (!e.detail || !dragged.current)) advance(1);
            }}
            onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0) return;
              dragged.current = false;
              e.currentTarget.setPointerCapture(e.pointerId);
              origin.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
            }}
            onPointerMove={(e) => {
              const o = origin.current;
              if (o?.id === e.pointerId && Math.hypot(e.clientX - o.x, e.clientY - o.y) > 12)
                dragged.current = true;
              if (o?.id === e.pointerId)
                setHover(direction(e.clientX - o.x, e.clientY - o.y, page.length));
            }}
            onPointerUp={(e) => {
              const o = origin.current;
              if (o?.id === e.pointerId) {
                if (Math.hypot(e.clientX - o.x, e.clientY - o.y) > 12) dragged.current = true;
                choose(page[direction(e.clientX - o.x, e.clientY - o.y, page.length)]);
                origin.current = null;
                setHover(-1);
              }
            }}
            onLostPointerCapture={() => {
              origin.current = null;
              setHover(-1);
            }}
          >
            {pages === 1
              ? 'Drag'
              : offset + PAGE_SIZE < options.length
                ? 'More'
                : !shortcuts && onJump
                  ? 'Fields'
                  : 'Topics'}
          </button>
        </div>
        {pages > 1 && (
          <div className={styles.header}>
            <button
              type="button"

              onClick={() => advance(-1)}
            >
              Previous
            </button>
            <span aria-live="polite">
              {offset / PAGE_SIZE + 1} / {pages}
            </span>
            <button
              type="button"

              onClick={() => advance(1)}
            >
              Next
            </button>
          </div>
        )}
        <p className={styles.summary} role="status">
          {shortcuts && history.length > 0 && 'Opening a field applies your picks. '}
          {draft.length >= MAX_TICKED_PROBLEMS
            ? 'Limit reached. Tap a selection to remove it. '
            : ''}
          {draft.join(' · ') || 'Choose up to ' + MAX_TICKED_PROBLEMS}
        </p>
        <div className={styles.header}>
          <button
            type="button"
            disabled={!history.length}
            onClick={() => setHistory(history.slice(0, -1))}
          >
            Undo
          </button>
          <button className={styles.apply} type="button" onClick={apply}>
            Apply topics
          </button>
        </div>{' '}
      </dialog>
    </>
  );
}

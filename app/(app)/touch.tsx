'use client';

import { useEffect } from 'react';

const HANDLE = 56;
const DISMISS = 90;

/** Drag a sheet down by its handle or title to close it; the content below keeps scrolling. */
export function Touch() {
  useEffect(() => {
    let sheet: HTMLDialogElement | null = null;
    let from = 0;
    let moved = 0;
    const start = (event: TouchEvent) => {
      sheet = null;
      const target = event.target;
      if (!(target instanceof Element) || event.touches.length !== 1) return;
      if (target.closest('button, a, input, select, textarea, label, summary')) return;
      const dialog = target.closest('dialog');
      if (!dialog?.open || dialog.scrollTop > 0) return;
      const y = event.touches[0]!.clientY;
      if (y - dialog.getBoundingClientRect().top > HANDLE && !target.closest('h2, h3')) return;
      sheet = dialog;
      from = y;
      moved = 0;
    };
    const move = (event: TouchEvent) => {
      if (!sheet) return;
      moved = Math.max(0, event.touches[0]!.clientY - from);
      sheet.style.transition = 'none';
      sheet.style.translate = `0 ${moved}px`;
      if (moved) event.preventDefault();
    };
    const end = (event: TouchEvent) => {
      const dialog = sheet;
      sheet = null;
      if (!dialog) return;
      dialog.style.transition = '';
      dialog.style.translate = '';
      if (event.type === 'touchend' && moved > DISMISS) dismiss(dialog);
    };
    document.addEventListener('touchstart', start, { passive: true });
    document.addEventListener('touchmove', move, { passive: false });
    document.addEventListener('touchend', end);
    document.addEventListener('touchcancel', end);
    return () => {
      document.removeEventListener('touchstart', start);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', end);
      document.removeEventListener('touchcancel', end);
    };
  }, []);
  return null;
}

/** The same path as Escape, so a sheet that refuses to close while saving still refuses. */
function dismiss(dialog: HTMLDialogElement) {
  if (typeof dialog.requestClose === 'function') dialog.requestClose();
  else if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
}

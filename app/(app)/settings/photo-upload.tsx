'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import styles from '../signal.module.css';
import { apiSend, apiUpload } from '@/lib/http/client';

const OUTPUT_PX = 720;

/** Crop to the centre square, shrink, and re-encode as JPEG. Also drops EXIF. */
async function toSquareJpeg(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = 'async';
    image.src = url;
    await image.decode();

    const side = Math.min(image.naturalWidth, image.naturalHeight);
    const size = Math.min(side, OUTPUT_PX);
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot process photos.');

    const sx = (image.naturalWidth - side) / 2;
    const sy = (image.naturalHeight - side) / 2;
    context.drawImage(image, sx, sy, side, side, 0, 0, size, size);

    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Could not process the photo.'))),
        'image/jpeg',
        0.88,
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * The rep's own photo: take one or choose one on the phone. It is cropped square
 * in the browser and uploaded; no URL to paste.
 */
export function PhotoUpload({ name, photoUrl }: { name: string; photoUrl: string | null }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]!.toUpperCase())
      .join('') || '·';

  async function onChoose(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setBusy(true);
    setError(null);
    try {
      const blob = await toSquareJpeg(file);
      try {
        await apiUpload('/api/profile/photo', blob);
      } catch (uploadError) {
        throw new Error(
          uploadError instanceof Error && uploadError.message === 'save_your_name_first'
            ? 'Save your name first, then add a photo.'
            : 'Could not upload that photo. Try another.',
        );
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not upload that photo.');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await apiSend('/api/profile/photo', 'DELETE');
      router.refresh();
    } catch {
      setError('Could not remove the photo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div id="public-photo" tabIndex={-1} className={styles.profilePhoto}>
      {photoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- The stored crop is already small.
        <img src={photoUrl} alt="" width={56} height={56} />
      ) : (
        <span aria-hidden="true" className={styles.photoInitials}>
          {initials}
        </span>
      )}
      <span>
        Your photo<small>On pages your cards open.</small>
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => input.current?.click()}
        className={styles.roundPill}
      >
        {busy ? 'Working…' : photoUrl ? 'Change' : 'Add photo'}
      </button>
      {photoUrl ? (
        <details className={styles.settingsHelp}>
          <summary>More</summary>
          <button
            type="button"
            disabled={busy}
            className={styles.roundPill}
            onClick={() => void remove()}
          >
            Remove photo
          </button>
        </details>
      ) : null}
      {error ? (
        <p className="text-crit text-[13px]" role="alert">
          {error}
        </p>
      ) : null}

      <input
        ref={input}
        type="file"
        accept="image/*"
        className="sr-only"
        tabIndex={-1}
        onChange={onChoose}
      />
    </div>
  );
}

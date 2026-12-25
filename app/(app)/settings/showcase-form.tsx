'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowDown,
  ArrowUp,
  FileText,
  Image as ImageIcon,
  Link2,
  Play,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';
import { ApiError, apiSend, apiUpload } from '@/lib/http/client';
import { MAX_ITEMS, MAX_PDF_BYTES } from '@/lib/profile/showcase';
import type { ShowcaseItem, ShowcaseQuote } from '@/lib/db/showcase';

const KIND_LABEL: Record<ShowcaseItem['kind'], string> = {
  video: 'Video',
  photo: 'Photo',
  document: 'PDF',
  link: 'Link',
};

const KIND_ICON = { video: Play, photo: ImageIcon, document: FileText, link: Link2 } as const;

const MESSAGES: Record<string, string> = {
  showcase_full: `You can show up to ${MAX_ITEMS} things. Remove one first.`,
  invalid_url: 'Paste a full web address, starting with https://',
  too_large: 'That file is too big. Photos up to 4 MB, PDFs up to 4 MB.',
  unsupported_file: 'Use a JPEG, PNG or WebP photo, or a PDF.',
  title_required: 'Give the PDF a title.',
  invalid_request: 'Check the fields and try again.',
};

export function showcaseMessage(caught: unknown): string {
  if (caught instanceof ApiError && MESSAGES[caught.message]) return MESSAGES[caught.message]!;
  return 'Could not save that. Try again.';
}

/** Shrink a photo to at most 1600px on its long side and re-encode as JPEG (drops EXIF/GPS). */
async function shrinkPhoto(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = 'async';
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot process photos.');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Could not process the photo.'))),
        'image/jpeg',
        0.85,
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

const buttonClass =
  'border-line bg-surface text-ink [@media(hover:hover)_and_(pointer:fine)]:hover:border-ink-3 inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm font-medium disabled:opacity-60';

export function ShowcaseForm({
  items,
  quote,
}: {
  items: ShowcaseItem[];
  quote: ShowcaseQuote | null;
}) {
  const router = useRouter();
  const photoInput = useRef<HTMLInputElement>(null);
  const pdfInput = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<'video' | 'link' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const full = items.length >= MAX_ITEMS;

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      router.refresh();
    } catch (caught) {
      setError(
        caught instanceof Error && !(caught instanceof ApiError)
          ? caught.message
          : showcaseMessage(caught),
      );
    } finally {
      setBusy(false);
    }
  }

  function addLink(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const kind = adding;
    void run(async () => {
      await apiSend('/api/profile/showcase/link', 'POST', {
        kind,
        title: String(data.get('title') ?? ''),
        url: String(data.get('url') ?? ''),
        takeaway: String(data.get('takeaway') ?? ''),
      });
      form.reset();
      setAdding(null);
    });
  }

  function onPhotos(event: React.ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])].slice(0, MAX_ITEMS - items.length);
    event.target.value = '';
    if (files.length === 0) return;
    void run(async () => {
      for (const file of files) {
        const blob = await shrinkPhoto(file);
        await apiUpload('/api/profile/showcase/upload', blob);
      }
    });
  }

  function onPdf(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_PDF_BYTES) {
      setError(MESSAGES.too_large!);
      return;
    }
    const title = file.name.replace(/\.pdf$/i, '').slice(0, 120) || 'Case study';
    void run(async () => {
      await apiUpload(
        `/api/profile/showcase/upload?title=${encodeURIComponent(title)}`,
        new Blob([file], { type: 'application/pdf' }),
      );
    });
  }

  return (
    <section
      id="showcase"
      tabIndex={-1}
      className="border-line bg-surface shadow-card scroll-mt-24 rounded-xl border p-4"
      aria-labelledby="showcase-heading"
    >
      <h2 id="showcase-heading" className="font-display text-ink font-semibold tracking-tight">
        Showcase
      </h2>
      <p className="text-ink-2 mt-1 text-[13px] leading-snug">
        Optional. Add a video, photos, a case study or a link. If you add nothing, this section
        stays hidden on your page.
      </p>

      <ul className="mt-4 flex flex-col gap-3">
        {items.map((item, index) => (
          <ShowcaseRow
            key={item.id}
            item={item}
            first={index === 0}
            last={index === items.length - 1}
            busy={busy}
            run={run}
          />
        ))}
      </ul>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonClass}
          disabled={busy || full}
          onClick={() => setAdding(adding === 'video' ? null : 'video')}
        >
          <Play className="h-4 w-4" aria-hidden="true" /> Add video link
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={busy || full}
          onClick={() => photoInput.current?.click()}
        >
          <ImageIcon className="h-4 w-4" aria-hidden="true" /> Add photos
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={busy || full}
          onClick={() => pdfInput.current?.click()}
        >
          <FileText className="h-4 w-4" aria-hidden="true" /> Add PDF
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={busy || full}
          onClick={() => setAdding(adding === 'link' ? null : 'link')}
        >
          <Link2 className="h-4 w-4" aria-hidden="true" /> Add link
        </button>
      </div>
      {full ? <p className="text-ink-3 mt-2 text-[13px]">{MESSAGES.showcase_full}</p> : null}

      {adding ? (
        <form
          key={adding}
          onSubmit={addLink}
          className="border-line-soft mt-4 flex flex-col gap-3 border-t pt-4"
        >
          <Field
            label={adding === 'video' ? 'Video link' : 'Link'}
            htmlFor="showcase-url"
            hint={
              adding === 'video'
                ? 'YouTube, Vimeo, Loom or a video file. Opens in a new tab.'
                : 'Opens in a new tab.'
            }
          >
            <Input
              id="showcase-url"
              name="url"
              type="url"
              inputMode="url"
              required
              maxLength={2048}
              placeholder="https://"
            />
          </Field>
          <Field label="Title" htmlFor="showcase-title">
            <Input id="showcase-title" name="title" required maxLength={120} />
          </Field>
          <Field
            label="Result in one line (optional)"
            htmlFor="showcase-takeaway"
            hint="Shown above it, so a prospect sees the point before opening."
          >
            <Input
              id="showcase-takeaway"
              name="takeaway"
              maxLength={160}
              placeholder="Cut idle time by 30% in six weeks"
            />
          </Field>
          <Button type="submit" disabled={busy} className="self-start">
            {busy ? 'Saving…' : 'Add'}
          </Button>
        </form>
      ) : null}

      {error ? (
        <p className="text-crit mt-3 text-[13px] font-medium" role="alert">
          {error}
        </p>
      ) : null}

      <input
        ref={photoInput}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        tabIndex={-1}
        onChange={onPhotos}
      />
      <input
        ref={pdfInput}
        type="file"
        accept="application/pdf"
        className="sr-only"
        tabIndex={-1}
        onChange={onPdf}
      />

      <QuoteForm quote={quote} />
    </section>
  );
}

function ShowcaseRow({
  item,
  first,
  last,
  busy,
  run,
}: {
  item: ShowcaseItem;
  first: boolean;
  last: boolean;
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
}) {
  const [title, setTitle] = useState(item.title ?? '');
  const [takeaway, setTakeaway] = useState(item.takeaway ?? '');
  const dirty = title !== (item.title ?? '') || takeaway !== (item.takeaway ?? '');
  const Icon = KIND_ICON[item.kind];
  const base = `/api/profile/showcase/${item.id}`;

  return (
    <li className="border-line-soft rounded-lg border p-3">
      <div className="flex items-center gap-2">
        {item.kind === 'photo' ? (
          // A plain <img>: a file we stored, shown small.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.url}
            alt=""
            width={44}
            height={44}
            className="h-11 w-11 shrink-0 rounded-md object-cover"
          />
        ) : (
          <span
            aria-hidden="true"
            className="bg-surface-2 text-ink-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-md"
          >
            <Icon className="h-4 w-4" />
          </span>
        )}
        <p className="text-ink-3 min-w-0 flex-1 text-[13px]">{KIND_LABEL[item.kind]}</p>
        <button
          type="button"
          aria-label="Move up"
          disabled={busy || first}
          onClick={() => void run(() => apiSend(base, 'PATCH', { move: 'up' }))}
          className="flex h-11 w-11 items-center justify-center disabled:opacity-30"
        >
          <ArrowUp className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="Move down"
          disabled={busy || last}
          onClick={() => void run(() => apiSend(base, 'PATCH', { move: 'down' }))}
          className="flex h-11 w-11 items-center justify-center disabled:opacity-30"
        >
          <ArrowDown className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={`Remove ${item.title ?? 'photo'}`}
          disabled={busy}
          onClick={() => void run(() => apiSend(base, 'DELETE'))}
          className="text-crit flex h-11 w-11 items-center justify-center disabled:opacity-30"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="mt-2 flex flex-col gap-2">
        {item.kind !== 'photo' ? (
          <Input
            aria-label="Title"
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
          />
        ) : null}
        <Input
          aria-label="Result in one line (optional)"
          placeholder="Result in one line (optional)"
          value={takeaway}
          maxLength={160}
          onChange={(e) => setTakeaway(e.target.value)}
        />
        {dirty ? (
          <Button
            type="button"
            disabled={busy || (item.kind !== 'photo' && title.trim() === '')}
            className="self-start"
            onClick={() =>
              void run(() =>
                apiSend(base, 'PATCH', {
                  ...(item.kind !== 'photo' ? { title } : {}),
                  takeaway,
                }),
              )
            }
          >
            Save
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function QuoteForm({ quote }: { quote: ShowcaseQuote | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await apiSend('/api/profile/showcase/quote', 'PUT', {
        quote: String(data.get('quote') ?? ''),
        name: String(data.get('name') ?? ''),
        role: String(data.get('role') ?? ''),
        company: String(data.get('company') ?? ''),
      });
      setNote('Saved.');
      router.refresh();
    } catch (caught) {
      setError(showcaseMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await apiSend('/api/profile/showcase/quote', 'DELETE');
      router.refresh();
    } catch (caught) {
      setError(showcaseMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      key={quote?.quote ?? 'none'}
      onSubmit={save}
      className="border-line-soft mt-6 flex flex-col gap-3 border-t pt-4"
    >
      <h3 className="text-ink text-[15px] font-semibold">Customer quote</h3>
      <p className="text-ink-2 -mt-1 text-[13px] leading-snug">
        Only use a real quote you have permission to share.
      </p>
      <Field label="Quote" htmlFor="quote-text">
        <textarea
          id="quote-text"
          name="quote"
          required
          maxLength={400}
          rows={3}
          defaultValue={quote?.quote ?? ''}
          className="border-line bg-surface text-ink focus:border-accent focus:ring-accent/20 [field-sizing:content] min-h-24 w-full resize-none rounded-lg border px-3 py-2.5 text-base focus:ring-2 focus:outline-none"
        />
      </Field>
      <Field label="Name" htmlFor="quote-name">
        <Input id="quote-name" name="name" maxLength={80} defaultValue={quote?.name ?? ''} />
      </Field>
      <Field label="Role" htmlFor="quote-role">
        <Input id="quote-role" name="role" maxLength={80} defaultValue={quote?.role ?? ''} />
      </Field>
      <Field label="Company" htmlFor="quote-company">
        <Input
          id="quote-company"
          name="company"
          maxLength={80}
          defaultValue={quote?.company ?? ''}
        />
      </Field>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save quote'}
        </Button>
        {quote ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void remove()}
            className="text-ink-3 min-h-11 text-[13px] underline underline-offset-2"
          >
            Remove quote
          </button>
        ) : null}
        {note ? <span className="text-ink-3 text-[13px]">{note}</span> : null}
      </div>
      {error ? (
        <p className="text-crit text-[13px] font-medium" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

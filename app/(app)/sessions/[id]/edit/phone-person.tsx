'use client';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { hasContact, leadSaveError } from '@/lib/capture/lead-validation';
import { sameValue } from '@/lib/capture/reconcile';
import { leadLabel } from '@/lib/domain/lead-label';
import { linkedinProfileHref } from '@/lib/domain/linkedin';
import {
  createPerson,
  draftStatus,
  readSavedDetails,
  saveCapture,
  storageMessage,
  type CurrentEdit,
  type startPerson,
} from '@/lib/capture/phone-save';
import { offlineStore, type Draft, type DraftFields, type KeptPhoto } from '@/lib/offline/store';
import { captureTopics } from '@/lib/capture/phone-owner';
import { MAX_TICKED_PROBLEMS, CHIPS_SHOWN_IN_CAPTURE } from '@/lib/capture/chips';
import { phonePhoto } from '@/lib/browser/phone-photo';
import type { QrResult } from '@/lib/capture/qr';
import { CameraView } from './camera';
import { useRun } from './run';
import { contactChange } from './session-layout';
import { captureDuplicate, type CaptureDuplicate } from '@/lib/capture/duplicate';
import { apiSend, ApiError } from '@/lib/http/client';
import { ShareEmail } from './share-email';
import { JoinCapture } from './join-capture';
import { SaveLabel } from './save-label';
import s from './session.module.css';

export function PhonePerson({
  person,
  draft,
  synced,
}: {
  person: ReturnType<typeof startPerson>;
  draft?: Draft;
  synced?: Draft;
}) {
  const run = useRun()!;
  const enable = run.enable;
  useEffect(() => enable(true), [enable]);
  const [fields, set] = useState<DraftFields>({
    prospect_name: '',
    prospect_company: '',
    prospect_phone: '',
    prospect_email: '',
    linkedin_url: '',
    prospect_website: '',
    niche: '',
    problems: [],
    custom_problems: '',
    memorable_info: '',
    ...draft?.fields,
    ...synced?.fields,
  });
  const [handoff, setHandoff] = useState(false);
  const [duplicate, setDuplicate] = useState<CaptureDuplicate | null>(draft?.duplicate ?? null);
  const draftVersion = useRef(draft ?? synced);
  const serverRevision = useRef((draft ?? synced)?.serverRevision ?? 0);
  const [conflict, setConflict] = useState<CurrentEdit | null>(null);
  const [savedLinkedin, setSavedLinkedin] = useState((draft ?? synced)?.fields.linkedin_url);
  const [savingLinkedin, setSavingLinkedin] = useState(false);
  const savePending = useRef(false);
  const readingPhoto = useRef(false);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [photos, keep] = useState<KeptPhoto[]>(draft?.photos ?? []);
  const [chips] = useState(() => captureTopics(person.owner, person.eventId));
  const extraTopics = (fields.problems ?? []).filter((topic) => !chips.includes(topic));
  const visibleTopics = [
    ...chips.slice(0, Math.max(0, CHIPS_SHOWN_IN_CAPTURE - extraTopics.length)),
    ...extraTopics,
  ];
  const [ownTopic, showOwnTopic] = useState(Boolean(draft?.fields.custom_problems));
  const [topics, step] = useState(false),
    [prompt, ask] = useState(false),
    [busy, wait] = useState(false),
    [error, show] = useState('');
  const [moved, setMoved] = useState(false);
  if (topics && !moved) setMoved(true);
  const cameraPhoto = useRef<Blob | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const changed = () => setOnline(navigator.onLine);
    window.addEventListener('online', changed);
    window.addEventListener('offline', changed);
    return () => {
      window.removeEventListener('online', changed);
      window.removeEventListener('offline', changed);
    };
  }, []);
  const gallery = useRef<HTMLInputElement>(null);
  const name = fields.prospect_name ?? '',
    company = fields.prospect_company ?? '',
    phone = fields.prospect_phone ?? '',
    email = fields.prospect_email ?? '',
    linkedin = fields.linkedin_url ?? '';
  const reachable = hasContact({ phone, email, linkedin });
  const linkedinOnly =
    !!linkedinProfileHref(linkedin) && !hasContact({ phone, email, linkedin: '' });
  const local = draftVersion.current;
  const blocked =
    local?.lastError === 'sign_in' ||
    (local?.state === 'needs_attention' && local.lastError !== 'photos_kept');
  const savedProfile = (value: string) =>
    !duplicate &&
    !conflict &&
    !blocked &&
    !!savedLinkedin &&
    sameValue('linkedin', value, savedLinkedin);
  const linkedinSaved = savedProfile(linkedin);
  if (reachable && !linkedinOnly && prompt) ask(false);
  function code(qr: QrResult) {
    if (!mounted.current || savePending.current || run.busy) return false;
    const existing = linkedin.trim() || savedLinkedin;
    const incoming = qr.kind === 'linkedin' ? qr.url : qr.kind === 'vcard' ? qr.linkedin : null;
    if (existing && incoming && !sameValue('linkedin', existing, incoming)) {
      show('A different LinkedIn profile is already here. Edit the link to replace it.');
      return false;
    }
    if (qr.kind === 'linkedin') {
      const profile = existing || qr.url;
      show('');
      set((f) => ({ ...f, linkedin_url: profile }));
      step(true);
      if (!savedProfile(profile) && !duplicate) void save(true, undefined, undefined, profile);
    }
    if (qr.kind === 'vcard') {
      show('');
      step(true);
      const c = qr.card;
      set((f) => ({
        ...f,
        prospect_name: f.prospect_name || c.name,
        prospect_company: f.prospect_company || c.company,
        prospect_phone: f.prospect_phone || c.phone,
        prospect_email: f.prospect_email || c.email,
        prospect_website: f.prospect_website || c.website,
        linkedin_url: f.linkedin_url || qr.linkedin,
      }));
    }
    return true;
  }
  async function photo(file: File, camera = false) {
    if (readingPhoto.current || savePending.current) return;
    readingPhoto.current = true;
    wait(true);
    try {
      const { blob, qr } = await phonePhoto(file);
      if (code(qr) && qr.kind !== 'linkedin') {
        if (camera) cameraPhoto.current = blob;
        keep((list) => [...list, { purpose: 'business_card', blob }]);
      }
    } finally {
      readingPhoto.current = false;
      if (mounted.current) wait(false);
    }
  }
  async function save(
    allow = false,
    joinId?: string,
    ownEmail?: string,
    scannedLink?: string,
    resolveConflict = false,
  ) {
    if (
      savePending.current ||
      (!scannedLink && busy) ||
      run.busy ||
      (ownEmail && duplicate) ||
      (conflict && !resolveConflict)
    )
      return;
    const contactEmail = ownEmail ?? email;
    const profile = scannedLink ?? linkedin;
    const invalid = leadSaveError({
      name,
      company,
      phone,
      email: contactEmail,
      linkedin: profile,
      website: fields.prospect_website ?? '',
      note: fields.memorable_info ?? '',
      topic: fields.custom_problems ?? '',
      problems: fields.problems ?? [],
    });
    if (invalid && (!photos.length || phone.trim())) return show(invalid);
    show('');
    if (!allow && !reachable) return ask(true);
    ask(false);
    savePending.current = true;
    if (scannedLink) setSavingLinkedin(true);
    else wait(true);
    try {
      const current = draftVersion.current;
      const expected =
        resolveConflict && conflict
          ? conflict.details_revision
          : (current?.serverRevision ?? serverRevision.current);
      const payload = {
        ...fields,
        linkedin_url: profile,
        prospect_email: contactEmail,
        ...(!scannedLink && contactEmail ? { capture_email_reviewed: true as const } : {}),
        ...(ownEmail ? { capture_email_shared: true as const } : {}),
        capture_run: true as const,
        join_capture: joinId,
      };
      const input = { ...person, fields: payload, photos, revision: current?.revision };
      // Store a QR immediately on the phone. Sync and the next tap edit the same draft ID.
      const canWrite =
        !scannedLink &&
        !current &&
        !person.eventId &&
        !photos.length &&
        navigator.onLine &&
        (expected > 0 || joinId || (await createPerson(person)));
      const stored = await saveCapture(
        input,
        expected,
        canWrite
          ? (id, offline, options) =>
              apiSend('/api/sessions/' + id, 'PATCH', { ...payload, offline }, options)
          : null,
        offlineStore,
        resolveConflict && !!current,
      );
      if (stored) draftVersion.current = stored;
      else serverRevision.current = expected + 1;
      if (stored?.lastError === 'lead_changed') {
        setConflict(await readSavedDetails(person.owner, stored.joinedTo ?? person.id));
        return;
      }
      if (resolveConflict) setConflict(null);
      if (stored?.state === 'needs_attention' && stored.lastError !== 'photos_kept') {
        show(draftStatus(stored));
        return;
      }
      if (scannedLink) {
        // Undo can temporarily hide this form. The result still belongs to its own lead.
        setSavedLinkedin(scannedLink);
        return;
      }
      if (!mounted.current) return;
      setHandoff(false);
      run.complete(
        person.id,
        leadLabel(payload),
        stored,
        hasContact({ phone, email: contactEmail, linkedin }),
        stored ? undefined : joinId,
      );
    } catch (e) {
      if (!mounted.current && !scannedLink) return;
      if (e instanceof ApiError && e.status === 409 && e.code === 'lead_changed') {
        const current = (e.data as { current?: CurrentEdit } | undefined)?.current;
        if (current) {
          setConflict(current);
          return;
        }
      }
      const match =
        e instanceof ApiError && e.code === 'duplicate_lead' ? captureDuplicate(e.data) : null;
      if (match) {
        setDuplicate(match);
        if (ownEmail) {
          setHandoff(false);
          set((f) => ({ ...f, prospect_email: ownEmail, capture_email_shared: true }));
        }
        try {
          draftVersion.current = await offlineStore.putDraft(
            {
              ...person,
              fields: {
                ...fields,
                prospect_email: contactEmail,
                ...(contactEmail ? { capture_email_reviewed: true } : {}),
                ...(ownEmail ? { capture_email_shared: true } : {}),
                capture_run: true,
              },
              photos,
              revision: draftVersion.current?.revision,
            },
            { expected: 0, duplicate: match },
          );
        } catch {
          show('Could not keep a copy on this phone.');
        }
      } else {
        if (e instanceof ApiError && e.code === 'capture_match_changed') setDuplicate(null);
        show((e as Error).message);
      }
    } finally {
      savePending.current = false;
      if (scannedLink) setSavingLinkedin(false);
      else if (mounted.current) wait(false);
    }
  }
  async function acceptSaved(current: CurrentEdit) {
    if (savePending.current) return;
    savePending.current = true;
    wait(true);
    const { details_revision, ...fields } = current;
    try {
      const local = draftVersion.current;
      if (local) {
        draftVersion.current = await offlineStore.acceptSaved(
          person.owner,
          person.id,
          local.revision,
          details_revision,
          fields,
        );
        keep(draftVersion.current?.photos ?? []);
        if (local.joinedTo) {
          run.complete(person.id, leadLabel(fields), draftVersion.current, true, local.joinedTo);
          return;
        }
      }
      serverRevision.current = details_revision;
      set(fields);
      setSavedLinkedin(fields.linkedin_url);
      show('');
      setConflict(null);
    } catch (error) {
      show(storageMessage(error));
    } finally {
      savePending.current = false;
      wait(false);
    }
  }
  function change(
    key: Exclude<
      keyof DraftFields,
      | 'problems'
      | 'finder_card'
      | 'finder_profile'
      | 'scan_receipt'
      | 'capture_run'
      | 'capture_email_shared'
      | 'capture_email_reviewed'
      | 'join_capture'
    >,
    value: string,
  ) {
    set((f) => ({
      ...f,
      [key]: value,
      ...(key === 'prospect_email' ? { capture_email_shared: undefined } : {}),
      ...(['prospect_name', 'prospect_website', 'prospect_company', 'linkedin_url'].includes(key)
        ? { scan_receipt: undefined }
        : {}),
    }));
  }
  function input(
    key: Exclude<
      keyof DraftFields,
      | 'problems'
      | 'finder_card'
      | 'finder_profile'
      | 'scan_receipt'
      | 'capture_run'
      | 'capture_email_shared'
      | 'capture_email_reviewed'
      | 'join_capture'
    >,
    label: string,
  ) {
    return (
      <input
        placeholder={label}
        aria-label={label}
        value={fields[key] ?? ''}
        onChange={(e) => change(key, e.target.value)}
      />
    );
  }
  return (
    <div className={s.root}>
      {handoff && !duplicate && (
        <ShareEmail
          initial={email}
          busy={busy}
          error={error}
          onBack={() => {
            setHandoff(false);
            show('');
          }}
          onShare={(address) => void save(true, undefined, address)}
        />
      )}
      <div className={s.capture} inert={busy || run.busy} data-moved={moved || undefined}>
        <header className={s.top}>
          {run.count > 0 ? (
            <button className={s.back} onClick={run.showSummary}>
              Finish · {run.count}
            </button>
          ) : run.closePhone ? (
            <button className={s.back} aria-label="Back to Today" onClick={run.closePhone}>
              <ChevronLeft size={20} aria-hidden="true" /> Today
            </button>
          ) : (
            <a className={s.back} aria-label="Back to Today" href="/dashboard" onClick={run.finish}>
              <ChevronLeft size={20} aria-hidden="true" /> Today
            </a>
          )}
        </header>
        <nav className={s.steps}>
          {['Who', 'Topics'].map((label, i) => (
            <button
              key={label}
              aria-current={!!i === topics ? 'step' : undefined}
              onClick={() => step(!!i)}
            >
              {label}
            </button>
          ))}
        </nav>
        {topics && linkedinSaved && <p role="status">LinkedIn saved</p>}
        <div className={s.body} hidden={topics}>
          <h1>
            <i>01</i>Who?
          </h1>
          <CameraView
            id={person.id}
            small={!!(name || phone || email || company)}
            active={!topics && !busy && !run.busy && !savingLinkedin && !prompt && !handoff}
            paid={false}
            reading={busy}
            onPhoto={(file) => {
              void photo(file, true);
            }}
            onCode={(qr) => {
              if (qr.kind === 'link') {
                show(
                  'Short links cannot be checked here. Tap Retake to scan a LinkedIn profile QR or type the full profile link.',
                );
                return;
              }
              if (!readingPhoto.current) code(qr);
            }}
            onRetake={() => {
              show('');
              const old = cameraPhoto.current;
              cameraPhoto.current = null;
              keep((list) => list.filter((p) => p.blob !== old));
            }}
          />
          <input
            type="file"
            accept="image/*"
            hidden
            ref={gallery}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void photo(file);
            }}
          />
          <div className={s.row}>
            <button className={s.pill} onClick={() => gallery.current?.click()}>
              Photos{photos.length ? ' · ' + photos.length : ''}
            </button>
            <button
              className={s.pill}
              onClick={() => document.getElementById('phone-name')?.focus()}
            >
              Type it
            </button>
          </div>
          <input
            id="phone-name"
            placeholder="Name"
            aria-label="Name"
            value={name}
            onChange={(e) => change('prospect_name', e.target.value)}
          />
          <div className={s.row}>
            {input('prospect_company', 'Company')}
            <input
              placeholder="Phone or email"
              aria-label="Phone or email"
              value={phone || email}
              onChange={(e) => {
                const value = e.target.value;
                set((f) => {
                  const next = contactChange(value, f.prospect_email ?? '', f.prospect_phone ?? '');
                  return {
                    ...f,
                    prospect_email: next.email,
                    prospect_phone: next.phone,
                    capture_email_shared:
                      next.email === f.prospect_email ? f.capture_email_shared : undefined,
                  };
                });
              }}
            />
          </div>
          <button
            className={s.pill}
            disabled={!!duplicate}
            onClick={() => {
              show('');
              setHandoff(true);
            }}
          >
            Let them enter email
          </button>
          {input('linkedin_url', 'LinkedIn link')}
          <details className={s.panel}>
            <summary>More</summary>
            {input('prospect_phone', 'Phone')}
            {input('prospect_email', 'Email')}
            {input('prospect_website', 'Website')}
          </details>
        </div>
        <div className={s.body} hidden={!topics}>
          <h1>
            <i>02</i>What did you talk about?
          </h1>
          <div className={s.suggestions}>
            {visibleTopics.map((topic) => {
              const picked = fields.problems?.includes(topic) ?? false;
              return (
                <button
                  key={topic}
                  aria-pressed={picked}
                  disabled={!picked && (fields.problems?.length ?? 0) >= MAX_TICKED_PROBLEMS}
                  onClick={() =>
                    set((f) => ({
                      ...f,
                      problems: picked
                        ? f.problems?.filter((x) => x !== topic)
                        : [...(f.problems ?? []), topic],
                    }))
                  }
                >
                  {topic}
                </button>
              );
            })}
            <button aria-expanded={ownTopic} onClick={() => showOwnTopic(!ownTopic)}>
              Your own
            </button>
          </div>
          {ownTopic && (
            <textarea
              aria-label="Topics"
              placeholder="What came up?"
              maxLength={1000}
              value={fields.custom_problems ?? ''}
              onChange={(e) => change('custom_problems', e.target.value)}
            />
          )}
          <textarea
            aria-label="Private note"
            placeholder="Private note"
            maxLength={500}
            value={fields.memorable_info ?? ''}
            onChange={(e) => change('memorable_info', e.target.value)}
          />
          {linkedinOnly && !prompt && (
            <button className={s.link} onClick={() => ask(true)}>
              Add contact
            </button>
          )}
        </div>
        <footer className={s.footer}>
          {email && (
            <p className="min-w-0 break-all">
              <bdi>{email}</bdi>
            </p>
          )}
          {prompt ? (
            <>
              <strong>How can you reach them?</strong>
              <div className={s.row}>
                <button
                  className={s.pill}
                  onClick={() => {
                    ask(false);
                    step(false);
                  }}
                >
                  Add contact
                </button>
                <button
                  className={s.primary}
                  disabled={savingLinkedin}
                  onClick={() => void save(true)}
                >
                  Save anyway
                </button>
              </div>
            </>
          ) : (
            <>
              {error || run.error ? (
                <p role="alert">{error || run.error}</p>
              ) : run.notice ? (
                <div className={s.notice} role="status">
                  Saved #{run.count} ·{' '}
                  {run.notice.photosKept
                    ? 'Photos still on phone'
                    : run.notice.phone
                      ? 'On this phone'
                      : run.notice.booked
                        ? 'Booked'
                        : 'Sent'}{' '}
                  · <button onClick={run.undo}>Undo</button>
                </div>
              ) : photos.length > 0 ? (
                <small role="status">
                  {online ? "We'll keep the photo." : "No signal. We'll keep the photo."}
                </small>
              ) : !online && linkedin ? (
                <small role="status">No signal. LinkedIn is on this phone.</small>
              ) : null}
              {conflict ? (
                <div className={s.panel}>
                  <p role="alert">
                    {local?.joinedTo
                      ? 'Joined with another lead. Keep your edits or use the saved details?'
                      : 'Changed on another device'}
                  </p>
                  <div className={s.row}>
                    <button
                      className={s.pill}
                      disabled={busy || savingLinkedin}
                      onClick={() => void save(true, undefined, undefined, undefined, true)}
                    >
                      Keep mine
                    </button>
                    <button
                      className={s.pill}
                      disabled={busy || savingLinkedin}
                      onClick={() => void acceptSaved(conflict)}
                    >
                      Use saved
                    </button>
                  </div>
                </div>
              ) : duplicate ? (
                <JoinCapture
                  duplicate={duplicate}
                  busy={busy}
                  onJoin={() => void save(true, duplicate.id)}
                  onBack={() => setDuplicate(null)}
                />
              ) : (
                <div className={s.row}>
                  <button
                    className={s.primary}
                    disabled={savingLinkedin}
                    onClick={() => void save()}
                  >
                    {savingLinkedin ? (
                      'Saving…'
                    ) : linkedinSaved ? (
                      'Next person'
                    ) : run.notice ? (
                      <SaveLabel saved={run.notice.id}>Save</SaveLabel>
                    ) : (
                      'Save'
                    )}
                  </button>
                  {!topics && (
                    <button className={s.next} onClick={() => step(true)}>
                      Next
                      <ChevronRight size={20} aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </footer>
      </div>
    </div>
  );
}

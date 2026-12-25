'use client';

import { KeptPhotos } from './kept-photos';
import {
  readSavedDetails,
  saveCapture,
  storageMessage,
  type CurrentEdit,
} from '@/lib/capture/phone-save';
import { remember } from '@/lib/capture/phone-owner';
import { offlineStore, type KeptPhoto } from '@/lib/offline/store';
import { EditPage } from './edit-page';
import { NeedsSummary } from './needs-summary';
import type { NeedsSummaryView } from '@/lib/rep/needs-summary-view';
import Link from 'next/link';
import { ShareEmail } from './share-email';
import { JoinCapture } from './join-capture';
import { captureDuplicate, type CaptureDuplicate } from '@/lib/capture/duplicate';
import { FoundEmail } from './found-email';
import { SaveLabel } from './save-label';
import { PageSlide } from '../../../page-slide';
import s from './session.module.css';
import { CameraView } from './camera';
import { useRun } from './run';
import { LeadPhoto } from './lead-photo';
import { phoneHref } from '@/lib/landing/contact-links';
import { contactChange, destinationFor, promote } from './session-layout';
import { browserTiming } from '@/lib/telemetry/client';
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { QuickWheel } from './quick-wheel';
import { ScanRecovery } from './scan-recovery';
import { forgetScan } from '@/lib/browser/scan-backup';
import { AudioMemo } from './audio-memo';
import { VoiceRecap } from './voice-recap';
import {
  appendSpeechText,
  RecordBoth,
  SpeechFeedback,
  SpeechMic,
  SpeechRecordingBar,
  speechKeyterms,
  useSpeechRecorder,
} from './speech-recorder';
import { conversation, nextQuestion } from '@/lib/domain/conversation';
import { LinkedInScanDesk } from '@/components/scan-desk';
import { ShowQr } from '@/components/show-qr';
import {
  ChevronDown,
  CreditCard,
  Lock,
  ArrowUpRight,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Plus,
  X,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { startPitchRefresh } from './pitch-refresh';
import { onConfirmedName } from './lead-form-bridge';
import { hasContact, hasSavedLead, leadSaveError } from '@/lib/capture/lead-validation';

import { Field, Input, Textarea } from '@/components/ui/field';
import { COLOUR_HEX, type ColourTag } from '@/lib/domain/colours';
import type { Niche } from '@/lib/db/rep';
import type { Row } from '@/lib/db/types';
import { LookupPicker, type LookupPickerApi } from '@/components/lookup-picker';
import { shrinkToJpeg } from '@/lib/browser/image';
import { CONVERSATION_REQUIRED, hasConversation, publicEventName } from '@/lib/domain/pitch';

import { unusedCard } from '@/lib/domain/unused-card';
import { readQrFromPhoto } from '@/lib/browser/qr-photo';
import { isShortLink } from '@/lib/capture/qr';
import { grandfatherLinks } from '@/lib/schemas/sessions';
import { cleanWebsite, NO_CARD } from '@/lib/capture/card-fields';
import type { NoteFill } from '@/lib/capture/note';
import {
  classifyLink,
  latinNameFor,
  reconcileCard,
  sameValue,
  withJobTitle,
  type CardConflict,
  type ReconciledField,
  type ScanFields,
} from '@/lib/capture/reconcile';
import {
  captureDraftKey,
  draftAction,
  sameDraft,
  serializeCaptureDraft,
  restorableDraft,
  type CaptureDraft,
} from '@/lib/capture/draft';
import {
  CARD_UPLOAD_TIMEOUT_MS,
  isSaved,
  mayWriteFailedDraft,
  mergeNoteProblems,
  resyncForEvent,
  SAVE_TIMEOUT_MS,
  saveFailureMessage,
  saveStatus,
} from '@/lib/capture/form-state';
import {
  chipProblemsForAll,
  FALLBACK_NICHE,
  joinNiches,
  nichesFit,
  keepVisible,
  MAX_TICKED_PROBLEMS,
  noteNiches,
  parseNicheList,
} from '@/lib/capture/chips';
import type { SiteLookup } from '@/lib/lookup/company';
import {
  LINKEDIN_LOOKUP_TIMEOUT_MS,
  profileBadge,
  profileSearchable,
} from '@/lib/lookup/picker-state';
import type { ProfileLookup } from '@/lib/lookup/linkedin';
import { ApiError, apiSend, apiUpload, dailyLimitMessage, NetworkError } from '@/lib/http/client';
import { startRecoverySearch } from '@/lib/rep/recovery';
import { linkedinProfileHref } from '@/lib/domain/linkedin';
import { linkedinAnswerStillWanted } from '@/lib/capture/reconcile';
import type { LinkedInProfile } from '@/lib/lookup/linkedin-profile';
import { printedCode } from '@/lib/cards/issue-batch';
import { leadTitle } from '@/lib/rep/board';
import { ActiveTab } from '../lead-tabs';
import { ConnectCard } from '../connect-card';
import { LeadContactActions } from '../../../lead-contact-actions';
import signal from '../../../signal.module.css';

type SaveDestination = 'dashboard' | 'preview';
type Session = Row<'sessions'>;

const QR_TAP_SAVE = 'LinkedIn on this phone. Tap Save.';
const QR_OFFLINE = 'No signal. LinkedIn is on this phone.';
const QR_SAVED = 'LinkedIn saved';

export function DetailsForm(props: React.ComponentProps<typeof LeadDetailsForm>) {
  return <LeadDetailsForm key={props.session.id} {...props} />;
}

function LeadDetailsForm({
  session,
  niches,
  fallbackProblems,
  eventName,
  cardCode,
  cardActivity,
  events,
  lookupEnabled: canLookUp,
  scanEnabled,
  fastScan = false,
  timingsEnabled,
  aiEnabled,
  speechEnabled = false,
  finderEnabled = false,
  justRegistered,
  reach,
  manualFollowUp,
  lead,
  booking,
  hot = false,
  navigation,
  hubspotCopy,
  hubspotSent,
  hubspotRetry,
  hubspotDetails,
  activity,
  needsSummary,
  requests,
  folds,
  pitch,
  showPitch = true,
  pageOffer,
  live,
  photo,
  canRewrite = false,
  callCount = 0,
  recoverySearch = false,
  hasFollowUp = false,
  initialTab,
  children,
}: {
  session: Session;
  niches: Niche[];
  /** The rep's playbook problems, offered before event topics. */
  fallbackProblems: string[];
  eventName: string | null;
  /** The printed code of the card, the handle for this lead. */
  cardCode: string;
  cardActivity?: string;
  events: { id: string; name: string }[];
  /** True when a search provider is configured, so the "find it" buttons can work. */
  lookupEnabled: boolean;
  /** True when photos without a contact QR can be sent to the card reader. */
  scanEnabled: boolean;
  fastScan?: boolean;
  timingsEnabled?: boolean;
  aiEnabled: boolean;
  speechEnabled?: boolean;
  finderEnabled?: boolean;
  justRegistered: boolean;
  /** The "Reach by" follow-up block; when present it replaces the channel shortcut icons. */
  reach?: React.ReactNode;
  manualFollowUp?: React.ReactNode;
  /** The top of the Follow up tab: where they met, the open ask, the progress bar. */
  lead?: React.ReactNode;
  /** Mark as booked, under the progress bar. */
  booking?: React.ReactNode;
  /** The lead has been viewed and nothing is asked or booked: the board's Hot group. */
  hot?: boolean;
  /** The tab the server chose: ?tab= if given, else Follow up when there is something to follow up. */
  navigation?: React.ReactNode;
  hubspotCopy?: string;
  hubspotSent?: boolean;
  hubspotRetry?: React.ReactNode;
  hubspotDetails?: React.ReactNode;
  activity?: React.ReactNode;
  needsSummary?: NeedsSummaryView | null;
  requests?: React.ReactNode;
  folds?: React.ReactNode;
  pitch?: string | null;
  showPitch?: boolean;
  pageOffer?: Pick<import('@/lib/landing/offer').Offer, 'headline' | 'price'> | null;
  live?: boolean;
  photo?: string | null;
  canRewrite?: boolean;
  callCount?: number;
  initialTab?: 'follow' | 'details';
  recoverySearch?: boolean;
  hasFollowUp?: boolean;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const canContact = session.status === 'active' && session.followup_outcome !== 'dropped';

  const [name, setName] = useState(session.prospect_name ?? '');
  const [company, setCompany] = useState(session.prospect_company ?? '');
  const profilePhoto = useRef<(() => void) | null>(null);
  const run = useRun();
  const savedLead = hasSavedLead(session);
  const missingTopic = !hasConversation(session);
  const [capturing] = useState(!savedLead || !!run?.revisiting);
  const [online, signalChanged] = useState(true);
  const lookupEnabled = canLookUp && online;
  const serverRevision = useRef(session.details_revision ?? 0);
  const [handoff, setHandoff] = useState(false);
  const sharedEmail = useRef<string | null>(null);
  const [scanReceipt, setScanReceipt] = useState<{
    token: string;
    name: string;
    website: string;
  }>();
  const [duplicate, setDuplicate] = useState<CaptureDuplicate | null>(null);
  const saveOperation = useRef<{ key: string; id: string } | null>(null);
  const [conflict, setConflict] = useState<{
    current: CurrentEdit;
    destination?: SaveDestination;
    allowNoContact: boolean;
  } | null>(null);
  const localRevision = useRef<number | undefined>(undefined);
  const latestPhoto = useRef<KeptPhoto | null>(null);
  const [kept, keep] = useState<KeptPhoto[]>([]);
  const [readingPhoto, reading] = useState(false);
  const reader = useRef<((file: File, profile: boolean) => Promise<boolean | undefined>) | null>(
    null,
  );
  const owner = run?.owner;
  useEffect(() => {
    const update = () => signalChanged(navigator.onLine);
    update();
    if (capturing && owner && navigator.onLine) remember(owner);
    window.addEventListener('offline', update);
    window.addEventListener('online', update);
    return () => {
      window.removeEventListener('offline', update);
      window.removeEventListener('online', update);
    };
  }, [owner, capturing]);
  const startsAtTopics = savedLead && missingTopic && initialTab === 'details';
  const [editing, setEditing] = useState(capturing || startsAtTopics);
  const [topics, setTopics] = useState(startsAtTopics);
  const [moved, setMoved] = useState(false);
  if (topics && !moved) setMoved(true);
  const [sheet, setSheet] = useState<'type' | 'link' | 'more' | 'own' | null>(null);
  const advanced = useRef(!!run?.revisiting);
  function advance() {
    if (!capturing || advanced.current || sheet || contactPrompt || run?.busy || saving) return;
    advanced.current = true;
    setTopics(true);
  }
  const [own, setOwn] = useState('');
  const [checking, check] = useState(false);
  const [writing, setWriting] = useState(false);
  const enable = run?.enable;
  useEffect(() => {
    enable?.(editing);
  }, [editing, enable]);
  const tab = editing ? 'details' : 'follow';
  useEffect(() => {
    if (tab !== 'follow') return;
    const refreshVisible = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) router.refresh();
    };
    document.addEventListener('visibilitychange', refreshVisible);
    return () => document.removeEventListener('visibilitychange', refreshVisible);
  }, [router, tab]);
  const refresh = capturing && run ? run.refresh : router.refresh;
  const [extra, setExtra] = useState<string[]>([]);
  const [target, aim] = useState('');
  useEffect(() => {
    function sync() {
      const url = new URL(window.location.href);
      if (!url.pathname.includes('/sessions/') || url.pathname.includes('/' + session.id + '/'))
        aim(destinationFor(url));
    }
    sync();
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, [session.id]);
  useEffect(() => {
    if (!target) return;
    const timer = setTimeout(() => {
      if (
        [
          'follow',
          'page',
          'connect-card',
          'card',
          'more',
          'reach',
          'visits',
          'plan',
          'research',
          'about',
        ].includes(target)
      ) {
        const node = document.getElementById(target === 'card' ? 'connect-card' : target);
        const fold = node?.closest?.('details');
        if (fold) fold.open = true;
        node?.scrollIntoView({ block: 'start' });
      } else if (
        [
          'name',
          'company',
          'email',
          'phone',
          'linkedin',
          'website',
          'quick-note',
          'memorable',
          'event-picker',
          'details',
        ].includes(target)
      ) {
        setEditing(true);
        setTopics(
          ['quick-note', 'memorable'].includes(target) ||
            (target === 'details' && savedLead && missingTopic),
        );
        check(true);
        if (
          target === 'website' ||
          target === 'event-picker' ||
          target === 'email' ||
          target === 'phone'
        )
          setSheet('more');
        if (target === 'linkedin' && !recoverySearch) setSheet('link');
        requestAnimationFrame(() => document.getElementById(target)?.focus());
      }
      aim('');
    }, 0);
    return () => clearTimeout(timer);
  }, [target, recoverySearch, savedLead, missingTopic]);
  const [website, setWebsite] = useState(session.prospect_website ?? '');
  const receiptMatches = scanReceipt?.name === name && scanReceipt.website === website;
  if (scanReceipt && !receiptMatches) setScanReceipt(undefined);
  const [email, setEmail] = useState(session.prospect_email ?? '');
  const [phone, setPhone] = useState(session.prospect_phone ?? '');
  const [linkedin, setLinkedin] = useState(session.linkedin_url ?? '');
  // Several areas can be ticked: the chips below are everything raised under any of them.
  const [selectedNiches, setSelectedNiches] = useState(() => parseNicheList(session.niche, niches));
  const niche = joinNiches(selectedNiches);
  const [problems, setProblems] = useState<string[]>(session.problems ?? []);
  const [customProblems, setCustomProblems] = useState(session.custom_problems ?? '');
  const [memorable, setMemorable] = useState(session.memorable_info ?? '');
  const publicNote = useRef<HTMLTextAreaElement>(null);
  const saveBar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = saveBar.current;
    const form = bar?.closest<HTMLElement>('[data-reach-host]');
    if (!bar || !form) return;
    const viewport = window.visualViewport;
    let restingHeight = window.innerHeight;
    let width = window.innerWidth;
    function placeAboveKeyboard() {
      if (width !== window.innerWidth || !form?.matches(':focus-within')) {
        width = window.innerWidth;
        restingHeight = window.innerHeight;
      }
      const covered =
        viewport?.scale === 1
          ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
          : 0;
      form?.style.setProperty('--save-bar-inset', `${covered}px`);
      const keyboard = covered > 0 || restingHeight - window.innerHeight > 100;
      form?.style.setProperty('--save-bar-safe', keyboard ? '0px' : 'env(safe-area-inset-bottom)');
    }
    placeAboveKeyboard();
    viewport?.addEventListener('resize', placeAboveKeyboard);
    viewport?.addEventListener('scroll', placeAboveKeyboard);
    return () => {
      viewport?.removeEventListener('resize', placeAboveKeyboard);
      viewport?.removeEventListener('scroll', placeAboveKeyboard);
      form.style.removeProperty('--save-bar-inset');
      form.style.removeProperty('--save-bar-safe');
    };
  }, []);

  // Track edits even when the rep types and then clears the field before the scan returns.
  const scanFilled = useRef<Partial<Record<ReconciledField, string>>>({});
  const scanEdits = useRef(new Set<ReconciledField | 'memorable'>());
  function markScanEdit(field: ReconciledField | 'memorable') {
    scanEdits.current.add(field);
    if (field !== 'memorable') delete scanFilled.current[field];
  }

  // After a card scan: fields that agree with the card, and ones that differ (the rep decides).
  const [cardSnap, setCardSnap] = useState<Partial<Record<ReconciledField, string | null>>>({});
  const [cardConflicts, setCardConflicts] = useState<CardConflict[]>([]);
  // The romanised form of a scanned non-Latin name; only valid while the name is still the scanned one.
  const [latinName, setLatinName] = useState<{ forName: string; alt: string } | null>(null);
  // The card's romanisation, kept so taking the card's name from a conflict brings it back.
  const [cardNames, setCardNames] = useState<{ name: string | null; name_latin: string | null }>({
    name: null,
    name_latin: null,
  });
  const altNameFor = (n: string) =>
    latinName && latinName.forName === n.trim() ? latinName.alt : undefined;
  // Name, job title and company read from the search result for their LinkedIn link.
  const [fromLinkedin, setFromLinkedin] = useState<
    'busy' | 'filled' | 'unavailable' | 'missing' | null
  >(null);
  const linkedinRequest = useRef(0);
  const [saving, setSaving] = useState(false);
  const [quietSave, setQuietSave] = useState(false);
  const busyRef = useRef(false);
  const qrSave = useRef<{
    url: string;
    replaces?: string;
    sent?: string;
    waiting?: boolean;
  } | null>(null);
  const hiddenQrSaved = useRef<(() => void) | null>(null);
  const retakenLinkedin = useRef('');
  const [linkedinNotice, setLinkedinNotice] = useState<string | null>(null);

  const [contactPrompt, setContactPrompt] = useState<{
    destination?: SaveDestination;
    resolveConflict?: boolean;
  } | null>(null);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The last save never reached the server (no signal): the draft stays on this phone and the retry runs here.
  const [offline, setOffline] = useState<{ allowNoContact: boolean } | null>(null);
  // The form as it was when last saved. "Saved" holds only while the form still matches it.
  const [savedJson, setSavedJson] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const leavingRef = useRef(false);

  const draftNow: CaptureDraft = {
    name,
    company,
    website,
    email,
    phone,
    linkedin,
    niche,
    problems,
    customProblems,
    memorable,
  };
  const formJson = JSON.stringify(draftNow);
  const formRef = useRef(formJson);
  useLayoutEffect(() => {
    formRef.current = formJson;
  });

  const saved = isSaved(savedJson, formJson);

  // The newest field values, for callbacks that finish later (a scan, a lookup): a
  // callback made at click time would otherwise see the form as it was then.
  const latest = useRef({
    name,
    company,
    website,
    email,
    phone,
    linkedin,
    customProblems,
    problemCount: problems.length,
    problems,
    selectedNiches,
  });
  useLayoutEffect(() => {
    latest.current = {
      name,
      company,
      website,
      email,
      phone,
      linkedin,
      customProblems,
      problemCount: problems.length,
      problems,
      selectedNiches,
    };
  });

  // An unsaved draft survives the phone locking, the app being backgrounded to check a
  // face on LinkedIn, or the tab being reclaimed. Kept on this phone until saved.
  const draftKey = captureDraftKey(session.id);
  const lastWrittenDraft = useRef<string | null>(null);
  const flushPendingDraft = useRef<(() => void) | null>(null);
  const mounted = useRef(true);
  const pageLeft = useRef(false);
  // What the form held when the lead was last saved (or opened): the draft is the difference.
  const [baseline, setBaseline] = useState<CaptureDraft>({
    name,
    company,
    website,
    email,
    phone,
    linkedin,
    niche,
    problems,
    customProblems,
    memorable,
  });
  // "Yes, that's them" saved the profile's spelling on the server: take it here too, so the
  // next Save does not write the old typed name back. Not a rep edit, so no unsaved draft.
  // A confirm that started before the rep's latest name edit must not overwrite it.
  const nameEditedAt = useRef(0);
  useEffect(() => {
    nameEditedAt.current = Date.now();
  }, [name]);
  useEffect(
    () =>
      onConfirmedName(
        session.id,
        () => nameEditedAt.current,
        (confirmed) => {
          setName(confirmed);
          setBaseline((b) => ({ ...b, name: confirmed }));
        },
      ),
    [session.id],
  );
  const [restored, setRestored] = useState(false);
  const storageProbed = useRef(false);
  // Undo suspends this form. On resume the live fields supersede any older disk copy.
  const restoredOnce = useRef(false);
  useEffect(() => {
    if (restoredOnce.current) return;
    restoredOnce.current = true;
    try {
      const storage = window.localStorage;
      if (!storageProbed.current) {
        storageProbed.current = true;
        const probeKey = 'insignar:draft-test';
        storage.setItem(probeKey, '');
        storage.removeItem(probeKey);
      }
      const raw = storage.getItem(draftKey);
      if (!raw) return;
      let d: Record<string, unknown>;
      try {
        d = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        window.localStorage.removeItem(draftKey);
        return;
      }
      // Brought back field by field, only where the server still holds what the rep started
      // from. Anything else is deleted at once: it holds a prospect's details.
      const v = restorableDraft(d, baseline, Date.now());
      if (!v) {
        window.localStorage.removeItem(draftKey);
        return;
      }
      startTransition(() => {
        setName(v.name);
        setCompany(v.company);
        setWebsite(v.website);
        setEmail(v.email);
        setPhone(v.phone);
        setLinkedin(v.linkedin);
        if (v.niche !== baseline.niche) setSelectedNiches(parseNicheList(v.niche, niches));
        setExtra(
          v.problems.filter(
            (x) => !niches.some((n) => n.problems.includes(x)) && !fallbackProblems.includes(x),
          ),
        );
        setProblems(v.problems);
        setCustomProblems(v.customProblems);
        setMemorable(v.memorable);
        setRestored(true);
      });
    } catch {
      startTransition(() => setStorageUnavailable(true));
    }
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A new capture screen starts saving drafts again (a deleted lead set the flag).
  useEffect(() => {
    (window as { insignarClosing?: boolean }).insignarClosing = false;
  }, [session.id]);
  const dirty = !sameDraft(draftNow, baseline);
  function applyServerDetails(current: CurrentEdit) {
    const selected = parseNicheList(current.niche, niches);
    const newer: CaptureDraft = {
      name: current.prospect_name ?? '',
      company: current.prospect_company ?? '',
      website: current.prospect_website ?? '',
      email: current.prospect_email ?? '',
      phone: current.prospect_phone ?? '',
      linkedin: current.linkedin_url ?? '',
      niche: joinNiches(selected),
      problems: current.problems ?? [],
      customProblems: current.custom_problems ?? '',
      memorable: current.memorable_info ?? '',
    };
    serverRevision.current = current.details_revision;
    retakenLinkedin.current = '';
    setName(newer.name);
    setCompany(newer.company);
    setWebsite(newer.website);
    setEmail(newer.email);
    setPhone(newer.phone);
    setLinkedin(newer.linkedin);
    setSelectedNiches(selected);
    setExtra(
      newer.problems.filter(
        (problem) =>
          !niches.some((entry) => entry.problems.includes(problem)) &&
          !fallbackProblems.includes(problem),
      ),
    );
    setProblems(newer.problems);
    setCustomProblems(newer.customProblems);
    setMemorable(newer.memorable);
    setBaseline(newer);
    setSavedJson(null);
  }

  useLayoutEffect(() => {
    if (
      session.details_revision > serverRevision.current &&
      !dirty &&
      !saving &&
      !offline &&
      !conflict &&
      localRevision.current === undefined
    ) {
      // Commit the fields with their revision before the next edit or save can use them.
      applyServerDetails(session);
    }
  });
  const action = draftAction({ saved, dirty });
  const writeDraft = useCallback(
    (current: CaptureDraft, base: CaptureDraft) => {
      if ((window as { insignarClosing?: boolean }).insignarClosing) return;
      try {
        const raw = serializeCaptureDraft(current, base);
        window.localStorage.setItem(draftKey, raw);
        lastWrittenDraft.current = raw;
        setStorageUnavailable(false);
        return true;
      } catch {
        setStorageUnavailable(true);
        return false;
      }
    },
    [draftKey],
  );
  const clearDraft = useCallback(() => {
    try {
      window.localStorage.removeItem(draftKey);
    } catch {
      setStorageUnavailable(true);
    }
  }, [draftKey]);
  useLayoutEffect(() => {
    flushPendingDraft.current =
      action === 'write'
        ? () => {
            if (writeDraft(JSON.parse(formJson), baseline)) flushPendingDraft.current = null;
          }
        : null;
    if (action === 'skip') return;
    const timer = setTimeout(() => {
      if ((window as { insignarClosing?: boolean }).insignarClosing) return;
      if (action === 'clear') clearDraft();
      else flushPendingDraft.current?.();
    }, 400);
    return () => clearTimeout(timer);
  }, [action, formJson, baseline, writeDraft, clearDraft]);
  useLayoutEffect(() => {
    mounted.current = true;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushPendingDraft.current?.();
    };
    const onPageHide = () => {
      pageLeft.current = true;
      flushPendingDraft.current?.();
    };
    const onPageShow = () => {
      pageLeft.current = false;
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      mounted.current = false;
      flushPendingDraft.current?.();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  // The lead was moved to another event: its areas and chips changed, so re-sync the ticks.
  const eventSeen = useRef(session.event_id);
  useEffect(() => {
    if (eventSeen.current === session.event_id) return;
    eventSeen.current = session.event_id;
    const next = resyncForEvent(
      latest.current.selectedNiches,
      latest.current.problems,
      niches,
      fallbackProblems,
    );
    startTransition(() => {
      setSelectedNiches(next.selected);
      setProblems(next.problems);
    });
  }, [session.event_id, niches, fallbackProblems]);

  const setSiteApi = useCallback((api: LookupPickerApi) => {
    siteLookup.current = api;
  }, []);
  const setProfileApi = useCallback((api: LookupPickerApi) => {
    profileLookup.current = api;
  }, []);

  const siteLookup = useRef<LookupPickerApi | null>(null);
  const profileLookup = useRef<LookupPickerApi | null>(null);

  const [searchedCompany, setSearchedCompany] = useState(company.trim());
  useEffect(() => {
    if (!recoverySearch || tab !== 'details') return;
    return startRecoverySearch(() => {
      check(true);
      if (lookupEnabled) profileLookup.current?.runIfChanged();
    });
  }, [lookupEnabled, recoverySearch, session.id, tab]);

  // Look-ups run in the background: after a pause in typing, on leaving the name or company
  // box, or after a card scan. The rep only ever taps the right answer; nothing is filled in.
  // What the rep has picked so far (industry, problems): business text that helps Jev order
  // namesakes. Read from a ref so a lookup that starts later sees the newest ticks.
  const contextRef = useRef<{ niche?: string; problems?: string[] }>({});
  const pickedContext = () => contextRef.current;
  const autoLookup =
    editing && lookupEnabled && !session.details_completed_at && !savedJson && !recoverySearch;
  const searched = useRef(false);
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const findProfile = useCallback(() => {
    if (
      !searched.current &&
      profileLookup.current &&
      profileSearchable(name, company) &&
      !linkedin.trim()
    ) {
      searched.current = true;
      setAskedFor(JSON.stringify([name, company]));
      profileLookup.current.runIfChanged();
    }
  }, [name, company, linkedin]);
  const searchOnLeave = (which: 'name' | 'company') => {
    if (!autoLookup) return;
    if (which === 'name' && !company.trim()) return;
    findProfile();
  };

  // Searches also start on their own after a short pause in typing, so the rep never has
  // to tap anything; runIfChanged skips a question already asked or a field already filled.
  useEffect(() => {
    if (!autoLookup) return;
    const timer = setTimeout(() => {
      findProfile();
    }, 1200);
    return () => clearTimeout(timer);
  }, [findProfile, autoLookup]);

  const quickSelect = useMemo(() => {
    const suggestions = chipProblemsForAll(niches, selectedNiches, fallbackProblems);
    // A saved selection from the older cross-area list stays removable without
    // becoming a suggestion for other leads or getting lost on an unrelated edit.
    const alreadySelected = session.problems.filter(
      (problem) => problems.includes(problem) && !suggestions.includes(problem),
    );
    return [...new Set([...suggestions, ...alreadySelected, ...extra])];
  }, [niches, selectedNiches, fallbackProblems, problems, session.problems, extra]);

  useEffect(() => {
    const ticked = keepVisible(problems, quickSelect).slice(0, MAX_TICKED_PROBLEMS);
    contextRef.current = {
      ...(selectedNiches.length > 0 ? { niche: selectedNiches.join(', ').slice(0, 80) } : {}),
      ...(ticked.length > 0 ? { problems: ticked } : {}),
    };
  });

  // The full list is available in More.
  const tickedCount = keepVisible(problems, quickSelect).length;
  const atLimit = tickedCount >= MAX_TICKED_PROBLEMS;

  // One search for the link's own address fills name, job title and company the same way a
  // card scan does: empty fields are filled, differing ones become a question, nothing is
  // overwritten. A stale answer (the link changed meanwhile) is dropped.
  async function fillFromLinkedin(url: string, edited?: typeof scanEdits.current) {
    const link = classifyLink(url);
    if (!lookupEnabled || link?.kind !== 'linkedin') return;
    // Only the newest request may touch the form; an older one finishing late is ignored.
    const mine = ++linkedinRequest.current;
    setFromLinkedin('busy');
    let failed = false;
    let profile: LinkedInProfile | null = null;
    try {
      const answer = await apiSend<{ profile: LinkedInProfile | null }>(
        '/api/lookup/linkedin-profile',
        'POST',
        { url: link.value },
        { timeoutMs: LINKEDIN_LOOKUP_TIMEOUT_MS },
      );
      profile = answer.profile;
    } catch {
      failed = true;
    }
    if (!mounted.current || linkedinRequest.current !== mine) return; // superseded: the newer request owns the note
    const now = latest.current;
    if (
      (edited && edited !== scanEdits.current) ||
      !linkedinAnswerStillWanted(link.value, now.linkedin)
    ) {
      setFromLinkedin(null);
      return;
    }
    if (!profile) {
      setFromLinkedin(failed ? 'unavailable' : 'missing');
      return;
    }
    const result = reconcileCard(
      {
        name: now.name,
        company: now.company,
        email: now.email,
        phone: now.phone,
        website: now.website,
      },
      { ...NO_CARD, name: profile.name, company: profile.company },
    );
    if (result.fill.name && !edited?.has('name')) {
      const filledName = result.fill.name;
      setName((current) => (current.trim() ? current : filledName));
    }
    if (result.fill.company && !edited?.has('company')) {
      const filledCompany = result.fill.company;
      setCompany((current) => (current.trim() ? current : filledCompany));
    }
    if (profile.title && !edited?.has('memorable')) {
      setMemorable((m) => withJobTitle(m, profile.title));
    }
    const asked = result.conflicts.map((c): CardConflict => ({ ...c, from: 'linkedin' }));
    setCardConflicts((list) => [
      ...list.filter((c) => !asked.some((a) => a.field === c.field)),
      ...asked,
    ]);
    setFromLinkedin('filled');
  }

  function editLinkedin(value: string) {
    retakenLinkedin.current = '';
    setLinkedinNotice(null);
    if (qrSave.current) {
      qrSave.current = null;
      setLinkedinNotice(QR_TAP_SAVE);
      if (busyRef.current) setError('Changes are not saved yet. Tap Save.');
    }
    setLinkedin(value);
  }

  function applyField(field: ReconciledField, value: string) {
    if (field === 'name') setName(value);
    else if (field === 'company') setCompany(value);
    else if (field === 'email') setEmail(value);
    else if (field === 'phone') setPhone(value);
    else if (field === 'linkedin') editLinkedin(value);
    else setWebsite(value);
  }

  // A pasted link in Name or Company goes where it belongs and leaves the box empty.
  // Only on paste: typing "www.e" on the way to "www.example.com" must not be moved mid-word,
  // and a link never replaces a different value the rep already has.
  function changeText(field: 'name' | 'company', value: string, pasted: boolean) {
    markScanEdit(field);
    const link = pasted ? classifyLink(value) : null;
    const taken = link?.kind === 'linkedin' ? linkedin : link?.kind === 'website' ? website : '';
    const free = !taken.trim() || taken.trim() === link?.value;
    if (link?.kind === 'linkedin' && free) {
      markScanEdit('linkedin');
      editLinkedin(link.value);
      if (!latest.current.name.trim()) void fillFromLinkedin(link.value);
    } else if (link?.kind === 'website' && free) {
      markScanEdit('website');
      setWebsite(link.value);
    } else return field === 'name' ? setName(value) : setCompany(value);
    if (field === 'name') setName('');
    else setCompany('');
  }

  // A question about a value the rep has since edited is stale: drop it instead of overwriting their newer typing.
  const liveConflicts = cardConflicts.filter(
    (c) => ({ name, company, email, phone, website, linkedin })[c.field].trim() === c.typed,
  );

  // The button to open their profile shows only for a real LinkedIn profile link.
  const profileLink = classifyLink(linkedin);
  const canSearchAgain = Boolean(
    lookupEnabled &&
    (session.details_completed_at ||
      savedJson ||
      recoverySearch ||
      (askedFor && askedFor !== JSON.stringify([name, company]))) &&
    !linkedin.trim() &&
    profileSearchable(name, company),
  );
  const connectHref =
    profileLink?.kind === 'linkedin' ? linkedinProfileHref(profileLink.value) : null;

  const cardTick = (field: ReconciledField, label: string) =>
    sameValue(
      field,
      { name, company, email, phone, website, linkedin }[field],
      cardSnap[field] ?? '',
    ) && !liveConflicts.some((c) => c.field === field)
      ? `${label} ✓ card`
      : label;

  const extractionNiches = noteNiches(niches, fallbackProblems);
  const [speechUndo, setSpeechUndo] = useState<{
    before: Pick<CaptureDraft, 'name' | 'company' | 'problems' | 'customProblems'>;
    niches: string[];
    after: string;
  } | null>(null);

  function applyNoteFill(fill: NoteFill, fromSpeech = false) {
    const current = latest.current;
    const nextName = current.name.trim() ? current.name : fill.name || current.name;
    const nextCompany = current.company.trim() ? current.company : fill.company || current.company;
    // Never swap a niche the rep already worked in.
    const swap = fill.niche && fill.niche !== FALLBACK_NICHE && current.problemCount === 0;
    const nextNiches = swap ? [fill.niche!] : current.selectedNiches;
    const visible = chipProblemsForAll(niches, nextNiches, fallbackProblems);
    const merged = mergeNoteProblems(current.problems, fill.problems, visible);
    const nextProblems = fill.problems.length > 0 ? merged.problems : current.problems;
    const appended =
      fromSpeech && fill.extra ? appendSpeechText(current.customProblems, fill.extra) : '';
    const nextNote = appended && appended.length <= 1000 ? appended : current.customProblems;
    const next = {
      name: nextName,
      company: nextCompany,
      niche: joinNiches(nextNiches),
      problems: nextProblems,
      customProblems: nextNote,
    };
    const after = JSON.stringify({ ...draftNow, ...next });
    const changed = after !== formRef.current;

    if (nextName !== current.name) setName(nextName);
    if (nextCompany !== current.company) setCompany(nextCompany);
    if (swap) setSelectedNiches(nextNiches);
    if (fill.problems.length > 0) setProblems(nextProblems);
    if (nextNote !== current.customProblems) setCustomProblems(nextNote);
    if (fromSpeech && changed) {
      setSpeechUndo({
        before: {
          name: current.name,
          company: current.company,
          problems: current.problems,
          customProblems: current.customProblems,
        },
        niches: current.selectedNiches,
        after,
      });
    }
    return { added: merged.added, changed };
  }

  const speech = useSpeechRecorder({
    enabled: speechEnabled,
    editing,
    online,
    // A QR link saving itself in the background must not swallow a recording.
    blocked: (saving && !quietSave) || leaving || !!run?.busy,
    keyterms: speechKeyterms(
      name,
      company,
      niches.flatMap((entry) => entry.problems),
    ),
    niches: extractionNiches,
    onFill: (fill) => applyNoteFill(fill, true).changed,
    onReset: () => setSpeechUndo(null),
  });
  const canUndoSpeech = speechUndo?.after === formJson;
  useLayoutEffect(() => {
    if (speechUndo && !canUndoSpeech) startTransition(() => setSpeechUndo(null));
  }, [speechUndo, canUndoSpeech]);
  function undoSpeech() {
    if (!speechUndo || formRef.current !== speechUndo.after) return;
    const { before } = speechUndo;
    setName(before.name);
    setCompany(before.company);
    setSelectedNiches(speechUndo.niches);
    setProblems(before.problems);
    setCustomProblems(before.customProblems);
    speech.cancel();
  }

  function toggleProblem(problem: string) {
    setProblems((current) => {
      if (current.includes(problem)) return current.filter((p) => p !== problem);
      // Over the limit, a new tick is refused: the hint under the chips says why.
      if (keepVisible(current, quickSelect).length >= MAX_TICKED_PROBLEMS) return current;
      return [...current, problem];
    });
  }

  function jumpToField(id: string) {
    setSheet(null);
    aim(id);
  }
  const submitted = {
    submittedEmail: session.prospect_submitted_email,
    submittedPhone: session.prospect_submitted_phone,
  };
  const reachable = hasContact({ phone, email, linkedin, ...submitted });
  const linkedinOnly =
    !!linkedinProfileHref(linkedin) && !hasContact({ phone, email, linkedin: '', ...submitted });
  if (reachable && !linkedinOnly && contactPrompt) setContactPrompt(null);

  const currentHasTopic = hasConversation({ problems, custom_problems: customProblems });
  const serverHasTopic =
    hasConversation({
      problems: baseline.problems,
      custom_problems: baseline.customProblems,
    }) || hasConversation(session);

  async function save(
    destination?: SaveDestination,
    allowNoContact = false,
    automatic = false,
    resolveConflict = false,
    joinId?: string,
    ownEmail?: string,
  ) {
    const closed = () =>
      pageLeft.current ||
      leavingRef.current ||
      (typeof window !== 'undefined' &&
        Boolean((window as { insignarClosing?: boolean }).insignarClosing));
    const departed = () => !mounted.current || closed();
    if (
      (conflict && !resolveConflict) ||
      (ownEmail && duplicate) ||
      busyRef.current ||
      (typeof window !== 'undefined' && departed())
    )
      return;
    if (!automatic) speech.cancel();
    const sentDraft = ownEmail ? { ...draftNow, email: ownEmail } : draftNow;
    const sentReachable = ownEmail ? true : reachable;
    const invalid = leadSaveError({
      ...sentDraft,
      note: memorable,
      topic: customProblems,
    });
    const payload = {
      ...(receiptMatches ? { scan_receipt: scanReceipt.token } : {}),
      ...(capturing && owner ? { capture_run: true as const } : {}),
      ...(joinId ? { join_capture: joinId } : {}),
      ...(ownEmail || (sharedEmail.current && sharedEmail.current === sentDraft.email)
        ? { capture_email_shared: true as const }
        : {}),
      prospect_name: name,
      prospect_company: company,
      prospect_website: website,
      ...(!automatic && sentDraft.email ? { capture_email_reviewed: true as const } : {}),
      prospect_email: sentDraft.email,
      prospect_phone: phone,
      linkedin_url: linkedin,
      niche,
      problems: keepVisible(problems, quickSelect).slice(0, MAX_TICKED_PROBLEMS),
      custom_problems: customProblems,
      memorable_info: memorable,
    };
    const request = automatic ? qrSave.current : null;
    const captureSave =
      owner && (capturing || !session.details_completed_at || localRevision.current !== undefined);
    const expected =
      resolveConflict && conflict ? conflict.current.details_revision : serverRevision.current;
    if ((!invalid || kept.length) && !sentReachable && !allowNoContact) {
      qrSave.current = null;
      setContactPrompt({ destination, resolveConflict });
      setOffline(null);
      setError(null);
      return;
    }
    if (automatic) {
      if (!request) return;
      if (!dirty || request.url !== linkedin) {
        qrSave.current = null;
        return;
      }
      const reason =
        currentHasTopic ||
        serverHasTopic ||
        session.card_id ||
        (baseline.linkedin &&
          !sameValue('linkedin', baseline.linkedin, linkedin) &&
          !sameValue('linkedin', baseline.linkedin, request.replaces ?? ''))
          ? QR_TAP_SAVE
          : !navigator.onLine && !captureSave
            ? QR_OFFLINE
            : invalid ||
                !grandfatherLinks(payload, {
                  linkedin_url: session.linkedin_url,
                  prospect_website: session.prospect_website,
                })
              ? QR_TAP_SAVE
              : null;
      if (reason) {
        request.waiting = reason === QR_OFFLINE;
        if (!request.waiting) qrSave.current = null;
        setLinkedinNotice(reason);
        if (request.sent) setError('Changes are not saved yet. Tap Save.');
        writeDraft(draftNow, baseline);
        return;
      }
    } else if (invalid && (!kept.length || phone.trim())) {
      setError(invalid);
      jumpToField(phone.trim() ? 'phone' : 'name');
      return;
    }
    if (!automatic) {
      setContactPrompt(null);
      qrSave.current = null;
    }
    if (!request?.sent) setLinkedinNotice(null);
    const sent = ownEmail ? JSON.stringify(sentDraft) : formJson;
    // Another tab may write a newer draft to the same key while this save is in flight.
    const storedAtStart = readStoredDraft(draftKey);
    const timing = browserTiming(timingsEnabled === true, 'save');
    let outcome: 'ok' | 'error' = 'error';
    busyRef.current = true;
    setSaving(true);
    setQuietSave(automatic);
    setError(null);

    try {
      const stored = captureSave
        ? await saveCapture(
            {
              owner,
              id: session.id,
              captured_at: session.registered_at,
              fields: payload,
              photos: kept,
              revision: localRevision.current,
            },
            expected,
            navigator.onLine && !kept.length && !localRevision.current
              ? (id, offline, options) =>
                  apiSend('/api/sessions/' + id, 'PATCH', { ...payload, offline }, options)
              : null,
            offlineStore,
            resolveConflict && localRevision.current !== undefined,
          )
        : null;
      if (!captureSave) {
        const expected_revision = expected;
        const key = JSON.stringify([expected_revision, payload]);
        if (saveOperation.current?.key !== key)
          saveOperation.current = { key, id: crypto.randomUUID() };
        const { session: saved } = await apiSend<{ session: CurrentEdit }>(
          `/api/sessions/${session.id}`,
          'PATCH',
          { ...payload, edit: { expected_revision, save_id: saveOperation.current.id } },
          { timeoutMs: capturing ? 4000 : SAVE_TIMEOUT_MS },
        );
        serverRevision.current = saved.details_revision;
        saveOperation.current = null;
      } else if (!stored) serverRevision.current = expected + 1;
      else {
        localRevision.current = stored.revision;
        serverRevision.current = stored.serverRevision;
        if (stored.lastError === 'lead_changed') {
          qrSave.current = null;
          const current = await readSavedDetails(stored.owner, stored.id);
          if (!closed()) {
            setOffline(null);
            setConflict({ current, destination, allowNoContact });
            setEditing(true);
          }
          return;
        }
      }

      outcome = 'ok';
      if (scanReceipt) setScanReceipt((current) => (current === scanReceipt ? undefined : current));
      if (resolveConflict) setConflict(null);
      // A later commit can contain edits made while this PATCH was in flight.
      // Measure those edits against what the server just saved, then send them in order.
      const label = leadTitle({
        prospect_name: name,
        prospect_company: company,
        linkedin_url: linkedin,
      });
      const commit = () => {
        setOffline(null);
        setDuplicate(null);
        setBaseline(sentDraft);
        setSavedJson(sent);
        if (ownEmail) {
          setEmail(ownEmail);
          setHandoff(false);
        }
        if (request) {
          request.sent = sent;
          if (latest.current.linkedin === request.url && retakenLinkedin.current !== request.url)
            setLinkedinNotice(QR_SAVED);
          if (capturing) run?.record(session.id, label, stored, sentReachable);
        }
      };
      if (departed()) {
        if (request && capturing && !closed()) hiddenQrSaved.current = commit;
        return;
      }
      commit();
      if ((!ownEmail && formRef.current !== sent) || (!automatic && qrSave.current)) {
        if (!automatic || (request && qrSave.current !== request))
          setError('Changes are not saved yet. Tap Save.');
        return;
      }
      flushPendingDraft.current = null;
      const storedNow = readStoredDraft(draftKey);
      if (storedNow === storedAtStart || storedNow === lastWrittenDraft.current) clearDraft();
      if (typeof window !== 'undefined' && departed()) return;
      if (capturing && automatic) return;
      if (stored && !capturing) return;
      if (stored && destination) {
        run?.next(session.id, label, stored, sentReachable);
        return;
      }
      const returnUrl =
        typeof window !== 'undefined' && window.location?.href
          ? new URL(window.location.href)
          : null;
      if (
        !capturing &&
        destination !== 'preview' &&
        returnUrl?.searchParams.get('return') === 'follow' &&
        email.trim() &&
        hasFollowUp
      ) {
        returnUrl.searchParams.delete('return');
        returnUrl.searchParams.set('tab', 'follow');
        window.history.replaceState(null, '', returnUrl.pathname + returnUrl.search);
        setEditing(false);
        aim('follow');
        refresh();
      } else if (destination)
        router.push(destination === 'dashboard' ? '/dashboard' : `/sessions/${session.id}/preview`);
      else {
        if (!automatic) {
          if (capturing) {
            run?.complete(session.id, label, stored, sentReachable, stored ? undefined : joinId);
            return;
          } else {
            setEditing(false);
            aim('follow');
          }
        }
        refresh();
        if (linkedin.trim() && linkedin !== session.linkedin_url)
          setTimeout(() => {
            if (!departed()) refresh();
          }, 2000);
      }
    } catch (caught) {
      if (closed()) return;
      // A fast server rejection can beat the 400 ms draft timer. Preserve edits
      // immediately, but never revive a closing lead or replace newer work.
      if (
        mounted.current &&
        dirty &&
        mayWriteFailedDraft(
          formRef.current,
          sent,
          readStoredDraft(draftKey),
          storedAtStart,
          typeof window !== 'undefined' &&
            Boolean((window as { insignarClosing?: boolean }).insignarClosing),
        )
      )
        writeDraft(sentDraft, baseline);
      if (caught instanceof ApiError && caught.status === 409 && caught.code === 'lead_changed') {
        const current = (caught.data as { current?: CurrentEdit } | undefined)?.current;
        if (current) {
          qrSave.current = null;
          setOffline(null);
          setConflict({ current, destination, allowNoContact });
          setEditing(true);
          return;
        }
      }
      if (!mounted.current) return;
      if (caught instanceof ApiError && caught.code === 'duplicate_lead') {
        qrSave.current = null;
        setDuplicate(captureDuplicate(caught.data));
        if (ownEmail) {
          sharedEmail.current = ownEmail;
          setEmail(ownEmail);
          setHandoff(false);
        }
        return;
      }
      if (caught instanceof ApiError && caught.code === 'capture_match_changed') {
        setDuplicate(null);
        setError('The matching lead changed. Check the details and save again.');
        return;
      }
      if (automatic) {
        if (request && qrSave.current === request && caught instanceof NetworkError) {
          request.waiting = true;
          setLinkedinNotice(QR_OFFLINE);
        } else {
          if (request && qrSave.current === request) qrSave.current = null;
          setLinkedinNotice(QR_TAP_SAVE);
        }
        setOffline(null);
        if (formRef.current !== sent) setError('Changes are not saved yet. Tap Save.');
      } else if (caught instanceof NetworkError) {
        setOffline({ allowNoContact });
        setError(null);
      } else {
        setOffline(null);
        setError(saveFailureMessage(caught));
      }
    } finally {
      busyRef.current = false;
      setSaving(false);
      timing?.finish(outcome);
    }
  }

  // A failed save for lack of signal tries again by itself: when the phone says it is back
  // online, and every 15 seconds while it believes it is.
  const saveRef = useRef(save);
  useLayoutEffect(() => {
    saveRef.current = save;
  });
  // Start from the committed form, including every reconciled field. Recheck after
  // each answer so edits committed in the same render as the answer are included.
  useEffect(() => {
    hiddenQrSaved.current?.();
    hiddenQrSaved.current = null;
    const request = qrSave.current;
    if (!request) return;
    if (busyRef.current) {
      if (currentHasTopic) qrSave.current = null;
      return;
    }
    if (request.url !== linkedin || !dirty || request.sent === formJson) {
      qrSave.current = null;
      return;
    }
    if (!request.waiting) void saveRef.current(undefined, false, true);
  });
  useEffect(() => {
    const retry = () => {
      if (busyRef.current || !navigator.onLine) return;
      if (qrSave.current?.waiting) {
        qrSave.current.waiting = false;
        void saveRef.current(undefined, false, true);
      } else if (offline) void saveRef.current(undefined, offline.allowNoContact);
    };
    window.addEventListener('online', retry);
    const timer = offline ? setInterval(retry, 15_000) : undefined;
    return () => {
      window.removeEventListener('online', retry);
      clearInterval(timer);
    };
  }, [offline]);
  const status = saveStatus({ saving, saved, offline: Boolean(offline) });

  async function regenerate(guidance?: string) {
    setError(null);
    try {
      await apiSend(`/api/sessions/${session.id}/re-enrich`, 'POST', guidance ? { guidance } : {});
      // Not a save: edits still unsent stay unsent, and Save stays offered.
      refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not rewrite the page.');
    } finally {
      setWriting(false);
    }
  }

  // Leaving this screen for good (remove, delete, put the card back): one tap only, and the
  // local draft is forgotten so it cannot come back on a card that is gone.
  async function leaveAfter(work: () => Promise<unknown>, failure: string) {
    if (leavingRef.current) return;
    speech.cancel();
    leavingRef.current = true;
    setLeaving(true);
    (window as { insignarClosing?: boolean }).insignarClosing = true;
    try {
      await work();
      await forgetScan(session.id).catch(() => {});
      clearDraft();
      run?.finish();
      router.push('/dashboard');
    } catch (caught) {
      (window as { insignarClosing?: boolean }).insignarClosing = false;
      leavingRef.current = false;
      setLeaving(false);
      setError(caught instanceof Error ? caught.message : failure);
    }
  }

  async function removeContact() {
    if (
      !confirm(
        'Remove this contact?\n\nThe card cannot be reused — it may already be in ' +
          'someone’s pocket. Use a fresh card instead.',
      )
    ) {
      return;
    }
    await leaveAfter(
      () => apiSend(`/api/sessions/${session.id}/void`, 'POST'),
      'Could not remove the contact.',
    );
  }

  async function deleteSession() {
    if (
      !confirm(
        'Delete this contact completely?\n\nTheir details, page, messages and any booking are ' +
          'removed for good. Use this when someone asks to be forgotten. The card stops working.' +
          (hubspotSent ? '\n\nTheir HubSpot records stay there.' : ''),
      )
    ) {
      return;
    }
    await leaveAfter(
      () => apiSend(`/api/sessions/${session.id}`, 'DELETE'),
      'Could not delete the contact.',
    );
  }

  const seen = Boolean(
    session.first_viewed_at ||
    session.last_viewed_at ||
    session.view_count ||
    session.prospect_visit_token_hash,
  );
  const emptyCard =
    unusedCard(session) && ![name, company, email, phone, linkedin, website].some((v) => v?.trim());
  const canReturn =
    emptyCard && !dirty && !saving && !savedJson && !offline && fromLinkedin !== 'busy';
  async function undoRegistration() {
    if (
      !canReturn ||
      !confirm(
        'Return card ' +
          printedCode(cardCode) +
          ' to stock? This cancels the empty registration and clears any local scan backup.\n\nOnly continue if the card stayed with you and nobody else received, photographed or copied its QR code or link. Anyone with a copy could see the next person’s page.',
      )
    )
      return;
    await leaveAfter(
      () => apiSend(`/api/sessions/${session.id}/release`, 'POST', {}),
      'Could not put the card back.',
    );
  }

  const title = leadTitle(session);
  const hex = COLOUR_HEX[session.colour_tag as ColourTag] ?? '#6F685F';

  const found = Boolean(name || company || email || phone || linkedin || website || checking);
  const picked = keepVisible(problems, quickSelect);
  const suggestions = chipProblemsForAll(niches, selectedNiches, fallbackProblems).filter(
    (x) => !picked.includes(x),
  );
  const contact = phone || email;
  const call = phoneHref(phone) ?? phoneHref(submitted.submittedPhone);
  const row = (
    <>
      <input
        id="name"
        aria-label={cardTick('name', 'Name')}
        placeholder="Name"
        dir="auto"
        value={name}
        onBlur={() => searchOnLeave('name')}
        onChange={(e) =>
          changeText(
            'name',
            e.target.value,
            (e.nativeEvent as InputEvent).inputType === 'insertFromPaste',
          )
        }
      />
      <div className={sheet === 'type' ? s.stack : s.row}>
        <input
          id="company"
          aria-label={cardTick('company', 'Company')}
          placeholder="Company"
          dir="auto"
          value={company}
          onBlur={() => searchOnLeave('company')}
          onChange={(e) =>
            changeText(
              'company',
              e.target.value,
              (e.nativeEvent as InputEvent).inputType === 'insertFromPaste',
            )
          }
        />
        <input
          aria-label="Phone or email"
          autoCapitalize="none"
          autoComplete="off"
          placeholder="Phone or email"
          value={contact}
          onChange={(e) => {
            const next = contactChange(e.target.value, email, phone);
            markScanEdit('email');
            markScanEdit('phone');
            setEmail(next.email);
            setPhone(next.phone);
          }}
        />
      </div>
    </>
  );
  const card = (
    <>
      {' '}
      {cardCode ? (
        <div className={`${signal.tile} flex items-center gap-2`}>
          <CreditCard size={20} className="shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <p className={signal.label}>
              Card {printedCode(cardCode)}
              {cardActivity ? ` · ${cardActivity.replace(/\s*·\s*$/, '')}` : null}
            </p>
            {eventName ? (
              <p className={`${signal.label} truncate`}>
                <bdi>{eventName}</bdi>
              </p>
            ) : null}
          </div>
          <span
            aria-hidden="true"
            className="ml-auto h-3 w-3 shrink-0 rounded-full"
            style={{ backgroundColor: hex }}
          />
        </div>
      ) : !session.card_id ? (
        <div className="flex items-center justify-between gap-2">
          <p className={`${signal.label} min-w-0 truncate`}>
            <bdi>{eventName}</bdi>
          </p>
          <ConnectCard id={session.id} title={title} />
        </div>
      ) : null}
    </>
  );
  const today = (
    <Link
      className={s.back}
      href="/dashboard"
      aria-label="Back to Today"
      transitionTypes={['nav-back']}
      onClick={() => {
        speech.cancel();
        run?.finish();
      }}
    >
      <ChevronLeft size={20} aria-hidden="true" /> Today
    </Link>
  );
  const close = () => setSheet(null);
  const preview = () => {
    if (saving) return;
    if (dirty) {
      setEditing(true);
      void save('preview');
    } else {
      speech.cancel();
      router.push('/sessions/' + session.id + '/preview');
    }
  };
  const photoActions = (
    <KeptPhotos
      id={session.id}
      onUsed={(revision, server) => {
        localRevision.current = revision;
        serverRevision.current = Math.max(serverRevision.current, server);
      }}
      read={async (photo) => {
        setEditing(true);
        setTopics(false);
        check(true);
        scanEdits.current = new Set();
        return await reader.current?.(
          new File([photo.blob], 'card.jpg', { type: photo.blob.type }),
          photo.purpose === 'profile',
        );
      }}
    />
  );
  const titleLine = memorable.match(/^Job title: (.*)$/m);
  const recordingBar =
    speech.phase.kind === 'recording' ? (
      <div className={s.recordingBanner}>
        <SpeechRecordingBar recorder={speech} />
      </div>
    ) : null;
  async function acceptNewer(current: CurrentEdit) {
    if (busyRef.current) return;
    if (owner && localRevision.current !== undefined) {
      const { details_revision, ...fields } = current;
      busyRef.current = true;
      setSaving(true);
      try {
        const stored = await offlineStore.acceptSaved(
          owner,
          session.id,
          localRevision.current,
          details_revision,
          fields,
        );
        localRevision.current = stored?.revision;
        keep(stored?.photos ?? []);
      } catch (error) {
        setError(storageMessage(error));
        return;
      } finally {
        busyRef.current = false;
        setSaving(false);
      }
    }
    applyServerDetails(current);
    setContactPrompt(null);
    setError(null);
    setLinkedinNotice(null);
    flushPendingDraft.current = null;
    clearDraft();
    setConflict(null);
    refresh();
  }
  const pageLabel = (
    <h2 className={s.label}>
      {live ? (
        <>
          <i className={s.dot} />
          Their page is live
        </>
      ) : (
        'Their page'
      )}
    </h2>
  );
  return (
    <div data-reach-host className={s.root}>
      {handoff && !duplicate && (
        <ShareEmail
          initial={email}
          busy={saving}
          error={error}
          onBack={() => {
            setHandoff(false);
            setError(null);
          }}
          onShare={(address) => void save(undefined, true, false, false, undefined, address)}
        />
      )}
      {conflict && (
        <div className={s.panel}>
          <p role="alert">Changed on another device</p>
          <div className={s.row}>
            <button
              type="button"
              className={s.pill}
              disabled={saving}
              onClick={() => void save(conflict.destination, conflict.allowNoContact, false, true)}
            >
              Keep mine
            </button>
            <button
              type="button"
              className={s.pill}
              disabled={saving}
              onClick={() => void acceptNewer(conflict.current)}
            >
              Use saved
            </button>
          </div>
        </div>
      )}
      {!capturing && (
        <PageSlide>
          <div hidden={editing} className={s.lead}>
            <header className={s.top}>{navigation ?? today}</header>
            <div className={s.identity}>
              <LeadPhoto url={photo ?? ''} name={leadTitle(session)} />
              <div>
                <h1 dir="auto">
                  <span className={s.clamped}>{title}</span>
                </h1>
                <p className={s.label}>
                  {[session.prospect_company, publicEventName(eventName), hot ? 'Viewed' : null]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
            </div>
            {hubspotCopy && <p className={s.label}>{hubspotCopy}</p>}
            {hubspotRetry}
            {photoActions}
            {requests}
            {lead}
            {needsSummary && (
              <NeedsSummary
                summary={needsSummary}
                sessionId={session.id}
                revision={session.details_revision}
                onTopics={() => {
                  check(true);
                  setEditing(true);
                  setTopics(true);
                  requestAnimationFrame(() => publicNote.current?.focus());
                }}
              />
            )}
            <section className={s.panel} id="page">
              {showPitch ? (
                <>
                  <PageText key={pitch} text={pitch ?? ''}>
                    {pageLabel}
                  </PageText>
                  <div className={s.row}>
                    {canRewrite &&
                      hasConversation(session) &&
                      ['Shorter', 'Longer'].map((size) => (
                        <button
                          key={size}
                          className={s.pill}
                          disabled={
                            writing ||
                            dirty ||
                            session.enrichment_status === 'queued' ||
                            session.enrichment_status === 'processing'
                          }
                          onClick={() => {
                            setWriting(true);
                            void regenerate(size);
                          }}
                        >
                          {size}
                        </button>
                      ))}
                    <EditPage onClick={preview} />
                  </div>
                  {error ||
                    (writing || ['queued', 'processing'].includes(session.enrichment_status) ? (
                      <p role="status">
                        {session.rep_pitch
                          ? 'Rewriting. Your edit stays until you restore the original.'
                          : 'Writing…'}
                      </p>
                    ) : null)}
                </>
              ) : (
                <>
                  {pageLabel}
                  {pageOffer && (
                    <>
                      <p className="font-semibold" dir="auto">
                        {pageOffer.headline}
                      </p>
                      {pageOffer.price && <p dir="auto">{pageOffer.price}</p>}
                    </>
                  )}
                  <div className={s.row}>
                    <Link href={`/sessions/${session.id}/preview`} className={s.primary}>
                      See their page
                    </Link>
                    {pageOffer && (
                      <Link href="/settings/portfolio#offers" className={s.pill}>
                        Edit offer
                      </Link>
                    )}
                  </div>
                </>
              )}
            </section>
            {reach && (
              <section id="follow" className={s.panel}>
                <h2 className={s.label}>Follow up</h2>
                <ActiveTab.Provider value={tab}>
                  {reach}
                  {manualFollowUp && (
                    <details className={s.panel}>
                      <summary>More</summary>
                      {manualFollowUp}
                    </details>
                  )}
                </ActiveTab.Provider>
              </section>
            )}
            {activity}
            <section className={s.panel}>
              <h2 className={s.label}>Talked about</h2>
              <p dir="auto">
                {[...picked, customProblems].filter(Boolean).join(' · ') || 'Nothing picked yet'}
              </p>
              {memorable && (
                <>
                  <h3 className={s.label}>Only you see this</h3>
                  <p dir="auto" className="whitespace-pre-wrap">
                    {memorable}
                  </p>
                </>
              )}
            </section>
            <section id="reach" className={s.panel}>
              <h2 className={s.label}>How to reach them</h2>
              {finderEnabled && !editing && !email.trim() && !submitted.submittedEmail && (
                <FoundEmail key={session.id} id={session.id} />
              )}
              <p>
                {[
                  ...new Set(
                    [
                      phone,
                      email,
                      submitted.submittedPhone,
                      submitted.submittedEmail,
                      linkedin,
                    ].filter(Boolean),
                  ),
                ].join(' · ') || 'No contact details yet'}
              </p>
              <div className={s.row}>
                {!linkedin && (
                  <button
                    className={s.pill}
                    onClick={() => {
                      setEditing(true);
                      setTopics(false);
                      check(true);
                      if (lookupEnabled && profileSearchable(name, company))
                        profileLookup.current?.runIfChanged();
                      else setSheet('link');
                    }}
                  >
                    Find LinkedIn
                  </button>
                )}
                {canContact && call && (
                  <a className={s.pill} href={call}>
                    Call
                  </a>
                )}
                {booking}
              </div>
            </section>
            {folds}
            <button
              id="details"
              className={s.fold}
              onClick={() => {
                check(true);
                setEditing(true);
                setTopics(missingTopic);
              }}
            >
              Edit details
            </button>
            <details id="more" className={s.panel}>
              <summary>More</summary>
              {hubspotDetails}
              <div id="connect-card">{!editing && card}</div>
              {children}
              <button
                className={s.pill}
                onClick={() => {
                  setEditing(true);
                  setSheet('more');
                }}
              >
                More details
              </button>
            </details>
          </div>
        </PageSlide>
      )}
      <div
        hidden={!editing}
        inert={run?.busy}
        className={s.capture}
        data-moved={moved || undefined}
      >
        {speech.phase.kind === 'recording' &&
          (speech.phase.mode === 'both' || !topics) &&
          recordingBar}
        <header className={s.top}>
          {capturing ? (
            run?.count ? (
              <button
                className={s.back}
                onClick={() => {
                  speech.cancel();
                  run.showSummary();
                }}
              >
                Finish · {run.count}
              </button>
            ) : (
              today
            )
          ) : (
            <button
              className={s.back}
              aria-label="Back to lead"
              onClick={() => {
                speech.cancel();
                setEditing(false);
              }}
            >
              <ChevronLeft size={20} aria-hidden="true" /> Lead
            </button>
          )}
          {cardCode ? (
            <button className={s.pill} onClick={() => setSheet('more')}>
              Card {printedCode(cardCode)}
            </button>
          ) : !session.card_id ? (
            <span id={capturing ? 'connect-card' : undefined}>
              <ConnectCard id={session.id} title={title} label="Card" plus />
            </span>
          ) : null}
          {callCount > 0 && (
            <Link href="/people?filter=hot" className={s.pill}>
              Call now · {callCount}
            </Link>
          )}
        </header>
        <nav className={s.steps}>
          {['Who', 'Topics'].map((label, i) => (
            <button
              key={label}
              aria-current={Boolean(i) === topics ? 'step' : undefined}
              onClick={() => {
                if (!i && topics) advanced.current = true;
                setTopics(Boolean(i));
              }}
            >
              {label}
            </button>
          ))}
        </nav>
        {topics && linkedinNotice && <p role="status">{linkedinNotice}</p>}
        <div hidden={topics} className={s.body}>
          <h1>
            <i>01</i>Who?
          </h1>
          {capturing && photoActions}
          {capturing && finderEnabled && !email.trim() && !submitted.submittedEmail && (
            <FoundEmail key={session.id} id={session.id} />
          )}
          {capturing && run && owner && (
            <button
              className={s.pill}
              disabled={saving || !!duplicate}
              onClick={() => {
                speech.cancel();
                qrSave.current = null;
                setError(null);
                setHandoff(true);
              }}
            >
              Let them enter email
            </button>
          )}
          <CardScan
            reader={reader}
            reading={reading}
            onKeep={(photo) => {
              latestPhoto.current = photo;
              // Retake undoes this photo, not what an earlier one filled in.
              scanFilled.current = {};
              keep((list) => [...list, photo]);
            }}
            profilePhoto={profilePhoto}
            active={
              editing && !topics && !sheet && !contactPrompt && !saving && !handoff && !run?.busy
            }
            small={found || session.details_revision > 0}
            onRetake={() => {
              const shot = latestPhoto.current;
              keep((list) => list.filter((p) => p !== shot));
              latestPhoto.current = null;
              const fields = scanFilled.current;
              for (const key of Object.keys(fields) as ReconciledField[]) {
                if (latest.current[key] === fields[key] && !baseline[key]) {
                  const retaken =
                    key === 'linkedin' && (saving || busyRef.current) ? fields.linkedin : '';
                  applyField(key, '');
                  if (retaken) retakenLinkedin.current = retaken;
                }
              }
              scanFilled.current = {};
              setCardConflicts([]);
              setCardSnap({});
              setScanReceipt(undefined);
              check(false);
            }}
            onType={() => setSheet('type')}
            onLink={() => setSheet('link')}
            fields={
              <>
                {sheet !== 'type' && (
                  <>
                    <div hidden={!found} className={s.stack}>
                      <h2 className={s.label}>Check the details</h2>
                      {row}
                    </div>
                  </>
                )}
                {liveConflicts.length > 0 ? (
                  <div className="border-accent bg-accent-soft flex flex-col gap-3 rounded-xl border p-3">
                    <p className="text-ink text-[13px] font-medium">
                      {liveConflicts.every((c) => c.from === 'linkedin')
                        ? 'Their LinkedIn says something different'
                        : 'The card says something different'}
                    </p>
                    {liveConflicts.map((c) => (
                      <div key={c.field} className="flex flex-col gap-2">
                        <p className="text-ink-2 text-[14px] leading-snug">
                          {c.from === 'linkedin' ? 'Their LinkedIn says' : 'The card says'}{' '}
                          <strong className="text-ink">{c.card}</strong>. You typed{' '}
                          <strong className="text-ink">{c.typed}</strong>.
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            aria-label={`Use ${c.from === 'linkedin' ? 'LinkedIn’s' : 'the card’s'} ${c.field}: ${c.card}`}
                            onClick={() => {
                              applyField(c.field, c.card);
                              if (c.field === 'name') setLatinName(latinNameFor(c.card, cardNames));
                              setCardConflicts((list) => list.filter((x) => x.field !== c.field));
                            }}
                            className="border-accent bg-accent h-11 rounded-lg border px-3 text-[13px] font-medium text-white"
                          >
                            {c.from === 'linkedin' ? 'Use LinkedIn’s' : 'Use the card’s'}
                          </button>
                          <button
                            type="button"
                            aria-label={`Keep my ${c.field}: ${c.typed}`}
                            onClick={() =>
                              setCardConflicts((list) => list.filter((x) => x.field !== c.field))
                            }
                            className="border-field-line bg-surface text-ink h-11 rounded-lg border px-3 text-[13px] font-medium"
                          >
                            Keep mine
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                {fromLinkedin && profileLink?.kind === 'linkedin' ? (
                  <p className="text-ink-3 -mt-2 text-[13px]" role="status">
                    {fromLinkedin === 'busy'
                      ? 'Reading their LinkedIn…'
                      : fromLinkedin === 'filled'
                        ? 'From their LinkedIn (search result). Check it.'
                        : fromLinkedin === 'missing'
                          ? 'No profile details found. You can add their name if you know it.'
                          : 'Profile lookup unavailable. You can add their name if you know it.'}
                  </p>
                ) : null}
                {lookupEnabled ? (
                  <LookupPicker
                    failureLabel="LinkedIn search"
                    busyText="Looking for their LinkedIn…"
                    foundText="Is this them?"
                    emptyMessage="No match found. Paste their LinkedIn link or scan their QR."
                    filled={linkedin.trim() !== ''}
                    disabled={!profileSearchable(name, company)}
                    queryText={(b) => `${b.name}${b.company ? ` at ${b.company}` : ''}`}
                    path="/api/lookup/linkedin"
                    body={() => ({
                      name: name.trim(),
                      altName: altNameFor(name),
                      company: company.trim() || undefined,
                      ...pickedContext(),
                    })}
                    toItems={(response: ProfileLookup) =>
                      response.candidates.slice(0, 3).map((c) => ({
                        key: c.url,
                        checkUrl: c.url,
                        primary: c.headline.replace(/\s*\|\s*LinkedIn.*$/i, ''),
                        secondary: c.snippet || undefined,
                        badge: profileBadge(c.url === response.likelyUrl, c.label),
                        likely: c.url === response.likelyUrl,
                        value: c.url,
                      }))
                    }
                    timeoutMs={LINKEDIN_LOOKUP_TIMEOUT_MS}
                    retryInline={!canSearchAgain}
                    onPick={(url) => {
                      editLinkedin(url);
                      advance();
                    }}
                    onReady={setProfileApi}
                  />
                ) : null}
              </>
            }
            onManual={jumpToField}
            key={session.id}
            linkedin={linkedin}
            linkedinSaved={Boolean(linkedin.trim() && linkedin === baseline.linkedin)}
            linkedinNotice={linkedinNotice}
            confirm={(url) => {
              editLinkedin(url);
              void fillFromLinkedin(url);
            }}
            sessionId={session.id}
            scanEnabled={scanEnabled}
            fastScan={fastScan}
            onChoosePhoto={() => {
              latestPhoto.current = null;
              scanFilled.current = {};
              scanEdits.current = new Set();
            }}
            timingsEnabled={timingsEnabled}
            onScan={(card, fromQr, receipt) => {
              // Never overwrite typing: fill what is empty NOW, tick what agrees, ask about the rest.
              if (!mounted.current) return;
              let now = latest.current;
              const result = reconcileCard(
                {
                  name: now.name,
                  company: now.company,
                  email: now.email,
                  phone: now.phone,
                  website: now.website,
                  linkedin: now.linkedin,
                },
                card,
              );
              const f = result.fill;
              const edited = scanEdits.current;
              if (edited) {
                for (const field of edited) {
                  if (field !== 'memorable') delete f[field];
                }
              }
              if (card.linkedin) {
                const matched = result.matched.includes('linkedin');
                const replaces =
                  fromQr && sameValue('linkedin', baseline.linkedin, retakenLinkedin.current)
                    ? retakenLinkedin.current
                    : undefined;
                if (
                  f.linkedin &&
                  baseline.linkedin &&
                  !replaces &&
                  !sameValue('linkedin', baseline.linkedin, f.linkedin)
                ) {
                  now = { ...now, linkedin: baseline.linkedin };
                  setLinkedin(baseline.linkedin);
                  result.conflicts.push({
                    field: 'linkedin',
                    typed: now.linkedin.trim(),
                    card: f.linkedin,
                  });
                  delete f.linkedin;
                }
                if (fromQr && !edited?.has('linkedin') && (f.linkedin || matched)) {
                  if (capturing && !result.conflicts.length) {
                    advanced.current = true;
                    setTopics(true);
                  }
                  // A differently written copy of the same saved profile is unchanged.
                  if (sameValue('linkedin', f.linkedin ?? now.linkedin, baseline.linkedin)) {
                    setLinkedinNotice(QR_SAVED);
                  } else {
                    setLinkedinNotice(null);
                    qrSave.current = { url: f.linkedin ?? now.linkedin, replaces };
                  }
                } else if (!matched) {
                  qrSave.current = null;
                }
              }
              scanFilled.current = { ...f };
              // Another scan can finish before React commits these fills.
              latest.current = { ...now, ...f };
              if (f.name) setName(f.name);
              if (f.company) setCompany(f.company);
              if (f.email) setEmail(f.email);
              if (f.phone) setPhone(f.phone);
              if (f.website) setWebsite(f.website);
              if (f.linkedin) setLinkedin(f.linkedin);
              if (card.title && !edited?.has('memorable')) {
                setMemorable((m) => withJobTitle(m, card.title));
              }
              setCardSnap(card);
              setScanReceipt(
                receipt
                  ? { token: receipt, name: f.name ?? now.name, website: f.website ?? now.website }
                  : undefined,
              );
              setCardNames({ name: card.name, name_latin: card.name_latin });
              // The romanisation belongs to the card's name, so keep it only when that name went in.
              const scanned =
                f.name ?? (card.name && now.name.trim() === card.name ? card.name : null);
              setLatinName(
                card.name_latin && scanned ? { forName: scanned, alt: card.name_latin } : null,
              );
              setCardConflicts(result.conflicts);
              if (
                !result.conflicts.length &&
                !edited?.size &&
                (f.name || f.email || f.phone || f.linkedin)
              )
                advance();
              // The scan starts the lookups: the rep only taps the right answers below.
              const fullName = f.name ?? now.name.trim();
              const companyName = f.company ?? now.company.trim();
              // A LinkedIn QR gave the link: one search for it fills name, job title and company.
              const scannedLinkedin =
                f.linkedin ?? (result.matched.includes('linkedin') ? card.linkedin : null);
              if (card.linkedin && scannedLinkedin) void fillFromLinkedin(scannedLinkedin, edited);
              if (lookupEnabled) {
                // A QR code already gave us the link, so there is nothing to search for.
                if (
                  autoLookup &&
                  !searched.current &&
                  !card.linkedin &&
                  !now.linkedin.trim() &&
                  profileSearchable(fullName, companyName)
                ) {
                  searched.current = true;
                  setAskedFor(JSON.stringify([fullName, companyName]));
                  profileLookup.current?.run({
                    name: fullName,
                    altName: card.name_latin && scanned ? card.name_latin : undefined,
                    company: companyName || undefined,
                  });
                }
              }
            }}
          />
        </div>
        <div hidden={!topics} className={s.body}>
          <h1>
            <i>02</i>What did you talk about?
          </h1>
          <div className={s.say}>
            <textarea
              ref={publicNote}
              id="quick-note"
              rows={1}
              maxLength={1000}
              value={customProblems}
              onChange={(e) => setCustomProblems(e.target.value)}
              aria-label="Speak or type, shown to them"
              placeholder="Speak or type"
              dir="auto"
            />
            {speech.available ? (
              speech.phase.kind === 'recording' && speech.phase.mode === 'recap' ? (
                <SpeechRecordingBar recorder={speech} />
              ) : online ? (
                <SpeechMic recorder={speech} />
              ) : null
            ) : online && topics && editing && !saving ? (
              <VoiceRecap note={customProblems} append={setCustomProblems} />
            ) : null}
          </div>
          {speech.available && (
            <SpeechFeedback
              recorder={speech}
              note={customProblems}
              append={setCustomProblems}
              undo={canUndoSpeech ? undoSpeech : undefined}
            />
          )}
          {picked.length
            ? picked.map((x, i) => (
                <div className={s.pick} key={x}>
                  <b>{i + 1}</b>
                  <span>
                    {x}
                    {!i && <small>Leads their page</small>}
                  </span>
                  {i > 0 && (
                    <button
                      aria-label={'Move up ' + x}
                      onClick={() => setProblems(promote(picked, i))}
                    >
                      <ArrowUp size={20} aria-hidden="true" />
                    </button>
                  )}
                  <button aria-label={'Remove ' + x} onClick={() => toggleProblem(x)}>
                    <X size={20} aria-hidden="true" />
                  </button>
                </div>
              ))
            : null}
          <label className={s.mine}>
            <Lock size={16} />
            <Textarea
              id="memorable"
              placeholder="Only you"
              aria-label="Only you"
              dir="auto"
              rows={1}
              value={memorable}
              onChange={(e) => {
                markScanEdit('memorable');
                setMemorable(e.target.value);
              }}
              maxLength={500}
              aria-describedby="private-hint"
            />
            <p className="sr-only" id="private-hint">
              Private. Never shown on their page and never sent to AI.
              <br />
              Business details only. No health, religion or politics.
            </p>
          </label>
          {atLimit ? (
            'Five is the most. Remove one first.'
          ) : (
            <>
              {suggestions.length > 0 && <h2 className={s.label}>Did this come up too?</h2>}
              <div className={s.suggestions}>
                {suggestions.map((x) => (
                  <button key={x} onClick={() => toggleProblem(x)}>
                    <Plus size={16} aria-hidden="true" /> {x}
                  </button>
                ))}
                <button onClick={() => setSheet('own')}>
                  <Plus size={16} aria-hidden="true" /> Your own
                </button>
              </div>
            </>
          )}
          <button className={s.link} onClick={() => setSheet('more')}>
            More
          </button>
          {linkedinOnly && (
            <button className={s.link} onClick={() => setContactPrompt({})}>
              Add contact
            </button>
          )}
        </div>
        <footer ref={saveBar} className={s.footer}>
          {email && (
            <p className="min-w-0 break-all">
              <bdi>{email}</bdi>
            </p>
          )}
          {!reachable && savedJson && dirty && (
            <p role="status">{'No way to reach ' + (name || 'them') + ' yet.'}</p>
          )}
          {run?.notice && (run.notice.id !== session.id || run.busy) && (
            <div className={s.notice} role="status">
              <span>
                Saved #{run.count} ·{' '}
                {run.notice.photosKept
                  ? 'Photos still on phone'
                  : run.notice.phone
                    ? 'On this phone'
                    : run.notice.booked
                      ? 'Booked'
                      : 'Sent'}
              </span>{' '}
              ·{' '}
              <button
                disabled={run.busy || saving}
                onClick={() => {
                  speech.cancel();
                  run.undo();
                }}
              >
                Undo
              </button>
              {!run.notice.phone && (
                <button
                  type="button"
                  disabled={run.busy || saving}
                  onClick={() => {
                    speech.cancel();
                    run.undo();
                  }}
                >
                  Open
                </button>
              )}
            </div>
          )}
          {run?.error && <p role="alert">{run.error}</p>}
          {restored && dirty && <small>Restored your unsaved draft.</small>}
          {storageUnavailable ? (
            <p className="bg-warn-bg text-warn rounded-lg px-3 py-2.5 text-sm" role="alert">
              {"This phone can't keep a copy. Save before you leave."}
            </p>
          ) : null}
          {offline && !saving ? (
            <p
              className="bg-warn-bg text-warn rounded-lg px-3 py-2.5 text-sm font-medium"
              role="status"
            >
              {status.label}
            </p>
          ) : null}
          {error ? (
            <p
              className="bg-crit-bg text-crit rounded-lg px-3 py-2.5 text-sm font-medium"
              role="alert"
            >
              {error}
            </p>
          ) : null}

          {duplicate ? (
            <JoinCapture
              duplicate={duplicate}
              busy={saving}
              onJoin={() => void save(undefined, true, false, false, duplicate.id)}
              onBack={() => setDuplicate(null)}
            />
          ) : (
            <div className={s.row}>
              <button
                className={s.primary}
                disabled={saving || leaving || run?.busy || readingPhoto}
                onClick={() => void save()}
              >
                {capturing && !saving && linkedinNotice === QR_SAVED ? (
                  'Next person'
                ) : run?.notice ? (
                  <SaveLabel saved={run.notice.id}>{saving ? 'Saving…' : 'Save'}</SaveLabel>
                ) : saving ? (
                  'Saving…'
                ) : (
                  'Save'
                )}
              </button>
              {!topics && (
                <button className={s.next} onClick={() => setTopics(true)}>
                  {name || linkedin ? 'Looks right' : 'Next'}
                  <ChevronRight size={20} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </footer>
        <Sheet recording={recordingBar} open={sheet === 'type'} close={close} title="Who is it?">
          {sheet === 'type' && row}
        </Sheet>
        <Sheet
          recording={recordingBar}
          open={sheet === 'link'}
          close={close}
          title="Their LinkedIn link"
        >
          <Field
            label={linkedin.trim() ? 'LinkedIn ✓' : 'LinkedIn'}
            htmlFor="linkedin"
            action={
              connectHref ? (
                <a
                  href={connectHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Connect now: open their LinkedIn profile to send a connection request"
                  className={`${signal.label} ${signal.textAction} ${signal.textActionTight}`}
                >
                  Connect <ArrowUpRight size={16} aria-hidden="true" />
                </a>
              ) : canSearchAgain ? (
                <button
                  type="button"
                  onClick={() => profileLookup.current?.run()}
                  aria-label="Search again for their LinkedIn"
                  className={`${signal.label} ${signal.textAction} ${signal.textActionTight}`}
                >
                  Search again
                </button>
              ) : null
            }
          >
            <Input
              id="linkedin"
              type="url"
              inputMode="url"
              value={linkedin}
              onChange={(e) => {
                markScanEdit('linkedin');
                setFromLinkedin(null);
                editLinkedin(e.target.value);
              }}
              onPaste={(e) => {
                // A pasted profile link on a lead with no name yet: read the name from it.
                const pasted = classifyLink(e.clipboardData.getData('text'));
                if (pasted?.kind === 'linkedin' && !latest.current.name.trim())
                  void fillFromLinkedin(pasted.value);
              }}
              placeholder="https://linkedin.com/in/…"
            />
          </Field>
        </Sheet>
        <Sheet
          recording={recordingBar}
          open={sheet === 'own'}
          close={close}
          title="In your words"
          done={() => {
            const x = own.trim();
            if (x && !picked.includes(x) && !atLimit) {
              setExtra((prev) => [...prev, x]);
              toggleProblem(x);
            }
            setOwn('');
            close();
          }}
        >
          <input
            aria-label="Topic"
            maxLength={200}
            value={own}
            onChange={(e) => setOwn(e.target.value)}
          />
        </Sheet>
        <Sheet recording={recordingBar} open={sheet === 'more'} close={close} title="More">
          <Field label="WhatsApp or phone" htmlFor="phone">
            <Input
              id="phone"
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => {
                markScanEdit('phone');
                setPhone(e.target.value);
              }}
            />
          </Field>

          <Field label="Email" htmlFor="email">
            <Input
              id="email"
              type="email"
              inputMode="email"
              value={email}
              onChange={(e) => {
                markScanEdit('email');
                setEmail(e.target.value);
              }}
            />
          </Field>

          <Field label={website.trim() ? 'Website ✓' : 'Website'} htmlFor="website">
            <Input
              id="website"
              value={website}
              onChange={(e) => {
                markScanEdit('website');
                setWebsite(e.target.value);
              }}
              placeholder="e.g. theircompany.co.uk"
              inputMode="url"
              autoCapitalize="none"
              autoComplete="off"
            />
          </Field>
          {lookupEnabled &&
            company.trim().length >= 2 &&
            company.trim() !== searchedCompany &&
            !website.trim() && (
              <button
                className={s.pill}
                onClick={() => {
                  setSearchedCompany(company.trim());
                  siteLookup.current?.runIfChanged();
                }}
              >
                Find website
              </button>
            )}
          {lookupEnabled ? (
            <LookupPicker
              retryInline={false}
              failureLabel="Website search"
              busyText="Looking for their website…"
              foundText="Is this their site?"
              filled={website.trim() !== ''}
              disabled={company.trim().length < 2}
              queryText={(b) => String(b.name)}
              path="/api/lookup/company"
              body={() => ({ name: company.trim() })}
              toItems={(response: SiteLookup) =>
                response.candidates
                  .filter((c) => c.url === response.likelyUrl)
                  .map((c) => ({
                    key: c.url,
                    primary: c.domain,
                    secondary: c.title,
                    badge: c.url === response.likelyUrl ? 'Best match' : undefined,
                    likely: c.url === response.likelyUrl,
                    value: c.domain,
                  }))
              }
              onPick={setWebsite}
              onReady={setSiteApi}
            />
          ) : null}

          <EventPicker sessionId={session.id} eventId={session.event_id} events={events} />

          <label>
            Job title (only you)
            <input
              value={titleLine?.[1] ?? ''}
              onChange={(e) => {
                const title = e.target.value;
                const line = title ? 'Job title: ' + title : '';
                const next = titleLine
                  ? memorable.replace(/^Job title: .*$/m, () => line)
                  : [memorable, line].filter(Boolean).join('\n');
                if (next.length <= 500) {
                  markScanEdit('memorable');
                  setMemorable(next);
                }
              }}
            />
          </label>
          <label className="block text-sm">
            Conversation type
            <select
              className="block min-h-11 w-full rounded-lg border px-3"
              value={conversation(customProblems)?.intent ?? ''}
              onChange={(e) => {
                const mode = conversation(customProblems);
                const topic = mode ? (mode.topic ?? '') : customProblems;
                const key = e.target.value;
                setCustomProblems(
                  key ? key[0]!.toUpperCase() + key.slice(1) + ': ' + topic : topic,
                );
              }}
            >
              <option value="">Sales / general</option>
              {Object.keys(nextQuestion).map((key) => (
                <option
                  key={key}
                  value={key}
                  disabled={
                    (conversation(customProblems)?.topic ?? customProblems).length +
                      key.length +
                      2 >
                    1000
                  }
                >
                  {key[0]!.toUpperCase() + key.slice(1)}
                </option>
              ))}
            </select>
          </label>
          {speech.available ? (
            online &&
            sheet === 'more' && (
              <RecordBoth
                recorder={speech}
                began={() => {
                  setTopics(true);
                  close();
                }}
              />
            )
          ) : online ? (
            <AudioMemo visible={sheet === 'more'} key={`memo-${session.id}`} />
          ) : null}
          <NoteBox
            enabled={aiEnabled}
            value={customProblems}
            niches={extractionNiches}
            onFill={(fill) => applyNoteFill(fill).added}
          />
          {niches.length > 1 ? (
            <fieldset>
              <legend className="text-ink-2 text-sm font-medium">
                Their area (tick any that fit)
              </legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {niches.map(({ name }) => {
                  const selected = selectedNiches.includes(name);
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        const next = selected
                          ? selectedNiches.filter((x) => x !== name)
                          : [...selectedNiches, name];
                        // The saved value holds 80 characters: a tick that would be dropped is refused.
                        if (!selected && !nichesFit(next)) {
                          setError('That is too many areas to save. Untick one first.');
                          return;
                        }
                        setSelectedNiches(next);
                        // A tick can only stay while its chip is on screen.
                        const visible = chipProblemsForAll(niches, next, fallbackProblems);
                        setProblems((current) => keepVisible(current, visible));
                      }}
                      className={`shrink-0 rounded-full border px-3 py-2 text-left text-[13px] font-medium ${
                        selected
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-line bg-surface text-ink-2'
                      }`}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ) : null}

          {quickSelect.length > 0 && (
            <QuickWheel
              options={quickSelect}
              disabled={saving || leaving}
              onJump={jumpToField}
              selected={picked}
              onToggle={toggleProblem}
            />
          )}
          {scanEnabled && (
            <>
              <button
                className={s.pill}
                onClick={() => {
                  close();
                  profilePhoto.current?.();
                }}
              >
                Read LinkedIn screenshot
              </button>
              <p>Ask permission first. Images without a contact QR go to the AI reader.</p>
            </>
          )}
          {editing && card}
          {justRegistered && cardCode ? (
            <p className="bg-ok-bg text-ok mt-4 rounded-lg px-3 py-2.5 text-sm font-medium">
              Registered. Save a name and a way to reach them before you part.
            </p>
          ) : null}

          {restored ? (
            <p className="bg-surface-2 text-ink-2 mt-4 rounded-lg px-3 py-2.5 text-sm font-medium">
              Restored your unsaved draft.
            </p>
          ) : null}

          {cardCode && canReturn ? (
            <button
              type="button"
              onClick={() => void undoRegistration()}
              disabled={leaving}
              className="text-ink-3 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink-2 mt-2 min-h-11 text-sm underline underline-offset-2"
            >
              Put this card back in stock
            </button>
          ) : cardCode ? (
            <p className="text-ink-2 my-2 text-sm">
              {seen
                ? 'Page opened. Use a fresh card for the next person.'
                : dirty || saving || offline
                  ? 'Finish this contact before switching cards.'
                  : 'This card is linked to a contact. Use a fresh card for the next person.'}
            </p>
          ) : null}
          {canContact && (
            <LeadContactActions
              name={name || 'this lead'}
              phone={phone}
              email={email}
              submittedPhone={session.prospect_submitted_phone}
              submittedEmail={session.prospect_submitted_email}
            />
          )}
          {hasConversation(session) ? (
            <EnrichmentStatus
              status={session.enrichment_status}
              onRegenerate={regenerate}
              draft={!session.card_id}
            />
          ) : (
            <p className="border-line-soft text-ink-2 border-t pt-3 text-[13px]" role="status">
              {CONVERSATION_REQUIRED}
            </p>
          )}

          {session.details_completed_at || !session.card_id ? (
            <>
              {session.rep_pitch ? (
                <p className="text-ink-3 mt-3 text-[13px]">
                  You edited their pitch, so saving or rewriting keeps your version. Use Restore
                  original on the preview to switch back.
                </p>
              ) : null}

              <details className={signal.moreDetails}>
                <summary>
                  <span>Remove contact</span>
                  <ChevronDown size={16} aria-hidden="true" />
                </summary>
                <div className="flex flex-col gap-4 pb-4">
                  {session.card_id ? (
                    <button
                      type="button"
                      onClick={removeContact}
                      disabled={leaving}
                      className="text-crit mt-2 self-center text-[13px] underline underline-offset-2"
                    >
                      Remove contact and retire card
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={deleteSession}
                    disabled={leaving}
                    className="text-ink-3 [@media(hover:hover)_and_(pointer:fine)]:hover:text-crit self-center text-[13px] underline underline-offset-2"
                  >
                    Delete this contact completely
                  </button>
                </div>
              </details>
            </>
          ) : null}

          {error && <p role="alert">{error}</p>}
        </Sheet>
        <Sheet
          recording={recordingBar}
          open={!!contactPrompt}
          close={() => setContactPrompt(null)}
          title="How can you reach them?"
          plain
        >
          <button
            className={s.pill}
            onClick={() => {
              setContactPrompt(null);
              setSheet('type');
            }}
          >
            Add phone or email
          </button>
          <ShowQr label="Show my QR" variant="secondary" />
          <button
            className={s.pill}
            onClick={() =>
              void save(contactPrompt?.destination, true, false, contactPrompt?.resolveConflict)
            }
          >
            Save anyway
          </button>
        </Sheet>
      </div>
    </div>
  );
}
/** The heading and Read all share a line, so the follow-up stays high on the screen. */
function PageText({ text, children }: { text: string; children: React.ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, expand] = useState(false);
  const [long, measure] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || expanded) return;
    const update = () => measure(node.scrollHeight > node.clientHeight + 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded]);
  return (
    <>
      <div className={s.pageHead}>
        {children}
        {long && (
          <button className={s.link} aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded ? 'Show less' : 'Read all'}
          </button>
        )}
      </div>
      {text && (
        <p dir="auto" className={expanded ? undefined : s.clamped} ref={ref}>
          {text}
        </p>
      )}
    </>
  );
}
function Sheet({
  open,
  title,
  children,
  close,
  done,
  plain,
  recording,
}: {
  open: boolean;
  title: string;
  children: React.ReactNode;
  close: () => void;
  done?: () => void;
  plain?: boolean;
  recording?: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (open && !dialog?.open) dialog?.showModal();
    if (!open && dialog?.open) dialog.close();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={s.sheet}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className={s.stack}>
        {open && recording}
        <b>{title}</b>
        {children}
        {!plain && (
          <button className={s.primary} onClick={done ?? close}>
            Done
          </button>
        )}
      </div>
    </dialog>
  );
}
/**
 * What the prospect will see right now, in the rep's terms, and a way to try
 * again (§15.2 re-enrich). A `failed` session is not an emergency — the prospect
 * gets the template pitch and cannot tell — so this informs rather than alarms.
 */
function EnrichmentStatus({
  status,
  onRegenerate,
  draft,
}: {
  status: string;
  onRegenerate: () => void;
  draft: boolean;
}) {
  const router = useRouter();
  // Re-reads the lead until the pitch lands; status changes restart (or stop) the polling.
  useEffect(() => startPitchRefresh(status, () => router.refresh()), [status, router]);
  const label = draft
    ? status === 'completed'
      ? 'Draft pitch ready.'
      : status === 'failed'
        ? 'The draft could not be completed or did not pass the quality checks. Try rewriting it.'
        : 'Writing a draft pitch. About 30 seconds.'
    : status === 'completed'
      ? 'Page ready'
      : status === 'failed'
        ? 'Their page is using the standard note because the tailored draft could not be completed or did not pass the quality checks.'
        : 'Their page is being put together.';

  return (
    <div className="border-line-soft text-ink-2 flex items-center justify-between gap-3 border-t pt-3 text-[13px]">
      <span className={signal.label}>{label}</span>
      {status === 'completed' || status === 'failed' ? (
        <button
          type="button"
          onClick={() => onRegenerate()}
          className={`${signal.label} ${signal.textAction} ${signal.textAccent} shrink-0`}
        >
          Rewrite
        </button>
      ) : null}
    </div>
  );
}

/** File this contact under a different event. Hidden when there is only one to pick. */
function EventPicker({
  sessionId,
  eventId,
  events,
}: {
  sessionId: string;
  eventId: string;
  events: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useRun();
  if (events.length < 2) return null;
  async function change(next: string) {
    if (next === eventId) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/api/sessions/${sessionId}/event`, 'POST', { event_id: next });
      if (run) run.refresh();
      else router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not move this contact.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={signal.selectField}>
      <label htmlFor="event-picker" className={signal.label}>
        Event
      </label>
      <select
        id="event-picker"
        value={eventId}
        disabled={busy}
        onChange={(e) => void change(e.target.value)}
        className="text-ink w-full text-base"
      >
        {events.map((event) => (
          <option key={event.id} value={event.id}>
            {event.name}
          </option>
        ))}
      </select>
      {error ? <p className="text-crit mt-1 text-[13px]">{error}</p> : null}
    </div>
  );
}

/** Hands the keyboard back so the form is visible again. */
function dismissKeyboard() {
  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) active.blur();
}

/** A photo of their business card fills what is still empty. The photo is read, not stored. */
function CardScan({
  reader,
  reading,
  onKeep,
  onRetake,
  profilePhoto,
  active,
  small,
  fields,
  onType,
  onLink,
  onManual,
  linkedin,
  linkedinSaved,
  linkedinNotice,
  confirm,
  sessionId,
  scanEnabled,
  fastScan,
  onChoosePhoto,
  timingsEnabled,
  onScan,
}: {
  reader: React.RefObject<((file: File, profile: boolean) => Promise<boolean | undefined>) | null>;
  reading: (value: boolean) => void;
  onKeep: (photo: KeptPhoto) => void;
  sessionId: string;
  scanEnabled: boolean;
  profilePhoto: React.RefObject<(() => void) | null>;
  active: boolean;
  small: boolean;
  fields: React.ReactNode;
  onRetake: () => void;
  onType: () => void;
  onLink: () => void;
  fastScan: boolean;
  onChoosePhoto: () => void;
  timingsEnabled?: boolean;
  linkedin: string;
  linkedinSaved: boolean;
  linkedinNotice: string | null;
  onManual: (id: 'email' | 'linkedin' | 'phone') => void;
  confirm: (url: string) => void;
  onScan: (card: ScanFields, fromQr?: boolean, receipt?: string) => void;
}) {
  const [retry, setRetry] = useState<File | null>(null);
  const [isProfile, setIsProfile] = useState(false);

  const visible = useRef(active);
  useLayoutEffect(() => {
    visible.current = active;
  }, [active]);
  const profileMode = useRef(false);
  const gallery = useRef<HTMLInputElement>(null);

  useEffect(() => {
    profilePhoto.current = () => {
      profileMode.current = true;
      gallery.current?.click();
    };
    return () => {
      profilePhoto.current = null;
    };
  }, [profilePhoto]);
  const [scanning, setScanning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [checkLink, setCheckLink] = useState<string | null>(null);

  // A scan that finishes after the rep left this card (or moved to another) is dropped.
  const epoch = useRef(0);
  useEffect(() => {
    epoch.current += 1;
    return () => {
      // Undo may suspend this scanner and later resume it with the same retry file.
      setScanning(false);
      epoch.current += 1;
    };
  }, [sessionId]);

  useLayoutEffect(() => {
    reader.current = (file, profile) => read(file, profile, false, true);
    return () => {
      reader.current = null;
    };
  });
  useEffect(() => {
    reading(scanning);
  }, [reading, scanning]);
  async function scan(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    onChoosePhoto();
    await read(file, profileMode.current);
  }
  async function read(file: File, profile: boolean, automatic = false, fromKept = false) {
    let shrunk: Blob | undefined;
    const timing = browserTiming(timingsEnabled === true, 'scan');
    let outcome: 'ok' | 'error' | 'empty' = 'error';
    setIsProfile(profile);
    const mine = ++epoch.current;
    setRetry(fromKept ? null : file);
    const stale = () => epoch.current !== mine;
    setScanning(true);
    setMessage(null);
    setCheckLink(null);
    try {
      // A QR code is read here, free, before any photo is uploaded.
      timing?.step('qr_read');
      let qr: Awaited<ReturnType<typeof readQrFromPhoto>>;
      try {
        qr = await readQrFromPhoto(file);
      } catch {
        qr = { kind: 'unknown' };
      }
      timing?.endStep();
      if (stale()) return;
      if (navigator.onLine === false) {
        if (!fromKept) {
          try {
            shrunk = await shrinkToJpeg(file, 1400);
          } catch {
            shrunk = file;
          }
        }
        if (stale()) return;

        if (!fromKept)
          onKeep({ purpose: profile ? 'profile' : 'business_card', blob: shrunk ?? file });
        setRetry(null);
        if (qr.kind === 'linkedin') onScan({ ...NO_CARD, linkedin: qr.url }, true);
        else if (qr.kind === 'vcard') onScan({ ...qr.card, linkedin: qr.linkedin }, true);
        else setMessage("No signal. We'll keep the photo.");
        return;
      }
      if (qr.kind === 'linkedin') {
        outcome = 'ok';
        setRetry(null);
        onScan({ ...NO_CARD, linkedin: qr.url }, true);
        return true;
      }
      if (qr.kind === 'vcard') {
        outcome = 'ok';
        setRetry(null);
        onScan({ ...qr.card, linkedin: qr.linkedin }, true);
        setCheckLink(qr.checkLink ?? null);
        setMessage('From their contact QR. Check the details.');
        return true;
      }
      if (qr.kind === 'link' && isShortLink(new URL(qr.url))) {
        outcome = 'ok';
        setRetry(null);
        setCheckLink(qr.url);
        return;
      }
      if (!scanEnabled) {
        outcome = 'empty';
        setMessage('No LinkedIn or contact QR found. Try a clearer photo or type their details.');
        return;
      }
      timing?.step('shrink');
      const blob = await shrinkToJpeg(file, 1400);
      shrunk = blob;
      timing?.endStep();
      if (stale()) return;
      if (
        automatic &&
        (!visible.current || document.hidden || document.querySelector('dialog[open]'))
      ) {
        setMessage('Scan paused. Tap Try again to read the photo.');
        return;
      }
      timing?.step('upload_wait');
      const params = new URLSearchParams({ session_id: sessionId });
      if (profile) params.set('source', 'profile');
      const { scan_receipt: receipt, ...read } = await apiUpload<
        ScanFields & { scan_receipt?: string }
      >('/api/capture/card?' + params, blob, {
        timeoutMs: CARD_UPLOAD_TIMEOUT_MS,
      });
      timing?.endStep();
      if (stale()) return;
      // A plain link in a QR is only a website to offer; the photo may still be a whole card.
      const card =
        qr.kind === 'link'
          ? { ...read, website: read.website ?? cleanWebsite(new URL(qr.url).hostname) }
          : read;
      const found = [
        card.linkedin,
        card.name,
        card.company,
        card.email,
        card.phone,
        card.website,
      ].filter(Boolean).length;
      outcome = found > 0 ? 'ok' : 'empty';
      if (found > 0) {
        setRetry(null);
        onScan(card, false, receipt);
      }
      setMessage(
        found > 0
          ? profile
            ? 'Check the profile details before saving. Only visible information was requested.'
            : null
          : 'Could not read that card. Try again in better light, or type it.',
      );
      return found > 0;
    } catch (error) {
      if (stale()) return;
      if (error instanceof NetworkError) {
        if (!fromKept)
          onKeep({ purpose: profile ? 'profile' : 'business_card', blob: shrunk ?? file });
        setRetry(null);
        setMessage("No signal. We'll keep the photo.");
        return;
      }
      const code = error instanceof ApiError ? error.message : '';
      setMessage(
        dailyLimitMessage(error)
          ? `${dailyLimitMessage(error)} Type the details instead.`
          : code === 'rate_limited'
            ? 'That is a lot of scans. Try again in a few minutes, or type it.'
            : code === 'scan_unavailable' || code === 'scan_not_configured'
              ? 'The card reader is not working right now. Type the details instead.'
              : 'Could not read that card. Fill the form below instead.',
      );
    } finally {
      if (!stale()) setScanning(false);
      timing?.finish(stale() ? 'stale' : outcome);
    }
  }

  return (
    <>
      <CameraView
        reading={scanning}
        onRetake={() => {
          epoch.current++;
          setScanning(false);
          setRetry(null);
          setCheckLink(null);
          setMessage(null);
          onRetake();
        }}
        id={sessionId}
        small={small}
        paid={scanEnabled && (typeof navigator === 'undefined' || navigator.onLine !== false)}
        active={active && !scanning}
        onPhoto={(f, automatic) => {
          onChoosePhoto();
          void read(f, false, automatic);
        }}
        onCode={(qr) => {
          onChoosePhoto();
          setMessage(null);
          setCheckLink(null);
          if (qr.kind === 'linkedin') onScan({ ...NO_CARD, linkedin: qr.url }, true);
          if (qr.kind === 'vcard') {
            onScan({ ...qr.card, linkedin: qr.linkedin }, true);
            setCheckLink(qr.checkLink ?? null);
          }
          if (qr.kind === 'link') setCheckLink(qr.url);
        }}
      />
      {scanning && <p role="status">Reading photo…</p>}
      {fields}
      <div className={s.row}>
        <button className={s.pill} onClick={onLink}>
          LinkedIn link
        </button>
        <button className={s.pill} onClick={onType}>
          Type it
        </button>
        <button
          className={s.pill}
          disabled={scanning}
          onClick={() => {
            profileMode.current = false;
            gallery.current?.click();
          }}
        >
          Photos
        </button>
      </div>
      <input ref={gallery} hidden type="file" accept="image/*" onChange={scan} />
      <ScanRecovery
        sessionId={sessionId}
        file={scanning ? null : retry}
        profile={isProfile}
        showCurrentPhoto={fastScan}
        onRetry={(f, profile) => void read(f, profile)}
        scanning={scanning}
      />
      {!scanning && retry && (
        <div className="text-sm">
          <div
            role="group"
            aria-label="Enter contact details manually"
            className="flex flex-wrap gap-2"
          >
            {(
              [
                ['linkedin', 'Paste LinkedIn'],
                ['email', 'Enter email'],
                ['phone', 'Enter phone'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="border-field-line min-h-11 rounded-lg border px-2"
                onClick={() => onManual(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <p>Unsaved photos disappear when you leave or choose another image.</p>
          <button
            type="button"
            className="mr-4 min-h-11 underline"
            onClick={() => read(retry, isProfile)}
          >
            {fastScan ? 'Try again' : 'Retry photo'}
          </button>
          <a
            className="mr-4 underline"
            href="#"
            onClick={(e) => {
              e.preventDefault();
              const url = URL.createObjectURL(retry);
              const a = document.createElement('a');
              a.href = url;
              a.download = retry.name;
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 30000);
            }}
          >
            Download separate copy
          </a>
          <button
            type="button"
            className="min-h-11 underline"
            onClick={() => {
              setRetry(null);
              setMessage(null);
            }}
          >
            Clear current photo
          </button>
        </div>
      )}
      {(retry || linkedin.trim()) && (
        <LinkedInScanDesk
          status={retry && !scanning ? 'scan_failed' : 'idle'}
          value={linkedin}
          saved={linkedinSaved}
          notice={linkedinNotice ?? undefined}
          onConfirm={confirm}
        />
      )}
      {checkLink ? (
        <a
          className="text-ink-2 text-sm underline"
          href={checkLink}
          target="_blank"
          rel="noopener noreferrer"
        >
          Check link ({new URL(checkLink).hostname})
        </a>
      ) : null}
      {message ? (
        <p className="text-ink-2 mt-2 text-[13px]" role="status">
          {message}
        </p>
      ) : null}
    </>
  );
}
function NoteBox({
  enabled,

  value,

  niches,
  onFill,
}: {
  enabled: boolean;

  value: string;

  niches: { name: string; problems: string[] }[];
  /** Applies the fill; returns how many problems were really ticked. */
  onFill: (fill: NoteFill) => number;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // A slow answer for words the rep has since edited, or for a screen they left, is dropped.
  const current = useRef(value);
  useEffect(() => {
    current.current = value;
  });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function run() {
    dismissKeyboard();
    const asked = value;
    const stale = () => !mounted.current || current.current !== asked;
    setBusy(true);
    setMessage(null);
    try {
      const fill = await apiSend<NoteFill>('/api/capture/note', 'POST', {
        line: asked.slice(0, 4000),
        niches,
      });
      if (stale()) return;
      const added = onFill(fill);
      const parts = [
        fill.name ? 'name' : null,
        fill.company ? 'company' : null,
        added > 0 ? `${added} problem${added === 1 ? '' : 's'}` : null,
      ].filter(Boolean);
      if (parts.length > 0) {
        setMessage(
          `Ticked or filled ${parts.join(', ')}. Your words are still in the box. Check it, then save.`,
        );
      } else {
        setMessage(
          'Nothing matched a chip. Your words are still in the box: tap Save to keep them.',
        );
      }
    } catch (error) {
      if (stale()) return;
      const code = error instanceof ApiError ? error.message : '';
      setMessage(
        dailyLimitMessage(error)
          ? `${dailyLimitMessage(error)} Your words are still in the box: tap Save to keep them.`
          : code === 'model_not_configured' || code === 'ai_unavailable'
            ? 'The AI isn’t available right now. Your words are still in the box: tap Save to keep them.'
            : 'Could not sort that. Your words are still in the box: tap Save to keep them.',
      );
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <section>
      {' '}
      {enabled && value.trim().length >= 3 ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run()}
          className="text-ink-2 mt-1.5 min-h-11 text-[13px] font-medium underline underline-offset-2"
        >
          {busy ? 'Reading…' : 'Fill from note'}
        </button>
      ) : null}
      {message ? (
        <p className="text-ink-2 mt-2 text-[13px]" role="status">
          {message}
        </p>
      ) : null}
    </section>
  );
}

function readStoredDraft(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

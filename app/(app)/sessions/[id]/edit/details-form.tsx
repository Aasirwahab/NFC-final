'use client';

import { RepBack } from '../../../rep-header-actions';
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
import { conversation, nextQuestion } from '@/lib/domain/conversation';
import { LinkedInScanDesk } from '@/components/scan-desk';
import { ShowQr } from '@/components/show-qr';
import { Camera, ChevronDown, CreditCard, Eye, Flame, Lock } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { startPitchRefresh } from './pitch-refresh';
import { onConfirmedName, openNote } from './lead-form-bridge';
import { hasContact, leadSaveError } from '@/lib/capture/lead-validation';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/field';
import { COLOUR_HEX, type ColourTag } from '@/lib/domain/colours';
import type { Niche } from '@/lib/db/rep';
import type { Row } from '@/lib/db/types';
import { LookupPicker, type LookupPickerApi } from '@/components/lookup-picker';
import { shrinkToJpeg } from '@/lib/browser/image';
import { CONVERSATION_REQUIRED, hasConversation } from '@/lib/domain/pitch';
import { savedMessage } from '@/lib/capture/saved-message';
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
  visibleChips,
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
import { ActiveTab, LeadTabs, useLeadTab } from '../lead-tabs';
import { ConnectCard } from '../connect-card';
import { LeadContactActions } from '../../../lead-contact-actions';
import signal from '../../../signal.module.css';

type SaveDestination = 'dashboard' | 'preview';
type Session = Row<'sessions'>;

const QR_TAP_SAVE = 'LinkedIn on this phone. Tap Save.';
const QR_ADD_NAME = 'LinkedIn on this phone. Add their name, then Save.';
const QR_OFFLINE = 'No signal. LinkedIn is on this phone.';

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
  lookupEnabled,
  scanEnabled,
  fastScan = false,
  timingsEnabled,
  aiEnabled,
  justRegistered,
  reach,
  lead,
  booking,
  hot = false,
  initialTab = 'details',
  recoverySearch = false,
  hasFollowUp = false,
  children,
}: {
  session: Session;
  niches: Niche[];
  /** The rep's playbook problems, offered as chips when the event has none of its own. */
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
  justRegistered: boolean;
  /** The "Reach by" follow-up block; when present it replaces the channel shortcut icons. */
  reach?: React.ReactNode;
  /** The top of the Follow up tab: where they met, the open ask, the progress bar. */
  lead?: React.ReactNode;
  /** Mark as booked, under the progress bar. */
  booking?: React.ReactNode;
  /** The lead has been viewed and nothing is asked or booked: the board's Hot group. */
  hot?: boolean;
  /** The tab the server chose: ?tab= if given, else Follow up when there is something to follow up. */
  initialTab?: 'follow' | 'details';
  recoverySearch?: boolean;
  hasFollowUp?: boolean;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const [tab, selectTab] = useLeadTab(initialTab, hasFollowUp);
  // A tab change can hide the control that had focus (Back, "Add one in Details", the dock):
  // focus then goes to the tab now on show, not to the page.
  const shownTab = useRef(tab);
  useEffect(() => {
    if (shownTab.current === tab) return;
    shownTab.current = tab;
    const active = document.activeElement;
    if (!active || active === document.body || active.closest('[hidden]'))
      document.querySelector<HTMLElement>('nav[aria-label="Lead"] [aria-current="page"]')?.focus();
  }, [tab]);

  const [name, setName] = useState(session.prospect_name ?? '');
  const [company, setCompany] = useState(session.prospect_company ?? '');
  const [website, setWebsite] = useState(session.prospect_website ?? '');
  const [email, setEmail] = useState(session.prospect_email ?? '');
  const [phone, setPhone] = useState(session.prospect_phone ?? '');
  const [linkedin, setLinkedin] = useState(session.linkedin_url ?? '');
  const moreDetails = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (website.trim() && moreDetails.current) moreDetails.current.open = true;
  }, [website]);
  // The website check links here with #website: open its field before scrolling.
  useEffect(() => {
    if (window.location.hash === '#email') jumpToField('email');
    if (window.location.hash === '#company') jumpToField('company');
    if (window.location.hash !== '#website' || !moreDetails.current) return;
    moreDetails.current.open = true;
    document.getElementById('website')?.scrollIntoView({ block: 'center' });
  }, []);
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
    const resize = new ResizeObserver(() => {
      form.style.setProperty('--save-bar-height', `${bar.offsetHeight}px`);
    });
    resize.observe(bar);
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
      resize.disconnect();
      viewport?.removeEventListener('resize', placeAboveKeyboard);
      viewport?.removeEventListener('scroll', placeAboveKeyboard);
      form.style.removeProperty('--save-bar-inset');
      form.style.removeProperty('--save-bar-safe');
    };
  }, []);

  // Track edits even when the rep types and then clears the field before the scan returns.
  const scanEdits = useRef(new Set<ReconciledField | 'memorable'>());
  function markScanEdit(field: ReconciledField | 'memorable') {
    scanEdits.current.add(field);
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
  const busyRef = useRef(false);
  const qrSave = useRef<{ url: string; sent?: string; waiting?: boolean } | null>(null);
  const [linkedinNotice, setLinkedinNotice] = useState<string | null>(null);
  const focusContactPrompt = useCallback((node: HTMLDivElement | null) => node?.focus(), []);
  const [contactPrompt, setContactPrompt] = useState<{ destination?: SaveDestination } | null>(
    null,
  );
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The last save never reached the server (no signal): the draft stays on this phone and the retry runs here.
  const [offline, setOffline] = useState<{ allowNoContact: boolean } | null>(null);
  // The form as it was when last saved. "Saved" holds only while the form still matches it.
  const [savedJson, setSavedJson] = useState<string | null>(null);
  // What the server did with the pitch job on the last save, for the line under the form.
  const [savedStatus, setSavedStatus] = useState<string | null>(null);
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
  useEffect(() => {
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

  useEffect(() => {
    if (!recoverySearch || tab !== 'details') return;
    return startRecoverySearch(() => {
      jumpToField('linkedin');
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
    lookupEnabled && !session.details_completed_at && !savedJson && !recoverySearch;
  const searchOnLeave = (which: 'name' | 'company') => {
    if (!autoLookup) return;
    if (which === 'company') siteLookup.current?.runIfChanged();
    if (profileSearchable(name, company)) profileLookup.current?.runIfChanged();
  };

  // Searches also start on their own after a short pause in typing, so the rep never has
  // to tap anything; runIfChanged skips a question already asked or a field already filled.
  useEffect(() => {
    if (!autoLookup) return;
    const timer = setTimeout(() => {
      if (company.trim().length >= 2) siteLookup.current?.runIfChanged();
      if (profileSearchable(name, company)) profileLookup.current?.runIfChanged();
    }, 1200);
    return () => clearTimeout(timer);
  }, [name, company, autoLookup]);

  const quickSelect = useMemo(() => {
    const suggestions = chipProblemsForAll(niches, selectedNiches, fallbackProblems);
    // A saved selection from the older cross-area list stays removable without
    // becoming a suggestion for other leads or getting lost on an unrelated edit.
    const alreadySelected = session.problems.filter(
      (problem) => problems.includes(problem) && !suggestions.includes(problem),
    );
    return [...suggestions, ...alreadySelected];
  }, [niches, selectedNiches, fallbackProblems, problems, session.problems]);

  useEffect(() => {
    const ticked = keepVisible(problems, quickSelect).slice(0, MAX_TICKED_PROBLEMS);
    contextRef.current = {
      ...(selectedNiches.length > 0 ? { niche: selectedNiches.join(', ').slice(0, 80) } : {}),
      ...(ticked.length > 0 ? { problems: ticked } : {}),
    };
  });

  // Long chip lists stay short on screen: ticked chips first, the rest behind "Show more".
  const [moreProblems, setMoreProblems] = useState(false);
  const [areasOpen, setAreasOpen] = useState(false);
  const problemChips = visibleChips(quickSelect, problems, moreProblems);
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
    if (linkedinRequest.current !== mine) return; // superseded: the newer request owns the note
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
    if (result.fill.name && !edited?.has('name')) setName(result.fill.name);
    if (result.fill.company && !edited?.has('company')) setCompany(result.fill.company);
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
    (session.details_completed_at || savedJson || recoverySearch) &&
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

  function toggleProblem(problem: string) {
    setProblems((current) => {
      if (current.includes(problem)) return current.filter((p) => p !== problem);
      // Over the limit, a new tick is refused: the hint under the chips says why.
      if (keepVisible(current, quickSelect).length >= MAX_TICKED_PROBLEMS) return current;
      return [...current, problem];
    });
  }

  function jumpToField(id: 'name' | 'company' | 'email' | 'linkedin' | 'phone' | 'quick-note') {
    if (typeof document === 'undefined') return;
    const field = document.getElementById(id);
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'center' });
  }

  const submitted = {
    submittedEmail: session.prospect_submitted_email,
    submittedPhone: session.prospect_submitted_phone,
  };
  const reachable = hasContact({ phone, email, linkedin, ...submitted });
  if (reachable && contactPrompt) setContactPrompt(null);
  const noReach = !reachable && Boolean(dirty || savedJson || session.details_completed_at);
  const currentHasTopic = hasConversation({ problems, custom_problems: customProblems });
  const serverHasTopic =
    hasConversation({
      problems: baseline.problems,
      custom_problems: baseline.customProblems,
    }) || hasConversation(session);

  async function save(destination?: SaveDestination, allowNoContact = false, automatic = false) {
    const departed = () =>
      !mounted.current ||
      pageLeft.current ||
      leavingRef.current ||
      Boolean((window as { insignarClosing?: boolean }).insignarClosing);
    if (busyRef.current || (typeof window !== 'undefined' && departed())) return;
    const invalid = leadSaveError({
      ...draftNow,
      note: memorable,
      topic: customProblems,
    });
    const payload = {
      prospect_name: name,
      prospect_company: company,
      prospect_website: website,
      prospect_email: email,
      prospect_phone: phone,
      linkedin_url: linkedin,
      niche,
      problems: keepVisible(problems, quickSelect).slice(0, MAX_TICKED_PROBLEMS),
      custom_problems: customProblems,
      memorable_info: memorable,
    };
    const request = automatic ? qrSave.current : null;
    if (!invalid && !reachable && !allowNoContact) {
      qrSave.current = null;
      setContactPrompt({ destination });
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
        currentHasTopic || serverHasTopic
          ? QR_TAP_SAVE
          : !navigator.onLine
            ? QR_OFFLINE
            : !name.trim() ||
                invalid ||
                !grandfatherLinks(payload, {
                  linkedin_url: session.linkedin_url,
                  prospect_website: session.prospect_website,
                })
              ? QR_ADD_NAME
              : null;
      if (reason) {
        request.waiting = reason === QR_OFFLINE;
        if (!request.waiting) qrSave.current = null;
        setLinkedinNotice(reason);
        if (request.sent) setError('Changes are not saved yet. Tap Save.');
        writeDraft(draftNow, baseline);
        return;
      }
    } else if (invalid) {
      setError(invalid);
      jumpToField(phone.trim() ? 'phone' : 'name');
      return;
    }
    if (!automatic) {
      setContactPrompt(null);
      qrSave.current = null;
    }
    setLinkedinNotice(null);
    const sent = formJson;
    const sentDraft = draftNow;
    // Another tab may write a newer draft to the same key while this save is in flight.
    const storedAtStart = readStoredDraft(draftKey);
    const timing = browserTiming(timingsEnabled === true, 'save');
    let outcome: 'ok' | 'error' = 'error';
    busyRef.current = true;
    setSaving(true);
    setError(null);

    try {
      const response = await apiSend<{ session?: { enrichment_status?: string | null } }>(
        `/api/sessions/${session.id}`,
        'PATCH',
        payload,
        { timeoutMs: SAVE_TIMEOUT_MS },
      );

      outcome = 'ok';
      if (
        !mounted.current ||
        leavingRef.current ||
        (typeof window !== 'undefined' && (window as { insignarClosing?: boolean }).insignarClosing)
      )
        return;
      // A later commit can contain edits made while this PATCH was in flight.
      // Measure those edits against what the server just saved, then send them in order.
      setOffline(null);
      setBaseline(sentDraft);
      setSavedJson(sent);
      setSavedStatus(response?.session?.enrichment_status ?? null);
      if (request) request.sent = sent;
      if (formRef.current !== sent || (!automatic && qrSave.current)) {
        if (!automatic || (request && qrSave.current !== request))
          setError('Changes are not saved yet. Tap Save.');
        return;
      }
      flushPendingDraft.current = null;
      const storedNow = readStoredDraft(draftKey);
      if (storedNow === storedAtStart || storedNow === lastWrittenDraft.current) clearDraft();
      if (typeof window !== 'undefined' && departed()) return;
      const returnUrl =
        typeof window !== 'undefined' && window.location?.href
          ? new URL(window.location.href)
          : null;
      if (
        destination !== 'preview' &&
        returnUrl?.searchParams.get('return') === 'follow' &&
        email.trim() &&
        hasFollowUp
      ) {
        returnUrl.searchParams.delete('return');
        returnUrl.searchParams.set('tab', 'follow');
        window.history.replaceState(null, '', returnUrl.pathname + returnUrl.search);
        selectTab('follow');
        router.refresh();
      } else if (destination)
        router.push(destination === 'dashboard' ? '/dashboard' : `/sessions/${session.id}/preview`);
      else {
        router.refresh();
        if (linkedin.trim() && linkedin !== session.linkedin_url)
          setTimeout(() => {
            if (!departed()) router.refresh();
          }, 2000);
      }
    } catch (caught) {
      if (!mounted.current || leavingRef.current) return;
      // A fast server rejection can beat the 400 ms draft timer. Preserve edits
      // immediately, but never revive a closing lead or replace newer work.
      if (
        dirty &&
        mayWriteFailedDraft(
          formRef.current,
          sent,
          readStoredDraft(draftKey),
          storedAtStart,
          Boolean((window as { insignarClosing?: boolean }).insignarClosing),
        )
      )
        writeDraft(sentDraft, baseline);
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

  async function regenerate() {
    setError(null);
    try {
      await apiSend(`/api/sessions/${session.id}/re-enrich`, 'POST');
      // Not a save: edits still unsent stay unsent, and Save stays offered.
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not rewrite the page.');
    }
  }

  // Leaving this screen for good (remove, delete, put the card back): one tap only, and the
  // local draft is forgotten so it cannot come back on a card that is gone.
  async function leaveAfter(work: () => Promise<unknown>, failure: string) {
    if (leavingRef.current) return;
    leavingRef.current = true;
    setLeaving(true);
    (window as { insignarClosing?: boolean }).insignarClosing = true;
    try {
      await work();
      await forgetScan(session.id).catch(() => {});
      clearDraft();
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
          'removed for good. Use this when someone asks to be forgotten. The card stops working.',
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
  const contactReminder = noReach ? (
    <p className="rounded-lg px-3 py-2.5 text-sm wrap-anywhere" role="status" dir="auto">
      No way to reach them yet
    </p>
  ) : null;

  return (
    <div
      data-reach-host
      style={{
        paddingBottom:
          tab === 'follow'
            ? 'calc(var(--reach-bar-height, 0px) + var(--save-bar-inset, 0px))'
            : 'calc(var(--save-bar-height, 90px) + var(--save-bar-inset, 0px) + 1rem)',
      }}
      className={`${signal.capture} [&_input]:scroll-mb-64 [&_select]:scroll-mb-64 [&_textarea]:scroll-mb-64`}
      // The keyboard goes away when the rep scrolls past it, taps a chip, or presses Enter
      // in a one-line field, so the form is never stuck half-covered.
      onTouchMove={(e) => {
        const active = document.activeElement;
        if (active && !active.contains(e.target as Node)) dismissKeyboard();
      }}
      onKeyDown={(e) => {
        if (
          e.key === 'Enter' &&
          e.target instanceof HTMLInputElement &&
          !e.target.closest('dialog')
        ) {
          e.preventDefault();
          dismissKeyboard();
        }
      }}
    >
      <header className={signal.captureHeader}>
        <RepBack href="/dashboard" label="Today" />
        <h1 className="min-w-0 flex-1 wrap-anywhere" dir="auto">
          <bdi>{title}</bdi>
        </h1>
        {hot ? (
          <span
            role="img"
            aria-label="Hot: they have opened their page"
            className="grid size-12 place-items-center"
          >
            <Flame size={20} aria-hidden="true" />
          </span>
        ) : null}
      </header>
      <LeadTabs
        id={session.id}
        current={tab}
        onSelect={selectTab}
        onPreview={() => {
          if (saving) return true;
          if (sameDraft(draftNow, baseline)) return false;
          // Unsaved edits are never dropped by leaving: save first (a missing conversation is said
          // on Details, with the field focused) and go to Their page only once that has worked.
          if (tab === 'follow') {
            selectTab('details');
            setTimeout(() => void saveRef.current('preview'), 0);
          } else void save('preview');
          return true;
        }}
      />
      <div className={signal.pane} hidden={tab !== 'follow'}>
        {lead}
        {booking}
        {tab === 'follow' ? contactReminder : null}
        <section className={signal.noteCard} aria-label="Your private note">
          <p className={signal.label}>
            <span>Private note</span>
            <Lock size={17} aria-hidden="true" />
          </p>
          {memorable.trim() ? (
            <p dir="auto">{memorable}</p>
          ) : (
            <button type="button" className={signal.noteAdd} onClick={() => selectTab('details')}>
              No note yet. Add one in Details.
            </button>
          )}
        </section>
        <ActiveTab.Provider value={tab}>{reach}</ActiveTab.Provider>
      </div>
      <div className={signal.pane} hidden={tab !== 'details'}>
        {reach ? null : (
          <LeadContactActions
            name={name || 'this lead'}
            phone={phone}
            email={email}
            submittedPhone={session.prospect_submitted_phone}
            submittedEmail={session.prospect_submitted_email}
          />
        )}
        {children}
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
          <div id="connect-card" className="flex items-center justify-between gap-2">
            <p className={`${signal.label} min-w-0 truncate`}>
              <bdi>{eventName}</bdi>
            </p>
            <ConnectCard id={session.id} title={title} />
          </div>
        ) : null}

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

        <div role="group" aria-label="Enter details manually" className={signal.manualJumps}>
          {(
            [
              ['name', 'Name'],
              ['email', 'Email'],
              ['linkedin', 'LinkedIn'],
              ['quick-note', 'Topic'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="border-field-line min-h-11 rounded-lg border"
              onClick={() => jumpToField(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <CardScan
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
            scanEdits.current = new Set();
          }}
          timingsEnabled={timingsEnabled}
          onScan={(card, fromQr) => {
            // Never overwrite typing: fill what is empty NOW, tick what agrees, ask about the rest.
            const now = latest.current;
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
            const edited = fromQr || fastScan ? scanEdits.current : undefined;
            if (edited) {
              for (const field of edited) {
                if (field !== 'memorable') delete f[field];
              }
            }
            if (card.linkedin) {
              const matched = result.matched.includes('linkedin');
              if (fromQr && !edited?.has('linkedin') && (f.linkedin || matched)) {
                // A differently written copy of the same saved profile is unchanged.
                if (f.linkedin) setLinkedinNotice(null);
                qrSave.current = { url: f.linkedin ?? now.linkedin };
              } else if (!matched) {
                qrSave.current = null;
              }
            }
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
            setCardNames({ name: card.name, name_latin: card.name_latin });
            // The romanisation belongs to the card's name, so keep it only when that name went in.
            const scanned =
              f.name ?? (card.name && now.name.trim() === card.name ? card.name : null);
            setLatinName(
              card.name_latin && scanned ? { forName: scanned, alt: card.name_latin } : null,
            );
            setCardConflicts(result.conflicts);
            // The scan starts the lookups: the rep only taps the right answers below.
            const fullName = f.name ?? now.name.trim();
            const companyName = f.company ?? now.company.trim();
            // A LinkedIn QR gave the link: one search for it fills name, job title and company.
            const scannedLinkedin =
              f.linkedin ?? (result.matched.includes('linkedin') ? card.linkedin : null);
            if (card.linkedin && scannedLinkedin) void fillFromLinkedin(scannedLinkedin, edited);
            if (lookupEnabled) {
              if (!card.website && !now.website.trim() && companyName.length >= 2) {
                siteLookup.current?.run({ name: companyName });
              }
              // A QR code already gave us the link, so there is nothing to search for.
              if (
                autoLookup &&
                !card.linkedin &&
                !now.linkedin.trim() &&
                profileSearchable(fullName, companyName)
              ) {
                profileLookup.current?.run({
                  name: fullName,
                  altName: card.name_latin && scanned ? card.name_latin : undefined,
                  company: companyName || undefined,
                });
              }
            }
          }}
        />

        <div className={signal.captureFields}>
          <Field label={cardTick('name', 'Name')} htmlFor="name">
            <Input
              id="name"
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
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </Field>

          <Field label={cardTick('company', 'Company')} htmlFor="company">
            <Input
              id="company"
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
              placeholder="Their company"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </Field>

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
                  Connect <span aria-hidden="true">↗</span>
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
                response.candidates.map((c) => ({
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
              onPick={editLinkedin}
              onReady={setProfileApi}
            />
          ) : null}
        </div>

        <div className="mt-4 flex flex-col gap-4">
          {niches.length > 1 && areasOpen ? (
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

          <fieldset>
            <legend className="sr-only">What did they raise?</legend>
            <div className="flex items-center justify-between gap-3">
              <span className={`${signal.label} min-w-0`}>
                Topics
                {niches.length > 1 ? (
                  <>
                    {' · '}
                    <bdi>{selectedNiches.join(', ') || 'Any area'}</bdi>
                  </>
                ) : null}
              </span>
              {/* No quota on screen; the limit is said only once it is reached. */}
              <span className="flex items-center gap-3">
                {atLimit ? (
                  <span className={`${signal.label} text-accent`} aria-live="polite">
                    {MAX_TICKED_PROBLEMS} is the most
                  </span>
                ) : null}
                {niches.length > 1 && !areasOpen ? (
                  <button
                    type="button"
                    onClick={() => setAreasOpen(true)}
                    className={`${signal.label} ${signal.textAction}`}
                  >
                    Change
                    <span className="sr-only"> area</span>
                  </button>
                ) : null}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {problemChips.shown.map((problem) => {
                const selected = problems.includes(problem);
                return (
                  <button
                    key={problem}
                    type="button"
                    onClick={() => {
                      dismissKeyboard();
                      toggleProblem(problem);
                    }}
                    aria-pressed={selected}
                    aria-disabled={!selected && atLimit}
                    className={`rounded-full border px-3 py-1.5 text-left text-[13px] font-medium ${
                      selected
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-line bg-surface text-ink-2'
                    }`}
                  >
                    {problem}
                  </button>
                );
              })}
              {problemChips.hiddenCount > 0 || moreProblems ? (
                <button
                  type="button"
                  onClick={() => setMoreProblems((v) => !v)}
                  className="text-ink-2 px-2 py-2 text-[13px] font-medium underline underline-offset-2"
                >
                  {moreProblems ? 'Show fewer' : `${problemChips.hiddenCount} more`}
                </button>
              ) : null}
              <button
                type="button"
                className="border-field-line bg-surface text-ink-2 rounded-full border px-3 py-1.5 text-left text-base font-medium"
                onClick={() => openNote(publicNote.current)}
              >
                Other
              </button>
            </div>
          </fieldset>
        </div>

        <section className={`${signal.noteBox} ${signal.private}`}>
          <label className={`${signal.label} ${signal.noteLabel}`} htmlFor="memorable">
            Private note <Lock size={17} aria-hidden="true" />
          </label>
          <Textarea
            id="memorable"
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
          <p className={signal.noteHint} id="private-hint">
            Private. Never shown on their page and never sent to AI.
            <br />
            Business details only. No health, religion or politics.
          </p>
        </section>

        <label className="block text-sm">
          Conversation type
          <select
            className="block min-h-11 w-full rounded-lg border px-3"
            value={conversation(customProblems)?.intent ?? ''}
            onChange={(e) => {
              const mode = conversation(customProblems);
              const topic = mode ? (mode.topic ?? '') : customProblems;
              const key = e.target.value;
              setCustomProblems(key ? key[0]!.toUpperCase() + key.slice(1) + ': ' + topic : topic);
            }}
          >
            <option value="">Sales / general</option>
            {Object.keys(nextQuestion).map((key) => (
              <option
                key={key}
                value={key}
                disabled={
                  (conversation(customProblems)?.topic ?? customProblems).length + key.length + 2 >
                  1000
                }
              >
                {key[0]!.toUpperCase() + key.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <AudioMemo visible={tab === 'details'} key={`memo-${session.id}`} />
        <VoiceRecap
          visible={tab === 'details'}
          key={`recap-${session.id}`}
          note={customProblems}
          append={setCustomProblems}
        />
        <NoteBox
          enabled={aiEnabled}
          inputRef={publicNote}
          value={customProblems}
          setValue={setCustomProblems}
          niches={noteNiches(niches, fallbackProblems)}
          onFill={(fill): number => {
            const fillIfEmpty = (value: string) => (current: string) =>
              current.trim() ? current : value;
            if (fill.name) setName(fillIfEmpty(fill.name));
            if (fill.company) setCompany(fillIfEmpty(fill.company));
            // Never swap a niche the rep already worked in.
            const swap =
              fill.niche && fill.niche !== FALLBACK_NICHE && latest.current.problemCount === 0;
            if (swap) setSelectedNiches([fill.niche!]);
            // Only problems whose chip will be on screen may be ticked, five at most.
            const visible = chipProblemsForAll(
              niches,
              swap ? [fill.niche!] : latest.current.selectedNiches,
              fallbackProblems,
            );
            const merged = mergeNoteProblems(latest.current.problems, fill.problems, visible);
            if (fill.problems.length > 0) setProblems(merged.problems);
            return merged.added;
          }}
        />
        <details
          className={signal.moreDetails}
          ref={moreDetails}
          open={Boolean(session.prospect_website?.trim())}
        >
          <summary>
            <span>Website</span>
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <div className={signal.captureFields}>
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
          </div>
        </details>

        <div className="mt-4 flex flex-col gap-4">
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
                    ? 'No profile details found. Check the link, enter their name and save.'
                    : 'Lookup unavailable. The link is still in the form. Enter their name and save.'}
            </p>
          ) : null}

          {lookupEnabled ? (
            <LookupPicker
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
        </div>

        {/* Always in reach: pinned to the bottom (the tab bar is hidden while capturing), with the result of Saving beside it,
          so a long form never hides the button or its feedback. */}
        <div className={signal.saveBar} ref={saveBar}>
          {contactPrompt && !reachable ? (
            <div
              ref={focusContactPrompt}
              role="group"
              tabIndex={-1}
              aria-labelledby="reach-prompt-heading"
              className="text-sm"
            >
              <h2 id="reach-prompt-heading">How can you reach them?</h2>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <button
                  type="button"
                  className="min-h-11 underline"
                  onClick={() => {
                    setContactPrompt(null);
                    jumpToField('phone');
                  }}
                >
                  Add phone or email
                </button>
                <ShowQr label="Show my QR" variant="secondary" />
                <button
                  type="button"
                  className="min-h-11 underline"
                  onClick={() => void save(contactPrompt.destination, true)}
                >
                  Save anyway
                </button>
              </div>
            </div>
          ) : null}
          {storageUnavailable ? (
            <p className="bg-warn-bg text-warn rounded-lg px-3 py-2.5 text-sm" role="alert">
              {"This phone can't keep a copy. Save before you leave."}
            </p>
          ) : null}
          {tab === 'details' ? contactReminder : null}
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
          {saved && !error && !noReach ? (
            <p
              className="bg-ok-bg text-ok rounded-lg px-3 py-2.5 text-sm font-medium"
              role="status"
            >
              {savedMessage({
                isCardLead: Boolean(session.card_id),
                hasTopic: hasConversation({ problems, custom_problems: customProblems }),
                status: savedStatus,
              })}
            </p>
          ) : null}
          <div className={signal.captureActions}>
            {quickSelect.length > 0 && (
              <QuickWheel
                options={quickSelect}
                disabled={saving || leaving}
                onJump={jumpToField}
                selected={keepVisible(problems, quickSelect)}
                onToggle={toggleProblem}
              />
            )}
            <Button
              variant="secondary"
              className={signal.saveSecondary}
              onClick={() => void save()}
              disabled={saving}
            >
              Save
            </Button>
            <button
              type="button"
              className={signal.primary}
              onClick={() => void save('dashboard')}
              disabled={saving}
            >
              {saving ? 'Saving…' : 'Save & done'}
            </button>
          </div>
        </div>
      </div>
    </div>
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
          onClick={onRegenerate}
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

  if (events.length < 2) return null;

  async function change(next: string) {
    if (next === eventId) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/api/sessions/${sessionId}/event`, 'POST', { event_id: next });
      router.refresh();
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
  sessionId: string;
  scanEnabled: boolean;
  fastScan: boolean;
  onChoosePhoto: () => void;
  timingsEnabled?: boolean;
  linkedin: string;
  linkedinSaved: boolean;
  linkedinNotice: string | null;
  onManual: (id: 'email' | 'linkedin' | 'phone') => void;
  confirm: (url: string) => void;
  onScan: (card: ScanFields, fromQr?: boolean) => void;
}) {
  const [retry, setRetry] = useState<File | null>(null);
  const [isProfile, setIsProfile] = useState(false);
  const profilePicker = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [checkLink, setCheckLink] = useState<string | null>(null);

  // A scan that finishes after the rep left this card (or moved to another) is dropped.
  const epoch = useRef(0);
  useEffect(() => {
    epoch.current += 1;
    return () => {
      epoch.current += 1;
    };
  }, [sessionId]);

  async function scan(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    onChoosePhoto();
    await read(file, event.target === profilePicker.current);
  }
  async function read(file: File, profile: boolean) {
    const timing = browserTiming(timingsEnabled === true, 'scan');
    let outcome: 'ok' | 'error' | 'empty' = 'error';
    setIsProfile(profile);
    const mine = ++epoch.current;
    setRetry(file);
    const stale = () => epoch.current !== mine;
    setScanning(true);
    setMessage(null);
    setCheckLink(null);
    try {
      // A QR code is read here, free, before any photo is uploaded.
      timing?.step('qr_read');
      const qr = await readQrFromPhoto(file);
      timing?.endStep();
      if (stale()) return;
      if (qr.kind === 'linkedin') {
        outcome = 'ok';
        setRetry(null);
        onScan({ ...NO_CARD, linkedin: qr.url }, true);
        return;
      }
      if (qr.kind === 'vcard') {
        outcome = 'ok';
        setRetry(null);
        onScan({ ...qr.card, linkedin: qr.linkedin }, true);
        setCheckLink(qr.checkLink ?? null);
        setMessage('From their contact QR. Check the details.');
        return;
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
      timing?.endStep();
      if (stale()) return;
      timing?.step('upload_wait');
      const read = await apiUpload<ScanFields>(
        profile ? '/api/capture/card?source=profile' : '/api/capture/card',
        blob,
        {
          timeoutMs: CARD_UPLOAD_TIMEOUT_MS,
        },
      );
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
        onScan(card);
      }
      setMessage(
        found > 0
          ? profile
            ? 'Check the profile details before saving. Only visible information was requested.'
            : 'Read their card. Tap any field below to correct it, and tap the right website and LinkedIn when they appear.'
          : 'Could not read that card. Try again in better light, or type it.',
      );
    } catch (error) {
      if (stale()) return;
      const code = error instanceof ApiError ? error.message : '';
      setMessage(
        error instanceof NetworkError
          ? error.timedOut
            ? 'The card reader is taking too long. Type the details, or try the scan again in a moment.'
            : 'No signal, so the card could not be read. Type the details, or scan again when you are back online.'
          : dailyLimitMessage(error)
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
    <div>
      <div className={signal.scanControls}>
        <button
          type="button"
          disabled={scanning}
          onClick={() => camera.current?.click()}
          className={signal.scanButton}
        >
          <Camera className="h-5 w-5" aria-hidden="true" />
          {scanning ? (
            'Reading photo…'
          ) : scanEnabled ? (
            <>
              <span className="min-[360px]:hidden">Scan card or QR</span>
              <span className="hidden min-[360px]:inline">Scan card, badge or LinkedIn QR</span>
            </>
          ) : (
            'Scan LinkedIn or contact QR'
          )}
        </button>
        <button
          type="button"
          className={signal.cardControl}
          aria-label="Choose an image"
          disabled={scanning}
          onClick={() => gallery.current?.click()}
        >
          Gallery
        </button>
      </div>
      {scanEnabled && (
        <>
          <input ref={profilePicker} type="file" hidden accept="image/*" onChange={scan} />
          <button
            type="button"
            disabled={scanning}
            className="mr-4 min-h-11 text-sm underline"
            onClick={() => profilePicker.current?.click()}
          >
            Read LinkedIn screenshot
          </button>
          <details className={signal.compactHelp}>
            <summary>How it works</summary>
            <p>
              Ask permission first. Images without a contact QR go to the AI reader. Check
              suggestions before saving.
            </p>
          </details>
        </>
      )}
      <input ref={gallery} hidden type="file" accept="image/*" onChange={scan} />
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        tabIndex={-1}
        onChange={scan}
      />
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
    </div>
  );
}

/**
 * The rep's own words about what came up, under the chips. They are saved with the lead as
 * it stands. "Sort it for me" is optional: it ticks chips that already exist and fills a
 * blank name or company, and never changes the words. Dictation is a separate rep-reviewed step.
 */
function NoteBox({
  enabled,
  inputRef,
  value,
  setValue,
  niches,
  onFill,
}: {
  enabled: boolean;
  inputRef: React.Ref<HTMLTextAreaElement>;
  value: string;
  setValue: (value: string) => void;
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
        line: asked.slice(0, 600),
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
    <section className={signal.noteBox}>
      <label htmlFor="quick-note" className={`${signal.label} ${signal.noteLabel}`}>
        Shown to them <Eye size={17} aria-hidden="true" />
      </label>
      <Textarea
        ref={inputRef}
        id="quick-note"
        dir="auto"
        rows={1}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="What they brought up"
        maxLength={1000}
      />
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

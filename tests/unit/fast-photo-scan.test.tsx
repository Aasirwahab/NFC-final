import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { createOfflineStore, offlineStore, OfflineStorageError } from '@/lib/offline/store';
import { runSync, SyncFailure } from '@/lib/offline/sync';
import { OfflineIdb } from '../helpers/offline-idb';
import { DetailsForm } from '@/app/(app)/sessions/[id]/edit/details-form';
import { AudioMemo } from '@/app/(app)/sessions/[id]/edit/audio-memo';
import { VoiceRecap } from '@/app/(app)/sessions/[id]/edit/voice-recap';
import {
  RecordBoth,
  SpeechFeedback,
  SpeechMic,
  SpeechRecordingBar,
} from '@/app/(app)/sessions/[id]/edit/speech-recorder';
import { EMPTY_FILL } from '@/lib/capture/note';
import { ScanRecovery } from '@/app/(app)/sessions/[id]/edit/scan-recovery';
import { Textarea } from '@/components/ui/field';
import { shrinkToJpeg } from '@/lib/browser/image';
import { readQrFromPhoto } from '@/lib/browser/qr-photo';
import { NO_CARD } from '@/lib/capture/card-fields';
import type { QrResult } from '@/lib/capture/qr';
import type { ScanFields } from '@/lib/capture/reconcile';
import type { LinkedInProfile } from '@/lib/lookup/linkedin-profile';
import type { Row } from '@/lib/db/types';
import { ApiError, apiGet, apiSend, apiUpload, NetworkError } from '@/lib/http/client';

vi.mock('react', { spy: true });
const account = vi.hoisted(() => ({
  owner: '',
  picture: undefined as { getTracks: () => { stop: () => void }[] } | undefined,
  restart: vi.fn(),
}));
const advanceRun = vi.hoisted(() => vi.fn());
const recordRun = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/sessions/[id]/edit/run', () => ({
  useRun: () => ({
    owner: account.owner,
    next: advanceRun,
    complete: advanceRun,
    record: recordRun,
    refresh: router.refresh,
    picture: account.picture,
    restart: account.restart,
  }),
}));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/app/(app)/sessions/[id]/lead-tabs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/(app)/sessions/[id]/lead-tabs')>()),
  useLeadTab: () => ['details', vi.fn()],
}));
vi.mock('@/lib/browser/image', () => ({ shrinkToJpeg: vi.fn() }));
vi.mock('@/lib/browser/qr-photo', () => ({ readQrFromPhoto: vi.fn() }));
vi.mock('@/lib/http/client', { spy: true });

const photo = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'fictional.jpg', {
  type: 'image/jpeg',
});
const savedEdit = (revision = 1) => ({ session: { details_revision: revision } });

function draw<T>(component: () => T): T {
  let result!: T;
  function Capture() {
    result = component();
    return null;
  }
  renderToStaticMarkup(<Capture />);
  return result;
}

function elements(node: ReactNode) {
  const children: React.ReactElement<Record<string, unknown>>[] = [];
  function visit(nodes: ReactNode) {
    Children.forEach(nodes, (child) => {
      if (!isValidElement<Record<string, unknown>>(child)) return;
      children.push(child);
      visit(child.props.children as ReactNode);
    });
  }
  visit(node);
  return children;
}

function form(
  fastScan = true,
  session: Partial<Row<'sessions'>> = {},
  lookupEnabled = false,
  render = draw,
  settings: Partial<React.ComponentProps<typeof DetailsForm>> = {},
) {
  const props = {
    session: { id: 'fictional-scan', problems: [], ...session } as unknown as Row<'sessions'>,
    niches: [],
    fallbackProblems: [],
    eventName: null,
    cardCode: '',
    events: [],
    lookupEnabled,
    scanEnabled: true,
    fastScan,
    aiEnabled: false,
    justRegistered: false,
    ...settings,
  };
  const fields = elements(
    render(() => {
      const form = DetailsForm(props);
      return form.type(form.props);
    }),
  );
  const scanner = fields.find(({ props }) => typeof props.onScan === 'function')!;
  fields.push(...elements(scanner.props.fields as ReactNode));
  const renderScanner = () =>
    elements(
      draw(() => {
        const render = scanner.type as (props: typeof scanner.props) => ReactNode;
        return render(scanner.props);
      }),
    );
  const selectPhoto = (nodes = renderScanner()) => {
    const picker = nodes.find(
      ({ type, props }) => type === 'input' && props.type === 'file' && !props.capture,
    )!;
    return (
      picker.props.onChange as (event: {
        target: { files: File[]; value: string };
      }) => Promise<void>
    )({
      target: { files: [photo], value: '' },
    });
  };
  return { fields, renderScanner, selectPhoto };
}

function editName(fields: ReturnType<typeof elements>) {
  const change = fields.find(({ type, props }) => type === 'input' && props.id === 'name')!.props
    .onChange as (event: { target: { value: string }; nativeEvent: { inputType: string } }) => void;
  change({ target: { value: 'Typed Example' }, nativeEvent: { inputType: 'insertText' } });
  change({ target: { value: '' }, nativeEvent: { inputType: 'deleteContentBackward' } });
}

afterEach(() => {
  account.picture = undefined;
  account.owner = '';
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([
  { kind: 'linkedin', url: 'https://www.linkedin.com/in/fictional-example' },
  { kind: 'vcard', card: { ...NO_CARD, name: 'Ada Example' }, linkedin: null },
] satisfies QrResult[])('skips shrinking and uploading when a $kind QR wins', async (qr) => {
  const reading = Promise.withResolvers<QrResult>();
  vi.mocked(readQrFromPhoto).mockReturnValue(reading.promise);
  vi.mocked(shrinkToJpeg).mockRejectedValue(new Error('Cannot shrink'));
  const scan = form().selectPhoto();
  const started = vi.mocked(shrinkToJpeg).mock.calls.slice();
  reading.resolve(qr);
  await scan;
  expect(started).toEqual([]);
  expect(shrinkToJpeg).not.toHaveBeenCalled();
  expect(apiUpload).not.toHaveBeenCalled();
});

it('waits for both local steps before uploading an unrecognised QR photo', async () => {
  const reading = Promise.withResolvers<QrResult>();
  const shrinking = Promise.withResolvers<Blob>();
  vi.mocked(readQrFromPhoto).mockReturnValue(reading.promise);
  vi.mocked(shrinkToJpeg).mockReturnValue(shrinking.promise);
  vi.mocked(apiUpload<ScanFields>).mockResolvedValue(NO_CARD);
  const scan = form().selectPhoto();
  expect(shrinkToJpeg).not.toHaveBeenCalled();
  reading.resolve({ kind: 'unknown' });
  await Promise.resolve();
  expect(shrinkToJpeg).toHaveBeenCalledWith(photo, 1400);
  expect(apiUpload).not.toHaveBeenCalled();
  shrinking.resolve(photo);
  await scan;
  expect(apiUpload).toHaveBeenCalledWith(
    '/api/capture/card?session_id=fictional-scan',
    photo,
    expect.any(Object),
  );
});

it('keeps the sequential path with the setting off', async () => {
  const reading = Promise.withResolvers<QrResult>();
  vi.mocked(readQrFromPhoto).mockReturnValue(reading.promise);
  vi.mocked(shrinkToJpeg).mockResolvedValue(photo);
  vi.mocked(apiUpload<ScanFields>).mockResolvedValue(NO_CARD);
  const scan = form(false).selectPhoto();
  expect(shrinkToJpeg).not.toHaveBeenCalled();
  reading.resolve({ kind: 'unknown' });
  await scan;
  expect(shrinkToJpeg).toHaveBeenCalledWith(photo, 1400);
});

it('keeps a cleared field and still fills fields the rep did not edit', async () => {
  const name = vi.fn();
  const company = vi.fn();
  vi.mocked(useState).mockReturnValueOnce(['', name]).mockReturnValueOnce(['', company]);
  const { fields, selectPhoto } = form();
  const answer = Promise.withResolvers<ScanFields>();
  vi.mocked(readQrFromPhoto).mockResolvedValue({ kind: 'unknown' });
  vi.mocked(shrinkToJpeg).mockResolvedValue(photo);
  vi.mocked(apiUpload<ScanFields>).mockReturnValue(answer.promise);
  const scan = selectPhoto();
  editName(fields);
  answer.resolve({ ...NO_CARD, name: 'Scanned Example', company: 'Fictional Co' });
  await scan;
  expect(name.mock.calls).toEqual([['Typed Example'], ['']]);
  expect(company).toHaveBeenCalledWith('Fictional Co');
});

it('shows the failed photo with Try again and retains the reader error message', async () => {
  const name = vi.fn();
  vi.mocked(useState).mockReturnValueOnce(['', name]);
  const { fields, renderScanner, selectPhoto } = form();
  const state: unknown[] = [];
  let index = 0;
  vi.mocked(useState).mockImplementation((initial?: unknown) => {
    const slot = index++;
    if (!(slot in state)) state[slot] = initial;
    return [
      state[slot],
      (value: unknown) => {
        state[slot] = value;
      },
    ];
  });
  vi.mocked(readQrFromPhoto).mockResolvedValue({ kind: 'unknown' });
  vi.mocked(shrinkToJpeg).mockResolvedValue(photo);
  vi.mocked(apiUpload).mockRejectedValue(new ApiError(502, 'scan_unavailable'));
  const scan = selectPhoto(renderScanner());
  editName(fields);
  await scan;
  index = 0;
  const failed = renderScanner();
  const recovery = failed.find(({ type }) => type === ScanRecovery)!;
  expect(recovery.props.file).toBe(photo);
  const retry = failed.find(
    ({ type, props }) => type === 'button' && props.children === 'Try again',
  );
  expect(retry).toBeDefined();
  expect(
    failed.some(
      ({ props }) =>
        props.children === 'The card reader is not working right now. Type the details instead.',
    ),
  ).toBe(true);
  vi.mocked(useState).mockRestore();
  const html = renderToStaticMarkup(
    <ScanRecovery {...(recovery.props as React.ComponentProps<typeof ScanRecovery>)} />,
  );
  expect(html).toContain('alt="current photo"');
  const answer = Promise.withResolvers<ScanFields>();
  vi.mocked(apiUpload<ScanFields>).mockReturnValue(answer.promise);
  const repeated = (retry?.props.onClick as () => Promise<void>)();
  answer.resolve({ ...NO_CARD, name: 'Scanned Example' });
  expect(repeated).toBeInstanceOf(Promise);
  await repeated;
  expect(readQrFromPhoto).toHaveBeenCalledTimes(2);
  expect(name.mock.calls).toEqual([['Typed Example'], ['']]);
  await selectPhoto(failed);
  expect(name).toHaveBeenLastCalledWith('Scanned Example');
});

it('keeps the private note edited during a scan when its result has a job title', async () => {
  const setNote = vi.fn();
  const { useState: stateHook } = await vi.importActual<typeof import('react')>('react');
  vi.mocked(useState).mockImplementation((initial?: unknown) =>
    initial === 'Fictional note' ? [initial, setNote] : stateHook(initial),
  );
  const { fields, selectPhoto } = form(true, { memorable_info: 'Fictional note' });
  const answer = Promise.withResolvers<ScanFields>();
  vi.mocked(readQrFromPhoto).mockResolvedValue({ kind: 'unknown' });
  vi.mocked(shrinkToJpeg).mockResolvedValue(photo);
  vi.mocked(apiUpload<ScanFields>).mockReturnValue(answer.promise);
  const scan = selectPhoto();
  const changeNote = fields.find(
    ({ type, props }) => type === Textarea && props.id === 'memorable',
  )!.props.onChange as (event: { target: { value: string } }) => void;
  changeNote({ target: { value: 'Updated fictional note' } });
  answer.resolve({ ...NO_CARD, name: 'Scanned Example', title: 'Fictional title' });
  await scan;
  expect(setNote.mock.calls).toEqual([['Updated fictional note']]);
});

it.each([false, true])(
  'protects edits from a scan-triggered LinkedIn lookup (superseded: %s)',
  async (superseded) => {
    const name = vi.fn();
    const company = vi.fn();
    vi.mocked(useState).mockReturnValueOnce(['', name]).mockReturnValueOnce(['', company]);
    const url = 'https://www.linkedin.com/in/fictional-example';
    const { fields, selectPhoto } = form(true, { linkedin_url: url }, true);
    const qr = Promise.withResolvers<QrResult>();
    vi.mocked(readQrFromPhoto)
      .mockReturnValueOnce(qr.promise)
      .mockResolvedValue({ kind: 'unknown' });
    vi.mocked(shrinkToJpeg).mockResolvedValue(photo);
    vi.mocked(apiUpload<ScanFields>).mockResolvedValue(NO_CARD);
    const answer = Promise.withResolvers<{ profile: LinkedInProfile }>();
    vi.mocked(apiSend).mockReturnValue(answer.promise);
    const scan = selectPhoto();
    editName(fields);
    qr.resolve({ kind: 'linkedin', url });
    await scan;
    expect(apiSend).toHaveBeenCalledWith(
      '/api/lookup/linkedin-profile',
      'POST',
      { url },
      expect.any(Object),
    );
    if (superseded) await selectPhoto();
    answer.resolve({
      profile: { name: 'Lookup Example', company: 'Lookup Company', headline: null, title: null },
    });
    await answer.promise;
    expect(name.mock.calls).toEqual([['Typed Example'], ['']]);
    if (superseded) expect(company).not.toHaveBeenCalled();
    else expect(company.mock.lastCall?.[0]('')).toBe('Lookup Company');
  },
);

const profile = 'https://www.linkedin.com/in/ada-example';
const otherProfile = 'https://www.linkedin.com/in/jo-example';

function liveForm(
  extra: Partial<Row<'sessions'>> = {},
  {
    online = true,
    full = false,
    denied = false,
    lookup = false,
    speechEnabled = false,
    scanEnabled = true,
  } = {},
) {
  vi.useFakeTimers();
  const store = new Map<string, string>();
  const write = vi.fn((key: string, value: string) => {
    if (full) throw new Error('Storage full');
    store.set(key, value);
  });
  const focus = vi.fn();
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    getElementById: () => ({ focus, scrollIntoView: vi.fn() }),
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('navigator', { onLine: online });
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      location: { href: 'https://fictional.example/', hash: '' },
      localStorage: {
        setItem: write,
        getItem: (key: string) => {
          if (denied) throw new Error('Storage denied');
          return store.get(key) ?? null;
        },
        removeItem: (key: string) => store.delete(key),
      },
    }),
  );

  // Drive the form's commits and effects with the existing node renderer.
  const state: unknown[] = [];
  const refs: { current: unknown }[] = [];
  const callbacks: { fn: unknown; deps: readonly unknown[] }[] = [];
  const effects: { deps?: readonly unknown[]; cleanup?: () => void }[] = [];
  function render<T>(component: () => T): T {
    let stateIndex = 0;
    let refIndex = 0;
    let effectIndex = 0;
    let callbackIndex = 0;
    const pending: (() => void)[] = [];
    const collect = (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const slot = effectIndex++;
      const previous = effects[slot];
      if (
        deps &&
        previous?.deps?.length === deps.length &&
        deps.every((value, i) => Object.is(value, previous.deps?.[i]))
      )
        return;
      pending.push(() => {
        previous?.cleanup?.();
        effects[slot] = { deps, cleanup: effect() || undefined };
      });
    };
    vi.mocked(useCallback).mockImplementation((fn, deps) => {
      const slot = callbackIndex++;
      const previous = callbacks[slot];
      if (
        previous?.deps.length === deps.length &&
        deps.every((value, index) => Object.is(value, previous.deps[index]))
      )
        return previous.fn as typeof fn;
      callbacks[slot] = { fn, deps };
      return fn;
    });
    vi.mocked(useEffect).mockImplementation(collect);
    vi.mocked(useLayoutEffect).mockImplementation(collect);
    vi.mocked(useRef).mockImplementation(
      (value: unknown) => (refs[refIndex++] ??= { current: value }),
    );
    vi.mocked(useState).mockImplementation((initial?: unknown) => {
      const slot = stateIndex++;
      if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
      return [
        state[slot],
        (value: unknown) => {
          state[slot] = typeof value === 'function' ? value(state[slot]) : value;
        },
      ];
    });
    const result = draw(component);
    vi.mocked(useCallback).mockReset();
    vi.mocked(useEffect).mockReset();
    vi.mocked(useLayoutEffect).mockReset();
    vi.mocked(useRef).mockReset();
    vi.mocked(useState).mockReset();
    pending.forEach((effect) => effect());
    return result;
  }
  const current = () =>
    form(true, { prospect_name: 'Ada Example', ...extra }, lookup, render, {
      speechEnabled,
      scanEnabled,
      niches: speechEnabled
        ? [{ name: 'Events', problems: ['Needs a demo', 'Needs samples'] }]
        : [],
    });
  const nodes = () => current().fields;
  function click(label: string) {
    const button = nodes().find(({ props }) => props.children === label && props.onClick);
    expect(button, label).toBeDefined();
    (button!.props.onClick as () => void)();
  }
  function edit(id: string, value: string) {
    const fields = nodes();
    const field = fields.find(({ props }) => props.id === id)!;
    (field.props.onChange as (e: unknown) => void)({
      target: { value },
      nativeEvent: { inputType: 'insertText' },
    });
  }
  async function scan(qr: QrResult) {
    vi.mocked(readQrFromPhoto).mockResolvedValueOnce(qr);
    await current().selectPhoto();
    nodes();
  }
  const unmount = () => effects.forEach(({ cleanup }) => cleanup?.());
  const hide = () => {
    unmount();
    effects.length = 0;
  };
  const scanner = () => nodes().find(({ props }) => typeof props.onScan === 'function')!.props;
  const refresh = (next: Partial<Row<'sessions'>>) => {
    Object.assign(extra, next);
    nodes();
  };
  return { nodes, click, edit, scan, doc, write, focus, hide, unmount, scanner, refresh };
}

it.each(['Keep mine', 'Use saved'])('resolves a stale unfinished save with %s', async (choice) => {
  account.owner = 'example-owner';
  const current = { details_revision: 3, prospect_company: 'Other Device', linkedin_url: profile };
  vi.mocked(apiSend)
    .mockRejectedValueOnce(new ApiError(409, 'lead_changed', 'lead_changed', { current }))
    .mockRejectedValueOnce(
      new ApiError(409, 'lead_changed', 'lead_changed', {
        current: { ...current, details_revision: 4, prospect_company: 'Changed Again' },
      }),
    )
    .mockResolvedValue({ revision: 5 });
  const rep = liveForm({ details_revision: 2, linkedin_url: profile });
  rep.edit('company', 'My Typing');
  rep.click('Save');
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.mocked(apiSend).mock.lastCall?.[2]).toMatchObject({
    offline: { expected_revision: 2 },
  });
  expect(rep.nodes().find(({ props }) => props.id === 'company')?.props.value).toBe('My Typing');
  rep.click(choice);
  await vi.advanceTimersByTimeAsync(0);
  if (choice === 'Use saved') {
    expect(apiSend).toHaveBeenCalledOnce();
    expect(rep.nodes().find(({ props }) => props.id === 'company')?.props.value).toBe(
      'Other Device',
    );
  } else {
    expect(vi.mocked(apiSend).mock.lastCall?.[2]).toMatchObject({
      offline: { expected_revision: 3 },
      prospect_company: 'My Typing',
    });
    rep.click('Keep mine');
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.mocked(apiSend).mock.lastCall?.[2]).toMatchObject({
      offline: { expected_revision: 4 },
      prospect_company: 'My Typing',
    });
  }
});

it.each(['Keep mine', 'Use saved'])(
  'resolves a stale Details phone copy with %s',
  async (choice) => {
    account.owner = 'example-owner';
    const idb = new OfflineIdb();
    const store = createOfflineStore(() => idb.factory);
    const put = vi.spyOn(offlineStore, 'putDraft').mockImplementation(store.putDraft);
    const accept = vi.spyOn(offlineStore, 'acceptSaved').mockImplementation(store.acceptSaved);
    const rep = liveForm(
      { details_revision: 2, linkedin_url: profile, registered_at: '2026-12-24T10:00:00Z' },
      { online: false },
    );
    vi.useRealTimers();
    try {
      const read = () => store.get(account.owner, 'fictional-scan');
      rep.edit('company', 'My First Draft');
      rep.click('Save');
      await vi.waitFor(async () => expect((await read())?.serverRevision).toBe(2));
      await runSync({
        store,
        transport: {
          account: async () => account.owner,
          create: async () => {},
          save: async () => {
            throw new SyncFailure(409, 'lead_changed');
          },
        },
      });
      vi.mocked(apiGet).mockResolvedValue({
        current: { details_revision: 3, linkedin_url: profile, prospect_company: 'Other Device' },
      });
      rep.edit('company', 'My Latest Typing');
      rep.click('Save');
      await vi.waitFor(() =>
        expect(rep.nodes().some(({ props }) => props.children === choice)).toBe(true),
      );
      expect((await read())?.fields.prospect_company).toBe('My Latest Typing');
      rep.click(choice);
      if (choice === 'Keep mine') {
        await vi.waitFor(async () =>
          expect(await read()).toMatchObject({
            serverRevision: 3,
            state: 'waiting',
            pending: undefined,
            fields: { prospect_company: 'My Latest Typing' },
          }),
        );
      } else {
        await vi.waitFor(async () => expect(await read()).toBeUndefined());
        expect(rep.nodes().find(({ props }) => props.id === 'company')?.props.value).toBe(
          'Other Device',
        );
      }
      expect(apiSend).not.toHaveBeenCalled();
    } finally {
      rep.unmount();
      put.mockRestore();
      accept.mockRestore();
    }
  },
);

it('keeps the conflict revision when confirming a save after clearing contact', async () => {
  account.owner = 'example-owner';
  vi.mocked(apiSend)
    .mockRejectedValueOnce(
      new ApiError(409, 'lead_changed', 'lead_changed', {
        current: { details_revision: 3, linkedin_url: otherProfile },
      }),
    )
    .mockResolvedValue({ revision: 4 });
  const rep = liveForm({ details_revision: 2, linkedin_url: profile });
  rep.edit('company', 'My Typing');
  rep.click('Save');
  await vi.advanceTimersByTimeAsync(0);
  rep.edit('linkedin', '');
  rep.click('Keep mine');
  rep.click('Save anyway');
  expect(vi.mocked(apiSend).mock.lastCall?.[2]).toMatchObject({
    offline: { expected_revision: 3 },
    linkedin_url: '',
    prospect_company: 'My Typing',
  });
});

it('does not repeat a QR save that completed while the capture form was hidden', async () => {
  account.owner = 'example-owner';
  const first = Promise.withResolvers<object>();
  vi.mocked(apiSend).mockReturnValueOnce(first.promise).mockResolvedValue({ revision: 2 });
  const rep = liveForm({ prospect_name: '' });
  await rep.scan({ kind: 'linkedin', url: profile });
  expect(apiSend).toHaveBeenCalledOnce();
  rep.hide();
  first.resolve({ revision: 1 });
  await vi.advanceTimersByTimeAsync(0);
  rep.nodes();
  expect(apiSend).toHaveBeenCalledOnce();
  expect(rep.scanner().linkedinNotice).toBe('LinkedIn saved');
  expect(recordRun).toHaveBeenCalledTimes(1);
});

it('keeps the saved LinkedIn when choosing Keep mine after clearing it and scanning another QR', async () => {
  const rep = liveForm({ linkedin_url: profile, details_revision: 1 });
  rep.edit('linkedin', '');
  await rep.scan({ kind: 'linkedin', url: otherProfile });
  rep.click('Keep mine');
  expect(rep.nodes().find(({ props }) => props.id === 'linkedin')?.props.value).toBe(profile);
});

it('saves the replacement QR after Retake during the previous QR save', async () => {
  account.owner = 'example-owner';
  const first = Promise.withResolvers<object>();
  vi.mocked(apiSend).mockReturnValueOnce(first.promise).mockResolvedValue({ revision: 2 });
  const rep = liveForm({ prospect_name: '' });
  await rep.scan({ kind: 'linkedin', url: profile });
  rep.click('Who');
  (rep.scanner().onRetake as () => void)();
  expect(rep.scanner().active).toBe(false);
  first.resolve({ revision: 1 });
  await vi.advanceTimersByTimeAsync(0);
  await rep.scan({ kind: 'linkedin', url: otherProfile });
  expect(apiSend).toHaveBeenCalledTimes(2);
  expect(vi.mocked(apiSend).mock.lastCall?.[2]).toMatchObject({
    linkedin_url: otherProfile,
    offline: { expected_revision: 1 },
  });
  expect(rep.nodes().some(({ props }) => props.children === 'Keep mine')).toBe(false);
});

it('keeps company typing queued before a pasted LinkedIn lookup resolves', async () => {
  const lookup = Promise.withResolvers<{ profile: LinkedInProfile }>();
  vi.mocked(apiSend).mockReturnValueOnce(lookup.promise);
  const rep = liveForm({ prospect_name: '' }, { lookup: true });
  const input = rep.nodes().find(({ props }) => props.id === 'linkedin')!;
  (input.props.onPaste as (e: unknown) => void)({
    clipboardData: { getData: () => profile },
    preventDefault: vi.fn(),
  });
  rep.edit('linkedin', profile);
  expect(apiSend).toHaveBeenCalledWith(
    '/api/lookup/linkedin-profile',
    'POST',
    { url: profile },
    expect.anything(),
  );
  rep.edit('company', 'Rep Company');
  lookup.resolve({
    profile: { name: 'Found Example', company: 'Found Company', headline: null, title: null },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(rep.nodes().find(({ props }) => props.id === 'company')?.props.value).toBe('Rep Company');
});

it.each([false, true])('handles refreshed Details with unsaved edits: %s', async (dirty) => {
  vi.mocked(apiSend).mockResolvedValue(savedEdit(4));
  const rep = liveForm({
    details_completed_at: '2026-12-10T09:00:00Z',
    details_revision: 2,
    prospect_email: 'old@example.test',
  });
  rep.nodes();
  if (dirty) rep.edit('email', 'typed@example.test');
  rep.refresh({ details_revision: 3, prospect_email: 'other-device@example.test' });
  rep.edit('company', 'New Company');
  rep.click('Save');
  await Promise.resolve();
  expect(apiSend).toHaveBeenCalledWith(
    expect.any(String),
    'PATCH',
    expect.objectContaining({
      prospect_company: 'New Company',
      prospect_email: dirty ? 'typed@example.test' : 'other-device@example.test',
      edit: { expected_revision: dirty ? 2 : 3, save_id: expect.any(String) },
    }),
    expect.any(Object),
  );
  rep.unmount();
});

it('asks once per save attempt and keeps the no-contact message after further edits', async () => {
  vi.mocked(apiSend).mockResolvedValue(savedEdit());
  const rep = liveForm({ prospect_name: 'Ada Example', prospect_website: 'ada.example' });
  rep.click('Save');
  expect(
    rep.nodes().some(({ props }) => props.title === 'How can you reach them?' && props.open),
  ).toBe(true);
  expect(apiSend).not.toHaveBeenCalled();
  rep.click('Add phone or email');
  expect(rep.nodes().some(({ props }) => props.title === 'Who is it?' && props.open)).toBe(true);
  rep.click('Save');
  rep.click('Save anyway');
  await Promise.resolve();
  expect(apiSend).toHaveBeenCalledTimes(1);
  rep.edit('company', 'Example Co');
  expect(
    rep.nodes().some(({ props }) => props.children === 'No way to reach Ada Example yet.'),
  ).toBe(true);
  rep.edit('email', 'ada@example.com');
  expect(
    rep.nodes().some(({ props }) => String(props.children).startsWith('Saved. No way to reach ')),
  ).toBe(false);
});

it.each(['name', 'website', 'save'])('drops the scan receipt after %s', async (change) => {
  vi.mocked(apiSend).mockResolvedValue(savedEdit());
  const rep = liveForm({ prospect_email: 'ada@example.test' });
  (rep.scanner().onScan as (scan: ScanFields, qr: boolean, receipt: string) => void)(
    { ...NO_CARD, company: 'Example Co' },
    false,
    'fictional-receipt',
  );
  if (change === 'save') {
    rep.click('Save');
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.mocked(apiSend).mock.lastCall?.[2]).toHaveProperty(
      'scan_receipt',
      'fictional-receipt',
    );
    rep.edit('company', 'New Company');
  } else {
    rep.edit(change, change === 'name' ? 'Jo Example' : 'new.example');
  }
  rep.click('Save');
  expect(vi.mocked(apiSend).mock.lastCall?.[2]).toBeDefined();
  expect(vi.mocked(apiSend).mock.lastCall?.[2]).not.toHaveProperty('scan_receipt');
  rep.unmount();
});

it.each([
  { prospect_submitted_email: 'ada@example.com' },
  { prospect_submitted_phone: '+44 7700 900123' },
])('saves without prompting when the prospect supplied a channel', (submitted) => {
  vi.mocked(apiSend).mockResolvedValue(savedEdit());
  liveForm({ prospect_name: 'Ada Example', ...submitted }).click('Save');
  expect(apiSend).toHaveBeenCalledTimes(1);
});

it('saves a reconciled contact QR and sends newer typing only after the first PATCH answers', async () => {
  const first = Promise.withResolvers<ReturnType<typeof savedEdit>>();
  vi.mocked(apiSend).mockReturnValueOnce(first.promise).mockResolvedValue(savedEdit(9));
  const rep = liveForm({
    details_revision: 7,
    prospect_name: 'Ada Example',
    memorable_info: 'Fictional note',
  });
  await rep.scan({
    kind: 'vcard',
    card: {
      ...NO_CARD,
      name: 'Jo Example',
      company: 'Example Co',
      email: 'ada@example.com',
      phone: '+44 7700 900123',
      website: 'ada.example',
      title: 'Director',
    },
    linkedin: profile,
  });
  expect(apiSend).toHaveBeenCalledTimes(1);
  expect(apiSend).toHaveBeenNthCalledWith(
    1,
    '/api/sessions/fictional-scan',
    'PATCH',
    {
      edit: { expected_revision: 7, save_id: expect.any(String) },
      prospect_name: 'Ada Example',
      prospect_company: 'Example Co',
      prospect_email: 'ada@example.com',
      prospect_phone: '+44 7700 900123',
      prospect_website: 'ada.example',
      linkedin_url: profile,
      niche: '',
      problems: [],
      custom_problems: '',
      memorable_info: 'Fictional note\nJob title: Director',
    },
    expect.any(Object),
  );
  const scanner = () => rep.nodes().find(({ props }) => typeof props.onScan === 'function')!.props;
  expect(scanner().linkedinSaved).toBe(false);
  rep.edit('company', 'Updated Example Co');
  expect(rep.nodes().find(({ props }) => props.id === 'company')?.props.value).toBe(
    'Updated Example Co',
  );
  expect(apiSend).toHaveBeenCalledTimes(1);
  first.resolve(savedEdit(8));
  await first.promise;
  expect(scanner().linkedinSaved).toBe(true);
  expect(apiSend).toHaveBeenNthCalledWith(
    2,
    '/api/sessions/fictional-scan',
    'PATCH',
    expect.objectContaining({
      prospect_company: 'Updated Example Co',
      linkedin_url: profile,
      edit: { expected_revision: 8, save_id: expect.any(String) },
    }),
    expect.any(Object),
  );
  expect(vi.mocked(apiSend).mock.calls[1]![2]).not.toMatchObject({
    edit: {
      save_id: (vi.mocked(apiSend).mock.calls[0]![2] as { edit: { save_id: string } }).edit.save_id,
    },
  });
});

it('asks about a different link from a second quick scan without automatically saving it', async () => {
  const first = Promise.withResolvers<object>();
  vi.mocked(apiSend).mockReturnValueOnce(first.promise);
  const rep = liveForm();
  await rep.scan({ kind: 'linkedin', url: profile });
  expect(apiSend).toHaveBeenCalledTimes(1);
  await rep.scan({ kind: 'linkedin', url: otherProfile });
  expect(
    rep.nodes().some(({ props }) => String(props['aria-label']).includes('Keep my linkedin')),
  ).toBe(true);
  first.resolve(savedEdit());
  await first.promise;
  rep.nodes();
  expect(apiSend).toHaveBeenCalledTimes(1);
});

it.each(['offline', 'invalid', 'failed'] as const)(
  'keeps an unsaved QR link on the phone (%s)',
  async (reason) => {
    vi.mocked(apiSend).mockRejectedValue(new ApiError(400, 'invalid_request'));
    const rep = liveForm(reason === 'invalid' ? { prospect_email: 'invalid' } : {}, {
      online: reason !== 'offline',
    });
    await rep.scan({ kind: 'linkedin', url: profile });
    expect(apiSend).toHaveBeenCalledTimes(reason === 'failed' ? 1 : 0);
    expect(rep.scanner().linkedinNotice).toBe(
      {
        offline: 'No signal. LinkedIn is on this phone.',
        invalid: 'LinkedIn on this phone. Tap Save.',
        failed: 'LinkedIn on this phone. Tap Save.',
      }[reason],
    );
    expect(
      rep.nodes().find(({ props }) => typeof props.onScan === 'function')?.props.linkedinSaved,
    ).toBe(false);
    expect(rep.nodes().find(({ props }) => props.id === 'linkedin')?.props.value).toBe(profile);
    expect(rep.write).toHaveBeenCalledWith(
      'insignar:draft:fictional-scan',
      expect.stringContaining(profile),
    );
  },
);

it('does not automatically save a link read by AI from a photo', async () => {
  vi.mocked(readQrFromPhoto).mockResolvedValue({ kind: 'unknown' });
  vi.mocked(shrinkToJpeg).mockResolvedValue(photo);
  vi.mocked(apiUpload<ScanFields>).mockResolvedValue({ ...NO_CARD, linkedin: profile });
  const rep = liveForm();
  const scanner = rep.nodes().find(({ props }) => typeof props.onScan === 'function')!;
  const nodes = elements(
    draw(() => (scanner.type as (props: typeof scanner.props) => ReactNode)(scanner.props)),
  );
  await (
    nodes.find(({ props }) => props.type === 'file' && !props.capture)!.props.onChange as (
      event: unknown,
    ) => Promise<void>
  )({ target: { files: [photo], value: '' } });
  expect(rep.nodes().find(({ props }) => props.id === 'linkedin')?.props.value).toBe(profile);
  expect(apiSend).not.toHaveBeenCalled();
});

it.each([false, true])(
  'flushes on hide without waiting for the draft timer (storage full: %s)',
  (full) => {
    const rep = liveForm({}, { full });
    rep.edit('email', 'ada@example.com');
    rep.nodes();
    expect(rep.write).not.toHaveBeenCalledWith('insignar:draft:fictional-scan', expect.anything());
    rep.doc.visibilityState = 'hidden';
    rep.doc.dispatchEvent(new Event('visibilitychange'));
    expect(rep.write).toHaveBeenCalledWith(
      'insignar:draft:fictional-scan',
      expect.stringContaining('ada@example.com'),
    );
    expect(
      rep
        .nodes()
        .some(
          ({ props }) => props.children === "This phone can't keep a copy. Save before you leave.",
        ),
    ).toBe(full);
  },
);

it('warns immediately if the phone refuses access to drafts', () => {
  const rep = liveForm({}, { denied: true });
  rep.nodes();
  expect(
    rep
      .nodes()
      .some(
        ({ props }) => props.children === "This phone can't keep a copy. Save before you leave.",
      ),
  ).toBe(true);
});

it('queues the new details from a second scan of the same link during the first save', async () => {
  const first = Promise.withResolvers<object>();
  vi.mocked(apiSend).mockReturnValueOnce(first.promise).mockResolvedValue(savedEdit());
  const rep = liveForm();
  await rep.scan({ kind: 'linkedin', url: profile });
  await rep.scan({
    kind: 'vcard',
    card: { ...NO_CARD, email: 'ada@example.com' },
    linkedin: profile,
  });
  expect(apiSend).toHaveBeenCalledTimes(1);
  first.resolve(savedEdit());
  await first.promise;
  rep.nodes();
  expect(apiSend).toHaveBeenNthCalledWith(
    2,
    '/api/sessions/fictional-scan',
    'PATCH',
    expect.objectContaining({ prospect_email: 'ada@example.com', linkedin_url: profile }),
    expect.any(Object),
  );
});

it.each(['linkedin', 'quick-note'])(
  'does not chain after editing %s during a QR save',
  async (id) => {
    const first = Promise.withResolvers<object>();
    vi.mocked(apiSend).mockReturnValueOnce(first.promise).mockResolvedValue(savedEdit());
    const rep = liveForm();
    await rep.scan({ kind: 'linkedin', url: profile });
    rep.edit(id, id === 'linkedin' ? otherProfile : 'Fictional topic');
    rep.nodes();
    first.resolve(savedEdit());
    await first.promise;
    expect(rep.nodes().some(({ props }) => String(props.children).includes('not saved yet'))).toBe(
      true,
    );
    expect(apiSend).toHaveBeenCalledTimes(1);
  },
);

it('respects a field typed and cleared while a QR is read with fast scan off', async () => {
  const name = vi.fn();
  vi.mocked(useState).mockReturnValueOnce(['', name]);
  const { fields, selectPhoto } = form(false);
  const reading = Promise.withResolvers<QrResult>();
  vi.mocked(readQrFromPhoto).mockReturnValue(reading.promise);
  const scan = selectPhoto();
  editName(fields);
  reading.resolve({
    kind: 'vcard',
    card: { ...NO_CARD, name: 'Scanned Example' },
    linkedin: profile,
  });
  await scan;
  expect(name.mock.calls).toEqual([['Typed Example'], ['']]);
});

it('keeps a short QR link for the rep to check without uploading or saving', async () => {
  vi.mocked(readQrFromPhoto).mockResolvedValue({ kind: 'link', url: 'https://bit.ly/fictional' });
  vi.mocked(shrinkToJpeg).mockResolvedValue(photo);
  vi.mocked(apiUpload<ScanFields>).mockResolvedValue(NO_CARD);
  await form().selectPhoto();
  expect(shrinkToJpeg).not.toHaveBeenCalled();
  expect(apiUpload).not.toHaveBeenCalled();
  expect(apiSend).not.toHaveBeenCalled();
});

it('clears the draft written during an automatic save after the server answers', async () => {
  const first = Promise.withResolvers<ReturnType<typeof savedEdit>>();
  vi.mocked(apiSend).mockReturnValueOnce(first.promise);
  const rep = liveForm();
  await rep.scan({ kind: 'linkedin', url: profile });
  vi.advanceTimersByTime(400);
  const key = 'insignar:draft:fictional-scan';
  expect(window.localStorage.getItem(key)).toContain(profile);
  first.resolve(savedEdit());
  await first.promise;
  rep.nodes();
  expect(window.localStorage.getItem(key)).toBeNull();
});

it('does not repeat the no-contact question when retrying an approved save', async () => {
  vi.mocked(apiSend).mockRejectedValueOnce(new NetworkError(false)).mockResolvedValue(savedEdit());
  const rep = liveForm({ prospect_name: 'Ada Example' });
  rep.click('Save');
  rep.click('Save anyway');
  await Promise.resolve();
  rep.nodes();
  window.dispatchEvent(new Event('online'));
  expect(apiSend).toHaveBeenCalledTimes(2);
});

it.each(['server', 'current'])('defers a QR save when the %s form has a topic', async (topic) => {
  const rep = liveForm(topic === 'server' ? { custom_problems: 'Fictional topic' } : {});
  rep.edit('quick-note', topic === 'server' ? '' : 'Fictional topic');
  await rep.scan({ kind: 'linkedin', url: profile });
  expect(apiSend).not.toHaveBeenCalled();
  expect(rep.scanner().linkedinNotice).toBe('LinkedIn on this phone. Tap Save.');
});

it('does not PATCH an unchanged profile already on the server', async () => {
  const rep = liveForm({ linkedin_url: 'https://www.linkedin.com/in/ada-example?trk=fictional' });
  await rep.scan({ kind: 'linkedin', url: profile });
  expect(apiSend).not.toHaveBeenCalled();
});

it('saves a nameless LinkedIn QR with paid features off and lets Topics add an email', async () => {
  vi.mocked(apiSend).mockResolvedValue(savedEdit());
  const rep = liveForm({ prospect_name: '' }, { scanEnabled: false });
  await rep.scan({ kind: 'linkedin', url: profile });
  expect(apiSend).toHaveBeenCalledExactlyOnceWith(
    '/api/sessions/fictional-scan',
    'PATCH',
    expect.objectContaining({ prospect_name: '', linkedin_url: profile }),
    expect.any(Object),
  );
  expect(
    rep
      .nodes()
      .some(({ props }) => props['aria-current'] === 'step' && props.children === 'Topics'),
  ).toBe(true);
  expect(rep.scanner().linkedinNotice).toBe('LinkedIn saved');
  expect(
    rep.nodes().find(({ props }) => props.title === 'How can you reach them?')?.props.open,
  ).toBe(false);
  rep.click('Add contact');
  expect(
    rep.nodes().find(({ props }) => props.title === 'How can you reach them?')?.props.open,
  ).toBe(true);
  rep.click('Add phone or email');
  rep.edit('email', 'attendee@example.test');
  rep.click('Next person');
  await Promise.resolve();
  expect(apiSend).toHaveBeenLastCalledWith(
    '/api/sessions/fictional-scan',
    'PATCH',
    expect.objectContaining({
      prospect_email: 'attendee@example.test',
      linkedin_url: profile,
      edit: expect.objectContaining({ expected_revision: 1 }),
    }),
    expect.any(Object),
  );
});

it.each(['', 'Rep Example'])(
  'fills only an empty name after a slow LinkedIn lookup (%s)',
  async (name) => {
    const lookup = Promise.withResolvers<{ profile: LinkedInProfile }>();
    vi.mocked(apiSend).mockImplementation(async (path) =>
      path.includes('/lookup/') ? lookup.promise : savedEdit(),
    );
    const rep = liveForm({ prospect_name: '' }, { lookup: true, scanEnabled: false });
    await rep.scan({ kind: 'linkedin', url: profile });
    expect(rep.scanner().linkedinNotice).toBe('LinkedIn saved');
    if (name) rep.edit('name', name);
    rep.nodes();
    lookup.resolve({
      profile: { name: 'Found Example', headline: null, company: null, title: null },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(rep.nodes().find(({ props }) => props.id === 'name')?.props.value).toBe(
      name || 'Found Example',
    );
  },
);

it('keeps the saved profile on Retake and returns to Topics on the same QR', async () => {
  vi.mocked(apiSend).mockResolvedValue(savedEdit());
  const rep = liveForm({ prospect_name: '' });
  await rep.scan({ kind: 'linkedin', url: profile });
  rep.click('Who');
  (rep.scanner().onRetake as () => void)();
  await rep.scan({ kind: 'linkedin', url: otherProfile });
  expect(
    rep.nodes().some(({ props }) => props['aria-label'] === 'Keep my linkedin: ' + profile),
  ).toBe(true);
  await rep.scan({ kind: 'linkedin', url: profile });
  expect(
    rep
      .nodes()
      .some(({ props }) => props['aria-current'] === 'step' && props.children === 'Topics'),
  ).toBe(true);
  expect(rep.scanner().linkedinNotice).toBe('LinkedIn saved');
  expect(apiSend).toHaveBeenCalledOnce();
});

it.each([true, false])('checks eligibility again on reconnect (topic added: %s)', async (topic) => {
  vi.mocked(apiSend).mockRejectedValueOnce(new NetworkError(false)).mockResolvedValue(savedEdit());
  const rep = liveForm();
  await rep.scan({ kind: 'linkedin', url: profile });
  expect(rep.scanner().linkedinNotice).toBe('No signal. LinkedIn is on this phone.');
  if (topic) rep.edit('quick-note', 'Fictional topic');
  rep.nodes();
  window.dispatchEvent(new Event('online'));
  expect(apiSend).toHaveBeenCalledTimes(topic ? 1 : 2);
});

it.each(['pagehide', 'unmount'])('flushes pending edits on %s', (event) => {
  const rep = liveForm();
  rep.edit('email', 'ada@example.com');
  rep.nodes();
  if (event === 'unmount') rep.unmount();
  else window.dispatchEvent(new Event(event));
  expect(rep.write).toHaveBeenCalledWith(
    'insignar:draft:fictional-scan',
    expect.stringContaining('ada@example.com'),
  );
});

it('warns on arrival when storage allows reads but refuses writes', () => {
  const rep = liveForm({}, { full: true });
  rep.nodes();
  expect(
    rep
      .nodes()
      .some(
        ({ props }) => props.children === "This phone can't keep a copy. Save before you leave.",
      ),
  ).toBe(true);
});

it('focuses the labelled contact prompt, then clears it when a contact exists', () => {
  const rep = liveForm();
  rep.click('Save');
  const prompt = () => rep.nodes().find(({ props }) => props.title === 'How can you reach them?')!;
  expect(prompt().props.open).toBe(true);
  expect(renderToStaticMarkup(prompt())).toContain('aria-label="How can you reach them?"');
  rep.edit('email', 'ada@example.com');
  rep.nodes();
  rep.edit('email', '');
  expect(prompt().props.open).toBe(false);
});

it.each(['unmount', 'closing'])('does not navigate after a save when %s', async (event) => {
  const pending = Promise.withResolvers<object>();
  vi.mocked(apiSend).mockReturnValueOnce(pending.promise);
  const rep = liveForm({ prospect_email: 'ada@example.com' });
  rep.click('Save');
  if (event === 'unmount') rep.unmount();
  else Object.assign(window, { insignarClosing: true });
  pending.resolve({});
  await pending.promise;
  expect(router.push).not.toHaveBeenCalled();
});

it('shows the short link host in the check link', async () => {
  const { renderScanner, selectPhoto } = form();
  const state: unknown[] = [];
  let index = 0;
  vi.mocked(useState).mockImplementation((initial?: unknown) => {
    const slot = index++;
    if (!(slot in state)) state[slot] = initial;
    return [
      state[slot],
      (value: unknown) => {
        state[slot] = value;
      },
    ];
  });
  vi.mocked(readQrFromPhoto).mockResolvedValue({ kind: 'link', url: 'https://bit.ly/fictional' });
  await selectPhoto();
  index = 0;
  expect(
    renderScanner().find(({ props }) => props.href === 'https://bit.ly/fictional')?.props.children,
  ).toEqual(['Check link (', 'bit.ly', ')']);
});

it('warns if clearing the draft fails after a successful save', async () => {
  vi.mocked(apiSend).mockResolvedValue(savedEdit());
  const rep = liveForm({ prospect_email: 'ada@example.com' });
  rep.nodes();
  vi.spyOn(window.localStorage, 'removeItem').mockImplementation(() => {
    throw new Error('Storage denied');
  });
  rep.click('Save');
  await Promise.resolve();
  expect(
    rep
      .nodes()
      .some(
        ({ props }) => props.children === "This phone can't keep a copy. Save before you leave.",
      ),
  ).toBe(true);
});

it('skips draft writes while closing', () => {
  const rep = liveForm();
  rep.edit('email', 'ada@example.com');
  rep.nodes();
  Object.assign(window, { insignarClosing: true });
  window.dispatchEvent(new Event('pagehide'));
  rep.unmount();
  expect(rep.write).not.toHaveBeenCalledWith('insignar:draft:fictional-scan', expect.anything());
});

it('keeps late profile and scan responses out of the next keyed form', async () => {
  const answer = Promise.withResolvers<{ profile: LinkedInProfile }>();
  vi.mocked(apiSend).mockReturnValueOnce(answer.promise);
  const a = liveForm({ id: 'person-a', linkedin_url: profile }, { lookup: true });
  const scan = a.scanner().onScan as (fields: ScanFields) => void;
  scan({ ...NO_CARD, linkedin: profile });
  expect(apiSend).toHaveBeenCalledOnce();
  a.unmount();
  const b = liveForm({ id: 'person-b', prospect_name: 'Second', prospect_company: '' });
  answer.resolve({ profile: { name: 'First', company: 'Late', headline: null, title: null } });
  await answer.promise;
  scan({ ...NO_CARD, company: 'Later', linkedin: profile });
  expect(apiSend).toHaveBeenCalledOnce();
  const field = (id: string) => b.nodes().find((n) => n.props.id === id)?.props.value;
  expect(field('name')).toBe('Second');
  expect(field('company')).toBe('');
  expect(b.write.mock.calls.some(([key]) => key.includes('person-a'))).toBe(false);
});
it('saves in place without changing the address', async () => {
  const rep = liveForm({ prospect_email: 'qa@example.org' });
  const history = { pushState: vi.fn(), replaceState: vi.fn() };
  Object.assign(window, { history });
  vi.mocked(apiSend).mockResolvedValueOnce(savedEdit());
  rep.click('Save');
  await Promise.resolve();
  expect(advanceRun).toHaveBeenCalledWith('fictional-scan', 'Ada Example', null, true, undefined);
  expect(rep.nodes().some((n) => n.props.open)).toBe(false);
  expect(router.push).not.toHaveBeenCalled();
  expect(history.pushState).not.toHaveBeenCalled();
  expect(history.replaceState).not.toHaveBeenCalled();
});

it('advances on a clean scan once and respects a return to Who', () => {
  const rep = liveForm({ prospect_name: '' });
  const current = () => rep.nodes().find((n) => n.props['aria-current'] === 'step')?.props.children;
  const scan = () =>
    (rep.scanner().onScan as (c: ScanFields) => void)({
      ...NO_CARD,
      name: 'New Name',
      company: 'Firm',
    });
  scan();
  expect(current()).toBe('Topics');
  rep.click('Who');
  scan();
  expect(current()).toBe('Who');
});

it('keeps offline Capture intact on quota failure and advances only after the retry commits', async () => {
  account.owner = 'alice';
  const put = vi
    .spyOn(offlineStore, 'putDraft')
    .mockRejectedValueOnce(new OfflineStorageError('full'));
  try {
    const rep = liveForm(
      { registered_at: new Date().toISOString(), memorable_info: 'Blue' },
      { online: false },
    );
    await rep.scan({ kind: 'unknown' });
    rep.click('Save');
    expect(put).not.toHaveBeenCalled();
    rep.click('Save anyway');
    await vi.advanceTimersByTimeAsync(1);
    expect(rep.nodes().some((n) => n.props.children === 'Phone storage is full')).toBe(true);
    expect(rep.nodes().find((n) => n.props.id === 'name')?.props.value).toBe('Ada Example');
    expect(advanceRun).not.toHaveBeenCalled();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof offlineStore.putDraft>>>();
    put.mockReturnValueOnce(pending.promise);
    rep.click('Save');
    rep.click('Save anyway');
    expect(advanceRun).not.toHaveBeenCalled();
    const input = put.mock.calls[1]![0];
    expect(input.fields.memorable_info).toBe('Blue');
    expect(input.photos[0]?.blob).toBe(photo);
    const saved = {
      ...input,
      revision: 1,
      state: 'waiting' as const,
      attempts: 0,
      nextTry: 0,
      lastError: null,
      serverRevision: 0,
    };
    pending.resolve(saved);
    await vi.advanceTimersByTimeAsync(1);
    expect(advanceRun).toHaveBeenCalledWith(input.id, 'Ada Example', saved, false, undefined);
    expect(apiUpload).not.toHaveBeenCalled();
    expect(apiSend).not.toHaveBeenCalled();
  } finally {
    account.owner = '';
    put.mockRestore();
  }
});
it('Retake only undoes fills from the latest card', () => {
  const rep = liveForm({ prospect_name: '' });
  const choose = () => (rep.scanner().onChoosePhoto as () => void)();
  const scan = (card: ScanFields) => (rep.scanner().onScan as (c: ScanFields) => void)(card);
  choose();
  scan({ ...NO_CARD, name: 'Earlier' });
  choose();
  scan({ ...NO_CARD, company: 'Later' });
  (rep.scanner().onRetake as () => void)();
  expect(rep.nodes().find((n) => n.props.id === 'name')?.props.value).toBe('Earlier');
  expect(rep.nodes().find((n) => n.props.id === 'company')?.props.value).toBe('');
});
it('opening More never asks for a website', async () => {
  const rep = liveForm({ prospect_company: 'Example' }, { lookup: true });
  rep.click('More');
  const runIfChanged = vi.fn();
  const lookup = rep.nodes().find((n) => n.props.path === '/api/lookup/company')!;
  (lookup.props.onReady as (a: unknown) => void)({ runIfChanged });
  await vi.advanceTimersByTimeAsync(600);
  expect(runIfChanged).not.toHaveBeenCalled();
});
it('uses a replayable automatic PATCH and queues a later manual edit', async () => {
  account.owner = 'alice';
  const put = vi.spyOn(offlineStore, 'putDraft').mockImplementation(async (input) => ({
    ...input,
    revision: (input.revision ?? 0) + 1,
    serverRevision: 2,
    state: 'waiting',
    attempts: 0,
    nextTry: 0,
    lastError: null,
  }));
  try {
    vi.mocked(apiSend).mockRejectedValueOnce(new NetworkError(true));
    const rep = liveForm({ details_revision: 2 });
    await rep.scan({ kind: 'linkedin', url: profile });
    await vi.advanceTimersByTimeAsync(1);
    expect(apiSend).toHaveBeenCalledWith(
      expect.any(String),
      'PATCH',
      expect.objectContaining({ offline: { expected_revision: 2, save_id: expect.any(String) } }),
      expect.objectContaining({ timeoutMs: 4000 }),
    );
    expect(put).toHaveBeenCalledOnce();
    rep.edit('company', 'Later');
    rep.click('Save');
    await vi.advanceTimersByTimeAsync(1);
    expect(put.mock.calls[1]?.[0]).toMatchObject({
      revision: 1,
      fields: { prospect_company: 'Later' },
    });
  } finally {
    account.owner = '';
    put.mockRestore();
  }
});
it('shrinks offline photos before queueing and keeps an earlier shot on retake', async () => {
  account.owner = 'alice';
  const jpeg = new Blob(['small']);
  const put = vi.spyOn(offlineStore, 'putDraft').mockRejectedValue(new OfflineStorageError('full'));
  try {
    vi.mocked(shrinkToJpeg).mockResolvedValue(jpeg);
    const rep = liveForm({ prospect_phone: '12345678' }, { online: false });
    await rep.scan({ kind: 'unknown' });
    (rep.scanner().onChoosePhoto as () => void)();
    (rep.scanner().onRetake as () => void)();
    rep.click('Save');
    await vi.advanceTimersByTimeAsync(1);
    expect(shrinkToJpeg).toHaveBeenCalledWith(photo, 1400);
    expect(put.mock.calls[0]?.[0].photos[0]?.blob).toBe(jpeg);
  } finally {
    account.owner = '';
    put.mockRestore();
  }
});
it('does not reopen an already open sheet when Activity resumes', () => {
  const sheet = liveForm()
    .nodes()
    .find((n) => n.props.title === 'Who is it?')!;
  const dialog = { open: true, showModal: vi.fn(), close: vi.fn() };
  const layout = vi.mocked(useLayoutEffect).mockImplementation((f) => {
    f();
  });
  vi.mocked(useRef).mockReturnValue({ current: dialog });
  try {
    draw(() => (sheet.type as (p: unknown) => ReactNode)({ ...sheet.props, open: true }));
    expect(dialog.showModal).not.toHaveBeenCalled();
  } finally {
    layout.mockReset();
    vi.mocked(useRef).mockReset();
  }
});
it('offers a single explicit website search only after company changes', () => {
  const rep = liveForm({ prospect_company: 'Old' }, { lookup: true });
  rep.click('More');
  const offered = () => rep.nodes().some((n) => n.props.children === 'Find website');
  expect(offered()).toBe(false);
  rep.edit('company', 'New');
  expect(offered()).toBe(true);
  const lookup = rep.nodes().find((n) => n.props.path === '/api/lookup/company')!;
  const runIfChanged = vi.fn();
  (lookup.props.onReady as (a: unknown) => void)({ runIfChanged });
  rep.click('Find website');
  expect(runIfChanged).toHaveBeenCalledOnce();
  expect(offered()).toBe(false);
  expect(lookup.props.retryInline).toBe(false);
});

const fakeTranscript = 'Synthetic transcription. They asked for a demo and two samples.';
const privateNote = 'Synthetic private observation';

function speechForm(online = true, enabled = true, fields: Partial<Row<'sessions'>> = {}) {
  const mic = { stop: vi.fn() };
  const camera = { stop: vi.fn() };
  account.picture = { getTracks: () => [camera] };
  const rep = liveForm(
    {
      prospect_company: 'Example Events',
      memorable_info: privateNote,
      custom_problems: 'Previously typed',
      prospect_email: 'ada@example.test',
      ...fields,
    },
    { online, speechEnabled: enabled },
  );
  const microphoneStream = { getTracks: () => [mic] };
  const getUserMedia = vi.fn().mockResolvedValue(microphoneStream);
  Object.assign(navigator, { mediaDevices: { getUserMedia } });
  const starts = vi.fn();
  let recorderError: (() => void) | undefined;
  class FakeRecorder {
    static isTypeSupported = (type: string) => type.startsWith('audio/webm');
    state = 'inactive';
    onerror: (() => void) | null = null;
    onstop: (() => void) | null = null;
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    constructor(stream: unknown, options: MediaRecorderOptions) {
      expect(stream).toBe(microphoneStream);
      expect(options).toEqual({ mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 });
      recorderError = () => this.onerror?.();
    }
    start() {
      this.state = 'recording';
      starts();
    }
    stop() {
      this.state = 'inactive';
      void Promise.resolve().then(() => {
        this.ondataavailable?.({ data: new Blob(['synthetic']) });
        this.onstop?.();
      });
    }
  }
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.mocked(apiUpload).mockResolvedValue({ text: fakeTranscript, speakers: false });
  vi.mocked(apiSend).mockResolvedValue({
    ...EMPTY_FILL,
    niche: 'Events',
    name: 'Replacement Name',
    company: 'Replacement Company',
    problems: ['Needs a demo'],
    extra: 'Send two samples',
  });
  rep.click('Topics');
  function node<P>(component: (props: P) => ReactNode) {
    return rep.nodes().find(({ type }) => type === component)?.props as P | undefined;
  }
  function control<P>(component: (props: P) => ReactNode, label: string) {
    const props = node(component);
    const button =
      props &&
      elements(component(props)).find(
        ({ type, props }) =>
          type === 'button' && (props['aria-label'] === label || props.children === label),
      );
    expect(button, label).toBeTruthy();
    return button!.props as { onClick: () => void; disabled?: boolean };
  }
  function value(id: string) {
    return rep.nodes().find(({ props }) => props.id === id)?.props.value;
  }
  const start = () => control(SpeechMic, 'Record a recap').onClick();
  const stop = () => control(SpeechRecordingBar, 'Stop recording').onClick();
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return {
    rep,
    mic,
    camera,
    getUserMedia,
    starts,
    node,
    control,
    value,
    start,
    stop,
    settle,
    recorderError: () => recorderError?.(),
  };
}

it('records with a single tap, rejects a double tap and applies and undoes just the proposed fields', async () => {
  const ui = speechForm();
  const click = ui.control(SpeechMic, 'Record a recap').onClick;
  click();
  click();
  await ui.settle();
  expect(ui.starts).toHaveBeenCalledOnce();
  expect(ui.getUserMedia).toHaveBeenCalledExactlyOnceWith({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false,
  });
  ui.stop();
  expect(ui.mic.stop).toHaveBeenCalledOnce();
  expect(ui.camera.stop).not.toHaveBeenCalled();
  expect(account.restart).not.toHaveBeenCalled();
  await ui.settle();
  expect(ui.value('quick-note')).toBe('Previously typed\nSend two samples');
  expect(ui.rep.nodes().some(({ props }) => props['aria-label'] === 'Remove Needs a demo')).toBe(
    true,
  );
  const [, form] = vi.mocked(apiUpload).mock.calls[0]!;
  expect(form).toBeInstanceOf(FormData);
  expect((form as FormData).get('keyterms')).toBe(
    JSON.stringify(['Ada Example', 'Example Events', 'Needs a demo', 'Needs samples']),
  );
  expect((form as FormData).get('mode')).toBe('recap');
  expect(JSON.stringify(vi.mocked(apiSend).mock.calls)).not.toContain(privateNote);
  expect(ui.value('name')).toBe('Ada Example');
  expect(ui.value('company')).toBe('Example Events');
  expect(ui.value('quick-note')).not.toContain(fakeTranscript);
  ui.control(SpeechFeedback, 'Undo').onClick();
  expect(ui.value('quick-note')).toBe('Previously typed');
  expect(ui.rep.nodes().some(({ props }) => props['aria-label'] === 'Remove Needs a demo')).toBe(
    false,
  );
});

it('drops Undo after a rep edit and opens a failed extraction for explicit append', async () => {
  const ui = speechForm();
  ui.start();
  await ui.settle();
  ui.stop();
  await ui.settle();
  ui.rep.edit('quick-note', 'Edited after speech');
  expect(ui.node(SpeechFeedback)?.undo).toBeUndefined();

  vi.mocked(apiSend).mockRejectedValueOnce(new Error('synthetic failure'));
  ui.start();
  await ui.settle();
  ui.stop();
  await ui.settle();
  const result = elements(SpeechFeedback(ui.node(SpeechFeedback)!));
  expect(result.find(({ type }) => type === 'details')?.props.open).toBe(true);
  expect(ui.value('quick-note')).toBe('Edited after speech');
  ui.control(SpeechFeedback, 'Use my words').onClick();
  expect(ui.value('quick-note')).toBe('Edited after speech\n' + fakeTranscript);
  expect(ui.control(SpeechFeedback, 'Use my words').disabled).toBe(true);
});

it('leaves typed text intact when the proposed addition would exceed the discussion limit', async () => {
  const ui = speechForm();
  const full = 'a'.repeat(995);
  ui.rep.edit('quick-note', full);
  ui.start();
  await ui.settle();
  ui.stop();
  await ui.settle();
  expect(ui.value('quick-note')).toBe(full);
  expect(ui.control(SpeechFeedback, 'Use my words').disabled).toBe(true);
});

it('shows one sentence after microphone denial and allows retrying recording', async () => {
  const ui = speechForm();
  ui.getUserMedia.mockRejectedValueOnce(new DOMException('made up reason', 'NotAllowedError'));
  ui.start();
  await ui.settle();
  expect(ui.node(SpeechFeedback)?.recorder.phase).toEqual({
    kind: 'message',
    message: 'Microphone access was denied.',
  });
  ui.start();
  await ui.settle();
  expect(ui.starts).toHaveBeenCalledOnce();
  ui.rep.unmount();
  expect(ui.mic.stop).toHaveBeenCalledOnce();
  expect(ui.camera.stop).not.toHaveBeenCalled();
});

it.each(['error', 'sign-out'] as const)('releases the microphone on %s', async (event) => {
  const ui = speechForm();
  ui.start();
  await ui.settle();
  if (event === 'error') ui.recorderError();
  else window.dispatchEvent(new Event('insignar:capture-closed'));
  await ui.settle();
  expect(ui.mic.stop).toHaveBeenCalledOnce();
  expect(ui.camera.stop).not.toHaveBeenCalled();
  expect(account.restart).not.toHaveBeenCalled();
  expect(apiUpload).not.toHaveBeenCalled();
});

it('keeps what was said when the screen locks and writes it up on return', async () => {
  const ui = speechForm();
  ui.start();
  await ui.settle();
  Object.assign(ui.rep.doc, { hidden: true });
  ui.rep.doc.dispatchEvent(new Event('visibilitychange'));
  await ui.settle();
  expect(ui.mic.stop).toHaveBeenCalled();
  expect(ui.camera.stop).not.toHaveBeenCalled();
  expect(apiUpload).not.toHaveBeenCalled();
  Object.assign(ui.rep.doc, { hidden: false });
  ui.rep.doc.dispatchEvent(new Event('visibilitychange'));
  ui.rep.doc.dispatchEvent(new Event('visibilitychange'));
  await ui.settle();
  expect(apiUpload).toHaveBeenCalledOnce();
  expect(ui.value('quick-note')).toContain('Send two samples');
});

it('stops a permission request that resolves after the old person unmounts', async () => {
  const ui = speechForm();
  const permission = Promise.withResolvers<{ getTracks: () => { stop: () => void }[] }>();
  ui.getUserMedia.mockReturnValueOnce(permission.promise);
  ui.start();
  ui.rep.unmount();
  permission.resolve({ getTracks: () => [ui.mic] });
  await ui.settle();
  expect(ui.starts).not.toHaveBeenCalled();
  expect(ui.mic.stop).toHaveBeenCalledOnce();
});

it.each(['save', 'change person'] as const)(
  'drops a late extraction when the rep chooses to %s',
  async (action) => {
    const ui = speechForm();
    const late = Promise.withResolvers<object>();
    vi.mocked(apiSend).mockReturnValueOnce(late.promise);
    ui.start();
    await ui.settle();
    ui.stop();
    await ui.settle();
    const signal = vi.mocked(apiSend).mock.calls[0]?.[3]?.signal;
    expect(signal?.aborted).toBe(false);
    if (action === 'save') {
      ui.rep.click('Save');
      expect(vi.mocked(apiSend).mock.calls[1]?.[0]).toBe('/api/sessions/fictional-scan');
    } else ui.rep.unmount();
    expect(signal?.aborted).toBe(true);
    late.resolve({ ...EMPTY_FILL, extra: 'Late from the previous person' });
    await ui.settle();
    expect(ui.value('quick-note')).toBe('Previously typed');
    if (action === 'change person') {
      const next = speechForm(true, true, { id: 'fictional-next', custom_problems: 'Next lead' });
      expect(next.value('quick-note')).toBe('Next lead');
    }
  },
);

it('retries only the in-memory upload and drops it on Delete', async () => {
  const ui = speechForm();
  vi.mocked(apiUpload).mockRejectedValue(new NetworkError(false));
  ui.start();
  await ui.settle();
  ui.stop();
  await ui.settle();
  expect(ui.node(SpeechFeedback)?.recorder.phase.kind).toBe('retry');
  ui.control(SpeechFeedback, 'Try again').onClick();
  await ui.settle();
  const [first, second] = vi.mocked(apiUpload).mock.calls;
  expect(await ((first![1] as FormData).get('audio') as File).text()).toBe(
    await ((second![1] as FormData).get('audio') as File).text(),
  );
  ui.control(SpeechFeedback, 'Delete').onClick();
  await ui.settle();
  expect(ui.node(SpeechFeedback)?.recorder.phase.kind).toBe('idle');
  expect(ui.rep.write).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.stringContaining('synthetic'),
  );
});

it('requires consent, auto-stops both mode at three minutes and never offers to append its transcript', async () => {
  const ui = speechForm();
  ui.rep.click('More');
  const row = ui.node(RecordBoth)!;
  const refused = draw(() => RecordBoth(row));
  expect(elements(refused).find(({ props }) => props.children === 'Start')?.props.disabled).toBe(
    true,
  );
  await row.recorder.start('both', false);
  expect(ui.getUserMedia).not.toHaveBeenCalled();
  vi.mocked(useState).mockReturnValueOnce([true, vi.fn()]);
  const consented = draw(() => RecordBoth(row));
  (
    elements(consented).find(({ props }) => props.children === 'Start')!.props.onClick as () => void
  )();
  await ui.settle();
  await vi.advanceTimersByTimeAsync(179_999);
  expect(ui.mic.stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(ui.mic.stop).toHaveBeenCalledOnce();
  expect((vi.mocked(apiUpload).mock.calls[0]?.[1] as FormData).get('mode')).toBe('both');
  const feedback = elements(SpeechFeedback(ui.node(SpeechFeedback)!));
  expect(feedback.some(({ props }) => props.children === 'Use my words')).toBe(false);
});

it('auto-stops recap after one minute and falls back to browser dictation after a 501', async () => {
  const ui = speechForm();
  vi.mocked(apiUpload).mockRejectedValueOnce(new ApiError(501, 'speech_not_configured'));
  ui.start();
  await ui.settle();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ui.mic.stop).toHaveBeenCalledOnce();
  expect(ui.node(SpeechMic)).toBeUndefined();
  expect(ui.node(VoiceRecap)).toBeDefined();
});

it('keeps browser dictation and AudioMemo when speech is off, and shows neither offline', () => {
  const off = speechForm(true, false);
  expect(off.node(VoiceRecap)).toBeDefined();
  expect(off.node(AudioMemo)).toBeDefined();
  expect(off.node(SpeechMic)).toBeUndefined();
  const offline = speechForm(false, false);
  expect(offline.node(VoiceRecap)).toBeUndefined();
  expect(offline.node(AudioMemo)).toBeUndefined();
});

it.each([
  [400, 'invalid_audio', 'Type it'],
  [429, 'Daily limit reached for voice recaps.', 'Daily limit'],
])('does not offer to resend audio refused with %i', async (status, code, message) => {
  const ui = speechForm();
  vi.mocked(apiUpload).mockRejectedValueOnce(new ApiError(status, code));
  ui.start();
  await ui.settle();
  ui.stop();
  await ui.settle();
  const phase = ui.node(SpeechMic)!.recorder.phase;
  expect(phase).toMatchObject({ kind: 'message', message: expect.stringContaining(message) });
  ui.start();
  await ui.settle();
  expect(ui.starts).toHaveBeenCalledTimes(2);
});

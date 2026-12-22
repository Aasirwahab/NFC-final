import {
  Children,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { offlineStore, OfflineStorageError } from '@/lib/offline/store';
import { DetailsForm } from '@/app/(app)/sessions/[id]/edit/details-form';
import { ScanRecovery } from '@/app/(app)/sessions/[id]/edit/scan-recovery';
import { Textarea } from '@/components/ui/field';
import { shrinkToJpeg } from '@/lib/browser/image';
import { readQrFromPhoto } from '@/lib/browser/qr-photo';
import { NO_CARD } from '@/lib/capture/card-fields';
import type { QrResult } from '@/lib/capture/qr';
import type { ScanFields } from '@/lib/capture/reconcile';
import type { LinkedInProfile } from '@/lib/lookup/linkedin-profile';
import type { Row } from '@/lib/db/types';
import { ApiError, apiSend, apiUpload, NetworkError } from '@/lib/http/client';

vi.mock('react', { spy: true });
const account = vi.hoisted(() => ({ owner: '' }));
const advanceRun = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/sessions/[id]/edit/run', () => ({
  useRun: () => ({ owner: account.owner, next: advanceRun, refresh: router.refresh }),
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
  expect(apiUpload).toHaveBeenCalledWith('/api/capture/card', photo, expect.any(Object));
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
    else expect(company).toHaveBeenCalledWith('Lookup Company');
  },
);

const profile = 'https://www.linkedin.com/in/ada-example';
const otherProfile = 'https://www.linkedin.com/in/jo-example';

function liveForm(
  extra: Partial<Row<'sessions'>> = {},
  { online = true, full = false, denied = false, lookup = false } = {},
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
  const effects: { deps?: readonly unknown[]; cleanup?: () => void }[] = [];
  function render<T>(component: () => T): T {
    let stateIndex = 0;
    let refIndex = 0;
    let effectIndex = 0;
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
    vi.mocked(useEffect).mockReset();
    vi.mocked(useLayoutEffect).mockReset();
    vi.mocked(useRef).mockReset();
    vi.mocked(useState).mockReset();
    pending.forEach((effect) => effect());
    return result;
  }
  const current = () => form(true, { prospect_name: 'Ada Example', ...extra }, lookup, render);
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
  const scanner = () => nodes().find(({ props }) => typeof props.onScan === 'function')!.props;
  return { nodes, click, edit, scan, doc, write, focus, unmount, scanner };
}

it('asks once per save attempt and keeps the no-contact message after further edits', async () => {
  vi.mocked(apiSend).mockResolvedValue({});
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

it.each([
  { prospect_submitted_email: 'ada@example.com' },
  { prospect_submitted_phone: '+44 7700 900123' },
])('saves without prompting when the prospect supplied a channel', (submitted) => {
  vi.mocked(apiSend).mockResolvedValue({});
  liveForm({ prospect_name: 'Ada Example', ...submitted }).click('Save');
  expect(apiSend).toHaveBeenCalledTimes(1);
});

it('saves a reconciled contact QR and sends newer typing only after the first PATCH answers', async () => {
  const first = Promise.withResolvers<object>();
  vi.mocked(apiSend).mockReturnValueOnce(first.promise).mockResolvedValue({});
  const rep = liveForm({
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
  first.resolve({});
  await first.promise;
  expect(scanner().linkedinSaved).toBe(true);
  expect(apiSend).toHaveBeenNthCalledWith(
    2,
    '/api/sessions/fictional-scan',
    'PATCH',
    expect.objectContaining({ prospect_company: 'Updated Example Co', linkedin_url: profile }),
    expect.any(Object),
  );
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
  first.resolve({});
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
        invalid: 'LinkedIn on this phone. Add their name, then Save.',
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
  vi.mocked(apiSend).mockReturnValueOnce(first.promise).mockResolvedValue({});
  const rep = liveForm();
  await rep.scan({ kind: 'linkedin', url: profile });
  await rep.scan({
    kind: 'vcard',
    card: { ...NO_CARD, email: 'ada@example.com' },
    linkedin: profile,
  });
  expect(apiSend).toHaveBeenCalledTimes(1);
  first.resolve({});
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
    vi.mocked(apiSend).mockReturnValueOnce(first.promise).mockResolvedValue({});
    const rep = liveForm();
    await rep.scan({ kind: 'linkedin', url: profile });
    rep.edit(id, id === 'linkedin' ? otherProfile : 'Fictional topic');
    rep.nodes();
    first.resolve({});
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
  const first = Promise.withResolvers<object>();
  vi.mocked(apiSend).mockReturnValueOnce(first.promise);
  const rep = liveForm();
  await rep.scan({ kind: 'linkedin', url: profile });
  vi.advanceTimersByTime(400);
  const key = 'insignar:draft:fictional-scan';
  expect(window.localStorage.getItem(key)).toContain(profile);
  first.resolve({});
  await first.promise;
  rep.nodes();
  expect(window.localStorage.getItem(key)).toBeNull();
});

it('does not repeat the no-contact question when retrying an approved save', async () => {
  vi.mocked(apiSend).mockRejectedValueOnce(new NetworkError(false)).mockResolvedValue({});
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

it('asks for a name before automatically saving a QR link', async () => {
  const rep = liveForm({ prospect_name: '' });
  await rep.scan({ kind: 'linkedin', url: profile });
  expect(apiSend).not.toHaveBeenCalled();
  expect(rep.scanner().linkedinNotice).toBe('LinkedIn on this phone. Add their name, then Save.');
});

it.each([true, false])('checks eligibility again on reconnect (topic added: %s)', async (topic) => {
  vi.mocked(apiSend).mockRejectedValueOnce(new NetworkError(false)).mockResolvedValue({});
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
  vi.mocked(apiSend).mockResolvedValue({});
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
  vi.mocked(apiSend).mockResolvedValueOnce({});
  rep.click('Save');
  await Promise.resolve();
  expect(advanceRun).toHaveBeenCalledWith('fictional-scan', 'Ada Example');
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
    expect(advanceRun).toHaveBeenCalledWith(input.id, 'Ada Example', saved);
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

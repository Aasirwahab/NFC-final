import { Children, isValidElement, useState, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { DetailsForm } from '@/app/(app)/sessions/[id]/edit/details-form';
import { ScanRecovery } from '@/app/(app)/sessions/[id]/edit/scan-recovery';
import { Input, Textarea } from '@/components/ui/field';
import { shrinkToJpeg } from '@/lib/browser/image';
import { readQrFromPhoto } from '@/lib/browser/qr-photo';
import { NO_CARD } from '@/lib/capture/card-fields';
import type { QrResult } from '@/lib/capture/qr';
import type { ScanFields } from '@/lib/capture/reconcile';
import type { LinkedInProfile } from '@/lib/lookup/linkedin-profile';
import type { Row } from '@/lib/db/types';
import { ApiError, apiSend, apiUpload } from '@/lib/http/client';

vi.mock('react', { spy: true });
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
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

function form(fastScan = true, session: Partial<Row<'sessions'>> = {}, lookupEnabled = false) {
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
  const fields = elements(draw(() => DetailsForm(props)));
  const scanner = fields.find(({ props }) => typeof props.onScan === 'function')!;
  const renderScanner = () =>
    elements(
      draw(() => {
        const render = scanner.type as (props: typeof scanner.props) => ReactNode;
        return render(scanner.props);
      }),
    );
  const selectPhoto = (nodes = renderScanner()) => {
    const picker = nodes.find(
      ({ type, props }) => type === 'input' && props.capture === 'environment',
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
  const change = fields.find(({ type, props }) => type === Input && props.id === 'name')!.props
    .onChange as (event: { target: { value: string }; nativeEvent: { inputType: string } }) => void;
  change({ target: { value: 'Typed Example' }, nativeEvent: { inputType: 'insertText' } });
  change({ target: { value: '' }, nativeEvent: { inputType: 'deleteContentBackward' } });
}

afterEach(() => vi.resetAllMocks());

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

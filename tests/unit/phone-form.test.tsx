import { phonePhoto } from '@/lib/browser/phone-photo';
import { it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PhonePerson } from '@/app/(app)/sessions/[id]/edit/phone-person';
import { RunContext } from '@/app/(app)/sessions/[id]/edit/run';
import { startPerson } from '@/lib/capture/phone-save';
import * as photo from '@/lib/browser/qr-photo';
import * as image from '@/lib/browser/image';
it('uses the existing folded panel for More', () => {
  const markup = renderToStaticMarkup(
    <RunContext.Provider value={{ enable: vi.fn() } as never}>
      <PhonePerson person={startPerson('a')} />
    </RunContext.Provider>,
  );
  expect(markup).toMatch(/<details class="[^"]+"><summary>More/);
});
it('keeps the small jpeg even if QR decoding throws', async () => {
  const jpeg = new Blob(['small']);
  const file = new File(['big'], 'test.jpg');
  vi.spyOn(photo, 'readQrFromPhoto').mockRejectedValueOnce(new Error());
  vi.spyOn(image, 'shrinkToJpeg').mockResolvedValueOnce(jpeg);
  try {
    expect(await phonePhoto(file)).toEqual({ blob: jpeg, qr: { kind: 'unknown' } });
  } finally {
    vi.restoreAllMocks();
  }
});
it('shows only the current account’s two reopenable people on cold Today', async () => {
  const { ColdDrafts } = await import('@/app/(app)/sessions/[id]/edit/cold-drafts');
  const { createOfflineStore } = await import('@/lib/offline/store');
  const { OfflineIdb } = await import('../helpers/offline-idb');
  const idb = new OfflineIdb(),
    store = createOfflineStore(() => idb.factory);
  const drafts = await Promise.all(
    ['A', 'B', 'Other'].map((name) =>
      store.putDraft({
        ...startPerson(name === 'Other' ? 'b' : 'a'),
        photos: [],
        fields: { prospect_name: name },
      }),
    ),
  );
  const html = renderToStaticMarkup(<ColdDrafts drafts={drafts} owner="a" open={vi.fn()} />);
  expect(html).toContain('On this phone · 2');
  expect(html).not.toContain('Other');
  expect(html.match(/<button/g)).toHaveLength(2);
});

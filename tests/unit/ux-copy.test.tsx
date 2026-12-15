import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { PitchWaiting } from '@/app/(app)/sessions/[id]/preview/pitch-waiting';
import { isPitchWriting } from '@/app/(app)/sessions/[id]/edit/pitch-refresh';

const read = (p: string) => readFileSync(p, 'utf8');
const PREVIEW = 'app/(app)/sessions/[id]/preview';

it('Their page says the pitch is being written, with a time', () => {
  const html = renderToStaticMarkup(<PitchWaiting status="processing" />);
  expect(html).toContain('Writing their pitch. About 30 seconds.');
  expect(html).not.toContain('Draft pitch');
  expect(isPitchWriting('queued')).toBe(true);
  expect(isPitchWriting('completed')).toBe(false);
});

it('reuses the one pitch poller: no second interval on the preview screen', () => {
  expect(read(`${PREVIEW}/pitch-waiting.tsx`)).toContain('startPitchRefresh');
  expect(read(`${PREVIEW}/pitch-waiting.tsx`)).not.toContain('setInterval');
  expect(read(`${PREVIEW}/page.tsx`)).not.toContain('setInterval');
});

it('Details tab label gives the wait time', () => {
  expect(read('app/(app)/sessions/[id]/edit/details-form.tsx')).toContain(
    "'Writing a draft pitch. About 30 seconds.'",
  );
});

it('the rep sees one term, "standard note", never "safe note"', () => {
  for (const f of [
    `${PREVIEW}/page.tsx`,
    `${PREVIEW}/pitch-tools.tsx`,
    `${PREVIEW}/approve-pitch.tsx`,
    'app/(app)/settings/settings-forms.tsx',
  ]) {
    expect(read(f), f).not.toMatch(/safe note/i);
  }
  expect(read(`${PREVIEW}/page.tsx`)).toContain('Live now · Standard note');
});

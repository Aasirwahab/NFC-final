import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { direction, QuickWheel, wheelChange } from '@/app/(app)/sessions/[id]/edit/quick-wheel';
import { MAX_TICKED_PROBLEMS } from '@/lib/capture/chips';
it('maps cardinal gestures and ignores small or ambiguous movements', () => {
  expect([direction(0, -50), direction(60, 0), direction(0, 50), direction(-60, 0)]).toEqual([
    0, 1, 2, 3,
  ]);
  expect(direction(3, 9)).toBe(-1);
  expect(direction(40, 43)).toBe(-1);
});
it('keeps previous drafts available to undo and respects the chip limit', () => {
  const full = Array.from({ length: MAX_TICKED_PROBLEMS }, (_, i) => String(i));
  expect(wheelChange(full, 'new')).toBe(full);
  const removed = wheelChange(full, '0');
  expect(removed).not.toContain('0');
  expect(full).toContain('0');
  expect(wheelChange(removed, 'new')).toContain('new');
});
it('offers four real topics, paging and no automatic submit', () => {
  const html = renderToStaticMarkup(
    <QuickWheel
      options={['A', 'B', 'C', 'D', 'E']}
      selected={['A']}
      onToggle={() => {
        throw Error();
      }}
    />,
  );
  expect(html).toContain('aria-pressed="true"');
  expect(html.match(/aria-pressed=/g)).toHaveLength(4);
  for (const s of ['Next', 'Cancel', 'Undo', 'Apply topics']) expect(html).toContain(s);
  expect(html).not.toContain('type="submit"');
});

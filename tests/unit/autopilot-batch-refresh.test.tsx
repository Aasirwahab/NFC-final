import { Children, isValidElement, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { BatchReview } from '@/app/(app)/autopilot/batch-review';
import { MessageActions } from '@/app/(app)/autopilot/send-actions';
import { Button as ActionButton } from '@/components/ui/button';
import { apiSend } from '@/lib/http/client';
import type { BatchItem } from '@/lib/autopilot/batch';
const hooks = vi.hoisted(() => ({ values: [] as unknown[], index: 0 }));
beforeEach(() => {
  hooks.values = [];
  vi.clearAllMocks();
});
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (value: unknown) => {
    const i = hooks.index++;
    if (!(i in hooks.values)) hooks.values[i] = value;
    return [
      hooks.values[i],
      (next: unknown) => {
        hooks.values[i] = typeof next === 'function' ? next(hooks.values[i]) : next;
      },
    ];
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/http/client', () => ({
  apiSend: vi.fn(async () => ({ approved: 1, skipped: [] })),
}));
type Button = {
  'aria-label'?: string;
  onClick: () => unknown;
  disabled?: boolean;
  children?: ReactNode;
};
function render(items: BatchItem[]) {
  hooks.index = 0;
  const buttons: Button[] = [];
  function walk(node: ReactNode) {
    Children.forEach(node, (el) => {
      if (!isValidElement<Button>(el)) return;
      if (el.type === 'button') buttons.push(el.props);
      walk(el.props.children);
    });
  }
  walk(BatchReview({ items }));
  return buttons;
}
const ids: Record<string, string> = {
  Ana: crypto.randomUUID(),
  Bea: crypto.randomUUID(),
  Cara: crypto.randomUUID(),
};
const item = (name: string, version = 1): BatchItem => ({
  name,
  sessionId: ids[name]!,
  key: (name.charCodeAt(0) + version * 10).toString(16).padStart(64, '0'),
  version,
  kind: 'first',
  email: name + '@example.test',
  subject: 'Hello',
  text: 'Hi ' + name,
});
it('does not approve an excluded or new recipient after a refresh', async () => {
  const first = render([item('Ana'), item('Bea')]);
  first.find((b) => b['aria-label'] === 'Leave Ana out')!.onClick();
  const before = render([item('Ana'), item('Bea')]);
  expect(before.some((b) => b['aria-label'] === 'Include Ana')).toBe(true);
  const refreshed = render([item('Ana', 2), item('Bea'), item('Cara')]);
  const submit = refreshed.find((b) => !b['aria-label']);
  if (submit && !submit.disabled) await submit.onClick();
  const body = vi.mocked(apiSend).mock.calls[0]?.[2] as
    { rows: { sessionId: string; exclude: boolean }[] } | undefined;
  const sent = body?.rows.filter((row) => !row.exclude).map((row) => row.sessionId) ?? [];
  expect(sent).toEqual([ids.Bea]);
  expect(body?.rows).toContainEqual(expect.objectContaining({ sessionId: ids.Ana, exclude: true }));
});

it('requires fresh inclusion for a version change even if the content hash stays the same', async () => {
  render([item('Ana')]);
  const updated = [{ ...item('Ana'), version: 2 }];
  const refreshed = render(updated);
  expect(refreshed.find((b) => !b['aria-label'])?.disabled).toBe(true);
  refreshed.find((b) => b['aria-label'] === 'Include Ana')!.onClick();
  await render(updated)
    .find((b) => !b['aria-label'])!
    .onClick();
  expect(apiSend).toHaveBeenCalledWith('/api/autopilot/sends/batch', 'POST', {
    rows: [expect.objectContaining({ sessionId: ids.Ana, version: 2, exclude: false })],
  });
});

it('blocks submitting stale text if the version changes while editing', async () => {
  const editor = (version: number) => {
    hooks.index = 0;
    return MessageActions({
      target: { sessionId: ids.Ana!, kind: 'first', version },
      subject: 'Hello',
      body: 'Draft ' + version,
    });
  };
  function findButton(node: ReactNode, label: string): Button | undefined {
    for (const el of Children.toArray(node)) {
      if (!isValidElement<Button>(el)) continue;
      if (el.type === ActionButton && el.props.children === label) return el.props;
      const result = findButton(el.props.children, label);
      if (result) return result;
    }
  }
  findButton(editor(1), 'Edit')!.onClick();
  expect(findButton(editor(1), 'Save')?.disabled).toBe(false);
  const stale = editor(2);
  expect(findButton(stale, 'Save')?.disabled).toBe(true);
  await stale.props.onSubmit({ preventDefault: vi.fn() });
  expect(apiSend).not.toHaveBeenCalled();
  findButton(stale, 'Cancel')!.onClick();
  findButton(editor(2), 'Edit')!.onClick();
  expect(findButton(editor(2), 'Save')?.disabled).toBe(false);
});

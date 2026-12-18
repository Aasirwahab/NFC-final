import { Children, isValidElement, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { VoiceRecap } from '@/app/(app)/sessions/[id]/edit/voice-recap';
const h = vi.hoisted(() => ({ values: [] as unknown[], i: 0, active: { current: null } }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: () => {},
  useRef: () => h.active,
  useState: (init: unknown) => {
    const i = h.i++;
    h.values[i] ??= init;
    return [
      h.values[i],
      (value: unknown) => {
        h.values[i] = value;
      },
    ];
  },
}));
afterEach(() => {
  h.values = [];
  h.active.current = null;
  vi.unstubAllGlobals();
});
function render(append: (v: string) => void, note = 'Partnership:') {
  h.i = 0;
  const root = VoiceRecap({ note, append });
  const controls = new Map<string, { onClick: () => void; disabled: boolean }>();
  function walk(node: ReactNode) {
    Children.forEach(node, (child) => {
      if (!isValidElement<{ children: ReactNode; onClick: () => void; disabled: boolean }>(child))
        return;
      if (child.type === 'button') controls.set(String(child.props.children), child.props);
      walk(child.props.children);
    });
  }
  walk(root);
  return controls;
}
it('waits for review, excludes interim words and preserves the existing discussion', () => {
  const append = vi.fn();
  const speech = { start: vi.fn(), onresult: vi.fn(), onend: vi.fn() };
  vi.stubGlobal('window', {
    SpeechRecognition: class {
      constructor() {
        return speech;
      }
    },
  });
  render(append).get('Start dictation')!.onClick();
  expect(speech.start).toHaveBeenCalledOnce();
  speech.onresult({
    results: [
      { isFinal: false, 0: { transcript: 'guess' } },
      { isFinal: true, 0: { transcript: 'Send one example' } },
    ],
  });
  speech.onend();
  expect(append).not.toHaveBeenCalled();
  expect(render(append, 'x'.repeat(999)).get('Add to discussion')?.disabled).toBe(true);
  render(append).get('Add to discussion')!.onClick();
  expect(append).toHaveBeenCalledWith('Partnership:\nSend one example');
});
it('keeps typed notes untouched if speech is unavailable', () => {
  vi.stubGlobal('window', {});
  const append = vi.fn();
  render(append).get('Start dictation')!.onClick();
  expect(h.values.join(' ')).toContain('unavailable');
  expect(append).not.toHaveBeenCalled();
});

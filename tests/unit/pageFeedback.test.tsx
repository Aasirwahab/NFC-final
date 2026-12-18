import { afterEach, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PageFeedback, watchVisible } from '@/app/c/[code]/page-feedback';
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it('keeps optional feedback collapsed and time sharing off', () => {
  const page = renderToStaticMarkup(<PageFeedback code="sample" first="Sam" />);
  expect(page).not.toMatch(/<details[^>]+ open|checked/);
  expect(page).toContain('Sam can see your answer');
  expect(page).toContain('Trouble booking');
});
it('reports just two thresholds, excluding hidden time and stopping on cleanup', () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', doc);
  const report = vi.fn();
  const stop = watchVisible(report);
  vi.advanceTimersByTime(20000);
  doc.visibilityState = 'hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(200000);
  expect(report).not.toHaveBeenCalled();
  doc.visibilityState = 'visible';
  doc.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(10000);
  expect(report.mock.calls).toEqual([[30]]);
  vi.advanceTimersByTime(200000);
  expect(report.mock.calls).toEqual([[30], [120]]);
  stop();
  const cancel = watchVisible(report);
  cancel();
  doc.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(200000);
  expect(report).toHaveBeenCalledTimes(2);
});

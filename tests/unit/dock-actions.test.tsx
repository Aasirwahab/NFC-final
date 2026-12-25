import { NetworkError } from '@/lib/http/client';
import { Children, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { DockActions } from '@/app/(app)/dock-actions';

const { push, send } = vi.hoisted(() => ({ push: vi.fn(), send: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/lib/http/client', async (original) => ({
  ...(await original<typeof import('@/lib/http/client')>()),
  apiSend: send,
}));
const openPhone = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/phone-shell', () => ({
  usePhone: () => ({ owner: 'test', open: openPhone }),
}));
const createCall = [
  '/api/sessions',
  'POST',
  { session_id: expect.any(String), captured_at: expect.any(String) },
  { timeoutMs: 4000, headers: { 'x-insignar-offline-owner': 'test' } },
];

it('ignores a second tap in flight and retries with the same lead id', async () => {
  let rejectFirst!: (error: Error) => void;
  send.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectFirst = reject;
      }),
  );
  send.mockResolvedValueOnce({ id: 'fictional' });
  let tap!: () => Promise<void> | void;
  function Probe() {
    const dock = DockActions({ children: (button) => button });
    const button = Children.toArray(dock.props.children).find(
      (child) => isValidElement(child) && child.type === 'button',
    );
    if (isValidElement<{ onClick: typeof tap }>(button)) tap = button.props.onClick;
    return dock;
  }
  renderToStaticMarkup(<Probe />);
  tap();
  tap();
  expect(send).toHaveBeenCalledOnce();
  rejectFirst(new Error('Fictional network failure'));
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  tap();
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  expect(send.mock.calls[0]).toEqual(createCall);
  expect(push).toHaveBeenCalledExactlyOnceWith('/sessions/fictional/edit');
  tap();
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  expect(send).toHaveBeenCalledTimes(2);
  expect(push).toHaveBeenCalledTimes(2);
});

it('retries filing in the selected event without creating another lead', async () => {
  send.mockReset();
  push.mockClear();
  send.mockResolvedValueOnce({ id: 'fictional' });
  send.mockRejectedValueOnce(new Error('Fictional move failure'));
  send.mockResolvedValueOnce({});
  let tap!: () => void;
  function Probe() {
    const dock = DockActions({ eventId: 'event-id', label: 'Capture someone' });
    const children = Children.toArray(dock.props.children);
    const button = children.find((child) => isValidElement(child) && child.type === 'button');
    if (isValidElement<{ onClick: typeof tap }>(button)) tap = button.props.onClick;
    return dock;
  }
  renderToStaticMarkup(<Probe />);
  tap();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(push).not.toHaveBeenCalled();
  tap();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(send.mock.calls).toEqual([
    createCall,
    ['/api/sessions/fictional/event', 'POST', { event_id: 'event-id' }, { timeoutMs: 4000 }],
    ['/api/sessions/fictional/event', 'POST', { event_id: 'event-id' }, { timeoutMs: 4000 }],
  ]);
  expect(push).toHaveBeenCalledExactlyOnceWith('/sessions/fictional/edit?captureEvent=event-id');
});

it('retains the created id and event if signal drops while filing', async () => {
  send.mockReset();
  send.mockResolvedValueOnce({ id: 'created' }).mockRejectedValueOnce(new NetworkError(true));
  let tap!: () => void;
  function Probe() {
    const dock = DockActions({ eventId: 'expo' });
    tap = dock.props.children[0].props.onClick;
    return dock;
  }
  renderToStaticMarkup(<Probe />);
  tap();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(openPhone).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'created', eventId: 'expo' }),
  );
});

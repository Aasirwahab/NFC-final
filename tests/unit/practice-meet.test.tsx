import { it, expect, vi } from 'vitest';
import { Meet } from '@/app/(app)/welcome/practice/meet';
import { DockActions } from '@/app/(app)/dock-actions';
const mocks = vi.hoisted(() => ({ create: vi.fn(), push: vi.fn(), done: vi.fn(), open: vi.fn() }));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useRef: (current: unknown) => ({ current }),
  useState: () => [false, vi.fn()],
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/app/(app)/phone-shell', () => ({
  usePhone: () => ({ owner: 'rep', open: mocks.open }),
}));
vi.mock('@/lib/capture/phone-owner', () => ({ remember: vi.fn() }));
vi.mock('@/lib/capture/phone-save', () => ({
  startPerson: () => ({}),
  createPerson: mocks.create,
}));
vi.mock('@/app/(app)/welcome/actions', () => ({ practiceStep: mocks.done }));
it('waits for practice after creation, never on failed or offline attempts', async () => {
  const wrapper = Meet();
  const button = DockActions(wrapper.props.children.props).props.children[0];
  const click = async () => {
    wrapper.props.onClickCapture?.();
    button.props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  mocks.create
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ id: 'sample' });
  await click();
  await click();
  expect(mocks.done).not.toHaveBeenCalled();
  const saved = Promise.withResolvers<void>();
  mocks.done.mockReturnValueOnce(saved.promise);
  await click();
  expect(mocks.done).toHaveBeenCalledWith('done');
  expect(mocks.push).not.toHaveBeenCalled();
  saved.resolve();
  await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/sessions/sample/edit'));
});

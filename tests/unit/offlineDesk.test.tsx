import { Children, isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { OFFLINE_DESK_HINT, OfflineDesk, ShowQr } from '@/components/show-qr';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/lib/http/client', () => ({
  ApiError: class extends Error {},
  apiGet: vi.fn(),
  apiSend: vi.fn(),
}));
vi.mock('@/lib/browser/screen-qr', () => ({ keepScreenAwake: vi.fn(), pollScreenQr: vi.fn() }));

const escaped = (text: string) => renderToStaticMarkup(<>{text}</>);

it('tells the rep what to do when the prospect will not scan, including without NFC', () => {
  expect(OFFLINE_DESK_HINT).toMatch(/NFC/);
  const markup = renderToStaticMarkup(<OfflineDesk onAddByHand={() => {}} />);
  expect(markup).toContain(escaped(OFFLINE_DESK_HINT));
  expect(markup).toMatch(/<button[^>]*type="button"[^>]*>Add them by hand<\/button>/);
});

it('wires the button to the manual lead handler', () => {
  const onAddByHand = vi.fn();
  const root = OfflineDesk({ onAddByHand }) as ReactElement<{ children: React.ReactNode }>;
  const button = Children.toArray(root.props.children).find(
    (child): child is ReactElement<{ onClick: () => void }> =>
      isValidElement(child) && typeof (child.props as { onClick?: unknown }).onClick === 'function',
  );
  button?.props.onClick();
  expect(onAddByHand).toHaveBeenCalledOnce();
});

it('shows the fallback beside the QR in the Phone Card sheet, before Close', () => {
  const markup = renderToStaticMarkup(<ShowQr />);
  expect(markup).toMatch(/<dialog[\s\S]*Add them by hand[\s\S]*>Close<\/button>[\s\S]*<\/dialog>/);
});

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scheduleBookingRefresh } from '@/lib/booking/refresh';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@calcom/embed-react', () => ({
  default: () => <div id="cal" />,
  getCalApi: async () => vi.fn(),
}));
vi.mock('@/app/c/[code]/cta-chain', () => ({ useCtaChain: () => ({ bookRequests: 0 }) }));
vi.mock('@/app/c/[code]/sticky-action', () => ({
  StickyAction: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { Booking } from '@/app/c/[code]/booking';

const props = {
  sessionId: 's1',
  prospectName: 'Ana',
  link: { calLink: 'sam/15min' } as never,
  preview: false,
};

describe('Booking when the meeting is booked', () => {
  it('shows the confirmation and no way to book again', () => {
    const html = renderToStaticMarkup(<Booking {...props} first="Sam" booked />);
    expect(html).toContain('You’re booked in with Sam');
    expect(html).not.toContain('Book a meeting');
    expect(html).not.toContain('page-action-book');
  });
});

describe('scheduleBookingRefresh', () => {
  afterEach(() => vi.useRealTimers());
  it('refreshes three times over ten seconds, then stops', () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    scheduleBookingRefresh(refresh, () => false);
    vi.advanceTimersByTime(20_000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });
  it('stops as soon as the server shows the booking', () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    let booked = false;
    scheduleBookingRefresh(refresh, () => booked);
    vi.advanceTimersByTime(1);
    booked = true;
    vi.advanceTimersByTime(20_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it('can be cancelled', () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    scheduleBookingRefresh(refresh, () => false)();
    vi.advanceTimersByTime(20_000);
    expect(refresh).not.toHaveBeenCalled();
  });
});

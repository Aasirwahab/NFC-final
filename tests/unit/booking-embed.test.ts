import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const calProps: Record<string, unknown>[] = [];
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock('@calcom/embed-react', () => ({
  getCalApi: async () => () => undefined,
  default: (props: Record<string, unknown>) => {
    calProps.push(props);
    return null;
  },
}));
let requests = 0;
vi.mock('@/app/c/[code]/cta-chain', () => ({ useCtaChain: () => ({ bookRequests: requests }) }));

import { Booking, BookMeetingAction } from '@/app/c/[code]/booking';
import { parseBookingUrl } from '@/lib/booking/link';

const link = parseBookingUrl('https://cal.com/demo-rep/15min')!;
const props = {
  sessionId: 's1',
  prospectName: 'Tom',
  link,
  preview: false,
  first: 'Sam',
  booked: false,
};

describe('booking with a valid Cal.com link', () => {
  it('keeps the booking button separate and loads no calendar until it is opened', () => {
    requests = 0;
    const markup = renderToStaticMarkup(createElement(Booking, props));
    expect(markup).toBe('');
    expect(
      renderToStaticMarkup(createElement(BookMeetingAction, { code: 'ABCDEFGH', link })),
    ).toContain('Book a meeting');
    expect(calProps).toHaveLength(0);
  });
  it('opens the embed on the rep’s path with the library default origin', () => {
    requests = 1;
    const opened = renderToStaticMarkup(createElement(Booking, props));
    expect(opened).toContain('Close calendar');
    expect(calProps[0]).toMatchObject({ config: { 'metadata[session_id]': 's1' } });
    expect(calProps[0]).toMatchObject({ calLink: 'demo-rep/15min' });
    expect(calProps[0]).not.toHaveProperty('calOrigin');
    expect(renderToStaticMarkup(createElement(BookMeetingAction, { code: 'ABCDEFGH', link }))).toBe(
      '',
    );
  });
});

describe('booking with an external link', () => {
  const external = parseBookingUrl('https://calendly.com/demo-rep/30min')!;
  it('renders a plain new-tab link and never loads the embed', () => {
    requests = 1;
    calProps.length = 0;
    const action = renderToStaticMarkup(
      createElement(BookMeetingAction, { code: 'ABCDEFGH', link: external }),
    );
    expect(action).toContain('<a ');
    expect(action).toContain('href="https://calendly.com/demo-rep/30min"');
    expect(action).toContain('target="_blank"');
    expect(action).toContain('rel="noopener noreferrer"');
    expect(action).not.toContain('<iframe');
    // The prospect sees where the link goes.
    expect(action).toContain('Opens calendly.com');
    expect(renderToStaticMarkup(createElement(Booking, { ...props, link: external }))).toBe('');
    expect(calProps).toHaveLength(0);
  });
});

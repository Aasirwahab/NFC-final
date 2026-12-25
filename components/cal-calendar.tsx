'use client';

import Cal from '@calcom/embed-react';
import type { ComponentProps } from 'react';
import { SESSION_METADATA_KEY, type CalLink } from '@/lib/booking/link';

export function CalCalendar({
  link,
  sessionId,
  name,
  email,
  config,
  ...props
}: Omit<ComponentProps<typeof Cal>, 'calLink' | 'calOrigin'> & {
  link: CalLink;
  sessionId: string;
  name?: string | null;
  email?: string;
}) {
  return (
    <Cal
      {...props}
      calLink={link.calLink}
      config={{
        [`metadata[${SESSION_METADATA_KEY}]`]: sessionId,
        ...(name ? { name } : {}),
        ...(email ? { email } : {}),
        layout: 'month_view',
        ...config,
      }}
    />
  );
}

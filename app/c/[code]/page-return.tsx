'use client';

import { useEffect, useRef } from 'react';
import { trackPageReturn } from '@/lib/landing/interaction';

export function PageReturn({
  code,
  previouslyOpened,
}: {
  code: string;
  previouslyOpened: boolean;
}) {
  // Keep the original navigation's state if an in-page server refresh records its first view.
  const returning = useRef(previouslyOpened);
  useEffect(() => trackPageReturn(code, document, returning.current), [code]);
  return null;
}

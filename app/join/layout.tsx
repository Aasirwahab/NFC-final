import { TrustShell, trustViewport } from '@/app/trust-shell';

export const viewport = trustViewport;
// The token is in the address, so it must not travel on to another site or into a search index.
export const metadata = {
  title: 'Join your team',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
};

/**
 * Outside the (app) group on purpose: that layout sends anyone without early access to "awaiting
 * approval", and someone who was just invited must reach this page first.
 */
export default function JoinLayout({ children }: LayoutProps<'/join'>) {
  return <TrustShell>{children}</TrustShell>;
}

import { TrustShell, trustViewport } from '@/app/trust-shell';

export const viewport = trustViewport;
export const metadata = {
  title: 'Event report',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
};

export default function SharedReportLayout({ children }: LayoutProps<'/report'>) {
  return <TrustShell>{children}</TrustShell>;
}

import { TrustShell, trustLinks, trustViewport } from '@/app/trust-shell';

export const viewport = trustViewport;

const footerLinks = [
  { href: '/how-it-works', label: 'How it works' },
  { href: '/facts', label: 'Facts' },
  ...trustLinks,
];

export default function MarketingLayout({ children }: LayoutProps<'/'>) {
  // Sign-in starts a new document with its own camera and microphone policy.
  return (
    <TrustShell
      wide
      headerLink={
        <a href="/sign-in" className="text-ink-2 text-sm font-medium underline underline-offset-2">
          Sign in
        </a>
      }
      footerLinks={footerLinks}
    >
      {children}
    </TrustShell>
  );
}

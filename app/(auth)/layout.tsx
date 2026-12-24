import { TrustShell, trustViewport } from '@/app/trust-shell';

export const viewport = trustViewport;

export default function AuthLayout({ children }: LayoutProps<'/'>) {
  return <TrustShell>{children}</TrustShell>;
}

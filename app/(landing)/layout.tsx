import Link from 'next/link';
import { LandingHeader } from '@/components/insignar/landing-header';
import { SmoothScroll } from '@/components/insignar/smooth-scroll';
import { footer } from './insignar/copy';
import './insignar/insignar.css';

/** The landing's own frame: full-width sticky header with the pilot button, one footer. */
export default function LandingLayout({ children }: LayoutProps<'/'>) {
  return (
    <>
      <SmoothScroll />
      <LandingHeader />

      {children}

      <footer className="ins foot">
        <div className="wrap">
          <span>{footer.line}</span>
          <nav>
            <Link href="/insignar/transcript">{footer.readFilm}</Link>
            <Link href="/facts">{footer.facts}</Link>
            <Link href="/vs/digital-business-cards">{footer.compare}</Link>
            <Link href="/privacy">{footer.privacy}</Link>
          </nav>
        </div>
      </footer>
    </>
  );
}

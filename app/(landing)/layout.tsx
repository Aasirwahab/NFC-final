import Link from 'next/link';
import { Wordmark } from '@/components/brand';
import { LandingHeader } from '@/components/insignar/landing-header';
import { LandingReveals } from '@/components/insignar/landing-reveals';
import { SmoothScroll } from '@/components/insignar/smooth-scroll';
import { footer, nav } from './insignar/copy';
import './insignar/insignar.css';

/** The landing's own frame: full-width sticky header with the pilot button, one footer. */
export default function LandingLayout({ children }: LayoutProps<'/'>) {
  return (
    <>
      <SmoothScroll />
      <LandingHeader />

      {children}

      <LandingReveals as="footer" className="ins foot">
        <div className="foot-inner" data-reveal>
          <div className="foot-main">
            <div className="foot-brand">
              <Link className="foot-home" href="/" aria-label={nav.home}>
                <Wordmark />
              </Link>
              <p>{footer.line}</p>
              <a className="btn" href="/#pilot">
                {nav.pilot}
              </a>
            </div>
            <nav className="foot-links" aria-label="Footer">
              <div>
                <h2>Explore</h2>
                <ul>
                  <li>
                    <a href="/#how">How it works</a>
                  </li>
                  <li>
                    <a href="/#teams">For teams</a>
                  </li>
                  <li>
                    <a href="/#faq">FAQs</a>
                  </li>
                </ul>
              </div>
              <div>
                <h2>Resources</h2>
                <ul>
                  <li>
                    <Link href="/insignar/transcript">{footer.readFilm}</Link>
                  </li>
                  <li>
                    <Link href="/facts">{footer.facts}</Link>
                  </li>
                  <li>
                    <Link href="/vs/digital-business-cards">{footer.compare}</Link>
                  </li>
                </ul>
              </div>
            </nav>
          </div>
          <div className="foot-bottom">
            <span>© {new Date().getUTCFullYear()} INSIGNAR</span>
            <div>
              <Link href="/privacy">{footer.privacy}</Link>
              <Link href="/sign-in">{nav.signIn}</Link>
            </div>
          </div>
        </div>
      </LandingReveals>
    </>
  );
}

'use client';

import { useRef } from 'react';
import { hero } from '@/app/(landing)/insignar/copy';
import { FilmVideo } from './film-video';

export function Hero() {
  const video = useRef<HTMLVideoElement>(null);

  const watchDemo = () => {
    const player = video.current;
    if (!player) return;
    player.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
      block: 'center',
    });
    player.focus({ preventScroll: true });
    // Keep playback inside the click gesture for mobile browsers.
    void player.play().catch(() => player.focus({ preventScroll: true }));
  };

  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="wrap hero-content">
        <div className="hero-copy">
          <p className="hero-eyebrow">{hero.eyebrow}</p>
          <h1 id="hero-title">
            {hero.headline}{' '}
            <span>
              {hero.headlineAccent}
              <svg
                className="hero-flourish"
                viewBox="0 0 540 24"
                fill="none"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M4 9C155 22 385 22 534 4" pathLength="1" />
              </svg>
            </span>
          </h1>
          <p className="hero-description">{hero.description}</p>
          <div className="hero-actions">
            <a className="btn" href="#pilot">
              {hero.primary}
            </a>
            <button className="btn ghost" type="button" onClick={watchDemo}>
              <svg
                viewBox="0 0 16 16"
                width="14"
                height="14"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M4 2.5a.5.5 0 0 1 .76-.43l9 5.5a.5.5 0 0 1 0 .86l-9 5.5A.5.5 0 0 1 4 13.5z" />
              </svg>
              {hero.secondary}
            </button>
          </div>
        </div>
        <figure className="hero-film" id="film" aria-label="See INSIGNAR in action" data-reveal>
          <FilmVideo videoRef={video} />
          <figcaption>{hero.videoCaption}</figcaption>
        </figure>
      </div>
    </section>
  );
}

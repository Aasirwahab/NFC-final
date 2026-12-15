'use client';

import { useRef, useState, type RefObject } from 'react';

export function FilmVideo({ videoRef }: { videoRef?: RefObject<HTMLVideoElement | null> }) {
  const ownRef = useRef<HTMLVideoElement>(null);
  const video = videoRef ?? ownRef;
  const [started, setStarted] = useState(false);
  const [error, setError] = useState(false);

  const play = () => {
    const player = video.current;
    if (!player) return;
    void player
      .play()
      .then(() => player.focus())
      .catch(() => setError(true));
  };

  return (
    <>
      <div className="film-box">
        <video
          ref={video}
          className="film-video"
          poster="/insignar/film/hero-product-cover.jpg"
          aria-label="INSIGNAR introduction and follow-up demo"
          aria-describedby="film-description"
          width={1920}
          height={1080}
          controls={started || error}
          playsInline
          preload="none"
          tabIndex={0}
          onPlay={() => {
            setStarted(true);
            setError(false);
          }}
          onError={() => setError(true)}
        >
          <source
            src="/insignar/film/insignar-v11-16x9-720.mp4"
            type="video/mp4"
            media="(max-width: 820px)"
          />
          <source src="/insignar/film/insignar-v11-16x9.mp4" type="video/mp4" />
          <track
            kind="captions"
            src="/insignar/film/insignar-v11.en.vtt"
            srcLang="en"
            label="English"
          />
          Your browser does not support this video.{' '}
          <a href="/insignar/transcript">Read the transcript</a>.
        </video>
        {!started && !error && (
          <button
            className="film-play"
            type="button"
            onClick={play}
            aria-label="Play INSIGNAR demo"
          >
            <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">
              <path d="M8 4.5a.5.5 0 0 1 .76-.43l12 7.5a.5.5 0 0 1 0 .86l-12 7.5A.5.5 0 0 1 8 19.5z" />
            </svg>
          </button>
        )}
      </div>
      <noscript>
        <a href="/insignar/film/insignar-v11-16x9.mp4">Open the demo video</a>
      </noscript>
      <p id="film-description" className="film-access">
        {error && <span role="status">Unable to play the video. </span>}
        <a href="/insignar/transcript">Read the transcript</a>
        {error && (
          <>
            {' '}
            or <a href="/insignar/film/insignar-v11-16x9.mp4">open the video</a>
          </>
        )}
      </p>
    </>
  );
}

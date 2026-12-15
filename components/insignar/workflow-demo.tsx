'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  FileText,
  Layers,
  LockKeyhole,
  MessageCircle,
  Target,
  UserRound,
} from 'lucide-react';
import styles from './workflow-demo.module.css';

const stages = ['Capture', 'Research', 'Prepare', 'Share'] as const;
type Stage = (typeof stages)[number];

export function WorkflowDemo() {
  const [stage, setStage] = useState<Stage>('Research');
  const [preview, setPreview] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [mobilePageOpen, setMobilePageOpen] = useState(false);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const panel = useRef<HTMLDivElement>(null);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % stages.length;
    else if (event.key === 'ArrowLeft') next = (index + stages.length - 1) % stages.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = stages.length - 1;
    else return;
    event.preventDefault();
    setStage(stages[next] ?? 'Capture');
    tabs.current[next]?.focus();
  }

  return (
    <section id="page" className={styles.section} aria-labelledby="workflow-heading">
      <div className={styles.container}>
        <div className={styles.intro} data-reveal>
          <div>
            <h2 id="workflow-heading">Here’s what happens after a conversation.</h2>
            <p>
              Your notes and relevant prospect research become a considered next step, ready for you
              to review.
            </p>
          </div>
          <button
            type="button"
            className={styles.explore}
            onClick={() => {
              setStage('Capture');
              tabs.current[0]?.focus({ preventScroll: true });
              panel.current?.scrollIntoView({ block: 'center', behavior: 'auto' });
            }}
          >
            Explore the workflow
          </button>
        </div>

        <div
          id="how"
          className={styles.tabs}
          role="tablist"
          aria-label="Explore the follow-up workflow"
        >
          {stages.map((item, index) => (
            <button
              key={item}
              ref={(element) => {
                tabs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`workflow-tab-${item.toLowerCase()}`}
              aria-controls="workflow-panel"
              aria-selected={stage === item}
              tabIndex={stage === item ? 0 : -1}
              onClick={() => setStage(item)}
              onKeyDown={(event) => navigate(event, index)}
            >
              {item}
            </button>
          ))}
        </div>

        <div className={styles.workspace} data-reveal>
          <aside className={styles.sidebar} aria-label="Illustrative application sidebar">
            <div className={styles.wordmark}>
              <i />
              INSIGNAR
            </div>
            <div className={styles.sideItem} data-active="true">
              <UserRound />
              People
            </div>
            <div className={styles.sideItem}>
              <MessageCircle />
              Conversations
            </div>
            <div className={styles.sideItem}>
              <Layers />
              Pages
            </div>
            <span className={styles.sidebarNote}>
              A personal follow-up.
              <br />
              Built from real context.
            </span>
          </aside>

          <div
            ref={panel}
            className={styles.main}
            id="workflow-panel"
            role="tabpanel"
            aria-labelledby={`workflow-tab-${stage.toLowerCase()}`}
            tabIndex={0}
          >
            <div className={styles.person}>
              <span>
                <ArrowLeft aria-hidden="true" />
                Daniel <span className={styles.separator}>·</span> Northwind
              </span>
              <small>Fictional example</small>
            </div>

            {stage === 'Capture' && (
              <div className={styles.stage}>
                <h3>Keep the context while it’s fresh.</h3>
                <p className={styles.stageLead}>Start with what the person actually told you.</p>
                <div className={styles.box}>
                  <h4>
                    <MessageCircle />
                    Your conversation note
                  </h4>
                  <blockquote>“Manual onboarding is stretching our operations team.”</blockquote>
                  <div className={styles.detailRow}>
                    <span>Met at</span>
                    <strong>A business event</strong>
                  </div>
                  <div className={styles.saved}>
                    <Check />
                    Example note saved
                  </div>
                </div>
                <p className={styles.private}>
                  <LockKeyhole />
                  Your internal note stays out of the recipient’s page.
                </p>
              </div>
            )}

            {stage === 'Research' && (
              <div className={styles.stage}>
                <h3>Research &amp; conversation context</h3>
                <div className={styles.contextGrid}>
                  <div className={styles.box}>
                    <h4>From your conversation</h4>
                    <blockquote>“Manual onboarding is stretching our operations team.”</blockquote>
                  </div>
                  <div className={`${styles.box} ${styles.businessContext}`}>
                    <h4 className={styles.desktopContextTitle}>Relevant business context</h4>
                    <button
                      type="button"
                      className={styles.contextToggle}
                      aria-expanded={contextOpen}
                      aria-controls="workflow-business-context"
                      onClick={() => setContextOpen(!contextOpen)}
                    >
                      Business context <ChevronDown aria-hidden="true" />
                    </button>
                    <dl
                      id="workflow-business-context"
                      className={`${styles.facts} ${styles.contextFacts}`}
                      data-open={contextOpen}
                    >
                      <div>
                        <dt>Company</dt>
                        <dd>Northwind</dd>
                      </div>
                      <div>
                        <dt>Role</dt>
                        <dd>Head of Operations</dd>
                      </div>
                      <div>
                        <dt>Sources</dt>
                        <dd>Company site, public profiles, recent updates</dd>
                      </div>
                    </dl>
                  </div>
                </div>
                <div className={`${styles.box} ${styles.approach}`}>
                  <Target />
                  <div>
                    <h4>Suggested approach</h4>
                    <p>Map one recent client journey and identify repeated handoffs.</p>
                  </div>
                </div>
              </div>
            )}

            {stage === 'Prepare' && (
              <div className={styles.stage}>
                <h3>A considered approach, ready for review.</h3>
                <p className={styles.stageLead}>
                  Check the problem, the approach and what to suggest next.
                </p>
                <div className={styles.box}>
                  <dl className={styles.plan}>
                    <div>
                      <dt>The problem</dt>
                      <dd>Manual client onboarding is stretching the team.</dd>
                    </div>
                    <div>
                      <dt>The approach</dt>
                      <dd>Map one recent client journey and its repeated handoffs.</dd>
                    </div>
                    <div>
                      <dt>The next step</dt>
                      <dd>Discuss one improvement to test before the next client starts.</dd>
                    </div>
                  </dl>
                </div>
                <button
                  type="button"
                  className={styles.darkButton}
                  onClick={() => {
                    setStage('Share');
                    setPreview(false);
                    setMobilePageOpen(true);
                  }}
                >
                  Review personal page
                </button>
              </div>
            )}

            {stage === 'Share' && (
              <div className={styles.stage}>
                <h3>A personal page. One tap away.</h3>
                <p className={styles.stageLead}>
                  Once you’ve reviewed it, share their page by card tap or QR scan.
                </p>
                <div className={styles.shareCard}>
                  {/* Existing first-party card artwork, not a generated product claim. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src="/insignar/card-back.svg"
                    alt="INSIGNAR card with NFC and QR access"
                    width="364"
                    height="244"
                  />
                </div>
                <p className={styles.private}>
                  <LockKeyhole />
                  Your prospect sees the page you choose to share.
                </p>
              </div>
            )}
          </div>

          <aside className={styles.recipient} aria-label="Illustrative recipient page">
            <button
              type="button"
              className={styles.recipientToggle}
              aria-expanded={mobilePageOpen}
              aria-controls="workflow-recipient-content"
              onClick={() => setMobilePageOpen(!mobilePageOpen)}
            >
              <span>
                <FileText aria-hidden="true" />
                <span>
                  View personal page<small>Prepared for Daniel</small>
                </span>
              </span>
              <ChevronDown aria-hidden="true" />
            </button>
            <div
              id="workflow-recipient-content"
              className={styles.recipientBody}
              data-open={mobilePageOpen}
            >
              <div className={styles.recipientLabel}>
                <LockKeyhole />
                Prepared for Daniel
              </div>
              <div className={styles.recipientContent}>
                <span className={styles.previewTag}>Personal page preview</span>
                <h3>A simpler next client onboarding</h3>
                <p>
                  A practical way to reduce handoffs and free up your operations team, built around
                  what you shared.
                </p>
                {preview && (
                  <div className={styles.previewDetail}>
                    <h4>A useful first step</h4>
                    <p>
                      Map one recent client journey. Let’s identify a repeated handoff and one
                      improvement to test.
                    </p>
                    <span>Maya · Fieldwork</span>
                  </div>
                )}
                <button
                  type="button"
                  className={styles.darkButton}
                  aria-expanded={preview}
                  onClick={() => setPreview(!preview)}
                >
                  {preview ? 'Close example' : 'Preview their page'}
                </button>
                <small>
                  {preview
                    ? 'In the live page, recipients can book a call or request a reply.'
                    : 'Example only. No booking is made.'}
                </small>
              </div>
              <div className={styles.recipientFooter}>
                <FileText />A follow-up made personal.
              </div>
            </div>
          </aside>
        </div>
        <p className={styles.caption}>
          Illustrative workspace with fictional details. Explore the tabs to see how the workflow
          connects.
        </p>
      </div>
    </section>
  );
}

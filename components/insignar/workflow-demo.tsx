'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import Link from 'next/link';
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
import { sampleConversation, sampleEvent, sampleNote, sampleSteps } from './sample-steps';

const stages = sampleSteps.map(({ label }) => label);
type Stage = (typeof stages)[number];

export function WorkflowDemo() {
  const [stage, setStage] = useState<Stage>('Capture');
  const [contextOpen, setContextOpen] = useState(false);
  const [mobilePageOpen, setMobilePageOpen] = useState(false);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  function selectStage(next: Stage) {
    setStage(next);
    if (next === 'Share') setMobilePageOpen(true);
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % stages.length;
    else if (event.key === 'ArrowLeft') next = (index + stages.length - 1) % stages.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = stages.length - 1;
    else return;
    event.preventDefault();
    selectStage(stages[next] ?? 'Capture');
    tabs.current[next]?.focus();
  }

  return (
    <section id="page" className={styles.section} aria-labelledby="workflow-heading">
      <div className={styles.container}>
        <h2 className={styles.heading} id="workflow-heading" data-reveal>
          From conversation to follow-up
        </h2>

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
              onClick={() => selectStage(item)}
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
          </aside>

          <div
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
                <h3>Capture what they told you</h3>
                <div className={styles.box}>
                  <h4>
                    <MessageCircle />
                    Your conversation note
                  </h4>
                  <blockquote>“{sampleConversation}”</blockquote>
                  <div className={styles.detailRow}>
                    <span>Met at</span>
                    <strong>{sampleEvent}</strong>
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
                <h3>Add company context</h3>
                <div className={styles.contextGrid}>
                  <div className={styles.box}>
                    <h4>From your conversation</h4>
                    <blockquote>“{sampleConversation}”</blockquote>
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
                <h3>Review their follow-up</h3>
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
                    selectStage('Share');
                    tabs.current[stages.indexOf('Share')]?.focus();
                  }}
                >
                  Review personal page
                </button>
              </div>
            )}

            {stage === 'Share' && (
              <div className={styles.stage}>
                <h3>Share by card tap or QR scan</h3>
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
                <h3>About your onboarding handoffs</h3>
                <p>{sampleNote[0]}</p>
                <Link
                  className={styles.darkButton}
                  href={`/sample-follow-up?step=${stage.toLowerCase()}`}
                  prefetch={false}
                >
                  Explore this step
                </Link>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}

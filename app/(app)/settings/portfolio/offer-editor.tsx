'use client';

import { useId, useState } from 'react';
import { Input, Label } from '@/components/ui/field';
import { OFFER_LIMITS } from '@/lib/domain/offer';
import {
  blankOffer,
  hasOffer,
  topicKey,
  type OfferCard,
  type OfferDraft,
  type OfferFields,
} from '@/lib/rep/offer-fields';
import styles from './portfolio.module.css';

export function OfferEditor({
  cards,
  drafts = [],
  topics,
  form,
  onUseDraft,
}: {
  cards: OfferCard[];
  drafts?: OfferDraft[];
  /** Onboarding only offers edits for the topics picked on this screen. */
  topics?: string[];
  form?: string;
  onUseDraft?: () => void;
}) {
  const id = useId();
  const [edits, setEdits] = useState<Record<string, OfferFields>>({});
  const [chosenDefault, setDefault] = useState<string>();
  const keys = new Map(
    (topics ?? [...cards.map(({ topic }) => topic), ...drafts.map(({ topic }) => topic)]).map(
      (topic) => [topicKey(topic), topic],
    ),
  );
  const offers = Array.from(keys, ([key, topic]) => {
    const saved = cards.find((card) => topicKey(card.topic) === key);
    const draft = drafts.find((card) => topicKey(card.topic) === key);
    const before = saved ?? blankOffer(topic);
    const prefilled =
      !topics && draft
        ? {
            ...before,
            headline: before.headline || draft.headline,
            price: before.price || draft.price,
            example: before.example || draft.example,
          }
        : before;
    return { key, saved, draft, before, prefilled, offer: edits[key] ?? prefilled };
  });

  const filled = offers.filter(({ offer }) => hasOffer(offer));
  const defaultKey =
    filled.find(({ key }) => key === chosenDefault)?.key ??
    filled.find(({ saved }) => saved?.isDefault)?.key ??
    filled[0]?.key;
  const changes = offers.filter(
    ({ before, offer }) =>
      before.headline !== offer.headline ||
      before.price !== offer.price ||
      before.example !== offer.example ||
      before.steps.join('\n') !== offer.steps.join('\n'),
  );
  const defaultTopic = filled.find(({ key }) => key === chosenDefault)?.offer.topic;

  if (topics?.length === 0) return null;
  return (
    <div className={styles.offers}>
      <input
        type="hidden"
        name="offers"
        form={form}
        value={JSON.stringify({
          cards: changes
            .map(({ offer, before, saved }) => ({
              ...offer,
              // A blank website-only card does not create a capture topic.
              topic: saved?.topic ?? before.topic,
            }))
            .filter(
              (offer) =>
                hasOffer(offer) ||
                cards.some((card) => topicKey(card.topic) === topicKey(offer.topic)),
            ),
          defaultTopic,
        })}
      />
      {offers.length === 0 ? (
        <p className={styles.hint}>Add a capture topic to set up an offer.</p>
      ) : null}
      {offers.map(({ key, offer, saved, draft, prefilled }, index) => {
        const prefix = `${id}-offer-${index}`;
        const update = (patch: Partial<OfferFields>) =>
          setEdits((current) => ({ ...current, [key]: { ...offer, ...patch } }));
        const proposed =
          !topics &&
          draft &&
          (prefilled.headline !== (saved?.headline ?? '') ||
            prefilled.price !== (saved?.price ?? '') ||
            prefilled.example !== (saved?.example ?? ''));
        return (
          <details key={key} name={`${id}-offers`} className={styles.offer}>
            <summary>
              <bdi>{offer.topic}</bdi>
              <span>{proposed ? 'Draft' : defaultKey === key ? 'Default' : offer.price}</span>
            </summary>
            <div className={styles.offerFields}>
              {topics && draft ? (
                <button
                  type="button"
                  className={styles.useDraft}
                  onClick={() => {
                    update({
                      headline: offer.headline || draft.headline,
                      price: offer.price || draft.price,
                      example: offer.example || draft.example,
                    });
                    onUseDraft?.();
                  }}
                >
                  Use website draft
                </button>
              ) : null}
              {(
                [
                  ['headline', 'Result headline', OFFER_LIMITS.headline],
                  ['price', 'Price line', OFFER_LIMITS.price],
                  ['example', 'Example link', 300],
                ] as const
              ).map(([field, label, max]) => (
                <div key={field}>
                  <Label htmlFor={`${prefix}-${field}`}>{label}</Label>
                  <Input
                    id={`${prefix}-${field}`}
                    value={offer[field]}
                    maxLength={max}
                    inputMode={field === 'example' ? 'url' : undefined}
                    onChange={(event) => update({ [field]: event.target.value })}
                  />
                </div>
              ))}
              {[0, 1, 2].map((step) => (
                <div key={step}>
                  <Label htmlFor={`${prefix}-step-${step}`}>Step {step + 1}</Label>
                  <Input
                    id={`${prefix}-step-${step}`}
                    value={offer.steps[step] ?? ''}
                    maxLength={200}
                    onChange={(event) => {
                      const steps = Array.from({ length: 3 }, (_, index) =>
                        index === step ? event.target.value : (offer.steps[index] ?? ''),
                      );
                      update({ steps });
                    }}
                  />
                </div>
              ))}
              <label className={styles.defaultOffer}>
                <input
                  type="radio"
                  name={`${id}-default`}
                  checked={defaultKey === key}
                  disabled={!hasOffer(offer)}
                  onChange={() => setDefault(key)}
                />
                Use when no topic matches
              </label>
            </div>
          </details>
        );
      })}
    </div>
  );
}

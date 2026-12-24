import { DotNumber } from '../events/event-detail';
import { topicSlots, slots, type Facts } from '@/lib/rep/setup-ai';
import { Face } from './elements';
import s from './welcome.module.css';

export function offerKeys(i: number) {
  return [
    'headline' + i,
    'price' + i,
    'example_link' + i,
    ...slots.map((j) => 'step' + i + '_' + j),
  ];
}

function dots(width: number) {
  return <i aria-hidden className={s.dots} style={{ width }} />;
}

export function Card({
  values,
  photo,
  source,
  building,
  host,
}: {
  values: Facts;
  photo?: string | null;
  source: Facts;
  building: boolean;
  host: string;
}) {
  const topics = topicSlots.filter((i) => values['topic' + i]);
  const offers = topicSlots.filter((i) => offerKeys(i).some((k) => values[k]));
  const from = host ? 'Website' : 'Your AI';
  const found = (k: string) => source[k] === from;
  const count =
    ['company', 'one_line', ...topics.map((i) => 'topic' + i)].filter(found).length +
    offers.filter((i) => offerKeys(i).some(found)).length;
  // A site read arrives in one batch. Stagger only the entrances of actual results.
  let index = 0;
  function entrance(show: boolean, base = '') {
    return show && building
      ? {
          className: base + ' ' + s.in,
          style: { animationDelay: Math.min(index++ * 80, 480) + 'ms' },
        }
      : { className: base || undefined };
  }
  const role = [values.role, values.company].filter(Boolean).join(' · ');
  return (
    <>
      <section className={s.card + ' ' + (building ? s.build : s.mini)}>
        <div className={s.who}>
          <Face name={values.name} photo={photo} />
          <div>
            <div className={s.name} dir="auto">
              {values.name || dots(120)}
            </div>
            <div className={s.role} dir="auto">
              {role ? <span {...entrance(found('company'))}>{role}</span> : dots(112)}
            </div>
          </div>
        </div>
        <p dir="auto">
          {values.one_line ? (
            <span {...entrance(found('one_line'))}>{values.one_line}</span>
          ) : (
            dots(208)
          )}
        </p>
        <div className={s.chips}>
          {topics.length ? (
            topics.map((i) => (
              <span key={i} dir="auto" {...entrance(found('topic' + i), s.chip)}>
                {values['topic' + i]}
              </span>
            ))
          ) : (
            <>
              {dots(64)}
              {dots(48)}
              {dots(80)}
            </>
          )}
        </div>
      </section>
      {building && offers.length > 0 && (
        <section className={s.card + ' ' + s.list}>
          {offers.map((i) => (
            <div key={i} {...entrance(offerKeys(i).some(found))}>
              <b dir="auto">{values['headline' + i] || values['topic' + i]}</b>
              <div className={s.role} dir="auto">
                {values['price' + i] || (values['headline' + i] && values['topic' + i])}
              </div>
            </div>
          ))}
        </section>
      )}
      {building && (
        <div className={s.count} role="status">
          <DotNumber value={count} />
          <span>
            {host ? 'found on' : 'from'}
            <br />
            {host || 'your AI'}
          </span>
        </div>
      )}
    </>
  );
}

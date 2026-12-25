import { useState } from 'react';
import {
  checkFacts,
  reviewLimits,
  reviewEdits,
  slots,
  topicSlots,
  type Facts,
  type Progress,
} from '@/lib/rep/setup-ai';
import { Face, Sheet } from './elements';
import { offerKeys } from './card';
import s from './welcome.module.css';

function displayValue(key: string, value: string) {
  return ['website', 'linkedin', 'booking_link'].includes(key) || key.startsWith('example_link')
    ? value.replace(/^https?:\/\//i, '').replace(/\/$/, '')
    : value;
}

type Field = [string, string];
type Edit = { title: string; fields: Field[]; extra?: Field[]; add?: number };
export function Review({
  values,
  source,
  state,
  patch,
  photo,
  onPhoto,
}: {
  values: Facts;
  source: Facts;
  state: Progress;
  patch: (changes: Partial<Progress>) => void;
  photo?: string | null;
  onPhoto: (file: File) => void;
}) {
  const [edit, setEdit] = useState<Edit & { initial: Facts }>();
  const [problem, setProblem] = useState('');
  const off = state.off ?? [];
  const topics = topicSlots.filter(
    (i) => values['topic' + i] || offerKeys(i).some((k) => values[k]),
  );
  const free = topicSlots.find((i) => !topics.includes(i));
  const active = topics.filter((i) => !off.includes(i));
  function open(e: Edit) {
    setProblem('');
    setEdit({ ...e, initial: values });
  }
  function row(key: string, label: string, missing: string, title = label) {
    return (
      <button
        className={s.row}
        data-need={!values[key] || undefined}
        onClick={() => open({ title, fields: [[key, title]] })}
      >
        <span>
          {values[key] && <small>{label}</small>}
          <b dir="auto">{values[key] ? displayValue(key, values[key]) : missing}</b>
        </span>
      </button>
    );
  }
  function input([k, label]: Field) {
    return (
      <label key={k}>
        {label}
        {source[k] && <small>Draft · {displayValue(k, source[k])}</small>}
        <input
          name={k}
          dir="auto"
          defaultValue={edit?.initial[k] ?? ''}
          maxLength={reviewLimits[k] ?? 254}
          placeholder={k.startsWith('price') ? 'From £…' : undefined}
        />
      </label>
    );
  }
  const questions = slots.filter((i) => values['question' + i] || values['answer' + i]).length;
  const faq: Field[] = slots.flatMap((i): Field[] => [
    ['question' + i, 'Question ' + i],
    ['answer' + i, 'Answer ' + i],
  ]);
  return (
    <>
      <section className={s.card}>
        <div className={s.who}>
          <Face name={values.name} photo={photo} onPhoto={onPhoto} />
          <button
            className={s.identity}
            onClick={() => open({ title: 'Your name', fields: [['name', 'Name']] })}
          >
            <span className={s.name} dir="auto">
              {values.name || 'Add your name'}
            </span>
            <span className={s.role} dir="auto">
              {values.company || (!photo && 'Add your photo')}
            </span>
          </button>
        </div>
      </section>
      <section className={s.card + ' ' + s.list}>
        {row('role', 'Role', 'Add your role', 'Your role')}
        {row('company', 'Company', 'Add your company')}
        {row('linkedin', 'LinkedIn', 'Add your LinkedIn')}
        {row('booking_link', 'Booking link', 'Add your booking link')}
        {row('contact', 'Contact', 'Add phone or email', 'Phone or email')}
      </section>
      <h2>You talk about</h2>
      <div className={s.chips}>
        {topics.map((i) => (
          <button
            key={i}
            className={s.chip}
            dir="auto"
            aria-pressed={!off.includes(i)}
            onClick={() =>
              patch({ off: off.includes(i) ? off.filter((n) => n !== i) : [...off, i] })
            }
          >
            {values['topic' + i] || 'Topic ' + i}
          </button>
        ))}
        {free && (
          <button
            className={s.chip}
            onClick={() =>
              open({
                title: 'What do you talk about?',
                fields: [['topic' + free, 'Topic']],
                add: free,
              })
            }
          >
            + Add
          </button>
        )}
      </div>
      {!!active.length && (
        <>
          <h2>What you offer</h2>
          <section className={s.card + ' ' + s.list}>
            {active.map((i) => {
              const topic = values['topic' + i],
                price = values['price' + i],
                headline = values['headline' + i];
              const hidden = ['example_link' + i, ...slots.map((j) => 'step' + i + '_' + j)].filter(
                (k) => values[k],
              ).length;
              const details: Field[] = [
                ['topic' + i, 'Topic'],
                ...slots.map((j): Field => ['step' + i + '_' + j, 'Step ' + j]),
              ];
              return (
                <button
                  key={i}
                  className={s.row}
                  data-need={!price || !headline || !topic || undefined}
                  onClick={() =>
                    open({
                      title: topic || 'Offer ' + i,
                      fields: [
                        ...(!topic ? [details[0]!] : []),
                        ['headline' + i, 'What they get'],
                        ['price' + i, 'Price'],
                        ['example_link' + i, 'Example link'],
                      ],
                      extra: topic ? details : details.slice(1),
                    })
                  }
                >
                  <span>
                    <b className={s.offer} dir="auto">
                      {headline || topic || 'Add a topic'}
                    </b>
                    <small dir="auto">{price || (headline ? 'Add a price' : 'Add an offer')}</small>
                    {hidden > 0 && (
                      <small>
                        {hidden} {hidden === 1 ? 'detail' : 'details'}
                      </small>
                    )}
                  </span>
                </button>
              );
            })}
          </section>
        </>
      )}
      <section className={s.card + ' ' + s.list}>
        {row('one_line', 'One-line pitch', 'Add a one-line pitch')}
        {row('website', 'Website', 'Add your website')}
        <button
          className={s.row}
          onClick={() =>
            open({ title: 'Questions and proof', fields: [...faq, ['proof', 'Proof']] })
          }
        >
          <span>
            <b>Questions and proof</b>
            {questions > 0 && (
              <small>
                {questions} {questions === 1 ? 'question' : 'questions'}
              </small>
            )}
            {values.proof && <small>1 proof</small>}
            {[...faq, ['proof']].map(([k]) =>
              k && values[k] ? (
                <small dir="auto" key={k}>
                  {values[k]}
                </small>
              ) : null,
            )}
          </span>
        </button>
      </section>
      {edit && (
        <Sheet title={edit.title} close={() => setEdit(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = Object.fromEntries(new FormData(e.currentTarget));
              const { accepted, refused } = checkFacts(data, true);
              const bad = Object.keys(refused)[0];
              if (bad) {
                setProblem(refused[bad]!);
                e.currentTarget.querySelector<HTMLInputElement>('[name="' + bad + '"]')?.focus();
                return;
              }
              const changes = reviewEdits(accepted, edit.initial);
              patch({
                typed: { ...state.typed, ...changes },
                off: off.filter((i) => i !== edit.add),
              });
              setEdit(undefined);
            }}
          >
            {edit.fields.map(input)}
            {edit.extra && (
              <details open={edit.extra.some(([k]) => k.startsWith('step') && !!values[k])}>
                <summary>Topic and steps</summary>
                {edit.extra.map(input)}
              </details>
            )}
            {problem && <p role="alert">{problem}</p>}
            <button className={s.main}>Done</button>
          </form>
        </Sheet>
      )}
    </>
  );
}

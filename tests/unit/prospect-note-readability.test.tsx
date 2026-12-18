import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Pitch } from '@/app/c/[code]/prospect-note';

const render = (text: string) => renderToStaticMarkup(<Pitch text={text} signer="Maya Okafor" />);

it('keeps a concise note visible and avoids a redundant disclosure', () => {
  const html = render('A handoff takes time.\n\nCan we talk?');
  expect(html).toContain('Can we talk?');
  expect(html).not.toContain('<details');
});

it('keeps a complete thought above the fold without cutting at an abbreviation', () => {
  const intro = 'The U.S. operations team and Dr. Ward agreed on a handoff plan.';
  const follow =
    'The group will need to confirm which onboarding details a new customer can supply once instead of repeating them.';
  const html = render(intro + ' ' + follow + '\n— Maya');
  const [shown, rest] = html.split('<details');
  expect(shown).toContain(intro);
  expect(shown).not.toContain(follow);
  expect(rest).toContain('<summary');
  expect(rest).toContain(follow);
  expect(html.match(/Maya/g)).toHaveLength(1);
  expect(html.indexOf('Maya')).toBeGreaterThan(html.indexOf('</details>'));
});

it('preserves all paragraphs in order and does not show just a greeting', () => {
  const intro = 'You wanted an example of the handoff between sales and operations.';
  const html = render('Hi there!\n\n' + intro + '\n\nCould we meet?\n\nBring a list.');
  expect(html.split('<details')[0]).toContain(intro);
  expect(html).toMatch(/<details.*Could we meet\?.*Bring a list\..*<\/details>/);
});

it('never clips an unusually long single sentence', () => {
  const sentence = 'a long observation '.repeat(15) + 'today.';
  expect(render(sentence)).toContain(sentence);
});

import { it, expect } from 'vitest';
import { workDomain, parseAnswer, mergeDrafts, resume, promptText } from '@/lib/rep/setup-ai';

it('uses only a company domain', () => {
  for (const host of [
    'gmail.com',
    'hotmail.fr',
    'outlook.co.uk',
    'yahoo.co.jp',
    'me.com',
    'icloud.com',
    'proton.me',
    'pm.me',
    'gmx.de',
    'fastmail.com',
    'linkedin.com',
    'gmail.com/path',
    'tuta.io',
  ])
    expect(workDomain('a@' + host)).toBeNull();
  expect(workDomain('A@Desk.Example')).toBe('desk.example');
});
it('reads only bounded plain facts, even in chat', () => {
  expect(
    parseAnswer(
      'Hi!\n```\nINSIGNAR_SETUP\n- “name”: “Zoë”\n* topic 1: Diseño\nwebsite: javascript:bad\nbooking_link: https://user:a@desk.example\nproof: <img onerror=x>\nconstructor: bad\nprice1: ' +
        'x'.repeat(101) +
        '\nEND_INSIGNAR\nrole: fake',
    ),
  ).toEqual({ name: 'Zoë', topic1: 'Diseño' });
  expect(parseAnswer('name: Fake')).toEqual({});
  expect(encodeURIComponent(promptText).length).toBeLessThan(900);
});
it('resumes edits, including an explicit blank, over late facts', () => {
  const saved = resume(
    JSON.stringify({ screen: 'review', typed: { role: 'Engineer', company: '' } }),
  );
  expect(saved?.screen).toBe('review');
  expect(
    mergeDrafts({}, { company: 'Web' }, { role: 'Sales', company: 'AI' }, saved!.typed).values,
  ).toEqual({ role: 'Engineer', company: '' });
  expect(resume('{')).toBeNull();
});

import { it, expect } from 'vitest';
import { workDomain, parseAnswer, mergeDrafts, resume, promptText } from '@/lib/rep/setup-ai';
import { reviewEdits, reviewFacts, pasteAnswer } from '@/lib/rep/setup-ai';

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

it('asks for and reads a personal LinkedIn link', () => {
  expect(promptText).toContain('\nlinkedin:\n');
  expect(
    parseAnswer('INSIGNAR_SETUP\nlinkedin: linkedin.com/in/demo-rep?x=1\nEND_INSIGNAR'),
  ).toEqual({ linkedin: 'https://www.linkedin.com/in/demo-rep' });
});
it('keeps the reviewed facts until refresh and preserves clears across refresh', () => {
  const shown = { ai: { role: 'Old' }, website: {} };
  const latest = { ai: { role: 'New', company: 'Late' }, website: { proof: 'Late' } };
  const state = {
    screen: 'review' as const,
    typed: { company: '' },
    pasted: {},
    input: '',
    answer: '',
    shown,
  };
  const frozen = reviewFacts({}, latest, state);
  expect(frozen.values).toEqual({ role: 'Old', company: '' });
  expect(frozen.changed).toBe(true);
  const refreshed = reviewFacts({}, latest, { ...state, shown: latest });
  expect(refreshed.values).toEqual({ role: 'New', company: '', proof: 'Late' });
  expect(refreshed.changed).toBe(false);
});
it('keeps a previous answer and explains an unreadable paste', () => {
  expect(pasteAnswer('bad', { role: 'Sales' })).toEqual({
    pasted: { role: 'Sales' },
    error: expect.stringContaining('Couldn’t read'),
  });
});

it('keeps a draft accepted with Done when a new agent starts empty', () => {
  const typed = reviewEdits(
    { role: 'Sales', company: '', name: '' },
    { role: 'Sales', company: 'Desk' },
  );
  expect(typed).toEqual({ role: 'Sales', company: '' });
  expect(mergeDrafts({}, {}, {}, typed).values).toEqual({ role: 'Sales', company: '' });
});

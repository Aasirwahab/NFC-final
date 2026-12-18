import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect } from 'vitest';
import { PersonFace } from '@/app/(app)/people/person-face';
const face = (photoUrl: string | null, compact = false) =>
  renderToStaticMarkup(
    <PersonFace lead={{ name: 'Taylor Green', initials: 'TG', photoUrl }} compact={compact} />,
  );
it.each([true, false])(
  'uses only trusted lazy photos with referrer suppressed, compact=%s',
  (compact) => {
    const html = face('https://media.licdn.com/example.png', compact);
    expect(html).toContain('loading="lazy"');
    expect(html.toLowerCase()).toContain('referrerpolicy="no-referrer"');
    expect(html).toContain('aria-hidden="true"');
  },
);
it.each([
  null,
  'https://media.licdn.com.attacker.example/p',
  'http://media.licdn.com/p',
  'javascript:alert(1)',
])('renders initials without requesting invalid URLs %s', (url) => {
  expect(face(url)).toContain('TG');
  expect(face(url)).not.toContain('<img');
});

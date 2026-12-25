import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ShareEmail } from '@/app/(app)/sessions/[id]/edit/share-email';
import { RunSummary } from '@/app/(app)/sessions/[id]/edit/run-summary';

it('the handover only renders the current attendee’s email and affirmative consent', () => {
  const markup = renderToStaticMarkup(
    <ShareEmail initial="sam@acme.test" busy={false} onBack={() => {}} onShare={() => {}} />,
  );
  expect(markup.match(/<input\b/g)).toHaveLength(1);
  expect(markup).toContain('sam@acme.test');
  expect(markup).toContain('Share my email');
  expect(markup).toContain('agree that the person you met can email you');
  expect(markup).not.toContain('Undo');
  expect(markup).not.toContain('/people');
});

it('summarises the run and offers the unreachable people together', () => {
  const people = Array.from({ length: 14 }, (_, i) => ({
    id: 'test-' + i,
    name: 'Person ' + i,
    reachable: i < 12,
  }));
  const markup = renderToStaticMarkup(
    <RunSummary people={people} error="" onEdit={() => {}} onEnd={() => {}} onBack={() => {}} />,
  );
  expect(markup).toContain('14 met, 12 you can reach');
  expect(markup).toContain('Needs contact · 2');
});

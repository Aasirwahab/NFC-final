import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import SampleFollowUpPage from '@/app/sample-follow-up/page';

vi.mock('@/app/c/[code]/fonts', () => ({ prospectFonts: '' }));

const renderSample = async (step?: string | string[]) =>
  renderToStaticMarkup(
    await SampleFollowUpPage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({ step }),
    }),
  );

it('shows a fictional recipient page with a return link and no live actions', async () => {
  const html = await renderSample();

  expect(html).toContain('Sample page');
  expect(html).toContain('href="/#recipient"');
  expect(html).toContain('Hi <bdi>Daniel</bdi>');
  expect(html).toMatch(/About <mark[^>]*>your onboarding handoffs<\/mark>/);
  expect(html).toContain('A note from Maya');
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Book a meeting<\/button>/);
  expect(html).not.toMatch(/<form|href="(?:https?:|\/c\/|\/api\/)/);
});

it.each([
  ['capture', 'Conversation note', '?step=research'],
  ['research', 'Head of Operations at Northwind', '?step=prepare'],
  ['prepare', 'Draft for Maya to review', '?step=share'],
  ['share', 'Open Daniel’s page', 'href="/sample-follow-up"'],
])('shows the %s step and links onward', async (step, content, next) => {
  const html = await renderSample(step);

  expect(html).toContain(content);
  expect(html.slice(html.indexOf('<main'))).toContain(next);
  expect(html).not.toContain('Hi <bdi>Daniel</bdi>');
  expect(html).not.toMatch(/<form|href="(?:https?:|\/c\/|\/api\/)/);
});

it('falls back to the recipient view for an unknown or repeated step', async () => {
  for (const step of ['unknown', ['capture', 'share']]) {
    expect(await renderSample(step)).toContain('Hi <bdi>Daniel</bdi>');
  }
});

it('keeps all five sample steps reachable when the labels need another row', async () => {
  const html = await renderSample('prepare');
  const nav = html.match(/<nav[^>]*aria-label="Sample steps".*?<\/nav>/)?.[0] ?? '';
  expect(nav).toContain('flex-wrap');
  expect(nav).toContain('gap-x-3');
  expect(nav.match(/<a /g)).toHaveLength(5);
  expect(nav.match(/aria-current="page"/g)).toHaveLength(1);
  expect(nav).toContain('>Recipient</a>');
});

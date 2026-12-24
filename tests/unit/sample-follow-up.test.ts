import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import SampleFollowUpPage from '@/app/sample-follow-up/page';

vi.mock('@/lib/env', () => ({ env: {} }));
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
  expect(html).toContain('Take lunch orders');
  expect(html).toContain('without picking up the phone');
  expect(html).toContain('How an order reaches you');
  expect(html).toContain('Pick a time');
  expect(html).not.toMatch(/<form|href="(?:https?:|\/c\/|\/api\/)/);
});

it.each([
  ['capture', 'Conversation note', '?step=research'],
  ['research', 'Head of Operations at Northwind', '?step=prepare'],
  ['prepare', 'Draft for Maya to review', '?step=share'],
  ['share', 'Open sample page', 'href="/sample-follow-up"'],
])('shows the %s step and links onward', async (step, content, next) => {
  const html = await renderSample(step);

  expect(html).toContain(content);
  expect(html.slice(html.indexOf('<main'))).toContain(next);
  expect(html).not.toContain('Take lunch orders');
  expect(html).not.toMatch(/<form|href="(?:https?:|\/c\/|\/api\/)/);
});

it('falls back to the recipient view for an unknown or repeated step', async () => {
  for (const step of ['unknown', ['capture', 'share']]) {
    expect(await renderSample(step)).toContain('Take lunch orders');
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

it.each(['stand', 'saved'])('keeps the example visible on the %s sample', async (moment) => {
  const page = renderToStaticMarkup(
    await SampleFollowUpPage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({ moment }),
    }),
  );
  expect(page).toContain('See a diner order at lunch');
  expect(page).toContain('2-minute example · from £49 a month');
  expect(page).toContain('Remove my details');
  expect(page).not.toMatch(/<form|href="(?:https?:|\/c\/|\/api\/)/);
  if (moment === 'saved') {
    expect(page.indexOf('Open contact again')).toBeLessThan(page.indexOf('See a diner'));
    expect(page.indexOf('See a diner')).toBeLessThan(page.indexOf('Keep the price and example?'));
    expect(page.indexOf('No thanks')).toBeLessThan(page.indexOf('LinkedIn'));
  } else {
    expect(page.indexOf('LinkedIn')).toBeLessThan(page.indexOf('See a diner'));
    expect(page).not.toContain('Your email');
  }
});

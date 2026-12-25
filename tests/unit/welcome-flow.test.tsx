import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { checkFacts, websiteFacts, mergeDrafts } from '@/lib/rep/setup-ai';
import { Card } from '@/app/(app)/welcome/card';
import { Review } from '@/app/(app)/welcome/review';
import { SetupFlow } from '@/app/(app)/welcome/setup-flow';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/app/(app)/welcome/drafts', () => ({}));
vi.mock('@/app/(app)/welcome/approve', () => ({}));
vi.mock('@/app/(app)/welcome/actions', () => ({}));

const name = 'نور '.repeat(16) + '示例'.repeat(20);
const host = 'studio.example';
const props = {
  owner: 'made-up',
  agent: true,
  fill: false,
  saved: { name },
  suggestion: host,
  initial: {
    active: false,
    ai: {},
    website: {},
    until: null,
    stage: null,
    step: undefined,
    finished: false,
    practice: undefined,
    url: undefined,
    status: undefined,
    startedAt: undefined,
  },
};

it('shows the identity and missing rows before hydration', () => {
  const html = render(<SetupFlow {...props} />);
  expect(html.indexOf(name)).toBeGreaterThan(0);
  expect(html.indexOf(name)).toBeLessThan(html.indexOf('Website or work email'));
  expect(html).toContain('width:208px');
  expect(html).toContain('Step 1 of 4');
});

it('leaves the rep in control after an empty reading', () => {
  const html = render(
    <SetupFlow
      {...props}
      initial={{ ...props.initial, url: 'https://studio.example/', step: 1, status: 'empty' }}
    />,
  );
  expect(html).toContain('Nothing useful found');
  expect(html).toContain('Add your company');
  expect(html).toContain('Looks right');
});

it.each([1, 5])('renders %i real topics with one long offer, counting each offer once', (n) => {
  const topics = ['餐厅招聘', 'إدارة المطاعم', 'Payroll', '培训', 'التوظيف'].slice(0, n);
  const headline = '套餐'.repeat(50);
  const site = websiteFacts({
    services: topics.join('\n'),
    offers: [{ topic: topics[0]!, headline, price: 'From £40', example: '' }],
  });
  const facts = mergeDrafts({ name, company: 'Studio' }, site, {}, {});
  const html = render(<Card building host={host} {...facts} />);
  expect(html).toContain('aria-label="' + (n + 1) + '"');
  expect(html).toContain(headline);
  const review = render(
    <Review
      {...facts}
      state={{ typed: {}, screen: 'review', input: '', answer: '', pasted: {} }}
      patch={() => {}}
      onPhoto={() => {}}
    />,
  );
  expect(review.match(/aria-pressed="true"/g)).toHaveLength(n);
  for (const topic of topics) expect(review).toContain(topic);
  expect(checkFacts(site, true).accepted).toEqual(site);
  expect(checkFacts({ topic5: 'Fifth' }).accepted).toEqual({});
});
it('shows LinkedIn and counts hidden offer details, questions and proof', () => {
  const html = render(
    <SetupFlow
      {...props}
      initial={{
        ...props.initial,
        step: 1,
        ai: {
          topic1: 'Design',
          step1_1: 'Meet',
          example_link1: 'https://desk.example/',
          question1: 'Why?',
          answer1: 'Speed',
          proof: 'Example',
        },
      }}
    />,
  );
  expect(html).toContain('Add your LinkedIn');
  expect(html).toContain('2 details');
  expect(html).toContain('1 question');
  expect(html).toContain('1 proof');
});

it('shortens links on the review screen without altering the source values', () => {
  const links = {
    website: 'https://studio.example/',
    linkedin: 'https://www.linkedin.com/in/example/',
    booking_link: 'https://cal.com/example/intro/',
  };
  const html = render(
    <Review
      values={links}
      source={links}
      state={{ typed: {}, screen: 'review', input: '', answer: '', pasted: {} }}
      patch={() => {}}
      onPhoto={() => {}}
    />,
  );
  expect(html).toContain('>studio.example<');
  expect(html).toContain('>www.linkedin.com/in/example<');
  expect(html).toContain('>cal.com/example/intro<');
  expect(html).not.toContain('https://');
  expect(links.website).toBe('https://studio.example/');
});

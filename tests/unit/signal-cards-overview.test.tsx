import { Children, isValidElement, type ComponentProps, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { CardsOverview } from '@/app/(app)/cards/cards-overview';

const hooks = vi.hoisted(() => ({
  useState: vi.fn(),
  useRef: vi.fn(),
  useEffect: vi.fn(),
}));
const apiSend = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...hooks,
  useId: () => 'confirm',
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/lib/http/client', () => ({ apiSend }));
vi.mock('@/components/card-code-lookup', () => ({ CardCodeLookup: () => null }));
vi.mock('@/components/show-qr', () => ({ ShowQr: () => null }));

const stock = { code: 'K7M3PQ2X', status: 'available', verified: true, session: null };
const assigned = {
  ...stock,
  code: 'V7M3PQ2X',
  status: 'assigned',
  session: { id: 'session-id', prospect_name: ' Sam ' },
};
const unavailable = { ...assigned, code: 'T7M3PQ2X', session: null };
const cards = [
  stock,
  assigned,
  unavailable,
  { ...assigned, code: 'W7M3PQ2X', session: { id: 'unnamed', prospect_name: null } },
  { ...stock, code: 'X7M3PQ2X', verified: false },
  { ...stock, code: 'Y7M3PQ2X', status: 'voided' },
];

function mockDialog() {
  return {
    open: false,
    showModal: vi.fn(function (this: { open: boolean }) {
      this.open = true;
    }),
    close: vi.fn(function (this: { open: boolean }) {
      this.open = false;
    }),
  };
}

function elements(node: React.ReactNode): ReactElement<Record<string, unknown>>[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<Record<string, unknown>>(child)) return [];
    return [child, ...elements(child.props.children as React.ReactNode)];
  });
}

function renderCards(rows = cards) {
  const state: unknown[] = [];
  const refs: { current: unknown }[] = [];
  const effects: (() => void)[] = [];
  const dialog = mockDialog();
  const link = { focus: vi.fn() };
  const trigger = { closest: () => ({ querySelector: () => link }), focus: vi.fn() };
  let nextState = 0;
  let nextRef = 0;
  hooks.useState.mockImplementation((initial: unknown) => {
    const index = nextState++;
    if (!(index in state)) state[index] = initial;
    return [
      state[index],
      (next: unknown) => {
        state[index] = typeof next === 'function' ? next(state[index]) : next;
      },
    ];
  });
  hooks.useRef.mockImplementation((initial: unknown) => (refs[nextRef++] ??= { current: initial }));
  hooks.useEffect.mockImplementation((effect: () => void) => effects.push(effect));

  let tree: ReturnType<typeof CardsOverview>;
  function render() {
    nextState = 0;
    nextRef = 0;
    tree = CardsOverview({ batches: [], cards: rows });
    const node = elements(tree).find((el) => el.type === 'dialog');
    if (node) (node.props.ref as { current: unknown }).current = dialog;
    effects.splice(0).forEach((effect) => effect());
  }

  function find(prop: string, value: string) {
    const node = elements(tree).find((el) => el.props[prop] === value);
    expect(node, `${prop}=${value}`).toBeDefined();
    return node!.props;
  }

  function open(code: string) {
    const props = find('aria-label', `Mark lost: card ${code}`) as ComponentProps<'button'>;
    props.onClick?.({ currentTarget: trigger } as unknown as React.MouseEvent<HTMLButtonElement>);
    render();
  }

  function action(label: string) {
    const modal = elements(tree).find((el) => el.type === 'dialog');
    const button = elements(modal?.props.children as React.ReactNode).find(
      (el) => el.props.children === label,
    );
    expect(button, label).toBeDefined();
    return button!.props.onClick as () => Promise<void> | void;
  }

  render();
  return {
    render,
    find,
    open,
    action,
    dialog,
    link,
    trigger,
    html: () => renderToStaticMarkup(tree),
  };
}

beforeEach(() => {
  apiSend.mockReset().mockResolvedValue({});
  refresh.mockClear();
});

it('normalises case, spaces and hyphens in card search, with singular and no-match copy', () => {
  const view = renderCards();
  const search = (value: string) => {
    const input = view.find('type', 'search') as ComponentProps<'input'>;
    input.onChange?.({ target: { value } } as React.ChangeEvent<HTMLInputElement>);
    view.render();
    return view.html();
  };
  expect(search('  k7m3-pq2x ')).toContain('1 card found.');
  expect(view.html()).toContain('K7M3-PQ2X');
  expect(view.html()).not.toContain('V7M3-PQ2X');
  expect(search('pq2x')).toContain('6 cards found.');
  expect(search('missing')).toContain('0 cards found.');
  expect(view.html()).toContain('No cards match this code.');
});

it('shows each card status and explains the disabled action for an unavailable lead', () => {
  const view = renderCards();
  for (const label of [
    'In stock',
    'Awaiting verification',
    'Card V7M3-PQ2X',
    'Card W7M3-PQ2X',
    'Lost',
    'Lead unavailable',
  ]) {
    expect(view.html()).toContain(`>${label}<`);
  }
  expect(view.html()).toContain('>Sam <svg');
  expect(view.html()).toContain('>New lead <svg');
  const action = view.find('aria-label', 'Mark lost: card T7M3-PQ2X');
  expect(action.disabled).toBe(true);
  expect(view.find('id', action['aria-describedby'] as string).children).toBe('Lead unavailable');
});

it.each([
  { card: assigned, live: true },
  { card: unavailable, live: false },
])('sets the Live pill visibility for assigned card $card.code to $live', ({ card, live }) => {
  const html = renderCards([card]).html();
  expect(html.includes('data-status="Live"')).toBe(live);
});

it('cancels without submitting via the Cancel button or Escape', () => {
  const view = renderCards();
  view.open('V7M3-PQ2X');
  expect(view.dialog.showModal).toHaveBeenCalledOnce();
  expect(view.find('aria-labelledby', 'confirm-title')['aria-describedby']).toBe(
    'confirm-description',
  );
  expect(view.html()).toMatch(/class="[^"]*min-h-12[^"]*"[^>]*>Cancel<\/button>/);
  expect(view.html()).toMatch(/class="[^"]*min-h-12[^"]*"[^>]*>Mark lost<\/button>/);
  expect(view.html()).toContain('given to Sam');
  expect(view.html()).toContain('Taps will show your public profile only.');
  view.action('Cancel')();
  view.render();
  expect(view.dialog.open).toBe(false);
  expect(view.trigger.focus).toHaveBeenCalledOnce();

  view.open('V7M3-PQ2X');
  const heading = view.find('aria-labelledby', 'confirm-title');
  const preventDefault = vi.fn();
  (heading.onCancel as (event: { preventDefault: () => void }) => void)({ preventDefault });
  view.render();
  expect(view.dialog.open).toBe(false);
  expect(view.trigger.focus).toHaveBeenCalledTimes(2);
  expect(apiSend).not.toHaveBeenCalled();
});

it.each([
  ['V7M3-PQ2X', ['/api/sessions/session-id/void', 'POST']],
  ['K7M3-PQ2X', ['/api/cards/lost', 'POST', { code: stock.code }]],
] as const)('confirms and marks %s lost via the matching route', async (code, request) => {
  const view = renderCards();
  view.open(code);
  expect(apiSend).not.toHaveBeenCalled();
  await view.action('Mark lost')();
  expect(apiSend).toHaveBeenCalledExactlyOnceWith(...request);
  expect(view.link.focus).not.toHaveBeenCalled();
  view.render();
  expect(view.html()).toContain(`Card ${code} disabled`);
  expect(view.html()).not.toContain(`Mark lost: card ${code}`);
  expect(view.link.focus).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledOnce();
});

it('keeps the card available after an error and allows a successful retry', async () => {
  apiSend.mockRejectedValueOnce(new Error('offline'));
  const view = renderCards();
  view.open('K7M3-PQ2X');
  await view.action('Mark lost')();
  view.render();
  expect(view.html()).toContain('Could not mark card K7M3-PQ2X lost.');
  expect(view.html()).toContain('Mark lost: card K7M3-PQ2X');
  expect(view.trigger.focus).toHaveBeenCalledOnce();
  expect(view.link.focus).not.toHaveBeenCalled();
  view.open('K7M3-PQ2X');
  await view.action('Mark lost')();
  view.render();
  expect(view.html()).toContain('Card K7M3-PQ2X disabled');
});

it('clears confirmation when the browser closes the idle dialog', () => {
  const view = renderCards();
  view.open('K7M3-PQ2X');
  const dialog = view.find('aria-labelledby', 'confirm-title');
  view.dialog.close();
  const onClose = dialog.onClose as NonNullable<ComponentProps<'dialog'>['onClose']>;
  onClose({ currentTarget: view.dialog } as unknown as React.SyntheticEvent<HTMLDialogElement>);
  view.render();
  expect(view.html()).not.toContain('<dialog');
  expect(view.dialog.showModal).toHaveBeenCalledOnce();
});

it('uses a synchronous lock for two submits before the disabled state renders', async () => {
  const request = Promise.withResolvers<void>();
  apiSend.mockReturnValueOnce(request.promise);
  const view = renderCards();
  view.open('K7M3-PQ2X');
  const confirm = view.action('Mark lost');
  const first = confirm();
  const second = confirm();
  expect(apiSend).toHaveBeenCalledOnce();
  view.render();
  expect(view.dialog.open).toBe(true);
  expect(view.html()).toMatch(/disabled[^>]*>Saving…<\/button>/);
  request.resolve();
  await Promise.all([first, second]);
});

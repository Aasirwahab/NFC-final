import { expect, it } from 'vitest';
import { numberedStock } from '@/lib/cards/label-sheet';
it('numbers verified physical cards in scan order without reassigning used slots', () => {
  const card = {
    code: 'EXAMPLE2',
    status: 'available',
    verified_at: '2026-12-18',
    written_at: '2026-12-18',
    screen_issued_at: null,
    prospect_details_removed: false,
  };
  const set = [
    { ...card, verified_at: null },
    { ...card, screen_issued_at: 'today' },
    { ...card, status: 'voided' },
    { ...card, status: 'assigned' },
    card,
    { ...card, prospect_details_removed: true },
  ];
  expect(numberedStock(set, 'Zaid').map((c) => c.number)).toEqual(['Z03']);
  expect(numberedStock([card], 'Adam')[0]?.number).toBe('A01');
});

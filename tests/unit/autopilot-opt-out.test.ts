import { expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ rpc }) }));
vi.mock('@/lib/env', () => ({ env: {} }));

import { optOut } from '@/lib/autopilot/service';

it('retries a serialization conflict on opt-out and returns a successful write', async () => {
  rpc
    .mockReset()
    .mockResolvedValueOnce({
      error: { code: '40001', message: 'session_card_changed' },
    })
    .mockResolvedValueOnce({ data: true, error: null });
  await expect(optOut('rep', 'a'.repeat(64))).resolves.toBe(true);
  expect(rpc).toHaveBeenCalledTimes(2);
});

it('records the address opt-out after bounded retries and surfaces unrelated failures', async () => {
  const retry = { error: { code: '40001', message: 'session_card_changed' } };
  rpc
    .mockReset()
    .mockResolvedValueOnce(retry)
    .mockResolvedValueOnce(retry)
    .mockResolvedValueOnce(retry)
    .mockResolvedValueOnce({ data: true, error: null });
  await expect(optOut('rep', 'a'.repeat(64))).resolves.toBe(true);
  expect(rpc).toHaveBeenCalledTimes(4);
  expect(rpc).toHaveBeenLastCalledWith(
    'autopilot_opt_out',
    expect.objectContaining({ p_address_only: true }),
  );
  rpc.mockReset().mockResolvedValue({ error: { code: '42501', message: 'denied' } });
  await expect(optOut('rep', 'a'.repeat(64))).rejects.toThrow('autopilot_opt_out failed');
  expect(rpc).toHaveBeenCalledOnce();
});

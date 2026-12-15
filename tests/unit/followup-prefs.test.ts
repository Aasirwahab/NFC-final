import { describe, expect, it } from 'vitest';
import {
  buildFollowupPrefs,
  DEFAULT_FOLLOWUP_PREFS,
  moveChannel,
  offeredChannels,
  parseFollowupPrefs,
  toggleChannel,
} from '@/lib/domain/followup-prefs';

describe('follow-up preferences', () => {
  it('defaults to LinkedIn, WhatsApp, Email with Phone off when nothing is stored', () => {
    for (const raw of [null, undefined, 'x', [], {}, { v: 2, channels: [], phone_off: true }]) {
      expect(parseFollowupPrefs(raw)).toEqual(DEFAULT_FOLLOWUP_PREFS);
    }
    expect(DEFAULT_FOLLOWUP_PREFS).toEqual({
      v: 1,
      channels: ['linkedin', 'whatsapp', 'email'],
      phone_off: true,
    });
    expect(offeredChannels(DEFAULT_FOLLOWUP_PREFS)).not.toContain('call');
  });

  it('reads stored prefs, dropping unknown and repeated channels and capping at 3', () => {
    expect(
      parseFollowupPrefs({
        v: 1,
        channels: ['linkedin', 'linkedin', 'fax', 'email', 'text', 'whatsapp', 'call'],
        phone_off: true,
      }).channels,
    ).toEqual(['linkedin', 'email', 'whatsapp']);
  });

  it('never offers Call while Phone is off', () => {
    expect(offeredChannels({ v: 1, channels: ['call', 'email'], phone_off: true })).toEqual([
      'email',
    ]);
    expect(offeredChannels({ v: 1, channels: ['call', 'email'], phone_off: false })).toEqual([
      'call',
      'email',
    ]);
  });

  it('builds prefs from a pick: ordered, 1 to 3, valid, with Phone off unless Call is picked', () => {
    expect(buildFollowupPrefs(['linkedin', 'whatsapp', 'email'])).toEqual({
      v: 1,
      channels: ['linkedin', 'whatsapp', 'email'],
      phone_off: true,
    });
    expect(buildFollowupPrefs(['call'])).toEqual({ v: 1, channels: ['call'], phone_off: false });
    expect(buildFollowupPrefs([])).toBeNull();
    expect(buildFollowupPrefs(['email', 'email'])).toBeNull();
    expect(buildFollowupPrefs(['fax'])).toBeNull();
    expect(buildFollowupPrefs(['linkedin', 'whatsapp', 'email', 'call'])).toBeNull();
    expect(buildFollowupPrefs(['text'])).toBeNull(); // valid in old data, not offered
  });

  it('refuses a fourth channel and orders with up and down', () => {
    const three = ['linkedin', 'whatsapp', 'email'] as const;
    expect(toggleChannel([...three], 'call')).toEqual(three);
    expect(toggleChannel([...three], 'whatsapp')).toEqual(['linkedin', 'email']);
    expect(toggleChannel(['linkedin'], 'email')).toEqual(['linkedin', 'email']);
    expect(moveChannel([...three], 'email', -1)).toEqual(['linkedin', 'email', 'whatsapp']);
    expect(moveChannel([...three], 'linkedin', -1)).toEqual(three);
    expect(moveChannel([...three], 'email', 1)).toEqual(three);
    expect(moveChannel([...three], 'call', 1)).toEqual(three);
  });
});

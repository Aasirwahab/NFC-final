import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Every migration production has not applied yet must be in a release runbook, so a release never
 * skips one. Production records the repo's migrations up to LAST_APPLIED (history repaired
 * 2026-12-11); everything after it is pending. Move LAST_APPLIED forward after each release.
 */
const LAST_APPLIED = '20261207120000';
const RUNBOOKS = ['docs/RELEASE-v0.3.0.md', 'docs/RELEASE-team-plan.md', 'docs/RELEASE-v0.4.0.md'];

describe('release runbooks cover every pending migration', () => {
  const pending = readdirSync('supabase/migrations')
    .filter((f) => f.endsWith('.sql') && f.slice(0, 14) > LAST_APPLIED)
    .map((f) => f.replace(/\.sql$/, ''));
  const text = RUNBOOKS.filter((p) => existsSync(p))
    .map((p) => readFileSync(p, 'utf8'))
    .join('\n');

  it('finds pending migrations to check', () => {
    expect(pending.length).toBeGreaterThan(0);
  });

  it('lists each pending migration by file name', () => {
    expect(pending.filter((name) => !text.includes(name))).toEqual([]);
  });

  it('lists the rescheduled F17 migration once at its new version', () => {
    expect(pending.filter((name) => name.endsWith('_reconcile_capture_booking'))).toEqual([
      '20261225080000_reconcile_capture_booking',
    ]);
    expect(text).toContain('`20261225080000_reconcile_capture_booking.sql`');
  });

  it('documents that step 33 is applied once', () => {
    expect(text).toMatch(/\*\*Step 33\*\*[^\n]+Apply it once[^\n]+objects already exist/);
  });
});

import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  sharedReport,
  sharedReportSchema,
  teamReport,
  teamReportSchema,
  type SharedReport,
  type TeamReport,
} from '@/lib/domain/team-report';
import { env } from '@/lib/env';
import { DbReadError } from './read';
import { serviceClient } from './service';
import type { Database } from './types';

/**
 * Teams, server side. Every call names the signed-in user; the database function behind it checks
 * their current membership, their role and the team's switch (20261225090000_teams.sql). With
 * TEAMS_ENABLED off nothing here reaches the database.
 */

const CODES = [
  'team_forbidden',
  'already_in_team',
  'already_member',
  'event_not_found',
  'invalid_email',
  'invalid_name',
  'invite_invalid',
  'invite_limit',
  'last_manager',
  'link_limit',
  'team_full',
  'user_not_found',
] as const;
export type TeamErrorCode = (typeof CODES)[number];

/** A refusal with a reason, as opposed to something breaking. */
export class TeamError extends Error {
  constructor(readonly code: TeamErrorCode) {
    super(code);
    this.name = 'TeamError';
  }
}

/** serialization_failure and deadlock_detected. */
const RETRY = new Set(['40001', '40P01']);

type Functions = Database['public']['Functions'];
type TeamFunction = Extract<keyof Functions, `team_${string}`>;

async function call<N extends TeamFunction>(
  name: N,
  args: Functions[N]['Args'],
): Promise<Functions[N]['Returns']> {
  if (!env.TEAMS_ENABLED) throw new TeamError('team_forbidden');
  let result = await serviceClient().rpc(name, args as never);
  // A lead changed card, or two changes met, between a read and a lock: nothing was written.
  for (let again = 0; again < 2 && RETRY.has(result.error?.code ?? ''); again++)
    result = await serviceClient().rpc(name, args as never);
  const { data, error } = result;
  if (error) {
    const code = CODES.find((known) => error.message === known);
    if (code) throw new TeamError(code);
    throw new DbReadError(name, error.message);
  }
  return data as Functions[N]['Returns'];
}

const token = () => randomBytes(32).toString('base64url');
export const hashToken = (value: string) => createHash('sha256').update(value).digest('hex');
/** The shape of both kinds of link token, checked before any database work. */
export const isToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]{43}$/.test(value);

// ---------------------------------------------------------------- the team

const roleSchema = z.enum(['manager', 'rep']);
export type TeamRole = z.infer<typeof roleSchema>;
const teamSchema = z
  .object({
    name: z.string(),
    role: roleSchema,
    members: z.array(z.object({ id: z.string(), name: z.string().nullable(), role: roleSchema })),
    invites: z.array(z.object({ id: z.string(), email: z.string(), role: roleSchema })),
  })
  .nullable();
export type Team = NonNullable<z.infer<typeof teamSchema>>;

/** Null for anyone not on a team that is switched on, and always while TEAMS_ENABLED is off. */
export async function getTeam(userId: string): Promise<Team | null> {
  if (!env.TEAMS_ENABLED) return null;
  return teamSchema.parse(await call('team_mine', { p_user: userId }));
}

/** Creates the invite and returns its token: the only time it can be read. */
export async function inviteToTeam(actorId: string, email: string, role: TeamRole) {
  const value = token();
  const id = await call('team_invite', {
    p_actor: actorId,
    p_email: email,
    p_role: role,
    p_hash: hashToken(value),
  });
  return { id, token: value };
}

export const cancelInvite = (actorId: string, inviteId: string) =>
  call('team_invite_cancel', { p_actor: actorId, p_invite: inviteId });

const previewSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    team: z.string(),
    role: roleSchema,
    inviter: z.string().nullable(),
  }),
  z.object({ status: z.enum(['invalid', 'expired', 'wrong_email']) }),
]);

export async function previewInvite(value: string, confirmedEmail: string) {
  return previewSchema.parse(
    await call('team_invite_preview', { p_hash: hashToken(value), p_email: confirmedEmail }),
  );
}

export const joinTeam = (userId: string, value: string) =>
  call('team_join', { p_user: userId, p_hash: hashToken(value) });

/** Removes someone; the same call with your own id leaves the team. */
export const removeFromTeam = (actorId: string, userId: string) =>
  call('team_remove', { p_actor: actorId, p_user: userId });

// ---------------------------------------------------------------- events

const eventStateSchema = z
  .object({
    team: z.string(),
    role: roleSchema,
    teamEventId: z.string().nullable(),
    private: z.number(),
  })
  .nullable();
export type TeamEventState = NonNullable<z.infer<typeof eventStateSchema>>;

/** How the rep's own event stands with their team. Null: no team, so the page is as it always was. */
export async function teamEventState(userId: string, eventId: string) {
  if (!env.TEAMS_ENABLED) return null;
  return eventStateSchema.parse(
    await call('team_event_state', { p_user: userId, p_event: eventId }),
  );
}

export const shareEvent = (userId: string, eventId: string, earlier: boolean) =>
  call('team_share_event', { p_user: userId, p_event: eventId, p_earlier: earlier });

const eventsSchema = z.array(
  z.object({ id: z.string(), name: z.string(), date: z.string().nullable() }),
);
export type TeamEvent = z.infer<typeof eventsSchema>[number];

export async function listTeamEvents(actorId: string): Promise<TeamEvent[]> {
  return eventsSchema.parse(await call('team_events_for', { p_actor: actorId }));
}

// ---------------------------------------------------------------- the report

/** Counts and rep names. The database never sends who was met, or how to reach them. */
export async function getTeamReport(actorId: string, teamEventId: string): Promise<TeamReport> {
  const report = teamReport(
    teamReportSchema.parse(
      await call('team_report', { p_actor: actorId, p_team_event: teamEventId }),
    ),
  );
  // With Autopilot switched off no rep can see or fix these, so nobody is asked to.
  return env.AUTOPILOT_ENABLED
    ? report
    : { ...report, needs: { ...report.needs, waiting: 0, mailboxOff: [] } };
}

export const saveStandCost = (
  actorId: string,
  teamEventId: string,
  cost: number | null,
  currency: string,
) =>
  call('team_stand_cost', {
    p_actor: actorId,
    p_team_event: teamEventId,
    p_cost: cost,
    p_currency: currency,
  });

/** `topics`: the names the manager saw and chose to show; empty shows none. */
export async function createReportLink(actorId: string, teamEventId: string, topics: string[]) {
  const value = token();
  const expiresAt = await call('team_report_share', {
    p_actor: actorId,
    p_team_event: teamEventId,
    p_hash: hashToken(value),
    p_topics: topics,
  });
  return { token: value, expiresAt };
}

export const revokeReportLinks = (actorId: string, teamEventId: string) =>
  call('team_report_unshare', { p_actor: actorId, p_team_event: teamEventId });

/** Null for a link that is unknown, turned off or expired: the page cannot tell them apart. */
export async function openSharedReport(value: string): Promise<SharedReport | null> {
  const data = await call('team_report_open', { p_hash: hashToken(value) });
  return data === null ? null : sharedReport(sharedReportSchema.parse(data));
}

// ---------------------------------------------------------------- staff (the caller checks)

export const createTeam = (name: string, managerEmail: string) =>
  call('team_staff_create', { p_name: name, p_email: managerEmail });
export async function switchTeam(teamId: string, on: boolean) {
  // Only runs with TEAMS_ENABLED on, so capture starts counting now rather than at the next cron run.
  await call('team_master', { p_on: true });
  return call('team_staff_switch', { p_team: teamId, p_on: on });
}

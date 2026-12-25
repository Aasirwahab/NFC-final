import { z } from 'zod';

/**
 * Spec §22.3 / §25.3 — every environment variable is parsed through one Zod schema.
 * A missing or malformed secret crashes the process immediately, and fails the build
 * before that (scripts/check-env.ts). A system that boots half-configured and fails
 * quietly at 9pm during an event is the worse outcome.
 *
 * This file is pure: no side effects, no `server-only`, so the build-time checker and
 * the tests can import it. Parsing happens in env.ts and env.client.ts.
 *
 * The schema is the documentation. The table in §25.3 will drift; this will not.
 */

const required = z.string().min(1);
const DEFAULT_DECISION_MODEL = 'typesafe/jev-1.13';

/**
 * .env files carry unset variables as empty strings, not as absent keys. Without
 * this, `UPSTASH_REDIS_REST_URL=` in a freshly copied .env.example fails the build
 * with "Invalid URL" — which is a confusing way to say "you left it blank".
 */
function blankAsUnset<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess((value) => (value === '' ? undefined : value), schema);
}

const modelThinking = blankAsUnset(
  z.enum(['default', 'off', 'minimal', 'low', 'medium', 'high']).default('default'),
);
const thinkingKeys = [
  'MODEL_SCAN_THINKING',
  'MODEL_SCAN_FALLBACK_THINKING',
  'MODEL_NOTE_THINKING',
  'MODEL_RESEARCH_THINKING',
  'MODEL_PLAN_THINKING',
  'MODEL_PITCH_THINKING',
  'MODEL_CHAT_THINKING',
  'MODEL_REWRITE_THINKING',
  'MODEL_DECISION_THINKING',
] as const;

/** Variables that must never reach the browser bundle. Guarded by CI gate 2. */
export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

    // Database — the service role bypasses every RLS policy. Never NEXT_PUBLIC_.
    SUPABASE_URL: required.url(),
    SUPABASE_SERVICE_ROLE_KEY: required,

    // Also read on the server: rep auth runs server-side (see lib/db/server.ts),
    // and the tag URL is built for the CSV export that feeds the NFC writer.
    NEXT_PUBLIC_SUPABASE_URL: required.url(),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: required,
    NEXT_PUBLIC_APP_URL: required.url(),

    /** Let withRep handle session refresh on opted-in API routes. */
    API_SINGLE_AUTH: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),

    // Bearer secrets on the worker and cron routes (§15.3).
    WORKER_SECRET: required.min(24, 'use at least 24 characters'),
    CRON_SECRET: required.min(24, 'use at least 24 characters'),

    // Rate limits, concurrency semaphore, research cache (§25.3).
    // Optional locally and in CI, where limits are simply not enforced. Required in
    // production (superRefine below): rate limits, spend budgets and the once-a-day
    // claim all depend on it, and booting without it would leave them off.
    UPSTASH_REDIS_REST_URL: blankAsUnset(z.string().url().optional()),
    UPSTASH_REDIS_REST_TOKEN: blankAsUnset(z.string().optional()),

    // Model access (§14.3), through the Vercel AI Gateway: one key, and model ids
    // as config, so switching provider is a deploy rather than a rewrite. The
    // provider itself is still an open decision (§28). `mock` runs the whole
    // pipeline offline (§25.1) and is never used for real prospects in production
    // (lib/jobs/handlers.ts).
    MODEL_API_KEY: blankAsUnset(z.string().optional()),
    /** Dev/pilot option: route through OpenRouter instead of the Vercel AI Gateway. */
    MODEL_PROVIDER: blankAsUnset(z.enum(['gateway', 'openrouter']).default('gateway')),
    /** The pitch — the product's only differentiator. The best model (§14.3). */
    MODEL_PITCH: blankAsUnset(z.string().default('mock')),
    /** The chatbot — high volume, low stakes. A cheap model (§14.3). */
    MODEL_CHAT: blankAsUnset(z.string().default('mock')),
    /**
     * Company research (step 3). Defaults to MODEL_CHAT: §28 suggests "a cheaper
     * research pass — but not a cheaper pitch model" as a margin lever.
     */
    MODEL_RESEARCH: blankAsUnset(z.string().optional()),
    MODEL_SPEECH: blankAsUnset(z.string().optional()),
    MODEL_SPEECH_FALLBACK: blankAsUnset(z.string().optional()),
    MODEL_NOTE: blankAsUnset(z.string().optional()),
    MODEL_PLAN: blankAsUnset(z.string().optional()),
    MODEL_REWRITE: blankAsUnset(z.string().optional()),
    MODEL_SCAN_THINKING: modelThinking,
    MODEL_SCAN_FALLBACK: blankAsUnset(z.string().optional()),
    MODEL_SCAN_FALLBACK_THINKING: modelThinking,
    MODEL_NOTE_THINKING: modelThinking,
    MODEL_RESEARCH_THINKING: modelThinking,
    MODEL_PLAN_THINKING: modelThinking,
    MODEL_PITCH_THINKING: modelThinking,
    MODEL_CHAT_THINKING: modelThinking,
    MODEL_REWRITE_THINKING: modelThinking,
    MODEL_DECISION_THINKING: modelThinking,
    /**
     * Reads a photographed business card. Optional: with none set, card scanning is
     * off. Tested 2026-09-29 on 13 synthetic card images: deepseek/deepseek-v4-flash-vision-exp
     * and google/gemini-3.5-flash-lite both read every field exactly and invented nothing.
     */
    MODEL_VISION: blankAsUnset(z.string().optional()),

    /** Fast typed decisions (which website is official, which profile matches...). */
    JEV_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('true')
        .transform((v) => v === 'true'),
    ),
    RESEARCH_WEB_SEARCH_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    /** Plan-first pitch (pitch-v9): read the conversation into a plan before the note. Off = pitch-v8 as before. */
    PLAN_PITCH_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    /**
     * Pitch v13 (plan-v4 + pitch-v13: recall, one useful action, one question, a fact only when it
     * changes the advice). Needs PLAN_PITCH_ENABLED too. Off = pitch-v12 exactly as before.
     */
    PITCH_SWEET_SPOT_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    /**
     * Pitch v14: their point, one useful thing, one easy question, in the rep's chosen writing
     * style. Wins over v13 and the sweet spot. Off = every note is written as before.
     */
    PITCH_V14_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    PITCH_V13_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    /** v13 spend cap: model calls (plan, draft, rewrite, fallback) per lead. Over it, the v12 path runs. */
    PITCH_V13_MAX_CALLS_PER_LEAD: blankAsUnset(z.coerce.number().int().min(1).max(100).default(8)),
    /** v13 spend cap: model calls per account per UTC day. Over it, the v12 path runs. */
    PITCH_V13_MAX_CALLS_PER_ACCOUNT_DAY: blankAsUnset(
      z.coerce.number().int().min(1).max(100000).default(300),
    ),
    /** v0.4 follow-up composer (drafts per channel, outcomes, Remind me). Off = the v0.3 Reach by dock. */
    FOLLOWUP_COMPOSER_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    /** First-time setup, website drafts and the practice person. Needs migration 20261224110000. Off = the app opens on Today as before. */
    SETUP_AGENT_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    ONBOARDING_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    /** Follow-up rewrites a rep may spend per day, and all reps together. Each rewrite is a paid model call. */
    FOLLOWUP_REFINE_DAILY_PER_REP: blankAsUnset(
      z.coerce.number().int().min(0).max(1000).default(30),
    ),
    FOLLOWUP_REFINE_DAILY_ACCOUNT: blankAsUnset(
      z.coerce.number().int().min(0).max(100000).default(300),
    ),
    /** Human page returns and rep-only booking alerts. Needs migration 20261224190000. */
    RIGHT_MOMENT_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    /** Rep-only lead summary and edits. Needs migration 20261225100000. */
    NEEDS_SUMMARY_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    /** Autopilot: follow-ups that go by themselves from the rep's own mailbox. Off = nothing changes. */
    AUTOPILOT_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    /**
     * Used for nothing else: encrypts mailbox tokens and signs opt-out links. Changing it signs
     * every mailbox out and ends the opt-out links in emails already sent.
     */
    AUTOPILOT_SECRET_KEY: blankAsUnset(z.string().min(32, 'use at least 32 characters').optional()),
    /** A mailbox that sends nothing, for local work and tests. Refused in production. */
    AUTOPILOT_FAKE_MAILBOX: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    /** Teams: a manager's event report. Off = no menu item, page, link or invite; staff also switch each team on. */
    TEAMS_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    CRM_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    CRM_SECRET_KEY: blankAsUnset(z.string().min(32).optional()),
    CRM_FAKE: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    HUBSPOT_CLIENT_ID: blankAsUnset(z.string().trim().optional()),
    HUBSPOT_CLIENT_SECRET: blankAsUnset(z.string().optional()),
    // Send-only mailbox sign-in. A provider with either value missing is not offered.
    GOOGLE_MAIL_CLIENT_ID: blankAsUnset(z.string().optional()),
    GOOGLE_MAIL_CLIENT_SECRET: blankAsUnset(z.string().optional()),
    MICROSOFT_MAIL_CLIENT_ID: blankAsUnset(z.string().optional()),
    MICROSOFT_MAIL_CLIENT_SECRET: blankAsUnset(z.string().optional()),
    /** Pinned, because an alias like ~typesafe/jev-latest can change behaviour under us. */
    JEV_MODEL: blankAsUnset(z.string().default(DEFAULT_DECISION_MODEL)),
    DECISION_MODEL: blankAsUnset(z.string().optional()),
    DECISION_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
    ),
    DECISION_MODEL_FALLBACK: blankAsUnset(z.string().optional()),
    DECISION_API: blankAsUnset(z.enum(['alpha', 'v1']).default('alpha')),
    DECISION_LIKELY_MIN: blankAsUnset(z.coerce.number().min(0.5).max(0.99).optional()),

    /** Web search, for finding a company's site and candidate profiles. mock = canned results for local work. */
    SEARCH_PROVIDER: blankAsUnset(z.enum(['brave', 'serper', 'serpapi', 'exa', 'mock']).optional()),
    SEARCH_API_KEY: blankAsUnset(z.string().optional()),
    /** Used when the primary returns nothing or is down (Serper first, Brave behind it, or the reverse). */
    SEARCH_FALLBACK_PROVIDER: blankAsUnset(
      z.enum(['brave', 'serper', 'serpapi', 'exa']).optional(),
    ),
    SEARCH_FALLBACK_API_KEY: blankAsUnset(z.string().optional()),
    /** Tried last, when the primary and the first fallback both returned nothing or are down. */
    SEARCH_FALLBACK2_PROVIDER: blankAsUnset(
      z.enum(['brave', 'serper', 'serpapi', 'exa']).optional(),
    ),
    SEARCH_FALLBACK2_API_KEY: blankAsUnset(z.string().optional()),
    PEOPLE_SEARCH_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    EXA_API_KEY: blankAsUnset(z.string().optional()),

    // Set by Vercel on every deployment. Absent locally.
    VERCEL: blankAsUnset(z.string().optional()),
    VERCEL_ENV: blankAsUnset(z.enum(['production', 'preview', 'development']).optional()),
    VERCEL_URL: blankAsUnset(z.string().optional()),
    VERCEL_AUTOMATION_BYPASS_SECRET: blankAsUnset(z.string().optional()),

    /**
     * Retention (§23): sessions with no activity for this many months are deleted
     * by the daily purge. 12 is the spec's default and what /privacy says. Change
     * both together.
     */
    RETENTION_MONTHS: blankAsUnset(z.coerce.number().int().min(1).max(120).default(12)),

    /**
     * Operator console (/ops): comma-separated emails of INSIGNAR staff. Empty means
     * nobody is staff, so the console is closed by default.
     */
    STAFF_EMAILS: blankAsUnset(
      z
        .string()
        .default('')
        .transform((v) =>
          v
            .split(',')
            .map((e) => e.trim().toLowerCase())
            .filter(Boolean),
        ),
    ),

    /**
     * Extra origins allowed to POST to the prospect-page routes (visit, remove), as a
     * comma-separated list of https URLs. The app's own origin and its www/apex twin are
     * always allowed; add a custom domain here. Optional.
     */
    ALLOWED_ORIGINS: blankAsUnset(
      z
        .string()
        .default('')
        .transform((v, ctx) => {
          const origins: string[] = [];
          for (const raw of v.split(',').map((e) => e.trim())) {
            if (!raw) continue;
            try {
              const url = new URL(raw);
              if (url.protocol !== 'https:') throw new Error('not https');
              origins.push(url.origin);
            } catch {
              ctx.addIssue({ code: 'custom', message: `"${raw}" is not an https URL` });
              return z.NEVER;
            }
          }
          return origins;
        }),
    ),

    // Phase 5 — email and booking.
    RESEND_API_KEY: blankAsUnset(z.string().optional()),
    /** The sender, e.g. "INSIGNAR <alerts@taplead.app>". Required with a Resend key. */
    EMAIL_FROM: blankAsUnset(z.string().optional()),
    CAL_WEBHOOK_SECRET: blankAsUnset(z.string().optional()),

    // T-068 — LinkedIn profile facts through Apify. Off when the token is unset.
    // Each fallback uses a separate budget debit and a different processor.
    APIFY_PROFILE_FALLBACKS: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    APIFY_TOKEN: blankAsUnset(z.string().optional()),
    /** Actor id, "owner/name". Unset = the default in lib/enrich/person/apify.ts. */
    APIFY_PROFILE_ACTOR: blankAsUnset(
      z
        .string()
        .regex(/^[\w.-]+[/~][\w.-]+$/)
        .optional(),
    ),

    /** T-068 master switch. Off (default): nothing is looked up, queued, stored or shown. */
    PERSON_ENRICH_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),

    EMAIL_FINDER_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    ANYMAIL_FINDER_API_KEY: blankAsUnset(z.string().trim().optional()),

    /** Request and browser timing logs. */
    TIMINGS_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),

    // Queue tuning, changeable without a code change (§25.3).
    JOB_CONCURRENCY: blankAsUnset(z.coerce.number().int().min(1).max(50).default(4)),
    JOB_BATCH: blankAsUnset(z.coerce.number().int().min(1).max(100).default(10)),

    // Chatbot kill switch (§18.2).
    CHAT_ENABLED: blankAsUnset(
      z
        .enum(['true', 'false'])
        .default('true')
        .transform((v) => v === 'true'),
    ),

    // Error tracking. Absent = no-op, which is what local and CI want.
    SENTRY_DSN: blankAsUnset(z.string().optional()),
  })
  .superRefine((vars, ctx) => {
    // A real model id with no key would boot fine and fail on the first job, hours
    // later, at an event. Fail the build instead.
    const ids = [
      vars.MODEL_PITCH,
      vars.MODEL_CHAT,
      vars.MODEL_RESEARCH,
      vars.MODEL_VISION,
      vars.MODEL_SCAN_FALLBACK,
      vars.MODEL_SPEECH,
      vars.MODEL_SPEECH_FALLBACK,
      vars.MODEL_NOTE,
      vars.MODEL_PLAN,
      vars.MODEL_REWRITE,
    ];
    if (ids.some((id) => id && id !== 'mock') && !vars.MODEL_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['MODEL_API_KEY'],
        message:
          'required when a scan, speech, note, research, plan, pitch, chat or rewrite model is a real model id',
      });
    }

    if (vars.MODEL_PROVIDER === 'gateway') {
      for (const key of ['MODEL_SPEECH', 'MODEL_SPEECH_FALLBACK'] as const) {
        if (vars[key] && vars[key] !== 'mock') {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'a real speech model requires MODEL_PROVIDER=openrouter',
          });
        }
      }
      for (const key of thinkingKeys) {
        if (vars[key] !== 'default') {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'non-default thinking requires MODEL_PROVIDER=openrouter',
          });
        }
      }
    }

    if (
      vars.DECISION_LIKELY_MIN === undefined &&
      ((vars.DECISION_MODEL && vars.DECISION_MODEL !== DEFAULT_DECISION_MODEL) ||
        (vars.DECISION_MODEL_FALLBACK && vars.DECISION_MODEL_FALLBACK !== 'mock'))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['DECISION_LIKELY_MIN'],
        message:
          'required when DECISION_MODEL differs from typesafe/jev-1.13 or a real DECISION_MODEL_FALLBACK is set',
      });
    }

    // Same reasoning: a key with no sender boots fine and fails on the first alert.
    if (
      (vars.SEARCH_PROVIDER === 'brave' ||
        vars.SEARCH_PROVIDER === 'serper' ||
        vars.SEARCH_PROVIDER === 'serpapi' ||
        vars.SEARCH_PROVIDER === 'exa') &&
      !vars.SEARCH_API_KEY
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['SEARCH_API_KEY'],
        message: 'required when SEARCH_PROVIDER is brave, serper, serpapi or exa',
      });
    }

    if (vars.SEARCH_FALLBACK_PROVIDER && !vars.SEARCH_FALLBACK_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['SEARCH_FALLBACK_API_KEY'],
        message: 'required when SEARCH_FALLBACK_PROVIDER is set',
      });
    }

    if (vars.SEARCH_FALLBACK2_PROVIDER && !vars.SEARCH_FALLBACK2_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['SEARCH_FALLBACK2_API_KEY'],
        message: 'required when SEARCH_FALLBACK2_PROVIDER is set',
      });
    }

    if (vars.CRM_ENABLED && !vars.CRM_SECRET_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['CRM_SECRET_KEY'],
        message: 'required when CRM_ENABLED is true',
      });
    }
    if (
      vars.CRM_FAKE &&
      (vars.VERCEL_ENV !== undefined || vars.VERCEL !== undefined || vars.NODE_ENV === 'production')
    ) {
      ctx.addIssue({ code: 'custom', path: ['CRM_FAKE'], message: 'local and test only' });
    }

    if (vars.AUTOPILOT_ENABLED && !vars.AUTOPILOT_SECRET_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTOPILOT_SECRET_KEY'],
        message: 'required when AUTOPILOT_ENABLED is true: mailbox tokens are stored encrypted',
      });
    }
    if (vars.AUTOPILOT_FAKE_MAILBOX && vars.VERCEL_ENV !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTOPILOT_FAKE_MAILBOX'],
        message: 'local and test only: it says "sent" without sending anything',
      });
    }

    if (vars.PEOPLE_SEARCH_ENABLED && !peopleSearchKey(vars)) {
      ctx.addIssue({
        code: 'custom',
        path: ['EXA_API_KEY'],
        message:
          'PEOPLE_SEARCH_ENABLED=true requires an Exa key here or in a configured Exa search provider',
      });
    }

    if (vars.VERCEL_ENV === 'production') {
      for (const key of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'] as const) {
        if (!vars[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'required in production: rate limits and spend budgets depend on Redis',
          });
        }
      }
      // The model rules for production are a build gate (productionModelIssues), not part
      // of this schema: a misconfigured runtime must still serve /api/health and /remove.
    }

    if (vars.RESEND_API_KEY && !vars.EMAIL_FROM) {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_FROM'],
        message: 'required when RESEND_API_KEY is set, e.g. "INSIGNAR <alerts@taplead.app>"',
      });
    }
  });

/** The model settings a production deploy refuses, checked at build time (scripts/check-env.ts). */
export const PRODUCTION_MOCK_MODELS = [
  'MODEL_PITCH',
  'MODEL_CHAT',
  'MODEL_RESEARCH',
  'MODEL_NOTE',
  'MODEL_PLAN',
  'MODEL_REWRITE',
] as const;

/**
 * Why this environment must not be built for production, or [] when it may. Real prospects
 * never get canned mock text, and their details only reach models through OpenRouter with
 * zero data retention (lib/ai/models.ts). Local, test and preview may mock. Kept out of
 * serverEnvSchema on purpose: there it would also run at runtime, and a misconfigured
 * production would answer 500 on every route, /api/health and /remove included.
 */
export function productionModelIssues(vars: Record<string, string | undefined>): string[] {
  if (vars.VERCEL_ENV?.trim() !== 'production') return [];
  const issues: string[] = [];
  for (const key of PRODUCTION_MOCK_MODELS) {
    const value = vars[key]?.trim();
    // Only pitch and chat default to the mock when unset.
    if (value === 'mock' || (!value && (key === 'MODEL_PITCH' || key === 'MODEL_CHAT'))) {
      issues.push(`${key}: must be a real model id in production, not "mock"`);
    }
  }
  if (vars.MODEL_PROVIDER?.trim() !== 'openrouter') {
    issues.push('MODEL_PROVIDER: must be "openrouter" in production (zero data retention routing)');
  }
  return issues;
}

/**
 * Client-visible configuration. Every value here is compiled into the browser bundle,
 * so nothing secret may live in it.
 */
export const clientEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  /** Origin written onto the NFC tags. Used to build card URLs for tag writing. */
  NEXT_PUBLIC_APP_URL: z.string().url(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;
export type ClientEnv = z.infer<typeof clientEnvSchema>;

export function peopleSearchKey(vars: ServerEnv): string | undefined {
  return (
    vars.EXA_API_KEY?.trim() ||
    (vars.SEARCH_PROVIDER === 'exa' ? vars.SEARCH_API_KEY?.trim() : undefined) ||
    (vars.SEARCH_FALLBACK_PROVIDER === 'exa' ? vars.SEARCH_FALLBACK_API_KEY?.trim() : undefined) ||
    (vars.SEARCH_FALLBACK2_PROVIDER === 'exa'
      ? vars.SEARCH_FALLBACK2_API_KEY?.trim()
      : undefined) ||
    undefined
  );
}

/** Shared formatter so the build-time checker and the runtime report identically. */
export function formatEnvIssues(error: z.ZodError): string {
  return error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
}

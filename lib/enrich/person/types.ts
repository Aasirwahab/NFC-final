import { z } from 'zod';

/**
 * T-068: the few public professional facts kept about a lead. Nothing else is stored:
 * no email, no phone, never the provider's raw answer.
 */
export const roleSchema = z.object({
  title: z.string().nullable(),
  company: z.string().nullable(),
});
export type Role = z.infer<typeof roleSchema>;

export const factsSchema = z.object({
  title: z.string().nullable(),
  company: z.string().nullable(),
  headline: z.string().nullable(),
  /** One to three recent roles, newest first. May include the current one. */
  roles: z.array(roleSchema).max(3),
  country: z.string().nullable(),
  /** Rep-only photo to confirm identity. Optional: rows saved before T-088 have none. */
  photoUrl: z
    .string()
    .max(2000)
    .regex(/^https:\/\//)
    .nullish(),
});
export type PersonFacts = z.infer<typeof factsSchema>;

/** What a provider returns for one profile: the facts plus the name, for the match check. */
export type FetchedProfile = PersonFacts & { name: string | null; profileUrl?: string | null };

export type FetchResult = {
  /** Null: the provider answered but has no usable profile. Throws FixedApiError when it cannot answer. */
  profile: FetchedProfile | null;
  /** Estimated from the provider's published price; the provider does not report it per call. */
  costUsd: number;
  latencyMs: number;
};

/** A source of public profile facts. Swappable: the job and the page only see this. */
export interface PersonProvider {
  readonly name: string;
  fetchProfile(url: string): Promise<FetchResult>;
}

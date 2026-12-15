import type { FetchResult, FetchedProfile, PersonProvider } from './types';

/** Canned provider for tests and local work. Never touches the network. */
export function createMockProvider(
  answer: FetchedProfile | null | ((url: string) => FetchedProfile | null | Error),
): PersonProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    name: 'mock',
    calls,
    async fetchProfile(url): Promise<FetchResult> {
      calls.push(url);
      const got = typeof answer === 'function' ? answer(url) : answer;
      if (got instanceof Error) throw got;
      return { profile: got, costUsd: 0, latencyMs: 0 };
    },
  };
}

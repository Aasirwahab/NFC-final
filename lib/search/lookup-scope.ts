import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { after } from 'next/server';
import { markRealSearch, readProviderStates, type SearchProvider } from './state';

const scopes = new AsyncLocalStorage<{
  skips: () => Promise<Map<SearchProvider, number>>;
  probeTaken: boolean;
  realSearch: boolean;
  writes: ((redisAvailable: boolean) => Promise<boolean>)[];
}>();

export async function inSearchLookup<T>(
  providers: readonly SearchProvider[],
  run: () => Promise<T>,
): Promise<T> {
  if (scopes.getStore()) return run();
  let available = true;
  let pending: Promise<Map<SearchProvider, number>> | undefined;
  const ids = [...new Set(providers)];
  const scope = {
    skips: () =>
      (pending ??= readProviderStates(ids).then((states) => {
        available = states !== null;
        return new Map(ids.map((provider, i) => [provider, states?.[i]?.skipUntil ?? 0]));
      })),
    probeTaken: false,
    realSearch: false,
    writes: [] as ((redisAvailable: boolean) => Promise<boolean>)[],
  };
  try {
    return await scopes.run(scope, run);
  } finally {
    if (scope.realSearch || scope.writes.length) {
      const flush = async () => {
        if (scope.realSearch && available) available = (await markRealSearch()) !== null;
        for (const write of scope.writes) available = await write(available);
      };
      try {
        after(flush);
      } catch {
        await flush();
      }
    }
  }
}

export async function lookupSkips() {
  return scopes.getStore()?.skips();
}

export function takeRecoveryProbe() {
  const scope = scopes.getStore();
  if (!scope || scope.probeTaken) return false;
  scope.probeTaken = true;
  return true;
}

export function noteRealSearch() {
  const scope = scopes.getStore();
  if (scope) scope.realSearch = true;
}

export function deferSearchWrite(write: (redisAvailable: boolean) => Promise<boolean>) {
  scopes.getStore()?.writes.push(write);
}

const classes = [
  'Error',
  'TypeError',
  'ReferenceError',
  'RangeError',
  'SyntaxError',
  'URIError',
  'AggregateError',
  'DOMException',
] as const;

export function crashClass(value: unknown) {
  return classes.find((name) => name === value) ?? 'Error';
}

export function errorClass(error: unknown) {
  return error instanceof Error ? crashClass(error.name) : 'Error';
}

// Both sides use these constants. The browser never sends the actual pathname.
const routes = [
  '/',
  '/c/[code]',
  '/sessions/[id]/edit',
  '/sessions/[id]/preview',
  '/people',
  '/dashboard',
  '/events',
  '/events/[id]/results',
  '/cards',
  '/settings/[section]',
  '/ops',
  '/ops/users/[id]',
  '/ops/cards/[code]',
  '/ops/batches/[id]',
  '/sign-in',
  '/sign-up',
] as const;

export function browserCrashRoute(path: string) {
  const parts = path.split('/');
  return (
    routes.find((pattern) => {
      const segments = pattern.split('/');
      return (
        segments.length === parts.length &&
        segments.every((part, i) => (part.startsWith('[') ? !!parts[i] : part === parts[i]))
      );
    }) ?? 'unknown'
  );
}

export function isBrowserCrashRoute(value: unknown) {
  return value === 'unknown' || routes.some((route) => route === value);
}

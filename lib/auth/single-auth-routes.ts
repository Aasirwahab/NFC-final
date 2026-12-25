/** Only methods handled by withRep. HEAD uses the GET handler. */
const SINGLE_AUTH_API: [methods: string[], path: RegExp][] = [
  [
    ['GET'],
    /^\/api\/(?:cards\/batch\/[^/]+\/export|events\/[^/]+\/export|leads\/export|requests)$/,
  ],
  [['GET', 'POST'], /^\/api\/(?:events|sessions)$/],
  [['GET'], /^\/api\/sessions\/offline-account$/],
  [['GET', 'DELETE'], /^\/api\/cards\/screen\/[^/]+$/],
  [['DELETE'], /^\/api\/card-leads\/[^/]+$/],
  [
    ['POST'],
    /^\/api\/(?:capture\/(?:card|note|speech)|cards\/(?:batch|lost|screen)|lookup\/(?:company|linkedin-profile|linkedin)|playbook\/draft|prospect-removals\/[^/]+\/restore|telemetry\/timing)$/,
  ],
  [['POST'], /^\/api\/sessions\/(?:register|tap-register)$/],
  // Static routes take precedence over [id].
  [
    ['GET', 'PATCH', 'DELETE'],
    /^\/api\/sessions\/(?!(?:offline-account|register|tap-register)$)[^/]+$/,
  ],
  [['GET', 'POST'], /^\/api\/sessions\/[^/]+\/email-finder$/],
  [['PUT', 'DELETE'], /^\/api\/sessions\/[^/]+\/pitch$/],
  [['GET', 'POST', 'DELETE'], /^\/api\/sessions\/[^/]+\/booked$/],
  [['POST', 'DELETE'], /^\/api\/sessions\/[^/]+\/profile$/],
  [
    ['POST'],
    /^\/api\/sessions\/[^/]+\/(?:card|channel|event|followup\/(?:compose|met|sent)|needs-summary|pitch\/(?:approve|rating)|profile\/retry|re-enrich|release|requests\/[^/]+\/done|void|website)$/,
  ],
];

export const usesSingleApiAuth = (path: string, method: string, enabled: boolean) =>
  enabled &&
  SINGLE_AUTH_API.some(
    ([methods, pattern]) =>
      methods.includes(method === 'HEAD' ? 'GET' : method) && pattern.test(path),
  );

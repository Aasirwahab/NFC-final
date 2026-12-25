import { reportBrowserCrash } from '@/lib/http/browser-crash';

window.addEventListener('error', (event) => {
  if (event.error != null) void reportBrowserCrash(event.error);
});
window.addEventListener('unhandledrejection', (event) => void reportBrowserCrash(event.reason));

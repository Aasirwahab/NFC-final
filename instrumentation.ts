import type { Instrumentation } from 'next';

export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (process.env.NEXT_RUNTIME === 'edge') return;
  try {
    const { reportServerCrash } = await import('@/lib/crash-report');
    await reportServerCrash(error, context.routePath);
  } catch {
    // A crash in the reporting path must never replace the original exception.
  }
};

import { hasConversation } from '@/lib/domain/pitch';

/**
 * Where the pitch came from, as a short caption above it. Only what the system knows:
 * the rep chose topics (or typed a note) while talking to the prospect, or they did not
 * and the page is built from the card alone. The typed text itself is never returned.
 */
export function pitchSourceLabel(input: {
  problems: readonly string[];
  customProblems: string | null | undefined;
}): string {
  const talked = hasConversation({
    problems: input.problems,
    custom_problems: input.customProblems,
  });
  return talked ? 'From our chat' : 'Your note · from your card';
}

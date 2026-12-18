// Only an explicit leading label selects a mode. Never infer from a job title.
export const nextQuestion = {
  partnership: 'Where do you see the most useful overlap between our teams?',
  networking: 'What would you like to stay in touch about?',
  investor: 'Would a short overview of what we are building be useful?',
  introduction: 'Would you like a short paragraph you can forward?',
  portfolio: 'Which kind of work would you like to see an example of?',
} as const;
export type Intent = keyof typeof nextQuestion;
export function conversation(note: string | null | undefined) {
  const match = /^\s*([a-z]+)\s*:\s*/i.exec(note ?? '');
  const key = match?.[1]?.toLowerCase();
  if (!key || !match || !Object.hasOwn(nextQuestion, key)) return undefined;
  return { intent: key as Intent, topic: note?.slice(match[0].length).trim() || null };
}

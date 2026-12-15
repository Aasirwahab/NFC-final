/** Bound stored services before displaying them or including them in prompts. */
export function boundedServices(services: readonly string[]): string[] {
  const bounded: string[] = [];
  for (const service of services) {
    const text = service.trim().slice(0, 200).trimEnd();
    if (text) bounded.push(text);
    if (bounded.length === 20) break;
  }
  return bounded;
}

type PortfolioContent = {
  profile: {
    bio: string | null;
    pitch_tone: string;
    pitch_hook: string | null;
    pitch_avoid: string | null;
  } | null;
  business: { company_name: string; tagline: string | null; services: string[] } | null;
  knowledge: { topic: string; content: string }[];
  showcase: { items: { kind: string }[]; quote: { quote: string } | null };
  playbook: { problem: string }[];
};

export function portfolioSections({
  profile,
  business,
  knowledge,
  showcase,
  playbook,
}: PortfolioContent) {
  const filled = (value?: string | null) => Boolean(value?.trim());
  const topics = new Set(
    knowledge
      .filter(({ content }) => filled(content))
      .map(({ topic }) => topic.trim().toLowerCase()),
  );
  const has = (...names: string[]) => names.some((name) => topics.has(name));

  return [
    {
      id: 'who',
      label: 'Who I am',
      kept:
        filled(profile?.bio) ||
        filled(business?.company_name) ||
        has('about', 'audience', 'who it is for'),
    },
    {
      id: 'offer',
      label: 'What we sell',
      kept:
        filled(business?.tagline) ||
        (business?.services.some(filled) ?? false) ||
        filled(profile?.pitch_hook) ||
        has('services', 'niche', 'how it works', 'process'),
    },
    {
      id: 'proof',
      label: 'Proof points',
      kept:
        has('proof', 'examples', 'testimonials') ||
        filled(showcase.quote?.quote) ||
        showcase.items.some(({ kind }) => kind === 'photo'),
    },
    {
      id: 'cases',
      label: 'Case studies',
      kept:
        has('case studies') ||
        showcase.items.some(
          ({ kind }) => kind === 'document' || kind === 'video' || kind === 'link',
        ),
    },
    { id: 'pricing', label: 'Pricing limits', kept: has('pricing', 'price range', 'cost') },
    { id: 'avoid', label: 'Banned claims', kept: filled(profile?.pitch_avoid) },
    {
      id: 'follow',
      label: 'How to follow up',
      kept:
        (Boolean(profile?.pitch_tone) && profile?.pitch_tone !== 'warm') ||
        playbook.some(({ problem }) => filled(problem)) ||
        has('faq', 'timeline', 'onboarding', 'timescale'),
    },
  ] as const;
}

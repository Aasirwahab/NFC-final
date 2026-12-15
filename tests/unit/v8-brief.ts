import type { Brief } from '@/lib/enrich/brief';

/** A fixed brief, used to prove the switch-off prompt is the pitch-v8 prompt, byte for byte. */
export const V8_BRIEF: Brief = {
  revision: 1,
  prospect: { firstName: 'Tom', company: 'BuildRite Plant' },
  problems: ['Idle machine tracking'],
  primaryProblem: 'Idle machine tracking',
  customProblem: null,
  niche: 'plant hire',
  privateNote: 'Arsenal fan, two kids',
  guidance: null,
  rep: { firstName: 'Zaid', fullName: 'Zaid Hameer', title: 'Founder', language: 'en-GB' },
  voice: { tone: 'warm', hook: null, avoid: [] },
  business: {
    name: 'TMA',
    tagline: 'Vertical AI for plant hire.',
    services: ['Plant hire automation'],
    pricing: null,
    knowledge: '',
  },
  facts: ['BuildRite operates across seven depots.'],
  eventName: 'Plant Hire Expo',
  cta: 'Book 15 minutes on idle machine tracking',
};

export const offerEntries = [
  { problem: 'Other', headline: 'The default offer', is_default: true },
  { problem: 'Orders', headline: 'Order faster' },
  { problem: 'Hiring', headline: 'Fill your next role' },
  { problem: 'Investor', headline: 'Investor reporting' },
];

export const offerCases = [
  { topics: [' ORDERS '], typed: null, headline: 'Order faster' },
  { topics: ['Unknown', 'Orders'], typed: null, headline: 'Order faster' },
  { topics: ['Hiring'], typed: 'Personal chat', headline: 'Fill your next role' },
  { topics: [], typed: ' hiring ', headline: 'Fill your next role' },
  { topics: ['Investor'], typed: 'Investor: next round', headline: 'Investor reporting' },
  { topics: ['Orders'], typed: 'Networking: introductions', headline: 'Order faster' },
  { topics: ['Hiring help'], typed: null, headline: 'The default offer' },
  { topics: [], typed: null, headline: 'The default offer' },
  { topics: ['Other'], typed: 'Friend: dinner', headline: 'The default offer' },
  { topics: ['Family'], typed: null, headline: null },
  { topics: ['Job seeking'], typed: null, headline: null },
  { topics: ['Looking for a job'], typed: null, headline: null },
  { topics: [], typed: 'Personal chat', headline: null },
  { topics: [], typed: 'Investor: next round', headline: null },
  { topics: [], typed: 'Networking: introductions', headline: null },
];

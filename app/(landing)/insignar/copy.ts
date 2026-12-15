/**
 * Every string on the INSIGNAR landing page. Source: insignar-design/COPY_V3_SELL.md.
 */
export const EXAMPLE = 'EXAMPLE';

export const meta = {
  title: 'Be the one they call back',
  description:
    'Turn event introductions into booked meetings. Say what they told you; INSIGNAR builds a private page about their problem. Request a UK founding pilot.',
};

export const hero = {
  eyebrow: 'From first hello to what’s next',
  headline: 'Turn event conversations into',
  headlineAccent: 'personal follow-up pages',
  description:
    'Note what matters. INSIGNAR prepares a page around their needs. Share it with a card tap or QR scan.',
  videoCaption: 'One conversation. A personal next step.',
  subStrong: 'Turn event conversations into personal follow-up pages.',
  subSoft:
    'Note what they told you. INSIGNAR prepares a page about their problem and how you can help. Share the unlisted page with a card tap or QR scan.',
  primary: 'Request a pilot',
  secondary: 'Watch demo',
  assure: 'Founding pilot for UK teams: four weeks, ten numbered cards per rep.',
  chipCaption: 'What they told you',
  chipQuote: 'Tickets double after every release.',
  fig: 'Card A·07. Handed over at 19:42, tapped at 07:58 the next morning.',
};

export const steps = {
  items: [
    {
      title: 'Say it',
      lead: 'Add a note while it’s fresh',
      body: '',
    },
    {
      title: 'We build it',
      lead: 'Their problem and how you can help',
      body: '',
    },
    {
      title: 'You hand it over. They follow up.',
      lead: 'They tap or scan to open their page',
      body: '',
    },
  ],
};

export const film = {
  label: '',
  title: 'Watch it. Then think about your last event.',
  play: 'Play',
  pause: 'Pause',
  replay: 'Replay',
  soundOn: 'Sound on',
  soundOff: 'Sound off',
  transcript: 'Transcript',
  note: 'Muted by default. Every figure on screen is an example.',
  beats: [
    { t: '0:00', start: 0, end: 4, line: 'Everyone pitched him.' },
    { t: '0:04', start: 4, end: 7, line: 'You listened.' },
    {
      t: '0:07',
      start: 7,
      end: 9,
      line: 'One note. Your private note · 60 s: “Release night. Every time.”',
    },
    { t: '0:09', start: 9, end: 13, line: 'He forgot them all. Except one. He kept your card.' },
    {
      t: '0:13',
      start: 13,
      end: 19,
      line: 'You were already prepared. His own words become his page; example cost, labelled.',
    },
    { t: '0:19', start: 19, end: 23, line: 'He booked. See you Thursday.' },
    { t: '0:23', start: 23, end: 27, line: 'Be the one they call back.' },
  ],
  silence: '(silence)',
};

export const card = {
  label: '',
  stepsAria: 'How the card works',
  items: [
    {
      h: 'A card they keep.',
      p: 'Hand over a card after the conversation. One tap opens a page about the problem they raised.',
    },
    {
      h: 'Numbered to them.',
      p: 'Each card carries a number, so the page that opens is the one you wrote for that person.',
    },
    {
      h: 'No app. No sign-up.',
      p: 'It opens in their phone browser the moment they tap. Nothing to download, nothing to remember.',
    },
    {
      h: 'No NFC? They scan it.',
      p: 'The QR on the back opens the same page on any phone.',
    },
  ],
};

export const page = {
  title: 'This is what lands on their phone.',
  lead: 'A personal note about your conversation, with a way to book a call or ask you to get in touch.',
  figs: 'Example page for Daniel at Northwind',
  example: 'Example',
  time: '07:58',
  url: 'Private page for Daniel',
  rep: { initials: 'MO', name: 'Maya Okafor', first: 'Maya', company: 'Fieldwork' },
  event: 'Great meeting you at Support Summit',
  greeting: 'Hi Daniel',
  topic: 'About the spike in support tickets after releases',
  company: 'Northwind',
  note: [
    'You mentioned tickets double after every release. I’d start by looking at the questions your customers asked after the last one.',
    'If you’re up for it, we can pick one recurring issue and talk through what to try before the next release.',
  ],
  book: 'Book a call',
  trust: [
    { h: 'They can request removal.', p: 'The page lets them request removal of their details.' },
    {
      h: 'Your private note stays private.',
      p: 'The private note field stays out of the prospect page.',
    },
    { h: 'You send the follow-up.', p: 'INSIGNAR prepares a draft for you to review and send.' },
  ],
};

export const exploded = {
  title: 'Built to be kept.',
  body: 'One card, one page. The NFC tag opens it, the QR is the fallback for any phone, and the number ties it to the person you gave it to.',
  layers: [
    'Debossed mark',
    'QR code, for any phone',
    'NFC tag, one per card',
    'The card, numbered A·07',
  ],
  fig: 'Card A·07, taken apart',
};

export const five = {
  title: 'Fifty names from one event. Five are worth your next hour.',
  note: 'Only you see this. Never on the page they get.',
  manager: {
    label: 'Example team view',
    note: 'Running a team? See which introductions turned into meetings.',
    stats: [
      { v: '28', l: 'Cards in the field' },
      { v: '18 of 28', l: 'Claimed within 24 hours' },
      { v: '94 min', l: 'Handshake to tap' },
      { v: '3', l: 'Meetings booked per 10 claims' },
      { v: '21', l: 'Cards with context within an hour' },
    ],
    alertsTitle: 'Alerts',
    alerts: [
      'Unclaimed after 72 hours',
      'Claimed but untouched for 48 hours',
      'Email unsent after 24 hours',
      'No context after 30 minutes',
    ],
  },
};

export const pilot = {
  title: 'Your next ten introductions, done properly.',
  offer: ['Four weeks', 'Ten numbered cards per rep', 'Written pilot scorecard'],
  outline: '',
  trust: 'You add the details. INSIGNAR prepares the page. You choose who gets the card.',
  form: {
    name: 'Your name',
    email: 'Work email',
    company: 'Company',
    reps: 'Team size',
    submit: 'Request a pilot',
    sending: 'Sending…',
    success: 'Thanks. We have your request and will be in touch to arrange your pilot.',
    error: 'Something went wrong. Please check your details and try again.',
    privacy: 'Privacy policy',
  },
};

export const faq = {
  title: 'Frequently asked questions',
  items: [
    {
      q: 'How do I get access?',
      a: 'Send a pilot request. We’ll follow up to discuss whether the pilot fits your work.',
    },
    {
      q: 'What if their phone has no NFC?',
      a: 'Every card carries a QR code that opens the same page.',
    },
    {
      q: 'How is this different from a digital business card?',
      a: 'A digital business card shares your contact details. INSIGNAR gives the prospect a page about their problem, with a way to reply or book when it’s set up.',
    },
    {
      q: 'Where does INSIGNAR fit alongside my CRM?',
      a: 'Your CRM keeps the relationship record. INSIGNAR turns your notes into a personal page with a suggested next step.',
    },
    {
      q: 'What information does INSIGNAR use?',
      a: 'The page starts with the details you add and can use public company information. You can edit the details, and they can request removal from the page.',
    },
    {
      q: 'How much does it cost?',
      a: 'Ask us about pilot terms when you request access.',
    },
  ],
};

export const nav = {
  home: 'INSIGNAR home',
  signIn: 'Sign in',
  pilot: 'Request a pilot',
};

export const footer = {
  line: 'Personal follow-up pages for the conversations that matter.',
  privacy: 'Privacy policy',
  readFilm: 'Demo transcript',
  facts: 'Product facts',
  compare: 'Compare digital business cards',
};

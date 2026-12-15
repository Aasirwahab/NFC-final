import { Caveat, Doto, Space_Mono } from 'next/font/google';

/*
 * The prospect page's three display faces, loaded for /c/[code] only (never in the root
 * layout, so the rep app pays nothing for them). Doto is for the big greeting and short
 * numerals, Space Mono for small uppercase captions, Caveat for the rep's sign-off.
 * Body text stays the existing sans.
 */
const doto = Doto({
  variable: '--font-doto',
  subsets: ['latin'],
  weight: ['700', '900'],
  display: 'swap',
});

const spaceMono = Space_Mono({
  variable: '--font-space-mono',
  subsets: ['latin'],
  weight: ['400', '700'],
  display: 'swap',
});

const caveat = Caveat({
  variable: '--font-caveat',
  subsets: ['latin'],
  weight: ['600'],
  display: 'swap',
});

/** The class that carries all three font variables; the rep preview uses it too. */
export const prospectFonts = `${doto.variable} ${spaceMono.variable} ${caveat.variable}`;

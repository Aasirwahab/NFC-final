import { Caveat, Doto, Space_Grotesk, Space_Mono } from 'next/font/google';

/*
 * The prospect page's faces, loaded for /c/[code] only (never in the root
 * layout, so the rep app pays nothing for them). Doto is for the big greeting and short
 * numerals, Space Mono for small uppercase captions, Caveat for the rep's sign-off.
 * Space Grotesk is the text face, as in the rep app.
 */
const grotesk = Space_Grotesk({
  variable: '--font-grotesk',
  subsets: ['latin'],
  display: 'swap',
});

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

/** The class that carries all the font variables; the rep preview uses it too. */
export const prospectFonts = `${grotesk.variable} ${doto.variable} ${spaceMono.variable} ${caveat.variable}`;

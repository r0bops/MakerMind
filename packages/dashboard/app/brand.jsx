import { Cormorant_Garamond, Inter, Josefin_Sans, Space_Grotesk } from 'next/font/google';

export const display = Space_Grotesk({ subsets: ['latin'], weight: ['400', '500', '700'], variable: '--font-display' });
export const text = Inter({ subsets: ['latin'], variable: '--font-text' });
export const serif = Cormorant_Garamond({ subsets: ['latin'], weight: ['300', '400'], style: ['normal', 'italic'], variable: '--font-serif' });
export const label = Josefin_Sans({ subsets: ['latin'], weight: ['300', '400'], variable: '--font-label' });
export const fonts = `${display.variable} ${text.variable} ${serif.variable} ${label.variable}`;

// A double M drawn so the two letters share one middle stroke exactly: the first M in white,
// the second in mint, meeting on the same line.
export function Logo({ size = 22, href = '/' }) {
  return <a href={href} className="mm-logo" aria-label="MakerMind home" style={{ fontSize: size }}>
    <svg width={size * 1.5} height={size * 1.12} viewBox="0 0 34 26" aria-hidden="true" fill="none" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
      <path d="M17 21V5l7 10 7-10v16" stroke="#8fdcb0" />
      <path d="M3 21V5l7 10 7-10v16" stroke="#f5f5f5" />
    </svg>
    <span><i>MAKER</i><b>MIND</b></span>
  </a>;
}

export function PoweredByHedera() {
  return <span className="mm-powered">Powered by <img src="/logos/hedera.svg" alt="" /><b>Hedera</b></span>;
}

// Explanations live behind an information mark, not on the screen.
export function Info({ children, side = 'right' }) {
  return <span className={`mm-info ${side}`} tabIndex={0} role="note" aria-label="More information"><i>i</i><span>{children}</span></span>;
}

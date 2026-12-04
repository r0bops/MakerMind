import { Inter, Space_Grotesk } from 'next/font/google';

export const display = Space_Grotesk({ subsets: ['latin'], weight: ['400', '500', '700'], variable: '--font-display' });
export const text = Inter({ subsets: ['latin'], variable: '--font-text' });
export const fonts = `${display.variable} ${text.variable}`;

// The mark is an M drawn as a price path that ends on a live point.
export function Logo({ size = 26, href = '/' }) {
  return <a href={href} className="mm-logo" aria-label="MakerMind home">
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
      <rect x="1" y="1" width="26" height="26" rx="7" fill="none" stroke="#2a2a30" strokeWidth="1.2" />
      <path d="M7 20V9l7 8 7-8v11" fill="none" stroke="#c4f5b0" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="21" cy="9" r="2.3" fill="#4ade80" />
    </svg>
    <span>maker<b>mind</b></span>
  </a>;
}

export function PoweredByHedera() {
  return <span className="mm-powered">Powered by <img src="/logos/hedera.svg" alt="" /><b>Hedera</b></span>;
}

import { Inter, Space_Grotesk } from 'next/font/google';

export const display = Space_Grotesk({ subsets: ['latin'], weight: ['400', '500', '700'], variable: '--font-display' });
export const text = Inter({ subsets: ['latin'], variable: '--font-text' });
export const fonts = `${display.variable} ${text.variable}`;

// The mark is a double M: two interlocked price paths, one white and one mint.
export function Logo({ size = 22, href = '/' }) {
  return <a href={href} className="mm-logo" aria-label="MakerMind home" style={{ fontSize: size * 0.68 }}>
    <svg width={size * 1.45} height={size} viewBox="0 0 32 22" aria-hidden="true" fill="none" strokeWidth="2.3" strokeLinejoin="miter" strokeLinecap="square">
      <path d="M3 19V4l6.5 9L16 4v15" stroke="#f5f5f5" />
      <path d="M13 19V4l6.5 9L26 4v15" stroke="#8fdcb0" transform="translate(3 0)" />
    </svg>
    <span><i>MAKER</i><b>MIND</b></span>
  </a>;
}

export function PoweredByHedera() {
  return <span className="mm-powered">Powered by <img src="/logos/hedera.svg" alt="" /><b>Hedera</b></span>;
}
